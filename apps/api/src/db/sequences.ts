/**
 * Human-readable identifier allocation: donor numbers, DINs, excursion and
 * quality-review references.
 *
 * Allocation runs in its OWN short transaction, committed before the business
 * transaction that uses the number. That is deliberate and it is the opposite
 * of what is usually wanted. If the donation that receives DIN 000123 then
 * fails and rolls back, 000123 stays used and the next donation gets 000124: a
 * gap, never a reissue (FR-DNR-01, FR-DON-01). A number is printed on a label
 * and stuck to a bag within seconds of being shown on a screen; a number that
 * could be handed out twice is a number that could end up on two bags.
 */

import type { RequestContext } from '../core/request-context.js';
import { withTransaction, type Database } from './client.js';

export type SequenceKind =
  'donor' | 'donation' | 'unit' | 'count' | 'deviation' | 'excursion' | 'quality_review';

/** Allocate the next serial for (facility, kind, period). Committed on return. */
export async function allocateSerial(
  db: Database,
  ctx: RequestContext,
  facilityId: string,
  kind: SequenceKind,
  period: string,
): Promise<number> {
  // Never under the request's idempotency key: that belongs to the business
  // transaction, and claiming it here would mark the request complete before
  // anything happened.
  const { idempotency: _notHere, ...plain } = ctx;

  return withTransaction(db, plain, async (tx) => {
    const result = await tx.query<{ allocated: number }>(
      `INSERT INTO identifier_sequences (facility_id, kind, period, next_value)
       VALUES ($1, $2, $3, 2)
       ON CONFLICT (facility_id, kind, period)
         DO UPDATE SET next_value = identifier_sequences.next_value + 1, updated_at = now()
       RETURNING (next_value - 1)::int AS allocated`,
      [facilityId, kind, period],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error(`identifier allocation for ${kind} returned no row`);
    return row.allocated;
  });
}

/** `EXC-2026-000042`, `QR-2026-000007`. */
export function formatReference(prefix: string, year: number, serial: number): string {
  return `${prefix}-${String(year)}-${String(serial).padStart(6, '0')}`;
}
