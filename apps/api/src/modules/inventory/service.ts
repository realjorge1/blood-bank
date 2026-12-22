/**
 * Inventory (M4): where every unit is, what state it is in, and every act
 * that changes either.
 *
 * Every state change here goes through `assertTransition` — the same
 * `unit_status_transitions` table the database trigger enforces — writes a
 * ledger row and an audit entry in its transaction, and puts the unit
 * somewhere it may physically be: a quarantined unit in a quarantine store,
 * issuable stock outside one, every bag in a device whose temperature suits
 * its product.
 */

import { InvariantViolationError, NotFoundError, ValidationError } from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { assertDiscardApproverDistinct } from '../../core/separation-of-duties.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { recordMovement } from '../../db/ledger.js';
import * as donations from '../donations/service.js';
import * as receipt from '../receipt/service.js';
import {
  assertStorageSuits,
  decodeCursor,
  findLocation,
  findReasonCode,
  nameOf,
  staffNames,
  toPage,
  type Finding,
  type ModuleDeps,
  type Page,
} from '../shared.js';
import * as testing from '../testing/service.js';
import { UNIT_STATUS_LABELS, type UnitStatus } from '../units/domain.js';
import {
  assertTransition,
  findUnit,
  mapUnit,
  releaseStatus,
  transitionExists,
  UNIT_COLUMNS,
  type ReleaseStatus,
  type UnitRecord,
  type UnitRow,
} from '../units/lifecycle.js';
import { BLOOD_GROUPS, groupLabel, minimumHoldings, type BloodGroup } from './domain.js';

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface LocationRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly path: string;
}

export interface UnitListItem {
  readonly id: string;
  readonly unitNumber: string;
  readonly din: string;
  readonly origin: 'in_house' | 'external';
  readonly status: UnitStatus;
  readonly productCode: string;
  readonly productName: string;
  readonly componentClass: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly volumeMl: number | null;
  readonly collectedAt: string;
  readonly expiresAt: string;
  readonly releasedAt: string | null;
  readonly attributes: readonly string[];
  readonly location: LocationRef | null;
  /** For a unit in quarantine: how many reasons the gate gives. */
  readonly releaseBlockerCount: number | null;
  /** Exposed to a temperature excursion nobody has yet reviewed. */
  readonly heldByExcursion: boolean;
}

interface ListRow extends UnitRow {
  location_code: string | null;
  location_name: string | null;
  location_path: string | null;
  blocker_count: number | null;
  held: boolean;
}

const LIST_COLUMNS = `${UNIT_COLUMNS},
  sl.code AS location_code, sl.name AS location_name, sl.path AS location_path,
  CASE WHEN bu.status = 'quarantined'
       THEN coalesce(array_length(app.unit_release_blockers(bu.id), 1), 0) END AS blocker_count,
  app.unit_has_unresolved_excursion(bu.id) AS held`;

function attributesOf(unit: UnitRecord): string[] {
  return [
    ...(unit.isIrradiated ? ['Irradiated'] : []),
    ...(unit.isLeucodepleted ? ['Leucodepleted'] : []),
    ...(unit.isWashed ? ['Washed'] : []),
  ];
}

function toListItem(row: ListRow): UnitListItem {
  const unit = mapUnit(row);
  return {
    id: unit.id,
    unitNumber: unit.unitNumber,
    din: unit.din,
    origin: unit.origin,
    status: unit.status,
    productCode: unit.productCode,
    productName: unit.productName,
    componentClass: unit.componentClass,
    group:
      unit.aboGroup === null || unit.rhFactor === null
        ? null
        : { abo: unit.aboGroup, rh: unit.rhFactor },
    volumeMl: unit.volumeMl,
    collectedAt: unit.collectedAt,
    expiresAt: unit.expiresAt,
    releasedAt: unit.releasedAt,
    attributes: attributesOf(unit),
    location:
      unit.locationId === null || row.location_code === null
        ? null
        : {
            id: unit.locationId,
            code: row.location_code,
            name: row.location_name ?? '',
            path: row.location_path ?? '',
          },
    releaseBlockerCount: row.blocker_count,
    heldByExcursion: row.held,
  };
}

// ---------------------------------------------------------------------------
// Listing (FEFO)
// ---------------------------------------------------------------------------

