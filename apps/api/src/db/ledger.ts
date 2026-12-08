/**
 * The custody ledger writer (SI-10).
 *
 * Every change of a unit's status — and every relocation, label and
 * modification — writes one append-only row to `inventory_movements`, in the
 * same transaction as the change. `blood_units.status` is the current state
 * as a convenience; this is how it got there, and the ledger wins any
 * disagreement.
 */

import type { MOVEMENT_KINDS, UnitStatus } from '@haemos/contracts';
import type { RequestContext } from '../core/request-context.js';
import type { Queryable } from './database.js';

export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export interface MovementEntry {
  readonly unitId: string;
  readonly facilityId: string;
  readonly kind: MovementKind;
  readonly statusBefore: UnitStatus | null;
  readonly statusAfter: UnitStatus;
  readonly locationBefore?: string | null;
  readonly locationAfter?: string | null;
  readonly reasonCodeId?: string | null;
  readonly reasonDetail?: string | null;
  readonly excursionId?: string | null;
  readonly stockCountId?: string | null;
}

async function insertMovement(
  tx: Queryable,
  entry: MovementEntry,
  performedBy: string | null,
  correlationId: string,
): Promise<string> {
  const result = await tx.query<{ id: string }>(
    `INSERT INTO inventory_movements
       (facility_id, blood_unit_id, kind, status_before, status_after,
        location_before_id, location_after_id, performed_by, is_system_generated,
        reason_code_id, reason_detail, excursion_id, stock_count_id, correlation_id)
     VALUES ($1, $2, $3::movement_kind, $4::unit_status, $5::unit_status, $6, $7, $8, $9,
             $10, $11, $12, $13, $14)
     RETURNING id::text AS id`,
    [
      entry.facilityId,
      entry.unitId,
      entry.kind,
      entry.statusBefore,
      entry.statusAfter,
      entry.locationBefore ?? null,
      entry.locationAfter ?? null,
      performedBy,
      performedBy === null,
      entry.reasonCodeId ?? null,
      entry.reasonDetail ?? null,
      entry.excursionId ?? null,
      entry.stockCountId ?? null,
      correlationId,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('ledger insert returned no row');
  return row.id;
}

/** A movement made by the person in `ctx`. */
export async function recordMovement(
  tx: Queryable,
  ctx: RequestContext,
  entry: MovementEntry,
): Promise<string> {
  return insertMovement(tx, entry, ctx.userId, ctx.correlationId);
}

/**
 * A mechanical movement with no actor. Only the expiry sweep writes these, and
 * the ledger's own constraint permits an actorless row only because such a
 * transition can only ever make a unit less available.
 */
export async function recordSystemMovement(
  tx: Queryable,
  correlationId: string,
  entry: MovementEntry,
): Promise<string> {
  return insertMovement(tx, entry, null, correlationId);
}
