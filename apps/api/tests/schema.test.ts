/**
 * The schema invariant suite.
 *
 * Wraps the verification harness (`src/db/verify.ts`) so that CI fails if any
 * safety invariant stops being enforced by the database. This is the release
 * blocker named in architecture §12: the product's safety claims rest on
 * database-level enforcement, so every one of those claims is probed here by
 * attempting the violation and requiring the database to refuse.
 *
 * It runs against PGlite — real PostgreSQL compiled to WebAssembly — so no
 * server is needed and the migrations run exactly as they will in production.
 */

import { describe, expect, it } from 'vitest';
import { verifySchema } from '../src/db/verify.js';
import { loadMigrations } from '../src/db/migration-loader.js';

describe('migration set', () => {
  it('loads with well-formed, uniquely numbered filenames', async () => {
    const migrations = await loadMigrations();
    expect(migrations.length).toBeGreaterThanOrEqual(10);

    const versions = migrations.map((m) => m.version);
    expect(new Set(versions).size).toBe(versions.length);
    // Ordering must be lexicographic on the zero-padded prefix.
    expect([...versions].sort()).toEqual(versions);
  });

  it('checksums each migration, so an edit to an applied one is detectable', async () => {
    const migrations = await loadMigrations();
    for (const migration of migrations) {
      expect(migration.checksum).toHaveLength(32);
    }
  });
});

describe('schema and safety invariants', () => {
  it('applies every migration and enforces every probed invariant', async () => {
    const outcome = await verifySchema();

    const failures = outcome.results.filter((r) => !r.passed);

    if (failures.length > 0) {
      const report = failures.map((f) => `  ${f.id}: ${f.description}\n    ${f.detail}`);
      expect.fail(`${String(failures.length)} invariant probe(s) failed:\n${report.join('\n')}`);
    }

    expect(outcome.failed).toBe(0);
    expect(outcome.passed).toBeGreaterThanOrEqual(50);

    // Sanity bounds on the shape of the schema. These catch a migration that
    // silently failed to create its objects, which would otherwise show up
    // only as a probe that passes for the wrong reason.
    expect(outcome.tableCount).toBeGreaterThanOrEqual(50);
    expect(outcome.constraintCount).toBeGreaterThanOrEqual(400);
    expect(outcome.policyCount).toBeGreaterThanOrEqual(100);
    expect(outcome.triggerCount).toBeGreaterThanOrEqual(40);
  }, 240_000);
});