export interface UnitQuery {
  readonly status?: UnitStatus | undefined;
  readonly component?: string | undefined;
  readonly abo?: string | undefined;
  readonly rh?: string | undefined;
  readonly origin?: 'in_house' | 'external' | undefined;
  readonly locationId?: string | undefined;
  readonly search?: string | undefined;
  readonly expiringWithinHours?: number | undefined;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

/** Soonest expiry first: the order units should leave the shelf. */
export async function listUnits(
  deps: ModuleDeps,
  ctx: RequestContext,
  query: UnitQuery,
): Promise<Page<UnitListItem>> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const params: unknown[] = [facilityId];
    const where = ['bu.facility_id = $1'];
    const add = (sql: (n: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${String(params.length)}`));
    };

    if (query.status !== undefined) add((n) => `bu.status = ${n}::unit_status`, query.status);
    if (query.status === 'available')
      where.push('bu.expires_at > now() AND NOT app.unit_has_unresolved_excursion(bu.id)');
    if (query.component !== undefined)
      add((n) => `bp.component = ${n}::component_class`, query.component);
    if (query.abo !== undefined) add((n) => `bu.abo_group = ${n}::abo_group`, query.abo);
    if (query.rh !== undefined) add((n) => `bu.rh_factor = ${n}::rh_factor`, query.rh);
    if (query.origin !== undefined) add((n) => `bu.origin = ${n}::unit_origin`, query.origin);
    if (query.locationId !== undefined) add((n) => `bu.location_id = ${n}`, query.locationId);
    if (query.search !== undefined && query.search.trim() !== '') {
      add(
        (n) => `(bu.unit_number LIKE ${n} OR bu.din LIKE ${n})`,
        `%${query.search.trim().toUpperCase()}%`,
      );
    }
    if (query.expiringWithinHours !== undefined) {
      add(
        (n) => `bu.expires_at <= now() + (${n}::int * interval '1 hour')`,
        query.expiringWithinHours,
      );
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor !== null) {
      params.push(cursor.at, cursor.id);
      where.push(
        `(bu.expires_at, bu.id) > ($${String(params.length - 1)}::timestamptz, $${String(params.length)}::uuid)`,
      );
    }
    params.push(query.limit + 1);

    const rows = await tx.query<ListRow>(
      `SELECT ${LIST_COLUMNS}
         FROM blood_units bu
         JOIN blood_products bp ON bp.id = bu.blood_product_id
         LEFT JOIN storage_locations sl ON sl.id = bu.location_id
        WHERE ${where.join(' AND ')}
        ORDER BY bu.expires_at, bu.id
        LIMIT $${String(params.length)}`,
      params,
    );

    return toPage(rows.rows, query.limit, (r) => ({ at: r.expires_at, id: r.id }), toListItem);
  });
}

// ---------------------------------------------------------------------------
// One unit, everything about it
// ---------------------------------------------------------------------------

export interface MovementView {
  readonly id: string;
  readonly kind: string;
  readonly statusBefore: string | null;
  readonly statusAfter: string;
  readonly locationBefore: string | null;
  readonly locationAfter: string | null;
  readonly at: string;
  readonly by: string | null;
  readonly system: boolean;
  readonly reason: string | null;
}

export interface UnitDetail {
  readonly unit: UnitListItem & {
    readonly labelPrintedAt: string | null;
    readonly labelVerifiedAt: string | null;
    readonly releasedBy: string | null;
    readonly quarantineReason: string | null;
    readonly recallReason: string | null;
    readonly supplierProductCode: string | null;
  };
  readonly provenance:
    | { readonly origin: 'in_house'; readonly donation: donations.DonationSummary | null }
    | { readonly origin: 'external'; readonly consignment: receipt.ConsignmentView | null };
  readonly release: ReleaseStatus;
  readonly results: testing.ResultView[];
  readonly movements: MovementView[];
  readonly openDiscard: {
    readonly id: string;
    readonly reasonCode: string;
    readonly reasonLabel: string;
    readonly detail: string | null;
    readonly requestedBy: string | null;
    readonly requestedById: string;
    readonly requestedAt: string;
  } | null;
  readonly excursionHold: {
    readonly excursionId: string;
    readonly reference: string;
    readonly startedAt: string;
    readonly maxTemperatureC: string | null;
  } | null;
}

export async function getUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const base = await findUnit(tx, facilityId, ref, { lock: false });
    const row = await tx.query<ListRow>(
      `SELECT ${LIST_COLUMNS}
         FROM blood_units bu
         JOIN blood_products bp ON bp.id = bu.blood_product_id
         LEFT JOIN storage_locations sl ON sl.id = bu.location_id
        WHERE bu.id = $1`,
      [base.id],
    );
    const listRow = row.rows[0];
    if (listRow === undefined) throw new NotFoundError('UNIT_NOT_FOUND', `No unit ${ref}.`);

    let provenance: UnitDetail['provenance'];
    switch (base.origin) {
      case 'in_house':
        provenance = {
          origin: 'in_house',
          donation:
            base.donationId === null
              ? null
              : await donations.donationSummary(tx, ctx, deps.crypto, facilityId, base.donationId),
        };
        break;
      case 'external':
        provenance = {
          origin: 'external',
          consignment:
            base.unitReceiptId === null
              ? null
              : await receipt.consignmentSummary(tx, facilityId, base.unitReceiptId),
        };
        break;
    }

    const movements = await tx.query<{
      id: string;
      kind: string;
      status_before: string | null;
      status_after: string;
      before_name: string | null;
      after_name: string | null;
      occurred_at: string;
      performed_by: string | null;
      is_system_generated: boolean;
      reason_label: string | null;
      reason_detail: string | null;
    }>(
      `SELECT im.id::text AS id, im.kind::text AS kind, im.status_before::text AS status_before,
              im.status_after::text AS status_after, lb.name AS before_name, la.name AS after_name,
              im.occurred_at, im.performed_by, im.is_system_generated, rc.label AS reason_label,
              im.reason_detail
         FROM inventory_movements im
         LEFT JOIN storage_locations lb ON lb.id = im.location_before_id
         LEFT JOIN storage_locations la ON la.id = im.location_after_id
         LEFT JOIN reason_codes rc ON rc.id = im.reason_code_id
        WHERE im.blood_unit_id = $1
        ORDER BY im.occurred_at DESC, im.id DESC`,
      [base.id],
    );

    const discard = await tx.query<{
      id: string;
      code: string;
      label: string;
      reason_detail: string | null;
      requested_by: string;
      requested_at: string;
    }>(
      `SELECT ud.id, rc.code, rc.label, ud.reason_detail, ud.requested_by, ud.requested_at
         FROM unit_discards ud JOIN reason_codes rc ON rc.id = ud.reason_code_id
        WHERE ud.blood_unit_id = $1 AND ud.approved_at IS NULL AND ud.rejected_at IS NULL`,
      [base.id],
    );

    const hold = await tx.query<{
      id: string;
      reference: string;
      started_at: string;
      max_c: string | null;
    }>(
      `SELECT te.id, te.reference, te.started_at, te.max_temperature_c::text AS max_c
         FROM excursion_affected_units eau JOIN temperature_excursions te ON te.id = eau.excursion_id
        WHERE eau.blood_unit_id = $1 AND eau.disposition = 'pending'
        ORDER BY te.started_at LIMIT 1`,
      [base.id],
    );

    const names = await staffNames(tx, [
      base.releasedBy,
      ...movements.rows.map((m) => m.performed_by),
      ...discard.rows.map((d) => d.requested_by),
    ]);
    const openDiscard = discard.rows[0];
    const excursion = hold.rows[0];

    return {
      unit: {
        ...toListItem(listRow),
        labelPrintedAt: base.labelPrintedAt,
        labelVerifiedAt: base.labelVerifiedAt,
        releasedBy: nameOf(names, base.releasedBy),
        quarantineReason: base.quarantineReason,
        recallReason: base.recallReason,
        supplierProductCode: base.supplierProductCode,
      },
      provenance,
      release: await releaseStatus(tx, ctx, base),
      results: await testing.liveResultsForUnit(tx, base),
      movements: movements.rows.map((m) => ({
        id: m.id,
        kind: m.kind,
        statusBefore: m.status_before,
        statusAfter: m.status_after,
        locationBefore: m.before_name,
        locationAfter: m.after_name,
        at: m.occurred_at,
        by: m.is_system_generated ? 'System' : nameOf(names, m.performed_by),
        system: m.is_system_generated,
        reason: [m.reason_label, m.reason_detail].filter((p) => p !== null).join(' — ') || null,
      })),
      openDiscard:
        openDiscard === undefined
          ? null
          : {
              id: openDiscard.id,
              reasonCode: openDiscard.code,
              reasonLabel: openDiscard.label,
              detail: openDiscard.reason_detail,
              requestedBy: nameOf(names, openDiscard.requested_by),
              requestedById: openDiscard.requested_by,
              requestedAt: openDiscard.requested_at,
            },
      excursionHold:
        excursion === undefined
          ? null
          : {
              excursionId: excursion.id,
              reference: excursion.reference,
              startedAt: excursion.started_at,
              maxTemperatureC: excursion.max_c,
            },
    };
  });
}

// ---------------------------------------------------------------------------
// Custody acts
// ---------------------------------------------------------------------------

/** Move a bag between storage locations, without changing its status. */
export async function relocateUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly locationId: string },
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);

  await withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    await assertTransition(tx, ctx, unit, unit.status, 'relocate', 'moved');
    if (unit.locationId === input.locationId) {
      throw new ValidationError('The unit is already there.', {
        fieldErrors: { locationId: ['choose a different location'] },
      });
    }
    const location = await findLocation(tx, facilityId, input.locationId);
    assertStorageSuits(
      location,
      { name: unit.productName, minC: unit.productMinC, maxC: unit.productMaxC },
      unit.status === 'quarantined' ? 'quarantine' : 'stock',
    );

    await tx.query(`UPDATE blood_units SET location_id = $2, updated_by = $3 WHERE id = $1`, [
      unit.id,
      location.id,
      ctx.userId,
    ]);
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'relocate',
      statusBefore: unit.status,
      statusAfter: unit.status,
      locationBefore: unit.locationId,
      locationAfter: location.id,
    });
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'unit.relocate',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      changes: { to: location.code },
    });
  });

  return getUnit(deps, ctx, ref);
}

/** Withdraw a unit from use, into the quarantine store. Reason-requiring. */
export async function quarantineUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly locationId: string },
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);
  const reason = ctx.reason ?? '';

  await withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    await assertTransition(tx, ctx, unit, 'quarantined', 'quarantine', 'quarantined');
    const location = await findLocation(tx, facilityId, input.locationId);
    assertStorageSuits(
      location,
      { name: unit.productName, minC: unit.productMinC, maxC: unit.productMaxC },
      'quarantine',
    );

    await tx.query(
      `UPDATE blood_units
          SET status = 'quarantined', quarantined_at = now(), quarantine_reason = $2,
              location_id = $3, updated_by = $4
        WHERE id = $1`,
      [unit.id, reason, location.id, ctx.userId],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'quarantine',
      statusBefore: unit.status,
      statusAfter: 'quarantined',
      locationBefore: unit.locationId,
      locationAfter: location.id,
      reasonDetail: reason,
    });
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'unit.quarantine',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      stateBefore: unit.status,
      stateAfter: 'quarantined',
      changes: { location: location.code },
    });
  });

  return getUnit(deps, ctx, ref);
}

/** A look-back or a supplier recall: the unit is blocked where it stands. */
export async function recallUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);
  const reason = ctx.reason ?? '';

  await withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    await assertTransition(tx, ctx, unit, 'recalled', 'recall', 'recalled');
    await tx.query(
      `UPDATE blood_units SET status = 'recalled', recalled_at = now(), recall_reason = $2, updated_by = $3 WHERE id = $1`,
      [unit.id, reason, ctx.userId],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'recall',
      statusBefore: unit.status,
      statusAfter: 'recalled',
      locationBefore: unit.locationId,
      locationAfter: unit.locationId,
      reasonDetail: reason,
    });
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'unit.recall',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      stateBefore: unit.status,
      stateAfter: 'recalled',
    });
  });

  return getUnit(deps, ctx, ref);
}

// ---------------------------------------------------------------------------
// Discard: request, then a second person approves (SOD-6)
// ---------------------------------------------------------------------------

export async function requestDiscard(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly reasonCode: string; readonly detail?: string | undefined },
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);

  await withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    if (!(await transitionExists(tx, unit.status, 'discarded', 'discard'))) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Unit ${unit.unitNumber} is ${UNIT_STATUS_LABELS[unit.status]} and cannot be discarded from that state.`,
        {
          blockingReasons: [`NO_DISCARD_FROM:${unit.status}`],
          requiredAction:
            unit.status === 'reserved'
              ? 'Release the reservation first.'
              : 'Check the unit’s status before discarding it.',
        },
      );
    }
    await insertDiscard(tx, ctx, facilityId, unit, input);
  });

  return getUnit(deps, ctx, ref);
}

