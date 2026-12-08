/**
 * One database interface over two drivers.
 *
 * Production runs on PostgreSQL through `pg`. Development and the test suite
 * run on PGlite — the same PostgreSQL source compiled to WebAssembly, embedded
 * in the process — so `npm run dev` needs no database server and the tests
 * exercise the real triggers, constraints and row-level security rather than a
 * mock of them.
 *
 * Two things here are not plumbing.
 *
 * 1. **Row values are normalised so both drivers return the same shapes.**
 *    Timestamps become ISO-8601 strings, calendar dates stay `YYYY-MM-DD`
 *    strings, numerics and 64-bit integers stay strings, binary becomes a
 *    Buffer. A DATE parsed into a JavaScript Date is midnight in the server's
 *    zone, which `toISOString()` then shifts to the previous day east of UTC —
 *    a donor's date of birth, or a deferral's end date, one day wrong. So
 *    dates are never parsed at all.
 *
 * 2. **PGlite runs as the application role.** PGlite connects as a superuser,
 *    and a superuser bypasses row-level security entirely, FORCE or not. Every
 *    PGlite transaction therefore begins with `SET LOCAL ROLE haemos_app`, so
 *    development and tests are held to the same facility isolation and the
 *    same revoked privileges (no UPDATE on the audit log, no DELETE of a
 *    donor) as production. Without it, a missing facility predicate would work
 *    in every test and fail only in production.
 */

import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export type Row = Record<string, unknown>;

export interface QueryResult<T = Row> {
  readonly rows: T[];
  readonly rowCount: number;
}

/** Anything that can run one SQL statement with positional parameters. */
export interface Queryable {
  query<T = Row>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>>;
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface BeginOptions {
  readonly isolation: IsolationLevel;
  readonly readOnly: boolean;
}

export interface Database {
  readonly driver: 'pg' | 'pglite';
  /**
   * Run `fn` inside one transaction. Low level: callers use `withTransaction`
   * in client.ts, which also applies the request's row-level-security scope.
   */
  begin<T>(fn: (tx: Queryable) => Promise<T>, options: BeginOptions): Promise<T>;
  /** Resolves when the database answers. For readiness checks only. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Value normalisation
// ---------------------------------------------------------------------------

function normaliseValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(normaliseValue);
  return value;
}

function normaliseRows<T>(rows: readonly Row[]): T[] {
  return rows.map((row) => {
    const out: Row = {};
    for (const [key, value] of Object.entries(row)) out[key] = normaliseValue(value);
    return out as unknown as T;
  });
}

function normaliseParams(params: readonly unknown[] | undefined): unknown[] {
  if (params === undefined) return [];
  // Dates go over the wire as ISO strings so neither driver applies its own
  // timezone conversion to them.
  return params.map((param) => (param instanceof Date ? param.toISOString() : param));
}

const ISOLATION_SQL: Readonly<Record<IsolationLevel, string>> = {
  'read committed': 'READ COMMITTED',
  'repeatable read': 'REPEATABLE READ',
  serializable: 'SERIALIZABLE',
};

// ---------------------------------------------------------------------------
// pg
// ---------------------------------------------------------------------------

const PG_DATE_OID = 1082;

/** Leave DATE as the string PostgreSQL sent; parse everything else as usual. */
function getTypeParser(oid: number, format?: 'text' | 'binary'): (value: string) => unknown {
  if (oid === PG_DATE_OID) return (value: string) => value;
  return pg.types.getTypeParser(oid, format ?? 'text') as (value: string) => unknown;
}

const pgTypes = { getTypeParser };

export interface PgPoolOptions {
  readonly connectionString: string;
  readonly max: number;
  readonly statementTimeoutMs: number;
  readonly ssl: boolean;
}

export function createPgPool(options: PgPoolOptions): pg.Pool {
  return new pg.Pool({
    connectionString: options.connectionString,
    max: options.max,
    // A statement that runs longer than this is either a missing index or a
    // runaway query; either way it should not hold a connection indefinitely.
    statement_timeout: options.statementTimeoutMs,
    idle_in_transaction_session_timeout: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: options.ssl ? { rejectUnauthorized: true } : false,
    application_name: 'haemos-api',
    types: pgTypes,
  });
}

function wrapPgClient(client: pg.PoolClient): Queryable {
  return {
    async query<T = Row>(sql: string, params?: readonly unknown[]) {
      const result = await client.query(sql, normaliseParams(params));
      return { rows: normaliseRows<T>(result.rows as Row[]), rowCount: result.rowCount ?? 0 };
    },
  };
}

/** Production: one pooled connection per transaction, as the haemos_app login. */
export function createPgDatabase(pool: pg.Pool): Database {
  return {
    driver: 'pg',
    async begin(fn, options) {
      const client = await pool.connect();
      try {
        await client.query(
          `BEGIN ISOLATION LEVEL ${ISOLATION_SQL[options.isolation]}${options.readOnly ? ' READ ONLY' : ''}`,
        );
        const result = await fn(wrapPgClient(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async ping() {
      await pool.query('SELECT 1');
    },
    async close() {
      await pool.end();
    },
  };
}

// ---------------------------------------------------------------------------
// PGlite
// ---------------------------------------------------------------------------

/** Parsers for `new PGlite({ parsers })`, matching the pg shapes above. */
export const PGLITE_PARSERS = {
  // DATE: keep the calendar date as written.
  1082: (value: string) => value,
  // NUMERIC and INT8: strings, as pg returns them, so a temperature or a
  // haemoglobin value is never silently rounded through a float.
  1700: (value: string) => value,
  20: (value: string) => value,
} as const;

const ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export interface PgliteDatabaseOptions {
  /**
   * The role each transaction assumes. `haemos_app` everywhere except the
   * migration runner and the seeder, which act as the schema owner.
   */
  readonly role: string | null;
  /** Close the PGlite instance when the Database is closed. */
  readonly ownsInstance?: boolean;
}

interface PgliteQueryTarget {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
}

function wrapPglite(target: PgliteQueryTarget): Queryable {
  return {
    async query<T = Row>(sql: string, params?: readonly unknown[]) {
      const result = await target.query<Row>(sql, normaliseParams(params));
      return {
        rows: normaliseRows<T>(result.rows),
        rowCount: result.affectedRows ?? result.rows.length,
      };
    },
  };
}

/**
 * Development and tests. PGlite serialises every query and transaction through
 * one exclusive lock, so concurrent requests queue rather than interleave —
 * correct, if slower than a pool.
 */
export function createPgliteDatabase(instance: PGlite, options: PgliteDatabaseOptions): Database {
  const role = options.role;
  if (role !== null && !ROLE_PATTERN.test(role)) {
    throw new Error(`invalid role name "${role}"`);
  }

  return {
    driver: 'pglite',
    async begin(fn, beginOptions) {
      return instance.transaction(async (tx) => {
        await tx.query(
          `SET TRANSACTION ISOLATION LEVEL ${ISOLATION_SQL[beginOptions.isolation]}${
            beginOptions.readOnly ? ' READ ONLY' : ''
          }`,
        );
        if (role !== null) await tx.query(`SET LOCAL ROLE ${role}`);
        return fn(wrapPglite(tx));
      });
    },
    async ping() {
      await instance.query('SELECT 1');
    },
    async close() {
      if (options.ownsInstance === true) await instance.close();
    },
  };
}

/** Run statements outside any role switch, as the PGlite owner. Setup only. */
export function pgliteOwner(instance: PGlite): Queryable {
  return wrapPglite(instance);
}
