/**
 * The blood_units table's one owner.
 *
 * Components (M3), inventory (M4), cold chain and receipt all act on units.
 * They do it through these functions rather than with their own SQL against
 * blood_units, so there is one place that reads a unit under lock, one place
 * that checks a transition against the state machine, and one place that
 * explains the release gate.
 *
 * The state machine is read from `unit_status_transitions` — the same table
 * the database trigger enforces — rather than from a copy in TypeScript. The
 * application's check exists to produce a clear message; the trigger is the
 * guarantee; and because both read one table, they cannot disagree.
 */

import { AuthorizationError, InvariantViolationError, NotFoundError } from '../../core/errors.js';
import type { RequestContext } from '../../core/request-context.js';
import type { Queryable } from '../../db/database.js';
import { isUuid, type Finding } from '../shared.js';
import {
  describeReleaseBlocker,
  UNIT_STATUS_LABELS,
  type ComponentClass,
  type GateDetail,
  type UnitStatus,
} from './domain.js';

export interface UnitRecord {
  readonly id: string;
  readonly facilityId: string;
  readonly unitNumber: string;
  readonly din: string;
  /** Branch on this. Never on whether donationId is null (CLAUDE.md rule 11). */
  readonly origin: 'in_house' | 'external';
  readonly donationId: string | null;
  readonly unitReceiptId: string | null;
  readonly supplierProductCode: string | null;
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly componentClass: ComponentClass;
  readonly productMinC: string;
  readonly productMaxC: string;
  readonly status: UnitStatus;
  readonly aboGroup: 'A' | 'B' | 'AB' | 'O' | null;
  readonly rhFactor: 'positive' | 'negative' | null;
  readonly volumeMl: number | null;
  readonly collectedAt: string;
  readonly preparedAt: string | null;
  readonly expiresAt: string;
  readonly locationId: string | null;
  readonly releasedAt: string | null;
  readonly releasedBy: string | null;
  readonly labelPrintedAt: string | null;
  readonly labelVerifiedAt: string | null;
  readonly isIrradiated: boolean;
  readonly isLeucodepleted: boolean;
  readonly isWashed: boolean;
  readonly quarantinedAt: string | null;
  readonly quarantineReason: string | null;
  readonly recalledAt: string | null;
  readonly recallReason: string | null;
  readonly discardedAt: string | null;
  readonly createdAt: string;
}

interface UnitRow {
  id: string;
  facility_id: string;
  unit_number: string;
  din: string;
  origin: 'in_house' | 'external';
  donation_id: string | null;
  unit_receipt_id: string | null;
  supplier_product_code: string | null;
  blood_product_id: string;
  product_code: string;
  product_name: string;
  component: ComponentClass;
  product_min_c: string;
  product_max_c: string;
  status: UnitStatus;
  abo_group: 'A' | 'B' | 'AB' | 'O' | null;
  rh_factor: 'positive' | 'negative' | null;
  volume_ml: number | null;
  collected_at: string;
  prepared_at: string | null;
  expires_at: string;
  location_id: string | null;
  released_at: string | null;
  released_by: string | null;
  label_printed_at: string | null;
  label_verified_at: string | null;
  is_irradiated: boolean;
  is_leucodepleted: boolean;
  is_washed: boolean;
  quarantined_at: string | null;
  quarantine_reason: string | null;
  recalled_at: string | null;
  recall_reason: string | null;
  discarded_at: string | null;
  created_at: string;
}

export const UNIT_COLUMNS = `
  bu.id, bu.facility_id, bu.unit_number, bu.din, bu.origin::text AS origin, bu.donation_id,
  bu.unit_receipt_id, bu.supplier_product_code, bu.blood_product_id,
  bp.code AS product_code, bp.name AS product_name, bp.component::text AS component,
  bp.storage_temp_min_c::text AS product_min_c, bp.storage_temp_max_c::text AS product_max_c,
  bu.status::text AS status, bu.abo_group::text AS abo_group, bu.rh_factor::text AS rh_factor,
  bu.volume_ml, bu.collected_at, bu.prepared_at, bu.expires_at, bu.location_id,
  bu.released_at, bu.released_by, bu.label_printed_at, bu.label_verified_at,
  bu.is_irradiated, bu.is_leucodepleted, bu.is_washed, bu.quarantined_at, bu.quarantine_reason,
  bu.recalled_at, bu.recall_reason, bu.discarded_at, bu.created_at`;

