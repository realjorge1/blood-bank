/**
 * Entry point.
 *
 * Responsibilities: load configuration, build the server, start listening,
 * and shut down cleanly.
 *
 * Graceful shutdown matters more here than in a typical service. An in-flight
 * issue transaction that is killed mid-commit leaves a bag of blood in an
 * ambiguous state on somebody's screen, so SIGTERM stops accepting new
 * connections, lets open requests finish, and only then closes the pool.
 */

import { loadConfig } from './config/env.js';
import { buildServer } from './server.js';
import { closePool, getPool } from './db/client.js';
import { AuthenticationError } from './core/errors.js';
import { createDevUserResolver } from './dev/dev-authentication.js';

const SHUTDOWN_TIMEOUT_MS = 15_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = getPool(config);

  // Development identity stub. Resolves a seeded development user per request
  // instead of verifying a credential, so UI and module work can proceed before
  // module M1 exists. Config and plugin both refuse this in production.
  const devAuth = config.DEV_AUTH_STUB
    ? {
        resolveUser: createDevUserResolver({
          // The cast is confined to this adapter: `pg` types rows as `any`,
          // and the resolver declares the shape it actually reads.
          query: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) =>
            pool.query(sql, params).then((result) => ({ rows: result.rows as T[] })),
        }).resolveUser,
      }
    : undefined;

  const app = await buildServer({
    config,
    // Section 1 wires the structure; M1 supplies the real token verifier and
    // session store. Failing closed until then is deliberate: a stub that
    // accepted tokens would be worse than one that accepts none.
    auth: {
      verifyAccessToken: () => {
        throw new AuthenticationError(
          'TOKEN_INVALID',
          'Token verification is not yet implemented (module M1).',
        );
      },
      loadSession: () => Promise.resolve(null),
    },
    ...(devAuth !== undefined ? { devAuth } : {}),
    health: {
      pingDatabase: async () => {
        await pool.query('SELECT 1');
      },
      version: process.env['npm_package_version'] ?? '0.1.0',
      startedAt: new Date(),
    },
  });

  await app.listen({ port: config.PORT, host: config.HOST });

  app.log.info(
    { port: config.PORT, host: config.HOST, env: config.NODE_ENV },
    'haemos api listening',
  );

  // Loud on every boot. An authentication stub that nobody notices is running
  // is how one ends up somewhere it should not be.
  if (config.DEV_AUTH_STUB) {
    app.log.warn(
      { devRole: config.DEV_AUTH_ROLE },
      'AUTHENTICATION STUB ACTIVE — credentials are NOT verified. ' +
        'Every request acts as a seeded development user. ' +
        'Switch roles with the X-Dev-Role header. Never enable this in production.',
    );
  }

  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    app.log.info({ signal }, 'shutting down');

    const timer = setTimeout(() => {
      app.log.error('shutdown timed out; exiting');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    void (async () => {
      try {
        await app.close();
        await closePool();
        app.log.info('shutdown complete');
        process.exit(0);
      } catch (error) {
        app.log.error({ err: error }, 'error during shutdown');
        process.exit(1);
      }
    })();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // An unhandled rejection means a code path we do not understand. Exiting is
  // safer than continuing in an unknown state; the orchestrator restarts us.
  process.on('unhandledRejection', (reason) => {
    app.log.fatal({ err: reason }, 'unhandled rejection');
    process.exit(1);
  });

  process.on('uncaughtException', (error) => {
    app.log.fatal({ err: error }, 'uncaught exception');
    process.exit(1);
  });
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
