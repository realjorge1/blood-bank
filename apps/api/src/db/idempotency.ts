/**
 * Idempotency keys (API conventions §7, NFR-04).
 *
 * A staff member whose connection drops while registering a donor presses the
 * button again. Without this, the retry registers a second donor. With it,
 * the retry gets the first response.
 *
 * Three steps, and where each happens is the design:
 *
 *  1. PEEK, before the handler runs (route helper). A completed key replays
 *     its stored response at once — before any duplicate check, any number
 *     allocation, anything that would treat the retry as a new request.
 *
 *  2. CLAIM, inside the request's write transaction (withTransaction). The
 *     claim commits or rolls back WITH the change, so there is never a change
 *     without its key. Two concurrent requests with one key: the second's
 *     insert waits on the first's row and then finds it — and refuses rather
 *     than writing twice.
 *
 *  3. COMPLETE, after the handler returns (route helper): the final response
 *     is stored against the key. If the process dies between 2 and 3 the key
 *     stays "in progress" over a change that DID commit, and a retry is told
 *     to check rather than allowed to repeat it. That is the safe failure.
 */

import { createHash } from 'node:crypto';
import { ConflictError } from '../core/errors.js';
import type { Queryable } from './database.js';

export interface IdempotencyClaim {
  readonly key: string;
  /** Method and route pattern, e.g. `POST /api/v1/donations`. */
  readonly route: string;
  /** SHA-256 of the canonical request (params and body). */
  readonly requestHash: Buffer;
  /** The status the route returns on success, stored for the replay. */
  readonly successStatus: number;
}

/** Thrown by a claim that finds the request already completed: replay it. */
export class IdempotentReplay extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super('idempotent replay');
    this.name = 'IdempotentReplay';
  }
}

/** Deterministic JSON: object keys sorted at every depth. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function hashRequest(parts: unknown): Buffer {
  return createHash('sha256').update(canonicalJson(parts), 'utf8').digest();
}

interface KeyRow {
  route: string;
  request_hash: Buffer;
  state: string;
  response_status: number | null;
  response_body: unknown;
}

async function readKey(tx: Queryable, userId: string, key: string): Promise<KeyRow | undefined> {
  const result = await tx.query<KeyRow>(
    `SELECT route, request_hash, state, response_status, response_body
       FROM idempotency_keys
      WHERE key = $1 AND user_id = $2 AND expires_at > now()`,
    [key, userId],
  );
  return result.rows[0];
}

function assertSameRequest(row: KeyRow, claim: IdempotencyClaim): void {
  // The same key with a different request is a client bug. Serving the first
  // response would tell the operator their second, different action happened.
  if (row.route !== claim.route || !row.request_hash.equals(claim.requestHash)) {
    throw new ConflictError(
      'IDEMPOTENCY_KEY_REUSED',
      'This request reused the key of a different, earlier request.',
      {
        details: {
          requiredAction:
            'Reload the form and submit again; the screen will issue a fresh request key.',
        },
      },
    );
  }
}

function inProgress(): ConflictError {
  return new ConflictError(
    'IDEMPOTENT_REQUEST_IN_PROGRESS',
    'An identical request is still being processed, or was interrupted after it was recorded.',
    { details: { requiredAction: 'Refresh to see whether it completed before trying again.' } },
  );
}

/** Step 1. Throws IdempotentReplay for a completed key; returns for a new one. */
export async function peekIdempotencyKey(
  tx: Queryable,
  userId: string,
  claim: IdempotencyClaim,
): Promise<void> {
  const row = await readKey(tx, userId, claim.key);
  if (row === undefined) return;
  assertSameRequest(row, claim);
  if (row.state === 'completed') {
    throw new IdempotentReplay(row.response_status ?? claim.successStatus, row.response_body);
  }
  throw inProgress();
}

/** Step 2. Inside the write transaction. */
export async function claimIdempotencyKey(
  tx: Queryable,
  userId: string,
  claim: IdempotencyClaim,
): Promise<void> {
  // A key older than 24 hours is treated as new (§7).
  await tx.query(
    `DELETE FROM idempotency_keys WHERE key = $1 AND user_id = $2 AND expires_at <= now()`,
    [claim.key, userId],
  );

  const inserted = await tx.query(
    `INSERT INTO idempotency_keys (key, user_id, route, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (key, user_id) DO NOTHING
     RETURNING key`,
    [claim.key, userId, claim.route, claim.requestHash],
  );
  if (inserted.rows.length === 1) return;

  const row = await readKey(tx, userId, claim.key);
  if (row === undefined) throw inProgress();
  assertSameRequest(row, claim);
  if (row.state === 'completed') {
    throw new IdempotentReplay(row.response_status ?? claim.successStatus, row.response_body);
  }
  throw inProgress();
}

/** Step 3. Store the response the caller actually received. */
export async function completeIdempotencyKey(
  tx: Queryable,
  userId: string,
  claim: IdempotencyClaim,
  body: unknown,
): Promise<void> {
  await tx.query(
    `UPDATE idempotency_keys
        SET state = 'completed', response_status = $3, response_body = $4::jsonb,
            completed_at = now()
      WHERE key = $1 AND user_id = $2`,
    [claim.key, userId, claim.successStatus, JSON.stringify(body ?? null)],
  );
}