/** Shared with the cold-chain module's "discard" disposition. */
export async function insertDiscard(
  tx: Queryable,
  ctx: RequestContext,
  facilityId: string,
  unit: UnitRecord,
  input: { readonly reasonCode: string; readonly detail?: string | undefined },
): Promise<string> {
  const reason = await findReasonCode(tx, facilityId, 'unit_discard', input.reasonCode);
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO unit_discards (facility_id, blood_unit_id, reason_code_id, reason_detail, requested_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [facilityId, unit.id, reason.id, input.detail ?? null, ctx.userId],
  );
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error('discard insert returned no row');
  await writeAudit(tx, ctx, {
    action: 'create',
    actionName: 'unit.discard.request',
    entityType: 'blood_unit',
    entityId: unit.id,
    entityLabel: unit.unitNumber,
    changes: { discardRequestId: id, reasonCode: reason.code },
    reasonCode: reason.code,
    reason: ctx.reason ?? input.detail ?? reason.label,
  });
  return id;
}

async function findOpenDiscard(tx: Queryable, facilityId: string, discardId: string) {
  const result = await tx.query<{
    id: string;
    blood_unit_id: string;
    reason_code_id: string;
    code: string;
    requested_by: string;
    approved_at: string | null;
    rejected_at: string | null;
  }>(
    `SELECT ud.id, ud.blood_unit_id, ud.reason_code_id, rc.code, ud.requested_by, ud.approved_at, ud.rejected_at
       FROM unit_discards ud JOIN reason_codes rc ON rc.id = ud.reason_code_id
      WHERE ud.id = $1 AND ud.facility_id = $2
      FOR UPDATE OF ud`,
    [discardId, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined)
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That discard request does not exist here.');
  if (row.approved_at !== null || row.rejected_at !== null) {
    throw new InvariantViolationError(
      'ILLEGAL_STATE_TRANSITION',
      'This discard request has already been decided.',
      {
        blockingReasons: ['DISCARD_ALREADY_DECIDED'],
        requiredAction: 'Nothing to do.',
      },
    );
  }
  return row;
}

export async function approveDiscard(
  deps: ModuleDeps,
  ctx: RequestContext,
  discardId: string,
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);

  const unitId = await withTransaction(deps.db, ctx, async (tx) => {
    const request = await findOpenDiscard(tx, facilityId, discardId);
    // SOD-6, with a message; unit_discards_distinct_approver is the guarantee.
    assertDiscardApproverDistinct(ctx, request.requested_by);
    const unit = await findUnit(tx, facilityId, request.blood_unit_id, { lock: true });
    await assertTransition(tx, ctx, unit, 'discarded', 'discard', 'discarded');

    await tx.query(`UPDATE unit_discards SET approved_at = now(), approved_by = $2 WHERE id = $1`, [
      request.id,
      ctx.userId,
    ]);
    await tx.query(
      `UPDATE blood_units
          SET status = 'discarded', discarded_at = now(), discarded_by = $2,
              discard_reason_code_id = $3, location_id = NULL, updated_by = $2
        WHERE id = $1`,
      [unit.id, ctx.userId, request.reason_code_id],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'discard',
      statusBefore: unit.status,
      statusAfter: 'discarded',
      locationBefore: unit.locationId,
      locationAfter: null,
      reasonCodeId: request.reason_code_id,
    });
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'unit.discard.approve',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      stateBefore: unit.status,
      stateAfter: 'discarded',
      reasonCode: request.code,
    });
    return unit.id;
  });

  return getUnit(deps, ctx, unitId);
}