export function mapUnit(row: UnitRow): UnitRecord {
  return {
    id: row.id,
    facilityId: row.facility_id,
    unitNumber: row.unit_number,
    din: row.din,
    origin: row.origin,
    donationId: row.donation_id,
    unitReceiptId: row.unit_receipt_id,
    supplierProductCode: row.supplier_product_code,
    productId: row.blood_product_id,
    productCode: row.product_code,
    productName: row.product_name,
    componentClass: row.component,
    productMinC: row.product_min_c,
    productMaxC: row.product_max_c,
    status: row.status,
    aboGroup: row.abo_group,
    rhFactor: row.rh_factor,
    volumeMl: row.volume_ml,
    collectedAt: row.collected_at,
    preparedAt: row.prepared_at,
    expiresAt: row.expires_at,
    locationId: row.location_id,
    releasedAt: row.released_at,
    releasedBy: row.released_by,
    labelPrintedAt: row.label_printed_at,
    labelVerifiedAt: row.label_verified_at,
    isIrradiated: row.is_irradiated,
    isLeucodepleted: row.is_leucodepleted,
    isWashed: row.is_washed,
    quarantinedAt: row.quarantined_at,
    quarantineReason: row.quarantine_reason,
    recalledAt: row.recalled_at,
    recallReason: row.recall_reason,
    discardedAt: row.discarded_at,
    createdAt: row.created_at,
  };
}

export type { UnitRow };

/**
 * A unit by id or by the number on its label. `lock` takes the row lock that
 * every state change must hold: the checks that follow must see the unit as
 * it is at the moment of the write, not as it was a moment ago.
 */
