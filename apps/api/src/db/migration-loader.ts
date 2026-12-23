/**
 * Migration discovery and checksumming, shared by the runner (`migrate.ts`) and
 * the verification harness (`verify.ts`).
 *
 * Migrations are plain `.sql` files that we own and can read. That is the whole
 * point of the Drizzle-over-Prisma decision (ADR-0002): the schema depends on
 * CHECK constraints, triggers, partial indexes and row-level security, and we
 * need those to be exactly what we wrote rather than whatever a generator
 * emits.
 *
 * The checksum is not ceremony. An edit to an already-applied migration means
 * the database and the repository have silently diverged, and in a system whose
 * safety rests on database-level enforcement that divergence is the dangerous
 * kind. The runner refuses to proceed.
 */

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Migration {
  /** Numeric prefix, e.g. '0007'. Ordering key. */
  readonly version: string;
  /** Full basename without extension, e.g. '0007_requests_and_issuance'. */
  readonly name: string;
  readonly path: string;
  readonly sql: string;
  readonly checksum: Buffer;
}

export function migrationsDirectory(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../../src/db/migrations');
}

const FILENAME_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export async function loadMigrations(directory = migrationsDirectory()): Promise<Migration[]> {
  const entries = await readdir(directory);
  const files = entries.filter((entry) => entry.endsWith('.sql')).sort();

  const migrations: Migration[] = [];
  const seenVersions = new Set<string>();

  for (const file of files) {
    const match = FILENAME_PATTERN.exec(file);
    if (match === null) {
      throw new Error(
        `migration filename "${file}" does not match NNNN_lower_snake_case.sql — rename it`,
      );
    }

    const version = match[1];
    if (version === undefined) throw new Error(`cannot parse version from "${file}"`);

    if (seenVersions.has(version)) {
      throw new Error(`duplicate migration version ${version}: two files share that prefix`);
    }
    seenVersions.add(version);

    const path = join(directory, file);
    const sql = await readFile(path, 'utf8');

    migrations.push({
      version,
      name: file.replace(/\.sql$/, ''),
      path,
      sql,
      checksum: createHash('sha256').update(sql, 'utf8').digest(),
    });
  }

  if (migrations.length === 0) {
    throw new Error(`no migrations found in ${directory}`);
  }

  return migrations;
}
