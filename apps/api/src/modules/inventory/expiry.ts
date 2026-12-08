/**
 * The expiry sweep (FR-INV-05).
 *
 * Every gate already refuses an expired unit at the instant it is checked —
 * the release gate, the issue gate, the transition trigger all compare
 * expires_at with server time. The sweep is not what makes an expired unit
 * unusable. It is what makes the RECORD say so: an expired bag still marked
 * `available` sits in the stock count, in the portal's availability, and on
 * the screen of someone picking a unit. So the sweep moves it to `expired`.
 *
 * It acts as the platform, not as a person. The ledger and the audit log
 * permit an actorless row only for a transition that can make a unit LESS
 * available, and this is the only such transition the system makes alone.
 */

import { ulid } from 'ulid';
import { writeSystemAudit } from '../../db/audit.js';
import { withSystemTransaction } from '../../db/client.js';
import type { Database } from '../../db/database.js';
import { recordSystemMovement } from '../../db/ledger.js';

export interface SweepOutcome {
  readonly expired: number;
  readonly correlationId: string;
  readonly completedAt: string;
}

/** Statuses from which the state machine permits `expire`. */
type SweptStatus = 'available' | 'reserved' | 'quarantined';

/** One batch. A backlog larger than this is drained over successive ticks. */
const BATCH = 500;

export async function runExpirySweep(db: Database, now: Date = new Date()): Promise<SweepOutcome> {
  const correlationId = `sweep-${ulid()}`;

  const expired = await withSystemTransaction(db, async (tx) => {
    // SKIP LOCKED: a unit being released or moved right now is left for the
    // next tick rather than waited on, so the sweep never stalls the bench.
    const due = await tx.query<{
      id: string;
      facility_id: string;
      unit_number: string;
      status: SweptStatus;
      location_id: string | null;
      expires_at: string;
    }>(
      `SELECT id, facility_id, unit_number, status::text AS status, location_id, expires_at
         FROM blood_units
        WHERE status IN ('available', 'reserved', 'quarantined') AND expires_at <= $1
        ORDER BY expires_at
        LIMIT ${String(BATCH)}
        FOR UPDATE SKIP LOCKED`,
      [now.toISOString()],
    );

    for (const unit of due.rows) {
      await tx.query(`UPDATE blood_units SET status = 'expired' WHERE id = $1`, [unit.id]);
      await recordSystemMovement(tx, correlationId, {
        unitId: unit.id,
        facilityId: unit.facility_id,
        kind: 'expire',
        statusBefore: unit.status,
        statusAfter: 'expired',
        locationBefore: unit.location_id,
        locationAfter: unit.location_id,
        reasonDetail: `Reached expiry at ${unit.expires_at}`,
      });
      await writeSystemAudit(tx, unit.facility_id, correlationId, {
        action: 'state_change',
        actionName: 'unit.expire',
        entityType: 'blood_unit',
        entityId: unit.id,
        entityLabel: unit.unit_number,
        stateBefore: unit.status,
        stateAfter: 'expired',
        changes: { expiresAt: unit.expires_at },
      });
    }

    return due.rows.length;
  });

  return { expired, correlationId, completedAt: new Date().toISOString() };
}