export async function rejectDiscard(
  deps: ModuleDeps,
  ctx: RequestContext,
  discardId: string,
  input: { readonly reason: string },
): Promise<UnitDetail> {
  const facilityId = requireFacility(ctx);

  const unitId = await withTransaction(deps.db, ctx, async (tx) => {
    const request = await findOpenDiscard(tx, facilityId, discardId);
    assertDiscardApproverDistinct(ctx, request.requested_by);
    const unit = await findUnit(tx, facilityId, request.blood_unit_id, { lock: false });
    await tx.query(
      `UPDATE unit_discards SET rejected_at = now(), rejected_by = $2, rejection_reason = $3 WHERE id = $1`,
      [request.id, ctx.userId, input.reason],
    );
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'unit.discard.reject',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      reason: input.reason,
    });
    return unit.id;
  });

  return getUnit(deps, ctx, unitId);
}

export interface DiscardRequestView {
  readonly id: string;
  readonly unit: {
    readonly id: string;
    readonly unitNumber: string;
    readonly status: string;
    readonly productName: string;
  };
  readonly reasonCode: string;
  readonly reasonLabel: string;
  readonly detail: string | null;
  readonly requestedBy: string | null;
  readonly requestedById: string;
  readonly requestedAt: string;
  /** False when the person asking raised it: SOD-6. */
  readonly youMayDecide: boolean;
}

