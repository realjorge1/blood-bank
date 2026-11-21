/**
 * Seed verification.
 *
 * Applies the migrations to a real PostgreSQL engine and then runs the seeder
 * against it, twice. The second run matters: seeding is reconciliation, and a
 * deployment that runs it on every release must not duplicate rows, fail on a
 * conflict, or silently leave a revoked permission behind.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { PERMISSIONS, ROLES, CLINICAL_PERMISSIONS } from '@haemos/contracts';
import { loadMigrations } from '../src/db/migration-loader.js';
import { seedWith, type SeedClient } from '../src/db/seed/index.js';

let db: PGlite;
let client: SeedClient;

const silent = () => undefined;

beforeAll(async () => {
  db = await PGlite.create();

  for (const migration of await loadMigrations()) {
    await db.exec(migration.sql);
  }

  await db.exec("SET app.current_audience = 'system';");

  client = {
    query: async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const result = await db.query<T>(sql, params);
      return { rows: result.rows };
    },
  };
}, 240_000);

async function count(table: string): Promise<number> {
  const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return result.rows[0]?.n ?? -1;
}

describe('seeding', () => {
  it('runs cleanly on an empty database', async () => {
    await expect(
      seedWith(client, {
        withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
        log: silent,
      }),
    ).resolves.toBeUndefined();
  });

  it('loads the whole permission catalogue', async () => {
    expect(await count('permissions')).toBe(PERMISSIONS.length);
  });

  it('loads every role', async () => {
    expect(await count('roles')).toBe(ROLES.length);
  });

  it('grants each role exactly the permissions the catalogue declares', async () => {
    for (const role of ROLES) {
      const expected = role.grants.length + (role.elevations?.length ?? 0);
      const actual = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id
          WHERE r.key = $1`,
        [role.key],
      );
      expect(actual.rows[0]?.n, `role ${role.key}`).toBe(expected);
    }
  });

  it('marks clinical permissions as clinical in the database', async () => {
    const result = await db.query<{ key: string }>(
      'SELECT key FROM permissions WHERE is_clinical ORDER BY key',
    );
    expect(result.rows.map((r) => r.key)).toEqual([...CLINICAL_PERMISSIONS].sort());
  });

  it('records elevations with grant_mode = elevation, never as a plain grant', async () => {
    for (const role of ROLES) {
      for (const elevation of role.elevations ?? []) {
        const result = await db.query<{ grant_mode: string }>(
          `SELECT rp.grant_mode
             FROM role_permissions rp
             JOIN roles r ON r.id = rp.role_id
            WHERE r.key = $1 AND rp.permission_key = $2`,
          [role.key, elevation],
        );
        expect(result.rows[0]?.grant_mode, `${role.key}/${elevation}`).toBe('elevation');
      }
    }
  });

  it('seeds the component catalogue and the mandatory test panel', async () => {
    expect(await count('blood_products')).toBeGreaterThanOrEqual(9);
    expect(await count('test_definitions')).toBeGreaterThanOrEqual(7);
    expect(await count('test_panel_members')).toBeGreaterThanOrEqual(20);
    expect(await count('reason_codes')).toBeGreaterThanOrEqual(40);
  });

  it('derives platelet shelf life as the shortest in the catalogue', async () => {
    // Platelets drive wastage; getting their 5-day shelf life wrong would
    // either waste stock early or, far worse, keep it issuable too long.
    const result = await db.query<{ code: string; shelf_life_hours: number }>(
      `SELECT code, shelf_life_hours FROM blood_products
        WHERE component = 'platelets' ORDER BY shelf_life_hours`,
    );
    for (const row of result.rows) {
      expect(row.shelf_life_hours, row.code).toBe(120);
    }
  });

  it('is idempotent: a second run changes no counts', async () => {
    const before = {
      permissions: await count('permissions'),
      roles: await count('roles'),
      rolePermissions: await count('role_permissions'),
      products: await count('blood_products'),
      assays: await count('test_definitions'),
      panel: await count('test_panel_members'),
      reasons: await count('reason_codes'),
      facilities: await count('facilities'),
    };

    await seedWith(client, {
      withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
      log: silent,
    });

    expect({
      permissions: await count('permissions'),
      roles: await count('roles'),
      rolePermissions: await count('role_permissions'),
      products: await count('blood_products'),
      assays: await count('test_definitions'),
      panel: await count('test_panel_members'),
      reasons: await count('reason_codes'),
      facilities: await count('facilities'),
    }).toEqual(before);
  });

  it('fabricates no clinical records', async () => {
    // A development database must not contain plausible-looking donors,
    // donations, units, patients or requests. Someone will eventually demo
    // from it or mistake it for real.
    for (const table of [
      'donors',
      'donations',
      'blood_units',
      'patients',
      'blood_requests',
      'reservations',
      'issuances',
      'test_results',
      'compatibility_tests',
    ]) {
      expect(await count(table), `${table} must be empty after seeding`).toBe(0);
    }
  });

  it('creates no user accounts, so there is no default credential to forget', async () => {
    expect(await count('users')).toBe(0);
  });
});
