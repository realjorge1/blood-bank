/**
 * Development server on an embedded database. `npm run dev:api`.
 *
 * No PostgreSQL server, no Docker, no .env: this opens PGlite (PostgreSQL
 * compiled to WebAssembly) in `apps/api/.data/`, applies the migrations,
 * seeds the reference data, the development users and the development
 * storage locations, and starts the same server the production entry point
 * starts. The database persists between runs; delete `.data/` to start over.
 *
 * Keys: the PHI encryption and blind-index keys for this database are
 * generated once and kept beside it in `.data/dev-secrets.json`, because a
 * donor name encrypted under a key that is then lost is unreadable forever —
 * which is OD-10's point, in miniature. They are development keys, git-ignored,
 * and refused in production along with everything else here.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '../config/env.js';
import { createPhiCrypto, phiKeyMaterialFromConfig } from '../core/phi-crypto.js';
import { startServer } from '../bootstrap.js';
import { createPgliteDatabase, pgliteOwner, PGLITE_PARSERS } from '../db/database.js';
import { loadMigrations } from '../db/migration-loader.js';
import { seedWith } from '../db/seed/index.js';
import { seedDevFacilitySetup } from './dev-fixtures.js';

if (process.env['NODE_ENV'] === 'production') {
  process.stderr.write('dev/serve.ts is a development server and refuses to run in production.\n');
  process.exit(1);
}

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataRoot = resolve(process.env['HAEMOS_DEV_DATA'] ?? join(apiRoot, '.data'));
const pgDir = join(dataRoot, 'pglite');
const secretsFile = join(dataRoot, 'dev-secrets.json');

interface DevSecrets {
  readonly JWT_PRIVATE_KEY_B64: string;
  readonly JWT_PUBLIC_KEY_B64: string;
  readonly PHI_ENCRYPTION_KEY_B64: string;
  readonly PHI_BLIND_INDEX_KEY_B64: string;
}

function loadOrCreateSecrets(): DevSecrets {
  if (existsSync(secretsFile)) {
    return JSON.parse(readFileSync(secretsFile, 'utf8')) as DevSecrets;
  }
  mkdirSync(dataRoot, { recursive: true });
  const secrets: DevSecrets = {
    // The JWT pair is unused until M1; it only has to satisfy the config.
    JWT_PRIVATE_KEY_B64: randomBytes(48).toString('base64'),
    JWT_PUBLIC_KEY_B64: randomBytes(48).toString('base64'),
    PHI_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64'),
    PHI_BLIND_INDEX_KEY_B64: randomBytes(32).toString('base64'),
  };
  writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  return secrets;
}

/**
 * The migration runner's rules on PGlite: one transaction each, a checksum
 * ledger, and a refusal when an applied migration's file has changed.
 */
async function migrate(pglite: PGlite, log: (m: string) => void): Promise<void> {
  const owner = pgliteOwner(pglite);
  const present = await owner.query<{ present: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.tables
                     WHERE table_schema = 'public' AND table_name = 'schema_migrations') AS present`,
  );
  const applied = new Map<string, Buffer>();
  if (present.rows[0]?.present === true) {
    const rows = await owner.query<{ version: string; checksum: Buffer }>(
      'SELECT version, checksum FROM schema_migrations',
    );
    for (const row of rows.rows) applied.set(row.version, row.checksum);
  }

  for (const migration of await loadMigrations()) {
    const existing = applied.get(migration.version);
    if (existing !== undefined) {
      if (!existing.equals(migration.checksum)) {
        throw new Error(
          `migration ${migration.name} changed after it was applied to this development database.\n` +
            `Applied migrations are immutable. To rebuild from scratch, delete ${dataRoot} and restart.`,
        );
      }
      continue;
    }

    await pglite.transaction(async (tx) => {
      await tx.exec(migration.sql);
      const ledger = await tx.query<{ present: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables
                         WHERE table_schema = 'public' AND table_name = 'schema_migrations') AS present`,
      );
      if (ledger.rows[0]?.present === true) {
        await tx.query(
          `INSERT INTO schema_migrations (version, name, checksum, duration_ms)
           VALUES ($1, $2, $3, 0) ON CONFLICT (version) DO NOTHING`,
          [migration.version, migration.name, migration.checksum],
        );
      }
    });
    log(`applied ${migration.name}`);
  }

  // Record migrations that ran before the ledger table existed.
  for (const migration of await loadMigrations()) {
    await owner.query(
      `INSERT INTO schema_migrations (version, name, checksum, duration_ms)
       VALUES ($1, $2, $3, 0) ON CONFLICT (version) DO NOTHING`,
      [migration.version, migration.name, migration.checksum],
    );
  }
}

async function main(): Promise<void> {
  const log = (message: string): void => {
    process.stdout.write(`[dev] ${message}\n`);
  };

  mkdirSync(pgDir, { recursive: true });
  const secrets = loadOrCreateSecrets();
  const pglite = await PGlite.create({
    dataDir: process.env['HAEMOS_E2E_MEMORY'] === '1' ? 'memory://' : pgDir,
    parsers: PGLITE_PARSERS,
  });

  await migrate(pglite, log);

  const owner = pgliteOwner(pglite);
  await seedWith(owner, {
    withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
    withDevUsers: true,
    log,
  });
  const facility = await owner.query<{ id: string }>(
    `SELECT id FROM facilities WHERE code = 'KBB01'`,
  );
  const facilityId = facility.rows[0]?.id;
  if (facilityId === undefined) throw new Error('the development facility was not seeded');
  await seedDevFacilitySetup(owner, facilityId, log);

  const config = loadConfig({
    ...process.env,
    ...secrets,
    NODE_ENV: 'development',
    DATABASE_DRIVER: 'pglite',
    PGLITE_DATA_DIR: pgDir,
    DEV_AUTH_STUB: 'true',
    LOG_PRETTY: process.env['LOG_PRETTY'] ?? 'true',
  });

  log(`database: ${pgDir}`);
  await startServer({
    config,
    db: createPgliteDatabase(pglite, { role: 'haemos_app', ownsInstance: true }),
    crypto: createPhiCrypto(phiKeyMaterialFromConfig(config)),
  });
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `dev server failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