export async function listPendingDiscards(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<DiscardRequestView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<{
      id: string;
      unit_id: string;
      unit_number: string;
      status: string;
      product_name: string;
      code: string;
      label: string;
      reason_detail: string | null;
      requested_by: string;
      requested_at: string;
    }>(
      `SELECT ud.id, bu.id AS unit_id, bu.unit_number, bu.status::text AS status, bp.name AS product_name,
              rc.code, rc.label, ud.reason_detail, ud.requested_by, ud.requested_at
         FROM unit_discards ud
         JOIN blood_units bu ON bu.id = ud.blood_unit_id
         JOIN blood_products bp ON bp.id = bu.blood_product_id
         JOIN reason_codes rc ON rc.id = ud.reason_code_id
        WHERE ud.facility_id = $1 AND ud.approved_at IS NULL AND ud.rejected_at IS NULL
        ORDER BY ud.requested_at`,
      [facilityId],
    );
    const names = await staffNames(
      tx,
      rows.rows.map((r) => r.requested_by),
    );
    return rows.rows.map((r) => ({
      id: r.id,
      unit: {
        id: r.unit_id,
        unitNumber: r.unit_number,
        status: r.status,
        productName: r.product_name,
      },
      reasonCode: r.code,
      reasonLabel: r.label,
      detail: r.reason_detail,
      requestedBy: nameOf(names, r.requested_by),
      requestedById: r.requested_by,
      requestedAt: r.requested_at,
      youMayDecide: r.requested_by !== ctx.userId && ctx.permissions.has('unit:discard:approve'),
    }));
  });
}

// ---------------------------------------------------------------------------
// Stock position
// ---------------------------------------------------------------------------

export interface StockSummary {
  readonly asOf: string;
  readonly redCells: Array<{
    readonly group: BloodGroup;
    readonly available: number;
    readonly minimum: number;
  }>;
  readonly byComponent: Array<{
    readonly componentClass: string;
    readonly available: number;
    readonly quarantined: number;
    readonly reserved: number;
  }>;
  readonly expiringWithin48h: number;
  readonly expiredOnShelf: number;
  readonly awaitingReleaseDecision: number;
  readonly blockedInQuarantine: number;
  readonly heldByExcursion: number;
  readonly pendingDiscards: number;
  readonly openExcursions: number;
}

/** One statement keeps the ledger, shelf and cutoff on the same database snapshot. */
export async function planningSnapshot(deps: ModuleDeps, ctx: RequestContext, days: number) {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const result = await tx.query<{ settings: unknown; snapshot: Record<string, unknown> }>(
      `WITH bounds AS (
         SELECT now() AS cutoff, now() - $2::int * interval '24 hours' AS since
       ), movements AS (
         SELECT m.kind, m.occurred_at > b.since AS current_period,
                m.occurred_at > b.since - $2::int * interval '24 hours' AS recent,
                m.reason_code_id, m.blood_unit_id,
                (m.status_after = 'available')::int -
                  coalesce((m.status_before = 'available')::int,0) AS delta
         FROM inventory_movements m CROSS JOIN bounds b
         WHERE m.facility_id = $1 AND m.occurred_at <= b.cutoff
       ), shelf AS (
         SELECT bu.unit_number AS id, bp.component AS component,
                bu.abo_group::text || CASE bu.rh_factor WHEN 'positive' THEN '+' WHEN 'negative' THEN '-' END AS "group",
                bu.expires_at AS expiry, sl.code AS location,
                bu.expires_at > now() AND NOT app.unit_has_unresolved_excursion(bu.id) AS usable
         FROM blood_units bu JOIN blood_products bp ON bp.id = bu.blood_product_id
         LEFT JOIN storage_locations sl ON sl.id = bu.location_id
         WHERE bu.facility_id = $1 AND bu.status = 'available'
       ), losses AS (
         SELECT bp.component, coalesce(rc.label,'Unspecified') AS reason, count(*) AS units
         FROM movements m JOIN blood_units bu ON bu.id = m.blood_unit_id
         JOIN blood_products bp ON bp.id = bu.blood_product_id
         LEFT JOIN reason_codes rc ON rc.id = m.reason_code_id
         WHERE m.current_period AND m.kind = 'discard' GROUP BY 1,2
       )
       SELECT f.settings, jsonb_build_object(
         'cutoff', b.cutoff, 'since', b.since,
         'limits',coalesce(f.settings->'planningLimits','{}'),
         'runs',coalesce((SELECT jsonb_agg(r ORDER BY r.saved DESC) FROM
            (SELECT id, saved_at AS saved, scenario FROM planning_runs WHERE facility_id=$1 AND user_id=app.current_user_id() ORDER BY saved_at DESC LIMIT 10) r),'[]'),
         'shelf', coalesce((SELECT jsonb_agg(s ORDER BY expiry,id) FROM shelf s WHERE usable),'[]'),
         'recorded', (SELECT count(*) FROM shelf),
         'losses', coalesce((SELECT jsonb_agg(l) FROM losses l),'[]'),
         'ledger', (SELECT jsonb_build_object(
           'opening', coalesce(sum(delta) FILTER (WHERE NOT current_period),0),
           'entered', count(*) FILTER (WHERE current_period AND delta=1),
           'left', count(*) FILTER (WHERE current_period AND delta=-1),
           'received', count(*) FILTER (WHERE current_period AND kind='create'),
           'previousReceived', count(*) FILTER (WHERE recent AND NOT current_period AND kind='create'),
           'issued', count(*) FILTER (WHERE current_period AND kind='issue'),
           'previousIssued', count(*) FILTER (WHERE recent AND NOT current_period AND kind='issue'),
           'previousWaste', count(*) FILTER (WHERE recent AND NOT current_period AND kind='discard')
         ) FROM movements)
       ) AS snapshot FROM facilities f CROSS JOIN bounds b WHERE f.id=$1`,
      [facilityId, days],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Missing facility snapshot');
    return { ...row.snapshot, minimums: minimumHoldings(row.settings) };
  });
}