export async function findUnit(
  tx: Queryable,
  facilityId: string,
  ref: string,
  options: { readonly lock: boolean },
): Promise<UnitRecord> {
  const byId = isUuid(ref);
  const result = await tx.query<UnitRow>(
    `SELECT ${UNIT_COLUMNS}
       FROM blood_units bu
       JOIN blood_products bp ON bp.id = bu.blood_product_id
      WHERE bu.facility_id = $1 AND ${byId ? 'bu.id = $2' : 'bu.unit_number = $2'}
      ${options.lock ? 'FOR UPDATE OF bu' : ''}`,
    [facilityId, byId ? ref : ref.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('UNIT_NOT_FOUND', `No unit ${ref} at this facility.`, {
      details: { requiredAction: 'Scan the label again, or search inventory for the unit.' },
    });
  }
  return mapUnit(row);
}

/**
 * Is this transition in the state machine, and may this person make it?
 * Refuses with the reason in words. The trigger checks the first half again.
 */
export async function assertTransition(
  tx: Queryable,
  ctx: RequestContext,
  unit: UnitRecord,
  to: UnitStatus,
  movement: string,
  act: string,
): Promise<void> {
  const result = await tx.query<{ required_permission: string }>(
    `SELECT required_permission FROM unit_status_transitions
      WHERE status_from = $1::unit_status AND status_to = $2::unit_status
        AND movement = $3::movement_kind`,
    [unit.status, to, movement],
  );
  const row = result.rows[0];

  if (row === undefined) {
    throw new InvariantViolationError(
      'ILLEGAL_STATE_TRANSITION',
      `Unit ${unit.unitNumber} is ${UNIT_STATUS_LABELS[unit.status]} and cannot be ${act}.`,
      {
        blockingReasons: [`NO_TRANSITION:${unit.status}->${to}:${movement}`],
        requiredAction: `Check the unit's status. A ${UNIT_STATUS_LABELS[unit.status]} unit cannot be ${act}.`,
        entity: { type: 'blood_unit', id: unit.id, label: unit.unitNumber },
      },
    );
  }

  if (!ctx.permissions.has(row.required_permission)) {
    throw new AuthorizationError(
      'PERMISSION_DENIED',
      `You do not have permission to ${act.replace(/ed$/, '')} this unit.`,
      {
        details: { requiredPermissions: [row.required_permission], yourRoles: [...ctx.roleKeys] },
      },
    );
  }
}

// ---------------------------------------------------------------------------
// The release gate, for the person looking at it
// ---------------------------------------------------------------------------

/** The gate's own answer: `app.unit_release_blockers`, the function the trigger runs. */
export async function releaseBlockerCodes(tx: Queryable, unitId: string): Promise<string[]> {
  const result = await tx.query<{ blockers: string[] | null }>(
    'SELECT app.unit_release_blockers($1) AS blockers',
    [unitId],
  );
  return result.rows[0]?.blockers ?? ['UNIT_NOT_FOUND'];
}

/**
 * Names behind the gate's counts. The database reports "2 mandatory tests
 * missing"; the person at the bench needs to know WHICH two (roadmap M3:
 * the response names which test is missing). In-house only: a received
 * unit's gate has no donation panel to name.
 */
async function gateDetail(tx: Queryable, unit: UnitRecord): Promise<GateDetail> {
  switch (unit.origin) {
    case 'external':
      return { missingTests: [], blockingResults: [], unverifiedTests: [] };
    case 'in_house': {
      const panel = await tx.query<{ name: string; kind: string }>(
        `SELECT td.name, 'missing' AS kind
           FROM donations d
           JOIN test_panel_members pm ON pm.facility_id = d.facility_id AND pm.donation_kind = d.kind
           JOIN test_definitions td ON td.id = pm.test_definition_id
          WHERE d.id = $1 AND pm.is_required AND td.is_mandatory_for_release AND td.is_active
            AND pm.effective_from <= d.collection_started_at::date
            AND (pm.effective_to IS NULL OR pm.effective_to > d.collection_started_at::date)
            AND NOT EXISTS (
              SELECT 1 FROM test_results tr
               WHERE tr.donation_id = d.id AND tr.test_definition_id = td.id
                 AND tr.verification <> 'amended')
         UNION ALL
         SELECT td.name || ' (' || replace(tr.outcome::text, '_', ' ') || ')', 'blocking'
           FROM test_results tr
           JOIN test_definitions td ON td.id = tr.test_definition_id
          WHERE tr.donation_id = $1 AND tr.verification <> 'amended'
            AND td.is_mandatory_for_release AND tr.outcome = ANY (td.blocking_outcomes)
         UNION ALL
         SELECT td.name || CASE WHEN tr.verification = 'rejected' THEN ' (rejected)' ELSE '' END,
                'unverified'
           FROM test_results tr
           JOIN test_definitions td ON td.id = tr.test_definition_id
          WHERE tr.donation_id = $1 AND tr.verification <> 'amended'
            AND td.is_mandatory_for_release AND td.requires_verification
            AND tr.verification <> 'verified'
          ORDER BY 1`,
        [unit.donationId],
      );
      const of = (kind: string) => panel.rows.filter((r) => r.kind === kind).map((r) => r.name);
      return {
        missingTests: of('missing'),
        blockingResults: of('blocking'),
        unverifiedTests: of('unverified'),
      };
    }
  }
}

/**
 * Checks that depend on WHO is releasing (SOD-3), so the screen can say
 * "not you" before the person presses the button. The trigger on
 * unit_releases enforces the same rules regardless.
 */
export async function releaseActBlockers(
  tx: Queryable,
  ctx: RequestContext,
  unit: UnitRecord,
): Promise<Finding[]> {
  const findings: Finding[] = [];

  if (!ctx.permissions.has('unit:release')) {
    findings.push({
      code: 'PERMISSION_REQUIRED',
      reason: 'Releasing a unit into stock needs unit:release, which your role does not hold.',
      requiredAction: 'Refer the release to the quality officer or the blood bank administrator.',
    });
  }

  const result = await tx.query<{
    recorded_gating: boolean;
    recorded_confirm: boolean;
    received: boolean;
  }>(
    `SELECT
       EXISTS (
         SELECT 1 FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
          WHERE tr.donation_id = $2 AND td.is_mandatory_for_release
            AND tr.verification <> 'amended' AND tr.recorded_by = $3
       ) AS recorded_gating,
       EXISTS (
         SELECT 1 FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
          WHERE tr.blood_unit_id = $1 AND tr.subject_kind = 'unit'
            AND td.category = 'abo_rh_grouping' AND tr.verification <> 'amended'
            AND tr.recorded_by = $3
       ) AS recorded_confirm,
       EXISTS (
         SELECT 1 FROM unit_receipts ur WHERE ur.id = $4 AND ur.received_by = $3
       ) AS received`,
    [unit.id, unit.donationId, ctx.userId, unit.unitReceiptId],
  );
  const sod = result.rows[0];

  if (sod?.recorded_gating === true) {
    findings.push({
      code: 'SOD_3_RECORDED_GATING_RESULT',
      reason: 'You recorded a test result that gates this release, so you cannot also release it.',
      requiredAction: 'Refer the release to another holder of unit:release.',
    });
  }
  if (sod?.recorded_confirm === true) {
    findings.push({
      code: 'SOD_3_RECORDED_CONFIRMATORY_GROUP',
      reason: 'You determined the confirmatory group for this unit, so you cannot also release it.',
      requiredAction: 'Refer the release to another holder of unit:release.',
    });
  }
  if (sod?.received === true) {
    findings.push({
      code: 'SOD_3_RECEIVED_CONSIGNMENT',
      reason: 'You booked in the consignment this unit arrived on, so you cannot also release it.',
      requiredAction: 'Refer the release to another holder of unit:release.',
    });
  }

  return findings;
}

export interface ReleaseStatus {
  /** What stands between the record and stock: the database gate, in words. */
  readonly blockers: Finding[];
  /** What stands between THIS person and pressing release. */
  readonly actBlockers: Finding[];
  readonly releasable: boolean;
}

export async function releaseStatus(
  tx: Queryable,
  ctx: RequestContext,
  unit: UnitRecord,
): Promise<ReleaseStatus> {
  if (unit.status !== 'quarantined') {
    return {
      blockers:
        unit.status === 'available' || unit.status === 'reserved'
          ? []
          : [
              {
                code: 'NOT_IN_QUARANTINE',
                reason: `The unit is ${UNIT_STATUS_LABELS[unit.status]}; only a quarantined unit is released.`,
                requiredAction: 'Nothing to release.',
              },
            ],
      actBlockers: [],
      releasable: false,
    };
  }

  const codes = await releaseBlockerCodes(tx, unit.id);
  const detail = codes.length > 0 ? await gateDetail(tx, unit) : undefined;
  const blockers = codes.map((code) => describeReleaseBlocker(code, detail));
  const actBlockers = await releaseActBlockers(tx, ctx, unit);
  return { blockers, actBlockers, releasable: blockers.length === 0 && actBlockers.length === 0 };
}

export interface UnitSummary {
  readonly id: string;
  readonly unitNumber: string;
  readonly productCode: string;
  readonly productName: string;
  readonly componentClass: ComponentClass;
  readonly status: UnitStatus;
  readonly aboGroup: string | null;
  readonly rhFactor: string | null;
  readonly expiresAt: string;
  readonly releasedAt: string | null;
  /** Where the record says the bag is now. Null once it has left custody, or was not found. */
  readonly location: { readonly code: string; readonly name: string } | null;
  /** Processing the bag has had: irradiated, leucodepleted, washed. */
  readonly attributes: readonly string[];
}

/** The units prepared from a donation, for the donation's own views and its forward trace. */
export async function unitsForDonation(tx: Queryable, donationId: string): Promise<UnitSummary[]> {
  const result = await tx.query<{
    id: string;
    unit_number: string;
    product_code: string;
    product_name: string;
    component: ComponentClass;
    status: UnitStatus;
    abo_group: string | null;
    rh_factor: string | null;
    expires_at: string;
    released_at: string | null;
    location_code: string | null;
    location_name: string | null;
    is_irradiated: boolean;
    is_leucodepleted: boolean;
    is_washed: boolean;
  }>(
    `SELECT bu.id, bu.unit_number, bp.code AS product_code, bp.name AS product_name,
            bp.component::text AS component, bu.status::text AS status,
            bu.abo_group::text AS abo_group, bu.rh_factor::text AS rh_factor,
            bu.expires_at, bu.released_at,
            sl.code AS location_code, sl.name AS location_name,
            bu.is_irradiated, bu.is_leucodepleted, bu.is_washed
       FROM blood_units bu
       JOIN blood_products bp ON bp.id = bu.blood_product_id
       LEFT JOIN storage_locations sl ON sl.id = bu.location_id
      WHERE bu.donation_id = $1
      ORDER BY bu.unit_number`,
    [donationId],
  );
  return result.rows.map((r) => ({
    id: r.id,
    unitNumber: r.unit_number,
    productCode: r.product_code,
    productName: r.product_name,
    componentClass: r.component,
    status: r.status,
    aboGroup: r.abo_group,
    rhFactor: r.rh_factor,
    expiresAt: r.expires_at,
    releasedAt: r.released_at,
    location:
      r.location_code === null || r.location_name === null
        ? null
        : { code: r.location_code, name: r.location_name },
    attributes: [
      ...(r.is_irradiated ? ['Irradiated'] : []),
      ...(r.is_leucodepleted ? ['Leucodepleted'] : []),
      ...(r.is_washed ? ['Washed'] : []),
    ],
  }));
}

/**
 * Give a donation's unreleased, ungrouped units the group its verified result
 * determined. A unit that already carries a group is left alone: if it
 * disagrees, the gate says so (UNIT_GROUP_DIFFERS_FROM_DONATION) — the
 * software never relabels a bag to make two records agree.
 */
export async function applyGroupToDonationUnits(
  tx: Queryable,
  donationId: string,
  group: { readonly abo: string; readonly rh: string },
): Promise<number> {
  const result = await tx.query(
    `UPDATE blood_units SET abo_group = $2::abo_group, rh_factor = $3::rh_factor
      WHERE donation_id = $1 AND abo_group IS NULL AND released_at IS NULL`,
    [donationId, group.abo, group.rh],
  );
  return result.rowCount;
}

/** A grouping result was amended: the units go back to "group not set". */
export async function clearGroupOnDonationUnits(tx: Queryable, donationId: string): Promise<void> {
  await tx.query(
    `UPDATE blood_units SET abo_group = NULL, rh_factor = NULL
      WHERE donation_id = $1 AND released_at IS NULL`,
    [donationId],
  );
}

/** Has any unit from this donation (or this unit itself) been released? */
export async function releasedUnitsOf(
  tx: Queryable,
  subject: { readonly donationId: string } | { readonly unitId: string },
): Promise<string[]> {
  const byDonation = 'donationId' in subject;
  const result = await tx.query<{ unit_number: string }>(
    `SELECT unit_number FROM blood_units
      WHERE ${byDonation ? 'donation_id' : 'id'} = $1 AND released_at IS NOT NULL`,
    [byDonation ? subject.donationId : subject.unitId],
  );
  return result.rows.map((r) => r.unit_number);
}

/**
 * Is this transition in the state machine at all — regardless of who asks?
 * For REQUESTING an act someone else performs: a discard request is valid if
 * a discard could follow, though the requester may not approve it.
 */
export async function transitionExists(
  tx: Queryable,
  from: UnitStatus,
  to: UnitStatus,
  movement: string,
): Promise<boolean> {
  const result = await tx.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM unit_status_transitions
        WHERE status_from = $1::unit_status AND status_to = $2::unit_status
          AND movement = $3::movement_kind
     ) AS found`,
    [from, to, movement],
  );
  return result.rows[0]?.found === true;
}
