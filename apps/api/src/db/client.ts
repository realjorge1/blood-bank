/**
 * The database client and the transaction helper.
 *
 * Two things here are not boilerplate.
 *
 * 1. `withTransaction` sets the row-level-security session variables from the
 *    request context at the START of every transaction, using
 *    `set_config(..., true)` so they are transaction-local. On a pooled
 *    connection that is the difference between facility isolation working and
 *    one request inheriting another's scope.
 *
 * 2. Retry on serialisation failure is built in. Concurrency in this system is
 *    real (two scientists reserving the same unit), and a retryable conflict
 *    should be retried once or twice rather than surfaced to a person who can
 *    only press the button again themselves.
 */

import { Pool, type PoolClient } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AppConfig } from '../config/env.js';
import { sessionSettings, type RequestContext } from '../core/request-context.js';
import { translateDatabaseError } from '../core/errors.js';

export type Database = NodePgDatabase<Record<string, never>>;

let pool: Pool | undefined;

export function createPool(config: AppConfig): Pool {
  return new Pool({
    connectionString: config.DATABASE_URL,
    max: config.DATABASE_POOL_MAX,
    // A statement that runs longer than this is either a missing index or a
    // runaway query; either way it should not hold a connection indefinitely.
    statement_timeout: config.DATABASE_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : false,
    application_name: 'haemos-api',
  });
}

export function getPool(config: AppConfig): Pool {
  pool ??= createPool(config);
  return pool;
}

export function getDb(config: AppConfig): Database {
  return drizzle(getPool(config));
}

export async function closePool(): Promise<void> {
  if (pool !== undefined) {
    await pool.end();
    pool = undefined;
  }
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface TransactionOptions {
  /**
   * Default `read committed` with explicit row locks (SELECT ... FOR UPDATE).
   * Use `serializable` for multi-row operations whose correctness depends on a
   * consistent snapshot — stock counts, multi-unit issues.
   */
  readonly isolation?: IsolationLevel;
  readonly readOnly?: boolean;
  /** Retries on serialisation failure / deadlock. */
  readonly maxRetries?: number;
}

const RETRYABLE_CODES = new Set(['40001', '40P01']);

function isRetryable(error: unknown): boolean {
  return (
    error instanceof Error &&
    typeof (error as { code?: unknown }).code === 'string' &&
    RETRYABLE_CODES.has((error as unknown as { code: string }).code)
  );
}

/**
 * Run `fn` inside one transaction, with the RLS session variables applied.
 *
 * Every write in the system goes through here. That is what makes "the API is
 * the only writer" (architecture §1.1) a property of the code rather than a
 * statement of intent.
 */
export async function withTransaction<T>(
  pgPool: Pool,
  ctx: RequestContext,
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const isolation = options.isolation ?? 'read committed';
  const maxRetries = options.maxRetries ?? (isolation === 'serializable' ? 3 : 1);

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const client = await pgPool.connect();

    try {
      await client.query(
        `BEGIN ISOLATION LEVEL ${isolation.toUpperCase()}${options.readOnly === true ? ' READ ONLY' : ''}`,
      );

      // Activate row-level security for this transaction. The `true` third
      // argument makes each setting local to the transaction, so it is
      // discarded on COMMIT or ROLLBACK and cannot leak to the next request
      // that borrows this pooled connection.
      for (const [key, value] of sessionSettings(ctx)) {
        await client.query('SELECT set_config($1, $2, true)', [key, value]);
      }

      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      lastError = error;

      if (isRetryable(error) && attempt < maxRetries) {
        // Brief jittered backoff. Retrying instantly usually just loses the
        // same race again.
        await new Promise((resolve) => setTimeout(resolve, 10 * attempt + Math.random() * 20));
        continue;
      }

      throw translateDatabaseError(error);
    } finally {
      client.release();
    }
  }

  throw translateDatabaseError(lastError);
}

/**
 * A read-only transaction. Used for every query path, so that a handler which
 * is supposed to read cannot accidentally write — the database refuses.
 */
export async function withReadOnlyTransaction<T>(
  pgPool: Pool,
  ctx: RequestContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pgPool, ctx, fn, { readOnly: true });
}
