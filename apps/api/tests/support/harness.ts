/**
 * An end-to-end harness: the real server, on real PostgreSQL (PGlite), with
 * every migration, the reference data, one development user per role and the
 * development storage locations.
 *
 * Requests go through Fastify's inject, so authentication (the development
 * identity stub), authorisation, validation, the transaction helper, row-level
 * security as haemos_app, the triggers and the error mapper all run exactly
 * as they do for a browser. Tests act as a ROLE — `as('lab_scientist')` — and
 * each role is a distinct person, which is what makes separation of duties
 * testable rather than bypassed.
 *
 * Nothing persists: the database lives in memory for one test file.
 */

import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '../../src/config/env.js';
import { createPhiCrypto, type PhiCrypto } from '../../src/core/phi-crypto.js';
import { AuthenticationError } from '../../src/core/errors.js';
import { withSystemTransaction } from '../../src/db/client.js';
import {
  createPgliteDatabase,
  pgliteOwner,
  PGLITE_PARSERS,
  type Database,
} from '../../src/db/database.js';
import { loadMigrations } from '../../src/db/migration-loader.js';
import { seedWith } from '../../src/db/seed/index.js';
import { createDevUserResolver } from '../../src/dev/dev-authentication.js';
import { seedDevFacilitySetup } from '../../src/dev/dev-fixtures.js';
import { buildServer, type HaemosServer } from '../../src/server.js';

export type Role =
  | 'bb_admin'
  | 'quality_officer'
  | 'lab_scientist'
  | 'bb_officer'
  | 'inventory_officer'
  | 'issuing_officer'
  | 'auditor';

export interface ApiResponse<T = Record<string, unknown>> {
  readonly status: number;
  readonly body: T;
}

export interface Caller {
  get<T = Record<string, unknown>>(url: string): Promise<ApiResponse<T>>;
  post<T = Record<string, unknown>>(
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<ApiResponse<T>>;
  readonly userId: string;
}

export interface Harness {
  readonly app: HaemosServer;
  readonly db: Database;
  readonly pglite: PGlite;
  readonly crypto: PhiCrypto;
  readonly facilityId: string;
  /** Storage location ids by code: QFRIDGE, FRIDGE1, AGITATOR1 ... */
  readonly locations: ReadonlyMap<string, string>;
  as(role: Role): Caller;
  /** Owner-level SQL for assertions the API does not expose. Never for setup that skips a rule. */
  sql<T extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

function secret(bytes: number): string {
  return randomBytes(bytes).toString('base64');
}

export async function createHarness(): Promise<Harness> {
  const pglite = await PGlite.create({ parsers: PGLITE_PARSERS });
  for (const migration of await loadMigrations()) {
    await pglite.exec(migration.sql);
  }

  const owner = pgliteOwner(pglite);
  await seedWith(owner, {
    withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
    withDevUsers: true,
    log: () => undefined,
  });

  const facility = await owner.query<{ id: string }>(
    `SELECT id FROM facilities WHERE code = 'KBB01'`,
  );
  const facilityId = facility.rows[0]?.id;
  if (facilityId === undefined) throw new Error('harness: facility not seeded');
  const { byCode } = await seedDevFacilitySetup(owner, facilityId);

  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_DRIVER: 'pglite',
    JWT_PRIVATE_KEY_B64: secret(48),
    JWT_PUBLIC_KEY_B64: secret(48),
    PHI_ENCRYPTION_KEY_B64: secret(32),
    PHI_BLIND_INDEX_KEY_B64: secret(32),
    DEV_AUTH_STUB: 'true',
    LOG_LEVEL: process.env['HAEMOS_TEST_LOG'] ?? 'fatal',
    RATE_LIMIT_PER_MINUTE: '100000',
  });

  const db = createPgliteDatabase(pglite, { role: 'haemos_app' });
  const crypto = createPhiCrypto({
    encryptionKeys: new Map([[1, randomBytes(32)]]),
    activeKeyId: 1,
    blindIndexKey: randomBytes(32),
  });

  const resolver = createDevUserResolver({
    query: <T extends Record<string, unknown>>(text: string, params?: unknown[]) =>
      withSystemTransaction(db, (tx) => tx.query<T>(text, params)),
  });

  const app = await buildServer({
    config,
    auth: {
      verifyAccessToken: () => {
        throw new AuthenticationError('TOKEN_INVALID', 'not used under the stub');
      },
      loadSession: () => Promise.resolve(null),
    },
    devAuth: { resolveUser: resolver.resolveUser },
    health: { pingDatabase: () => db.ping(), version: 'test', startedAt: new Date() },
    modules: { db, crypto },
  });

  const users = await owner.query<{ key: string; id: string }>(
    `SELECT r.key, u.id FROM users u
       JOIN user_role_assignments ura ON ura.user_id = u.id
       JOIN roles r ON r.id = ura.role_id
      WHERE u.email LIKE 'dev.%@haemos.invalid'`,
  );
  const userIds = new Map(users.rows.map((r) => [r.key, r.id]));

  function as(role: Role): Caller {
    const userId = userIds.get(role);
    if (userId === undefined) throw new Error(`harness: no development user for ${role}`);

    const send = async <T>(
      method: 'GET' | 'POST',
      url: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ): Promise<ApiResponse<T>> => {
      const response = await app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { 'x-dev-role': role, ...headers },
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      });
      return { status: response.statusCode, body: response.json<T>() };
    };

    return {
      userId,
      get: (url) => send('GET', url),
      post: (url, body, headers) => send('POST', url, body ?? {}, headers),
    };
  }

  return {
    app,
    db,
    pglite,
    crypto,
    facilityId,
    locations: byCode,
    as,
    sql: async <T extends Record<string, unknown>>(text: string, params?: unknown[]) =>
      (await owner.query<T>(text, params)).rows,
    close: async () => {
      await app.close();
      await pglite.close();
    },
  };
}

/** The X-Reason header a reason-requiring permission needs (≥ 10 characters). */
export function reason(text: string): Record<string, string> {
  return { 'x-reason': text };
}
