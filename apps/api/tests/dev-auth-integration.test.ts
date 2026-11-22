/**
 * End-to-end check that the development identity stub actually works.
 *
 * Boots a real server against a real PostgreSQL engine (PGlite), seeded with
 * development users, and asserts:
 *
 *   - a request with NO Authorization header succeeds;
 *   - the request still carries a full RequestContext with a real user id,
 *     facility and permission set — which is what the rest of the system needs;
 *   - authorisation still enforces, so a role lacking a permission gets 403;
 *   - the audience separation still holds.
 *
 * The third point is the one worth having a test for. A stub that quietly
 * granted everything would let module work proceed and then fail the moment
 * real permissions arrived.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../src/db/migration-loader.js';
import { seedWith, type SeedClient } from '../src/db/seed/index.js';
import { devAuthenticationPlugin, type DevUser } from '../src/dev/dev-authentication.js';
import { authorizationPlugin } from '../src/plugins/authorization.js';
import { requestContextPlugin } from '../src/plugins/request-context.js';
import { errorHandlerPlugin } from '../src/plugins/error-handler.js';
import type { UserAudience } from '@haemos/contracts';

let db: PGlite;
let devUsers: Map<string, DevUser>;

beforeAll(async () => {
  db = await PGlite.create();

  for (const migration of await loadMigrations()) {
    await db.exec(migration.sql);
  }

  await db.exec("SET app.current_audience = 'system';");

  const client: SeedClient = {
    query: async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const result = await db.query<T>(sql, params);
      return { rows: result.rows };
    },
  };

  await seedWith(client, {
    withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
    withDevUsers: true,
    log: () => undefined,
  });

  const rows = await db.query<{
    id: string;
    display_name: string;
    audience: UserAudience;
    role_key: string;
    facility_id: string | null;
    hospital_id: string | null;
  }>(
    `SELECT u.id, u.display_name, u.audience, r.key AS role_key,
            ura.facility_id, u.hospital_id
       FROM users u
       JOIN user_role_assignments ura ON ura.user_id = u.id AND ura.revoked_at IS NULL
       JOIN roles r ON r.id = ura.role_id
      WHERE u.email LIKE 'dev.%@haemos.invalid' AND u.status = 'active'`,
  );

  devUsers = new Map(
    rows.rows.map((row) => [
      row.role_key,
      {
        id: row.id,
        displayName: row.display_name,
        roleKey: row.role_key,
        audience: row.audience,
        facilityId: row.facility_id,
        hospitalId: row.hospital_id,
      },
    ]),
  );
}, 240_000);

/** A minimal server with the stub and two probe routes. */
async function buildStubServer(audience: UserAudience) {
  const fastify = (await import('fastify')).default;
  const app = fastify({ logger: false });

  await app.register(requestContextPlugin);
  await app.register(authorizationPlugin);
  await app.register(errorHandlerPlugin);

  await app.register(devAuthenticationPlugin, {
    audience,
    defaultRoleKey: audience === 'internal' ? 'bb_admin' : 'hospital_requester',
    resolveUser: (roleKey: string, wanted: UserAudience) => {
      const user = devUsers.get(roleKey);
      return Promise.resolve(user !== undefined && user.audience === wanted ? user : null);
    },
    nodeEnv: 'test',
  });

  // Echoes the context the stub produced.
  app.get(
    '/whoami',
    {
      config: { permission: 'facility:read' },
      preHandler: [app.authenticate, app.authorize('facility:read')],
    },
    (request) => ({
      userId: request.ctx?.userId,
      displayName: request.ctx?.displayName,
      audience: request.ctx?.audience,
      facilityId: request.ctx?.facilityId,
      hospitalId: request.ctx?.hospitalId,
      roleKeys: request.ctx?.roleKeys,
      permissionCount: request.ctx?.permissions.size,
      canRelease: request.ctx?.permissions.has('unit:release') ?? false,
    }),
  );

  // Guarded by the narrowest permission in the system.
  app.post(
    '/release-probe',
    {
      config: { permission: 'unit:release' },
      preHandler: [app.authenticate, app.authorize('unit:release')],
    },
    () => ({ released: true }),
  );

  await app.ready();
  return app;
}

describe('the stub seeds a usable set of development users', () => {
  it('creates one per role', () => {
    expect(devUsers.size).toBeGreaterThanOrEqual(10);
  });

  it('gives every development user a DISTINCT id', () => {
    const ids = [...devUsers.values()].map((u) => u.id);
    // Distinct ids are what keep separation of duties enforceable.
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every development account a password hash that is not an Argon2 hash', async () => {
    const result = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users
        WHERE email LIKE 'dev.%@haemos.invalid'
          AND password_hash LIKE '$argon2%'`,
    );
    expect(result.rows[0]?.n).toBe(0);
  });

  it('proves Argon2 cannot verify that sentinel, so the accounts cannot log in', async () => {
    // The strong form of the assertion: not "the hash looks wrong" but
    // "the real credential check rejects it". If a future change made the
    // sentinel a real hash, this fails.
    const argon2 = await import('@node-rs/argon2');

    const row = await db.query<{ password_hash: string }>(
      `SELECT password_hash FROM users
        WHERE email = 'dev.bb_admin@haemos.invalid' LIMIT 1`,
    );
    const hash = row.rows[0]?.password_hash;
    expect(hash).toBeDefined();
    expect(hash).not.toMatch(/^\$argon2/);

    for (const candidate of ['', 'password', 'dev', hash ?? '']) {
      let verified: boolean;
      try {
        verified = await argon2.verify(hash ?? '', candidate);
      } catch {
        // A malformed hash makes verify throw, which is also a refusal.
        verified = false;
      }
      expect(verified, `"${candidate}" must not authenticate`).toBe(false);
    }
  });

  it('uses the reserved .invalid domain so no notification can escape', async () => {
    const result = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users
        WHERE display_name LIKE 'DEV %' AND email NOT LIKE '%@haemos.invalid'`,
    );
    expect(result.rows[0]?.n).toBe(0);
  });

  it('scopes facility-bound roles to a facility and leaves global roles unscoped', () => {
    expect(devUsers.get('bb_admin')?.facilityId).not.toBeNull();
    // system_admin is a global role; the enforce_role_scope trigger requires
    // facility_id to be NULL for it.
    expect(devUsers.get('system_admin')?.facilityId).toBeNull();
  });
});

