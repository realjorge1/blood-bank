import type * as LocalDatabase from './dev/local.js';
import { createServer } from './bootstrap.js';
import { loadConfig } from './config/env.js';
import { createPhiCrypto, phiKeyMaterialFromConfig } from './core/phi-crypto.js';
import { createPgDatabaseFromConfig } from './db/client.js';
import { startScheduledJobs } from './jobs.js';
import { runExpirySweep } from './modules/inventory/expiry.js';
import { webSessions } from './web-session.js';

export async function integrated() {
  const local = process.env['NODE_ENV'] === 'development' && !process.env['VERCEL'];
  // PGlite resolves WASM and migration assets relative to its native module.
  // Keep the development-only loader out of serverless bundles.
  const options = local ? await localDatabase() : production();
  const { db, config } = options;
  try {
    const sessions = local
      ? null
      : webSessions(
          db,
          process.env['WEB_SESSION_SECRET'] ?? '',
          config.SESSION_ABSOLUTE_TTL_SECONDS,
        );
    const app = await createServer(options, sessions?.auth);
    await app.ready();
    const stop = local ? startScheduledJobs({ db, config, log: app.log }) : undefined;
    return {
      sessions,
      sweep: () => runExpirySweep(db),
      async close() {
        stop?.();
        await app.close();
        await db.close();
      },
      async request(
        method: 'GET' | 'POST',
        path: string,
        headers: Record<string, string>,
        body?: string,
      ) {
        const result = await app.inject({
          method,
          url: '/api/v1' + path,
          headers,
          ...(body === undefined ? {} : { payload: body }),
        });
        return { status: result.statusCode, text: result.body };
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}
function production() {
  const config = loadConfig({
    HOST: '0.0.0.0',
    STORAGE_DRIVER: 's3',
    DATABASE_POOL_MAX: '4',
    CORS_INTERNAL_ORIGINS: '',
    CORS_PORTAL_ORIGINS: '',
    ...process.env,
    NODE_ENV: 'production',
  });
  return {
    config,
    db: createPgDatabaseFromConfig(config),
    crypto: createPhiCrypto(phiKeyMaterialFromConfig(config)),
  };
}

async function localDatabase() {
  const requireLocal = process
    .getBuiltinModule('node:module')
    .createRequire(process.cwd() + '/package.json');
  const module = requireLocal('@haemos/api/dist/dev/local.js') as typeof LocalDatabase;
  return module.localOptions();
}
