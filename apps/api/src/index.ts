/**
 * Production entry point: PostgreSQL over the network.
 *
 * Development without a database server runs `src/dev/serve.ts` instead
 * (`npm run dev:api`), which opens an embedded PGlite, migrates and seeds it,
 * and then starts the same server through the same bootstrap.
 */

import { loadConfig } from './config/env.js';
import { createPhiCrypto, phiKeyMaterialFromConfig } from './core/phi-crypto.js';
import { createPgDatabaseFromConfig } from './db/client.js';
import { startServer } from './bootstrap.js';

async function main(): Promise<void> {
  const config = loadConfig();

  if (config.DATABASE_DRIVER !== 'pg') {
    throw new Error(
      'src/index.ts serves the pg driver. For the embedded development database run `npm run dev:api`.',
    );
  }

  await startServer({
    config,
    db: createPgDatabaseFromConfig(config),
    crypto: createPhiCrypto(phiKeyMaterialFromConfig(config)),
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