export async function stockSummary(deps: ModuleDeps, ctx: RequestContext): Promise<StockSummary> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const settings = await tx.query<{ settings: unknown }>(
      `SELECT settings FROM facilities WHERE id = $1`,
      [facilityId],
    );
    const minimums = minimumHoldings(settings.rows[0]?.settings ?? null);

    const groups = await tx.query<{ abo: string; rh: string; n: number }>(
      `SELECT bu.abo_group::text AS abo, bu.rh_factor::text AS rh, count(*)::int AS n
         FROM blood_units bu JOIN blood_products bp ON bp.id = bu.blood_product_id
        WHERE bu.facility_id = $1 AND bu.status = 'available' AND bp.component = 'red_cells'
          AND bu.expires_at > now() AND NOT app.unit_has_unresolved_excursion(bu.id)
        GROUP BY 1, 2`,
      [facilityId],
    );
    const counts = new Map<BloodGroup, number>();
    for (const row of groups.rows) {
      const label = groupLabel(row.abo, row.rh);
      if (label !== null) counts.set(label, row.n);
    }

    const components = await tx.query<{
      component: string;
      available: number;
      quarantined: number;
      reserved: number;
    }>(
      `SELECT bp.component::text AS component,
              count(*) FILTER (WHERE bu.status = 'available' AND bu.expires_at > now()
                AND NOT app.unit_has_unresolved_excursion(bu.id))::int AS available,
              count(*) FILTER (WHERE bu.status IN ('quarantined', 'in_preparation'))::int AS quarantined,
              count(*) FILTER (WHERE bu.status = 'reserved')::int AS reserved
         FROM blood_units bu JOIN blood_products bp ON bp.id = bu.blood_product_id
        WHERE bu.facility_id = $1
        GROUP BY 1
        HAVING count(*) FILTER (WHERE bu.status IN ('available', 'quarantined', 'in_preparation', 'reserved')) > 0
        ORDER BY 1`,
      [facilityId],
    );

    const totals = await tx.query<{
      expiring: number;
      expired: number;
      awaiting: number;
      blocked: number;
      held: number;
      discards: number;
      excursions: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM blood_units WHERE facility_id = $1 AND status IN ('available', 'reserved')
            AND expires_at > now() AND expires_at <= now() + interval '48 hours') AS expiring,
         (SELECT count(*)::int FROM blood_units WHERE facility_id = $1 AND status = 'expired') AS expired,
         (SELECT count(*)::int FROM blood_units WHERE facility_id = $1 AND status = 'quarantined'
            AND coalesce(array_length(app.unit_release_blockers(id), 1), 0) = 0) AS awaiting,
         (SELECT count(*)::int FROM blood_units WHERE facility_id = $1 AND status = 'quarantined'
            AND coalesce(array_length(app.unit_release_blockers(id), 1), 0) > 0) AS blocked,
         (SELECT count(DISTINCT eau.blood_unit_id)::int
            FROM excursion_affected_units eau JOIN temperature_excursions te ON te.id = eau.excursion_id
           WHERE te.facility_id = $1 AND eau.disposition = 'pending') AS held,
         (SELECT count(*)::int FROM unit_discards WHERE facility_id = $1
            AND approved_at IS NULL AND rejected_at IS NULL) AS discards,
         (SELECT count(*)::int FROM temperature_excursions WHERE facility_id = $1
            AND status IN ('open', 'under_review')) AS excursions`,
      [facilityId],
    );
    const t = totals.rows[0];

    return {
      asOf: new Date().toISOString(),
      redCells: BLOOD_GROUPS.map((group) => ({
        group,
        available: counts.get(group) ?? 0,
        minimum: minimums[group],
      })),
      byComponent: components.rows.map((r) => ({
        componentClass: r.component,
        available: r.available,
        quarantined: r.quarantined,
        reserved: r.reserved,
      })),
      expiringWithin48h: t?.expiring ?? 0,
      expiredOnShelf: t?.expired ?? 0,
      awaitingReleaseDecision: t?.awaiting ?? 0,
      blockedInQuarantine: t?.blocked ?? 0,
      heldByExcursion: t?.held ?? 0,
      pendingDiscards: t?.discards ?? 0,
      openExcursions: t?.excursions ?? 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Wastage (FR-RPT-04, the overview's slice of it)
// ---------------------------------------------------------------------------

export interface WastageReason {
  readonly code: string;
  readonly label: string;
  /** What was lost: a whole donation at the chair, or a prepared unit. */
  readonly subject: 'donation' | 'unit';
  readonly count: number;
}

export interface WastageCategory {
  /** `reason_codes.wastage_category`; 'uncategorised' when a reason carries none. */
  readonly category: string;
  readonly units: number;
  readonly donations: number;
  readonly reasons: readonly WastageReason[];
}

export interface Wastage {
  readonly since: string;
  readonly until: string;
  readonly days: number;
  readonly categories: readonly WastageCategory[];
  readonly unitsDiscarded: number;
  readonly donationsDiscarded: number;
  /**
   * Expired bags still on the shelf, not yet through a discard. Counted apart
   * from the categories: each becomes an `expiry` discard once approved, and
   * counting it now as well would count it twice.
   */
  readonly expiredAwaitingDiscard: number;
}

/**
 * What was thrown away in the last `days`, by cause.
 *
 * Only APPROVED unit discards count: a request is a proposal, and a rejected
 * one put the bag back. A donation discarded at the chair counts once, as a
 * donation, because no unit was ever made from it. Read-only, and counts
 * only — no unit or donor identifier leaves this function.
 */
export async function wastage(
  deps: ModuleDeps,
  ctx: RequestContext,
  days: number,
): Promise<Wastage> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const window = await tx.query<{ since: string; until: string }>(
      `SELECT now() - make_interval(days => $1) AS since, now() AS until`,
      [days],
    );
    const bounds = window.rows[0];
    if (bounds === undefined) throw new Error('wastage window returned no row');

    const rows = await tx.query<{
      subject: 'donation' | 'unit';
      category: string;
      code: string;
      label: string;
      n: number;
    }>(
      `SELECT 'unit' AS subject, coalesce(rc.wastage_category, 'uncategorised') AS category,
              rc.code, rc.label, count(*)::int AS n
         FROM unit_discards ud
         JOIN reason_codes rc ON rc.id = ud.reason_code_id
        WHERE ud.facility_id = $1 AND ud.approved_at IS NOT NULL AND ud.rejected_at IS NULL
          AND ud.approved_at > now() - make_interval(days => $2)
        GROUP BY 2, 3, 4
       UNION ALL
       SELECT 'donation' AS subject, coalesce(rc.wastage_category, 'uncategorised') AS category,
              rc.code, rc.label, count(*)::int AS n
         FROM donations d
         JOIN reason_codes rc ON rc.id = d.discard_reason_code_id
        WHERE d.facility_id = $1 AND d.status = 'discarded'
          AND d.discarded_at > now() - make_interval(days => $2)
        GROUP BY 2, 3, 4`,
      [facilityId, days],
    );

    const expired = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM blood_units WHERE facility_id = $1 AND status = 'expired'`,
      [facilityId],
    );

    const byCategory = new Map<
      string,
      { units: number; donations: number; reasons: WastageReason[] }
    >();
    for (const row of rows.rows) {
      const entry = byCategory.get(row.category) ?? { units: 0, donations: 0, reasons: [] };
      if (row.subject === 'unit') entry.units += row.n;
      else entry.donations += row.n;
      entry.reasons.push({ code: row.code, label: row.label, subject: row.subject, count: row.n });
      byCategory.set(row.category, entry);
    }

    const categories = [...byCategory.entries()]
      .map(([category, entry]) => ({
        category,
        units: entry.units,
        donations: entry.donations,
        reasons: entry.reasons.sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
      }))
      // Largest cause first; ties in a fixed order so the panel does not reshuffle.
      .sort(
        (a, b) =>
          b.units + b.donations - (a.units + a.donations) || a.category.localeCompare(b.category),
      );

    return {
      since: bounds.since,
      until: bounds.until,
      days,
      categories,
      unitsDiscarded: categories.reduce((sum, c) => sum + c.units, 0),
      donationsDiscarded: categories.reduce((sum, c) => sum + c.donations, 0),
      expiredAwaitingDiscard: expired.rows[0]?.n ?? 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Storage locations (facility configuration)
// ---------------------------------------------------------------------------

export interface LocationView extends LocationRef {
  readonly kind: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly deviceKind: string | null;
  readonly tempMinC: string | null;
  readonly tempMaxC: string | null;
  readonly monitoringIntervalMinutes: number | null;
  readonly isQuarantineStore: boolean;
  readonly isActive: boolean;
  readonly unitsHeld: number;
  readonly lastReading: {
    readonly temperatureC: string;
    readonly at: string;
    readonly outOfRange: boolean;
  } | null;
  readonly openExcursion: { readonly id: string; readonly reference: string } | null;
}

export async function listLocations(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<LocationView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<{
      id: string;
      code: string;
      name: string;
      path: string;
      kind: string;
      parent_id: string | null;
      depth: number;
      device_kind: string | null;
      temp_min_c: string | null;
      temp_max_c: string | null;
      monitoring_interval_minutes: number | null;
      is_quarantine_store: boolean;
      is_active: boolean;
      units_held: number;
      reading_c: string | null;
      reading_at: string | null;
      reading_out: boolean | null;
      excursion_id: string | null;
      excursion_reference: string | null;
    }>(
      `SELECT sl.id, sl.code, sl.name, sl.path, sl.kind::text AS kind, sl.parent_id, sl.depth,
              sl.device_kind::text AS device_kind, sl.temp_min_c::text AS temp_min_c,
              sl.temp_max_c::text AS temp_max_c, sl.monitoring_interval_minutes,
              sl.is_quarantine_store, sl.is_active,
              (SELECT count(*)::int FROM blood_units bu
                 JOIN storage_locations inner_sl ON inner_sl.id = bu.location_id
                WHERE inner_sl.facility_id = sl.facility_id
                  AND (inner_sl.path = sl.path OR inner_sl.path LIKE sl.path || '/%')
                  AND bu.status NOT IN ('discarded', 'transfused', 'issued', 'in_transit')) AS units_held,
              r.temperature_c::text AS reading_c, r.recorded_at AS reading_at, r.is_out_of_range AS reading_out,
              te.id AS excursion_id, te.reference AS excursion_reference
         FROM storage_locations sl
         LEFT JOIN LATERAL (
           SELECT temperature_c, recorded_at, is_out_of_range FROM temperature_readings
            WHERE location_id = sl.id ORDER BY recorded_at DESC LIMIT 1
         ) r ON true
         LEFT JOIN LATERAL (
           SELECT id, reference FROM temperature_excursions
            WHERE location_id = sl.id AND status IN ('open', 'under_review')
            ORDER BY started_at DESC LIMIT 1
         ) te ON true
        WHERE sl.facility_id = $1
        ORDER BY sl.path`,
      [facilityId],
    );
    return rows.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      path: r.path,
      kind: r.kind,
      parentId: r.parent_id,
      depth: r.depth,
      deviceKind: r.device_kind,
      tempMinC: r.temp_min_c,
      tempMaxC: r.temp_max_c,
      monitoringIntervalMinutes: r.monitoring_interval_minutes,
      isQuarantineStore: r.is_quarantine_store,
      isActive: r.is_active,
      unitsHeld: r.units_held,
      lastReading:
        r.reading_c === null || r.reading_at === null
          ? null
          : { temperatureC: r.reading_c, at: r.reading_at, outOfRange: r.reading_out === true },
      openExcursion:
        r.excursion_id === null
          ? null
          : { id: r.excursion_id, reference: r.excursion_reference ?? '' },
    }));
  });
}