describe('requests succeed with no credentials', () => {
  it('serves an authenticated route with no Authorization header', async () => {
    const app = await buildStubServer('internal');

    const response = await app.inject({ method: 'GET', url: '/whoami' });

    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    expect(body['displayName']).toBe('DEV Blood bank administrator');
    expect(body['audience']).toBe('internal');

    await app.close();
  });

  it('builds a full RequestContext — a real user id and facility, not nulls', async () => {
    const app = await buildStubServer('internal');
    const body = (await app.inject({ method: 'GET', url: '/whoami' })).json<
      Record<string, unknown>
    >();

    // This is the whole point of a stub rather than a bypass: row-level
    // security, audit and separation of duties all need these populated.
    expect(body['userId']).toMatch(/^[0-9a-f-]{36}$/);
    expect(body['facilityId']).toMatch(/^[0-9a-f-]{36}$/);
    expect(body['roleKeys']).toEqual(['bb_admin']);
    expect(body['permissionCount']).toBeGreaterThan(50);

    await app.close();
  });

  it('advertises the stub with an X-Dev-Auth response header', async () => {
    const app = await buildStubServer('internal');
    const response = await app.inject({ method: 'GET', url: '/whoami' });
    expect(response.headers['x-dev-auth']).toBe('active');
    await app.close();
  });
});

describe('authorisation still enforces under the stub', () => {
  it('permits unit:release for a role that holds it', async () => {
    const app = await buildStubServer('internal');
    const response = await app.inject({
      method: 'POST',
      url: '/release-probe',
      headers: { 'x-dev-role': 'bb_admin' },
    });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('REFUSES unit:release for a role that does not hold it', async () => {
    const app = await buildStubServer('internal');

    for (const roleKey of ['lab_scientist', 'bb_officer', 'issuing_officer', 'inventory_officer']) {
      const response = await app.inject({
        method: 'POST',
        url: '/release-probe',
        headers: { 'x-dev-role': roleKey },
      });

      // A 403 in development is a real 403. If the stub granted everything,
      // module work would proceed on a false assumption.
      expect(response.statusCode, `${roleKey} must not be able to release`).toBe(403);
      const body = response.json<{ error: { code: string; details?: unknown } }>();
      expect(body.error.code).toBe('PERMISSION_DENIED');
      expect(JSON.stringify(body.error.details)).toContain('unit:release');
    }

    await app.close();
  });

  it('switches role per request via X-Dev-Role', async () => {
    const app = await buildStubServer('internal');

    const asScientist = (
      await app.inject({
        method: 'GET',
        url: '/whoami',
        headers: { 'x-dev-role': 'lab_scientist' },
      })
    ).json<Record<string, unknown>>();
    const asAdmin = (
      await app.inject({ method: 'GET', url: '/whoami', headers: { 'x-dev-role': 'bb_admin' } })
    ).json<Record<string, unknown>>();

    expect(asScientist['canRelease']).toBe(false);
    expect(asAdmin['canRelease']).toBe(true);
    // Different users, so a result recorded as one can be verified as the other.
    expect(asScientist['userId']).not.toBe(asAdmin['userId']);

    await app.close();
  });

  it('rejects an unknown role rather than falling back to something permissive', async () => {
    const app = await buildStubServer('internal');
    const response = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { 'x-dev-role': 'god_mode' },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });
});

describe('audience separation still holds', () => {
  it('rejects a hospital role on an internal route', async () => {
    const app = await buildStubServer('internal');
    const response = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { 'x-dev-role': 'hospital_requester' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('TOKEN_AUDIENCE_MISMATCH');
    await app.close();
  });

  it('rejects an internal role on a portal route', async () => {
    const app = await buildStubServer('hospital');
    const response = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { 'x-dev-role': 'bb_admin' },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('gives a hospital development user a hospital, not a facility scope', () => {
    const hospitalUser = devUsers.get('hospital_requester');
    expect(hospitalUser?.hospitalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(hospitalUser?.audience).toBe('hospital');
  });
});

describe('the stub fabricates no clinical records', () => {
  it('leaves every clinical table empty after seeding development users', async () => {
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
      const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(result.rows[0]?.n, `${table} must be empty`).toBe(0);
    }
  });
});
