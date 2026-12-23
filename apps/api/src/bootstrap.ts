/**
 * Start a server around a database: build it, listen, run the scheduled jobs,
 * and shut down cleanly. Shared by the production entry point (index.ts, on
 * PostgreSQL) and the development one (dev/serve.ts, on embedded PGlite), so
 * both run the same pipeline and the same jobs.
 *
 * Graceful shutdown matters more here than in a typical service. An in-flight
 * release killed mid-commit leaves a bag in an ambiguous state on somebody's
 * screen, so SIGTERM stops accepting connections, lets open requests finish,
 * and only then closes the database.
 */

import type { AppConfig } from './config/env.js';
import { AuthenticationError } from './core/errors.js';
import type { PhiCrypto } from './core/phi-crypto.js';
import { withSystemTransaction } from './db/client.js';
import type { Database } from './db/database.js';
import { createDevUserResolver } from './dev/dev-authentication.js';
import { startScheduledJobs } from './jobs.js';
import { buildServer, type HaemosServer } from './server.js';

const SHUTDOWN_TIMEOUT_MS = 15_000;

export interface StartOptions {
  readonly config: AppConfig;
  readonly db: Database;
  readonly crypto: PhiCrypto;
}

import type { AuthenticationDeps } from './plugins/authentication.js';

export async function createServer(
  options: StartOptions,
  auth?: AuthenticationDeps,
): Promise<HaemosServer> {
  const { config, db, crypto } = options;

  // The development identity stub resolves its seeded users as the platform
  // ('system' audience), because the users table is not readable by an
  // unscoped request — which is exactly as it should be for every real one.
  const devAuth = config.DEV_AUTH_STUB
    ? {
        resolveUser: createDevUserResolver({
          query: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) =>
            withSystemTransaction(db, (tx) => tx.query<T>(sql, params)),
        }).resolveUser,
      }
    : undefined;

  const app = await buildServer({
    config,
    // M1 supplies the real token verifier and session store. Failing closed
    // until then is deliberate: a verifier that accepted tokens would be
    // worse than one that accepts none.
    auth: auth ?? {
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
      pingDatabase: () => db.ping(),
      version: process.env['npm_package_version'] ?? '0.1.0',
      startedAt: new Date(),
    },
    modules: { db, crypto },
  });

  return app;
}

export async function startServer(options: StartOptions): Promise<HaemosServer> {
  const { config, db } = options;
  const app = await createServer(options);
  await app.listen({ port: config.PORT, host: config.HOST });
  app.log.info(
    { port: config.PORT, host: config.HOST, env: config.NODE_ENV },
    'haemos api listening',
  );

  // Loud on every boot. An authentication stub nobody notices is running is
  // how one ends up somewhere it should not be.
  if (config.DEV_AUTH_STUB) {
    app.log.warn(
      { devRole: config.DEV_AUTH_ROLE },
      'AUTHENTICATION STUB ACTIVE — credentials are NOT verified. Every request acts as a ' +
        'seeded development user. Switch roles with the X-Dev-Role header. Never enable this in production.',
    );
  }

  const stopJobs = startScheduledJobs({ db, config, log: app.log });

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
        stopJobs();
        await app.close();
        await db.close();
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

  return app;
}
