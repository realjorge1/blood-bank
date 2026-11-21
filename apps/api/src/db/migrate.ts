/**
 * Migration runner.
 *
 * Deliberately in-house and deliberately small. Three properties matter more
 * than features:
 *
 *  1. Each migration runs inside ONE transaction. A migration either applies
 *     completely or not at all; a half-applied schema in this system means
 *     constraints that are supposed to be protecting blood units are absent.
 *  2. Only one runner can act at a time, held by a PostgreSQL advisory lock,
 *     so two deploying replicas cannot interleave DDL.
 *  3. An already-applied migration whose file has changed aborts the run.
 *
 * Forward-only (NFR-33): there are no `down` migrations. A mistake is corrected
 * by a new, additive migration, because a `down` migration against production
 * data is a data-loss event waiting for a bad afternoon. Recovery from a broken
 * deployment is the pre-migration snapshot, not a rollback script.
 */

import { Client } from 'pg';
import { loadMigrations, type Migration } from './migration-loader.js';
import { isMainModule } from '../core/is-main.js';

/** Arbitrary but fixed: the advisory lock key for schema migrations. */
const MIGRATION_LOCK_KEY = 8_311_577_001;

export interface MigrateOptions {
  readonly databaseUrl: string;
  readonly dryRun?: boolean;
  readonly log?: (message: string) => void;
}

export interface MigrateResult {
  readonly applied: string[];
  readonly skipped: string[];
}

export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`));
  const migrations = await loadMigrations();

  const client = new Client({ connectionString: options.databaseUrl });
  await client.connect();

  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);

    const ledger = await readLedger(client);

    for (const migration of migrations) {
      const existing = ledger.get(migration.version);

      if (existing !== undefined) {
        if (!existing.equals(migration.checksum)) {
          throw new Error(
            `migration ${migration.name} has already been applied but its file has changed.\n` +
              `  applied checksum: ${existing.toString('hex')}\n` +
              `  file checksum:    ${migration.checksum.toString('hex')}\n\n` +
              'Migrations are immutable once applied. Add a new migration instead of editing this one.',
          );
        }
        skipped.push(migration.name);
        continue;
      }

      if (options.dryRun === true) {
        log(`would apply ${migration.name}`);
        applied.push(migration.name);
        continue;
      }

      await applyOne(client, migration, log);
      applied.push(migration.name);
    }

    if (applied.length === 0) {
      log(`schema up to date (${String(skipped.length)} migrations already applied)`);
    } else {
      log(`applied ${String(applied.length)} migration(s)`);
    }

    return { applied, skipped };
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    await client.end();
  }
}

async function readLedger(client: Client): Promise<Map<string, Buffer>> {
  // The ledger table is itself created by migration 0008, so on a fresh
  // database it does not exist yet. Absence means "nothing applied".
  const exists = await client.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'schema_migrations'
     ) AS present`,
  );

  if (exists.rows[0]?.present !== true) return new Map();

  const rows = await client.query<{ version: string; checksum: Buffer }>(
    'SELECT version, checksum FROM schema_migrations',
  );

  return new Map(rows.rows.map((row) => [row.version, row.checksum]));
}

async function applyOne(
  client: Client,
  migration: Migration,
  log: (message: string) => void,
): Promise<void> {
  const started = Date.now();
  log(`applying ${migration.name} ...`);

  await client.query('BEGIN');
  try {
    await client.query(migration.sql);

    const durationMs = Date.now() - started;

    // 0008 creates schema_migrations, so the first few migrations record
    // themselves only once the table exists. Ordering is handled by recording
    // every prior version at that point.
    const ledgerExists = await client.query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'schema_migrations'
       ) AS present`,
    );

    if (ledgerExists.rows[0]?.present === true) {
      await client.query(
        `INSERT INTO schema_migrations (version, name, checksum, duration_ms)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (version) DO NOTHING`,
        [migration.version, migration.name, migration.checksum, durationMs],
      );
    }

    await client.query('COMMIT');
    log(`  ok (${String(durationMs)} ms)`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw new Error(
      `migration ${migration.name} failed and was rolled back: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * Backfill the ledger for migrations that ran before schema_migrations
 * existed. Called once, immediately after the first successful run.
 */
export async function backfillLedger(databaseUrl: string): Promise<void> {
  const migrations = await loadMigrations();
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const migration of migrations) {
      await client.query(
        `INSERT INTO schema_migrations (version, name, checksum)
         VALUES ($1, $2, $3) ON CONFLICT (version) DO NOTHING`,
        [migration.version, migration.name, migration.checksum],
      );
    }
  } finally {
    await client.end();
  }
}

// --- CLI -------------------------------------------------------------------

if (isMainModule(import.meta.url)) {
  const databaseUrl = process.env['DATABASE_MIGRATION_URL'] ?? process.env['DATABASE_URL'];

  if (databaseUrl === undefined) {
    process.stderr.write(
      'DATABASE_MIGRATION_URL (or DATABASE_URL) must be set.\n' +
        'Migrations connect as haemos_migrator, not as the application role.\n',
    );
    process.exit(1);
  }

  try {
    await migrate({ databaseUrl, dryRun: process.argv.includes('--dry-run') });
    await backfillLedger(databaseUrl);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
