/**
 * The transaction helper.
 *
 * Every read and write in the application goes through `withTransaction`,
 * which is what makes "the API is the only writer" (architecture §1.1) a
 * property of the code rather than a statement of intent. Three things happen
 * at the start of every transaction, before the caller's first statement:
 *
 * 1. The row-level-security session variables are set from the request
 *    context, with `set_config(..., true)` so they are transaction-local. On a
 *    pooled connection that is the difference between facility isolation
 *    working and one request inheriting another's scope.
 *
 * 2. If the request carried an Idempotency-Key, it is claimed in the same
 *    transaction as the change (see idempotency.ts), so the key and the change
 *    commit together and a concurrent duplicate cannot write twice.
 *
 * 3. Retry on serialisation failure is built in. Concurrency here is real (two
 *    scientists reserving the same unit), and a retryable conflict should be
 *    retried rather than surfaced to a person who can only press the button
 *    again themselves.
 */

import type { AppConfig } from '../config/env.js';
import { translateDatabaseError } from '../core/errors.js';
import { sessionSettings, type RequestContext } from '../core/request-context.js';
import {
  createPgDatabase,
  createPgPool,
  type Database,
  type IsolationLevel,
  type Queryable,
} from './database.js';
import { claimIdempotencyKey, IdempotentReplay } from './idempotency.js';

export type { Database, IsolationLevel, Queryable } from './database.js';

export function createPgDatabaseFromConfig(config: AppConfig): Database {
  if (config.DATABASE_URL === undefined) {
    throw new Error('DATABASE_URL is required for the pg driver');
  }
  return createPgDatabase(
    createPgPool({
      connectionString: config.DATABASE_URL,
      max: config.DATABASE_POOL_MAX,
      statementTimeoutMs: config.DATABASE_STATEMENT_TIMEOUT_MS,
      ssl: config.DATABASE_SSL,
    }),
  );
}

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
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && RETRYABLE_CODES.has(code);
}

async function applySettings(tx: Queryable, settings: ReadonlyArray<[string, string]>) {
  // One round trip for all of them.
  const calls = settings.map(
    (_, i) => `set_config($${String(i * 2 + 1)}, $${String(i * 2 + 2)}, true)`,
  );
  await tx.query(
    `SELECT ${calls.join(', ')}`,
    settings.flatMap(([key, value]) => [key, value]),
  );
}

async function runWithRetries<T>(
  attemptOnce: () => Promise<T>,
  isolation: IsolationLevel,
  maxRetries?: number,
): Promise<T> {
  const attempts = maxRetries ?? (isolation === 'serializable' ? 3 : 1);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await attemptOnce();
    } catch (error) {
      // A replay is an answer, not a fault: hand it to the route untouched.
      if (error instanceof IdempotentReplay) throw error;
      lastError = error;
      if (isRetryable(error) && attempt < attempts) {
        // Brief jittered backoff. Retrying instantly usually just loses the
        // same race again.
        await new Promise((resolve) => setTimeout(resolve, 10 * attempt + Math.random() * 20));
        continue;
      }
      throw translateDatabaseError(error);
    }
  }

  throw translateDatabaseError(lastError);
}

/**
 * Run `fn` inside one transaction, scoped to the caller's facility.
 */
export async function withTransaction<T>(
  db: Database,
  ctx: RequestContext,
  fn: (tx: Queryable) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const isolation = options.isolation ?? 'read committed';
  const readOnly = options.readOnly ?? false;
  const claim = readOnly ? undefined : ctx.idempotency;

  return runWithRetries(
    () =>
      db.begin(
        async (tx) => {
          await applySettings(tx, sessionSettings(ctx));

          if (claim !== undefined) {
            // Throws IdempotentReplay if an identical request already
            // completed; the route helper serves the stored response.
            await claimIdempotencyKey(tx, ctx.userId, claim);
          }

          return fn(tx);
        },
        { isolation, readOnly },
      ),
    isolation,
    options.maxRetries,
  );
}

/**
 * A read-only transaction. Used for every query path, so that a handler which
 * is supposed to read cannot accidentally write — the database refuses.
 */
export async function withReadOnlyTransaction<T>(
  db: Database,
  ctx: RequestContext,
  fn: (tx: Queryable) => Promise<T>,
): Promise<T> {
  return withTransaction(db, ctx, fn, { readOnly: true });
}

/**
 * A transaction for a scheduled job acting as the platform rather than a
 * person: the expiry sweep. `system` bypasses facility scoping because the
 * job runs across every facility; it is never available to a request.
 *
 * Deliberately narrow in what it may do: a system transition is recorded with
 * no actor, so the only acts permitted under it are the ones that can only
 * make a unit LESS available (inventory_movements.is_system_generated).
 */
export async function withSystemTransaction<T>(
  db: Database,
  fn: (tx: Queryable) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const isolation = options.isolation ?? 'read committed';
  return runWithRetries(
    () =>
      db.begin(
        async (tx) => {
          await applySettings(tx, [
            ['app.current_user_id', ''],
            ['app.current_audience', 'system'],
            ['app.current_facility_id', ''],
            ['app.current_hospital_id', ''],
            ['app.cross_facility', 'off'],
          ]);
          return fn(tx);
        },
        { isolation, readOnly: options.readOnly ?? false },
      ),
    isolation,
    options.maxRetries,
  );
}