export interface LocationInput {
  readonly parentId?: string | undefined;
  readonly kind: 'site' | 'room' | 'device' | 'shelf' | 'position';
  readonly code: string;
  readonly name: string;
  readonly deviceKind?: string | undefined;
  readonly tempMinC?: string | undefined;
  readonly tempMaxC?: string | undefined;
  readonly monitoringIntervalMinutes?: number | undefined;
  readonly isQuarantineStore?: boolean | undefined;
}

export async function createLocation(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: LocationInput,
): Promise<{ readonly id: string; readonly findings: Finding[] }> {
  const facilityId = requireFacility(ctx);
  return withTransaction(deps.db, ctx, async (tx) => {
    if (input.parentId !== undefined) await findLocation(tx, facilityId, input.parentId);
    const inserted = await tx.query<{ id: string; path: string }>(
      `INSERT INTO storage_locations
         (facility_id, parent_id, kind, code, name, device_kind, temp_min_c, temp_max_c,
          monitoring_interval_minutes, is_quarantine_store)
       VALUES ($1, $2, $3::location_kind, $4, $5, $6::device_kind, $7::numeric, $8::numeric, $9, $10)
       RETURNING id, path`,
      [
        facilityId,
        input.parentId ?? null,
        input.kind,
        input.code.trim().toUpperCase(),
        input.name.trim(),
        input.deviceKind ?? null,
        input.tempMinC ?? null,
        input.tempMaxC ?? null,
        input.monitoringIntervalMinutes ?? null,
        input.isQuarantineStore ?? false,
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) throw new Error('location insert returned no row');
    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'location.create',
      entityType: 'storage_location',
      entityId: row.id,
      entityLabel: row.path,
      changes: { kind: input.kind, quarantineStore: input.isQuarantineStore ?? false },
    });
    const findings: Finding[] =
      input.kind === 'device' && input.monitoringIntervalMinutes === undefined
        ? [
            {
              code: 'MONITORING_INTERVAL_UNSET',
              reason:
                'This device has no monitoring interval, so an overdue reading will not be flagged.',
              requiredAction: 'Set how often its temperature must be recorded.',
            },
          ]
        : [];
    return { id: row.id, findings };
  });
}
