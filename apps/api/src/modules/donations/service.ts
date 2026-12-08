/**
 * Donations: the collection event and its DIN (M2).
 *
 * A donation may be taken only from a donor with current consent, after a
 * passed screening, outside any deferral and the minimum interval. The last
 * two may be overridden by a named holder of donor:defer:override, with a
 * reason, and the override raises a quality review — the database refuses a
 * donation from a deferred donor without one (donations_enforce_deferral).
 *
 * The DIN is allocated in its own committed transaction before the donation
 * is written, so a refusal leaves a gap in the serials and a DIN is never
 * handed out twice (FR-DON-01).
 */

import { formatDin } from '@haemos/contracts';
import {
  AuthorizationError,
  InvariantViolationError,
  NotFoundError,
  ValidationError,
} from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { allocateSerial, formatReference } from '../../db/sequences.js';
import * as donors from '../donors/service.js';
import type { DonationKind } from '../donors/domain.js';
import {
  decodeCursor,
  findReasonCode,
  isUuid,
  loadFacility,
  localDate,
  nameOf,
  raiseQualityReview,
  staffNames,
  toPage,
  type Finding,
  type ModuleDeps,
  type Page,
} from '../shared.js';
import { unitsForDonation, type UnitSummary } from '../units/lifecycle.js';
import {
  collectionTimeProblem,
  completionProblem,
  eyeReadableDin,
  screeningProblem,
} from './domain.js';

// ---------------------------------------------------------------------------
// Rows and views
// ---------------------------------------------------------------------------

interface DonationRow {
  id: string;
  din: string;
  donor_id: string;
  screening_id: string | null;
  kind: DonationKind;
  status: string;
  collection_started_at: string;
  collection_ended_at: string | null;
  volume_collected_ml: number | null;
  bag_lot_number: string | null;
  bag_expiry_date: string | null;
  anticoagulant: string | null;
  collected_by: string;
  venepuncture_site: string | null;
  attempts: number;
  determined_abo: string | null;
  determined_rh: string | null;
  group_discrepancy: boolean;
  group_discrepancy_note: string | null;
  screening_complete_at: string | null;
  screening_passed: boolean | null;
  deferral_override_by: string | null;
  deferral_override_reason: string | null;
  discard_reason_code: string | null;
  discard_reason_label: string | null;
  discard_detail: string | null;
  discarded_at: string | null;
  discarded_by: string | null;
  notes: string | null;
  created_at: string;
}

const DONATION_COLUMNS = `
  d.id, d.din, d.donor_id, d.screening_id, d.kind::text AS kind, d.status::text AS status,
  d.collection_started_at, d.collection_ended_at, d.volume_collected_ml, d.bag_lot_number,
  d.bag_expiry_date, d.anticoagulant, d.collected_by, d.venepuncture_site, d.attempts,
  d.determined_abo::text AS determined_abo, d.determined_rh::text AS determined_rh,
  d.group_discrepancy, d.group_discrepancy_note, d.screening_complete_at, d.screening_passed,
  d.deferral_override_by, d.deferral_override_reason, rc.code AS discard_reason_code,
  rc.label AS discard_reason_label, d.discard_detail, d.discarded_at, d.discarded_by,
  d.notes, d.created_at`;

export interface DonationView {
  readonly id: string;
  readonly din: string;
  readonly donor: donors.DonorSummary | null;
  readonly kind: DonationKind;
  readonly status: string;
  readonly collectionStartedAt: string;
  readonly collectionEndedAt: string | null;
  readonly volumeMl: number | null;
  readonly bagLotNumber: string | null;
  readonly anticoagulant: string | null;
  readonly collectedBy: string | null;
  readonly venepunctureSite: string | null;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly groupDiscrepancy: { readonly note: string } | null;
  readonly testing: { readonly completeAt: string; readonly passed: boolean } | null;
  readonly deferralOverride: { readonly by: string | null; readonly reason: string } | null;
  readonly discard: {
    readonly reasonCode: string | null;
    readonly reasonLabel: string | null;
    readonly detail: string | null;
    readonly at: string | null;
    readonly by: string | null;
  } | null;
  readonly units: UnitSummary[];
}

export interface AdverseReactionView {
  readonly id: string;
  readonly reactionType: string;
  readonly severity: string;
  readonly onsetAt: string;
  readonly description: string;
  readonly management: string | null;
  readonly outcome: string | null;
  readonly recordedBy: string | null;
}

export interface DonationDetail extends DonationView {
  readonly adverseReactions: AdverseReactionView[];
}

async function findDonationRow(
  tx: Queryable,
  facilityId: string,
  ref: string,
  lock = false,
): Promise<DonationRow> {
  const byId = isUuid(ref);
  const result = await tx.query<DonationRow>(
    `SELECT ${DONATION_COLUMNS}
       FROM donations d
       LEFT JOIN reason_codes rc ON rc.id = d.discard_reason_code_id
      WHERE d.facility_id = $1 AND ${byId ? 'd.id = $2' : 'd.din = $2'}
      ${lock ? 'FOR UPDATE OF d' : ''}`,
    [facilityId, byId ? ref : ref.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('DONATION_NOT_FOUND', `No donation ${ref} at this facility.`, {
      details: { requiredAction: 'Scan the donation label again.' },
    });
  }
  return row;
}

function toView(
  row: DonationRow,
  donor: donors.DonorSummary | null,
  names: ReadonlyMap<string, string>,
  units: UnitSummary[],
): DonationView {
  return {
    id: row.id,
    din: row.din,
    donor,
    kind: row.kind,
    status: row.status,
    collectionStartedAt: row.collection_started_at,
    collectionEndedAt: row.collection_ended_at,
    volumeMl: row.volume_collected_ml,
    bagLotNumber: row.bag_lot_number,
    anticoagulant: row.anticoagulant,
    collectedBy: nameOf(names, row.collected_by),
    venepunctureSite: row.venepuncture_site,
    group:
      row.determined_abo === null || row.determined_rh === null
        ? null
        : { abo: row.determined_abo, rh: row.determined_rh },
    groupDiscrepancy: row.group_discrepancy ? { note: row.group_discrepancy_note ?? '' } : null,
    testing:
      row.screening_complete_at === null || row.screening_passed === null
        ? null
        : { completeAt: row.screening_complete_at, passed: row.screening_passed },
    deferralOverride:
      row.deferral_override_reason === null
        ? null
        : { by: nameOf(names, row.deferral_override_by), reason: row.deferral_override_reason },
    discard:
      row.discarded_at === null
        ? null
        : {
            reasonCode: row.discard_reason_code,
            reasonLabel: row.discard_reason_label,
            detail: row.discard_detail,
            at: row.discarded_at,
            by: nameOf(names, row.discarded_by),
          },
    units,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getDonation(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<DonationDetail> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, (tx) => loadDetail(tx, deps, ctx, facilityId, ref));
}

async function loadDetail(
  tx: Queryable,
  deps: ModuleDeps,
  ctx: RequestContext,
  facilityId: string,
  ref: string,
): Promise<DonationDetail> {
  const row = await findDonationRow(tx, facilityId, ref);
  const donorMap = await donors.donorSummaries(tx, ctx, deps.crypto, facilityId, [row.donor_id]);
  const units = await unitsForDonation(tx, row.id);
  const reactions = await tx.query<{
    id: string;
    reaction_type: string;
    severity: string;
    onset_at: string;
    description: string;
    management: string | null;
    outcome: string | null;
    recorded_by: string;
  }>(
    `SELECT id, reaction_type, severity::text AS severity, onset_at, description, management,
            outcome, recorded_by
       FROM donation_adverse_reactions WHERE donation_id = $1 ORDER BY onset_at`,
    [row.id],
  );
  const names = await staffNames(tx, [
    row.collected_by,
    row.deferral_override_by,
    row.discarded_by,
    ...reactions.rows.map((r) => r.recorded_by),
  ]);

  return {
    ...toView(row, donorMap.get(row.donor_id) ?? null, names, units),
    adverseReactions: reactions.rows.map((r) => ({
      id: r.id,
      reactionType: r.reaction_type,
      severity: r.severity,
      onsetAt: r.onset_at,
      description: r.description,
      management: r.management,
      outcome: r.outcome,
      recordedBy: nameOf(names, r.recorded_by),
    })),
  };
}

export async function listDonations(
  deps: ModuleDeps,
  ctx: RequestContext,
  query: {
    readonly status?: string | undefined;
    readonly donorId?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit: number;
  },
): Promise<Page<DonationView>> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const cursor = decodeCursor(query.cursor);
    const params: unknown[] = [facilityId];
    const where = ['d.facility_id = $1'];
    if (query.status !== undefined) {
      params.push(query.status);
      where.push(`d.status = $${String(params.length)}::donation_status`);
    }
    if (query.donorId !== undefined) {
      params.push(query.donorId);
      where.push(`d.donor_id = $${String(params.length)}`);
    }
    if (cursor !== null) {
      params.push(cursor.at, cursor.id);
      where.push(
        `(d.collection_started_at, d.id) < ($${String(params.length - 1)}::timestamptz, $${String(params.length)}::uuid)`,
      );
    }
    params.push(query.limit + 1);

    const rows = await tx.query<DonationRow>(
      `SELECT ${DONATION_COLUMNS}
         FROM donations d
         LEFT JOIN reason_codes rc ON rc.id = d.discard_reason_code_id
        WHERE ${where.join(' AND ')}
        ORDER BY d.collection_started_at DESC, d.id DESC
        LIMIT $${String(params.length)}`,
      params,
    );

    const visible = rows.rows.slice(0, query.limit);
    const donorMap = await donors.donorSummaries(
      tx,
      ctx,
      deps.crypto,
      facilityId,
      visible.map((r) => r.donor_id),
    );
    const names = await staffNames(
      tx,
      visible.flatMap((r) => [r.collected_by, r.deferral_override_by, r.discarded_by]),
    );
    const unitLists = new Map<string, UnitSummary[]>();
    for (const r of visible) unitLists.set(r.id, await unitsForDonation(tx, r.id));

    return toPage(
      rows.rows,
      query.limit,
      (r) => ({ at: r.collection_started_at, id: r.id }),
      (r) => toView(r, donorMap.get(r.donor_id) ?? null, names, unitLists.get(r.id) ?? []),
    );
  });
}

// ---------------------------------------------------------------------------
// Recording a donation (FR-DON-01, FR-DNR-07)
// ---------------------------------------------------------------------------

export interface CreateDonationInput {
  readonly donorId: string;
  readonly kind: DonationKind;
  readonly screeningId: string;
  readonly collectionStartedAt?: string | undefined;
  readonly bagLotNumber?: string | undefined;
  readonly bagExpiryDate?: string | undefined;
  readonly anticoagulant?: string | undefined;
  readonly venepunctureSite?: string | undefined;
  readonly notes?: string | undefined;
  /** Proceed despite a deferral or the interval. Needs donor:defer:override. */
  readonly override?: { readonly reason: string } | undefined;
}

interface CollectionCheck {
  readonly donorNumber: string;
  readonly overridden: Finding[];
}

/**
 * Everything that must be true before a collection is recorded, in the order
 * a person would want to hear it. Run once before the DIN is allocated (so a
 * refusal does not spend one) and again inside the write, under the donor's
 * row lock (so nothing changed in between).
 */
async function checkCollection(
  tx: Queryable,
  deps: ModuleDeps,
  ctx: RequestContext,
  facilityId: string,
  input: CreateDonationInput,
  startedAt: Date,
  lock: boolean,
): Promise<CollectionCheck> {
  const facility = await loadFacility(tx, facilityId);
  if (!facility.collectsDonations) {
    throw new InvariantViolationError(
      'FACILITY_CANNOT_COLLECT',
      'This facility is not configured to collect donations.',
      {
        blockingReasons: ['FACILITY_DOES_NOT_COLLECT'],
        requiredAction: 'A transfusion laboratory holds only units it received.',
      },
    );
  }

  const timeProblem = collectionTimeProblem(startedAt, new Date());
  if (timeProblem !== null) {
    throw new ValidationError(timeProblem.reason, {
      fieldErrors: { collectionStartedAt: [timeProblem.requiredAction] },
    });
  }

  const today = localDate(startedAt, facility.timezone);
  const donor = await donors.assessDonorForCollection(
    tx,
    ctx,
    deps.crypto,
    facilityId,
    input.donorId,
    input.kind,
    today,
    lock,
  );

  const screening = await donors.findScreeningForCollection(tx, facilityId, input.screeningId);
  const screeningFinding = screeningProblem({
    screening:
      screening === undefined
        ? null
        : {
            donorId: screening.donor_id,
            screenedAt: screening.screened_at,
            passed: screening.passed,
          },
    donorId: donor.id,
    collectionStartedAt: startedAt,
  });

  const hard = [...donor.blockers.hard, ...(screeningFinding === null ? [] : [screeningFinding])];
  if (hard.length > 0) {
    const first = hard[0];
    throw new InvariantViolationError(
      first?.code === 'DONOR_CONSENT_MISSING' ? 'DONOR_CONSENT_MISSING' : 'SCREENING_REQUIRED',
      `Donor ${donor.donorNumber} cannot give now: ${hard.map((f) => f.reason).join(' ')}`,
      {
        blockingReasons: hard.map((f) => f.code),
        requiredAction: hard.map((f) => f.requiredAction).join(' '),
        entity: { type: 'donor', id: donor.id, label: donor.donorNumber },
        extra: { findings: hard },
      },
    );
  }

  const overridable = donor.blockers.overridable;
  if (overridable.length > 0) {
    if (input.override === undefined) {
      const first = overridable[0];
      throw new InvariantViolationError(
        first?.code === 'DONATION_INTERVAL_NOT_MET'
          ? 'DONATION_INTERVAL_NOT_MET'
          : 'DONOR_DEFERRED',
        `Donor ${donor.donorNumber} cannot give now: ${overridable.map((f) => f.reason).join(' ')}`,
        {
          blockingReasons: overridable.map((f) => f.code),
          requiredAction: `${overridable.map((f) => f.requiredAction).join(' ')} Only a clinician holding donor:defer:override may proceed, with a written reason; doing so opens a quality review.`,
          entity: { type: 'donor', id: donor.id, label: donor.donorNumber },
          extra: { findings: overridable },
        },
      );
    }
    if (!ctx.permissions.has('donor:defer:override')) {
      throw new AuthorizationError(
        'PERMISSION_DENIED',
        'Proceeding despite a deferral or the donation interval needs donor:defer:override.',
        {
          details: { requiredPermissions: ['donor:defer:override'], yourRoles: [...ctx.roleKeys] },
        },
      );
    }
  }

  return { donorNumber: donor.donorNumber, overridden: overridable };
}

export async function createDonation(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: CreateDonationInput,
): Promise<DonationDetail> {
  const facilityId = requireFacility(ctx);
  const startedAt =
    input.collectionStartedAt === undefined ? new Date() : new Date(input.collectionStartedAt);

  // 1. Check, without spending a DIN.
  const precheck = await withReadOnlyTransaction(deps.db, ctx, (tx) =>
    checkCollection(tx, deps, ctx, facilityId, input, startedAt, false),
  );

  // 2. Allocate, committed on its own: a later refusal leaves a gap.
  const { year, facility } = await withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const f = await loadFacility(tx, facilityId);
    return { year: Number(localDate(startedAt, f.timezone).slice(0, 4)), facility: f };
  });
  const serial = await allocateSerial(deps.db, ctx, facilityId, 'donation', String(year));
  const din = formatDin(facility.dinPrefix, year, serial);
  const reviewReference =
    precheck.overridden.length > 0
      ? formatReference(
          'QR',
          year,
          await allocateSerial(deps.db, ctx, facilityId, 'quality_review', String(year)),
        )
      : null;

  // 3. Write, re-checking under the donor's lock.
  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const check = await checkCollection(tx, deps, ctx, facilityId, input, startedAt, true);
    const overriding = check.overridden.length > 0 && input.override !== undefined;

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO donations
         (facility_id, din, donor_id, screening_id, kind, status, collection_started_at,
          bag_lot_number, bag_expiry_date, anticoagulant, collected_by, venepuncture_site,
          deferral_override_by, deferral_override_reason, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5::donation_kind, 'in_progress', $6, $7, $8, $9, $10, $11,
               $12, $13, $14, $10, $10)
       RETURNING id`,
      [
        facilityId,
        din,
        input.donorId,
        input.screeningId,
        input.kind,
        startedAt.toISOString(),
        input.bagLotNumber ?? null,
        input.bagExpiryDate ?? null,
        input.anticoagulant ?? null,
        ctx.userId,
        input.venepunctureSite ?? null,
        overriding ? ctx.userId : null,
        overriding ? input.override.reason : null,
        input.notes ?? null,
      ],
    );
    const donationId = inserted.rows[0]?.id;
    if (donationId === undefined) throw new Error('donation insert returned no row');

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'donation.create',
      entityType: 'donation',
      entityId: donationId,
      entityLabel: din,
      changes: { donorNumber: check.donorNumber, kind: input.kind, screeningId: input.screeningId },
      stateAfter: 'in_progress',
    });

    if (overriding && reviewReference !== null) {
      const reasonText = input.override.reason;
      await writeAudit(tx, ctx, {
        action: 'override',
        actionName: 'donation.deferral_override',
        entityType: 'donation',
        entityId: donationId,
        entityLabel: din,
        changes: {
          overridden: check.overridden.map((f) => f.code),
          qualityReview: reviewReference,
        },
        reason: reasonText,
      });
      await raiseQualityReview(tx, {
        facilityId,
        reference: reviewReference,
        triggerType: 'deferral_override',
        severity: 'high',
        entityType: 'donation',
        entityId: donationId,
        triggeredBy: ctx.userId,
        detail: `Donation ${din} taken despite: ${check.overridden.map((f) => f.reason).join(' ')} Reason given: ${reasonText}`,
      });
    }

    return donationId;
  });

  return getDonation(deps, ctx, id);
}

// ---------------------------------------------------------------------------
// Completion, discard, adverse reactions, labels
// ---------------------------------------------------------------------------

export async function completeDonation(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: {
    readonly volumeMl: number;
    readonly collectionEndedAt?: string | undefined;
    readonly attempts?: number | undefined;
  },
): Promise<DonationDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await findDonationRow(tx, facilityId, ref, true);
    if (row.status !== 'in_progress') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${row.din} is ${row.status.replace(/_/g, ' ')}; only a donation in progress is completed.`,
        {
          blockingReasons: [`DONATION_${row.status.toUpperCase()}`],
          requiredAction: 'Nothing to complete.',
        },
      );
    }

    const endedAt =
      input.collectionEndedAt === undefined ? new Date() : new Date(input.collectionEndedAt);
    const problem = completionProblem({
      startedAt: row.collection_started_at,
      endedAt,
      now: new Date(),
    });
    if (problem !== null) {
      throw new ValidationError(problem.reason, {
        fieldErrors: { collectionEndedAt: [problem.requiredAction] },
      });
    }

    await tx.query(
      `UPDATE donations
          SET status = 'collected', collection_ended_at = $2, volume_collected_ml = $3,
              attempts = $4, updated_by = $5
        WHERE id = $1`,
      [row.id, endedAt.toISOString(), input.volumeMl, input.attempts ?? row.attempts, ctx.userId],
    );

    const facility = await loadFacility(tx, facilityId);
    await donors.recordCompletedDonation(
      tx,
      ctx,
      row.donor_id,
      localDate(new Date(row.collection_started_at), facility.timezone),
      row.kind,
    );

    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'donation.complete',
      entityType: 'donation',
      entityId: row.id,
      entityLabel: row.din,
      changes: { volumeMl: input.volumeMl, collectionEndedAt: endedAt.toISOString() },
      stateBefore: 'in_progress',
      stateAfter: 'collected',
    });
    return row.id;
  });

  return getDonation(deps, ctx, id);
}

export async function discardDonation(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly reasonCode: string; readonly detail?: string | undefined },
): Promise<DonationDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await findDonationRow(tx, facilityId, ref, true);
    if (row.status !== 'in_progress' && row.status !== 'collected') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${row.din} is ${row.status.replace(/_/g, ' ')} and cannot be discarded at collection.`,
        {
          blockingReasons: [`DONATION_${row.status.toUpperCase()}`],
          requiredAction:
            'Once components are prepared, discard each unit through a discard request.',
        },
      );
    }
    const units = await unitsForDonation(tx, row.id);
    if (units.length > 0) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${row.din} already has ${String(units.length)} unit(s).`,
        {
          blockingReasons: ['DONATION_HAS_UNITS'],
          requiredAction: 'Discard each unit through a discard request; a second person approves.',
        },
      );
    }

    const reason = await findReasonCode(tx, facilityId, 'donation_discard', input.reasonCode);
    await tx.query(
      `UPDATE donations
          SET status = 'discarded', discarded_at = now(), discarded_by = $2,
              discard_reason_code_id = $3, discard_detail = $4, updated_by = $2
        WHERE id = $1`,
      [row.id, ctx.userId, reason.id, input.detail ?? null],
    );
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'donation.discard',
      entityType: 'donation',
      entityId: row.id,
      entityLabel: row.din,
      changes: { reasonCode: reason.code },
      stateBefore: row.status,
      stateAfter: 'discarded',
      reasonCode: reason.code,
    });
    return row.id;
  });

  return getDonation(deps, ctx, id);
}

export interface AdverseReactionInput {
  readonly reactionType: string;
  readonly severity: 'mild' | 'moderate' | 'severe' | 'life_threatening' | 'fatal';
  readonly onsetAt: string;
  readonly description: string;
  readonly management?: string | undefined;
  readonly outcome?: string | undefined;
}

export async function recordAdverseReaction(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: AdverseReactionInput,
): Promise<DonationDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await findDonationRow(tx, facilityId, ref, true);
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO donation_adverse_reactions
         (facility_id, donation_id, donor_id, reaction_type, severity, onset_at, description,
          management, outcome, recorded_by)
       VALUES ($1, $2, $3, $4, $5::reaction_severity, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        facilityId,
        row.id,
        row.donor_id,
        input.reactionType,
        input.severity,
        input.onsetAt,
        input.description,
        input.management ?? null,
        input.outcome ?? null,
        ctx.userId,
      ],
    );
    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'donation.adverse_reaction.record',
      entityType: 'donation',
      entityId: row.id,
      entityLabel: row.din,
      changes: {
        reactionId: inserted.rows[0]?.id ?? null,
        severity: input.severity,
        reactionType: input.reactionType,
      },
    });
    return row.id;
  });

  return getDonation(deps, ctx, id);
}

export interface DonationLabel {
  readonly din: string;
  /** Grouped for reading aloud: prefix, year, serial, check character. */
  readonly eyeReadable: string;
  /** What the barcode encodes. Exactly the DIN: nothing added, nothing dropped. */
  readonly barcodeValue: string;
  readonly kind: DonationKind;
  readonly collectedAt: string;
  readonly donorNumber: string | null;
}

/** The DIN label, and an audit record that it was printed. */
export async function printDonationLabel(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<DonationLabel> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const row = await findDonationRow(tx, facilityId, ref);
    const donorMap = await donors.donorSummaries(tx, ctx, deps.crypto, facilityId, [row.donor_id]);
    await writeAudit(tx, ctx, {
      action: 'print',
      actionName: 'donation.label.print',
      entityType: 'donation',
      entityId: row.id,
      entityLabel: row.din,
    });
    return {
      din: row.din,
      eyeReadable: eyeReadableDin(row.din),
      barcodeValue: row.din,
      kind: row.kind,
      collectedAt: row.collection_started_at,
      donorNumber: donorMap.get(row.donor_id)?.donorNumber ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// For the testing module, inside ITS transaction.
// ---------------------------------------------------------------------------

export interface DonationForTesting {
  readonly id: string;
  readonly din: string;
  readonly donorId: string;
  readonly kind: DonationKind;
  readonly status: string;
  readonly collectionStartedAt: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly groupDiscrepancy: boolean;
}

/** The donation a result is about, locked so its derived state stays consistent. */
export async function lockDonationForTesting(
  tx: Queryable,
  facilityId: string,
  ref: string,
): Promise<DonationForTesting> {
  const row = await findDonationRow(tx, facilityId, ref, true);
  return {
    id: row.id,
    din: row.din,
    donorId: row.donor_id,
    kind: row.kind,
    status: row.status,
    collectionStartedAt: row.collection_started_at,
    group:
      row.determined_abo === null || row.determined_rh === null
        ? null
        : { abo: row.determined_abo, rh: row.determined_rh },
    groupDiscrepancy: row.group_discrepancy,
  };
}

/**
 * Record (or clear) the donation's determined group and any discrepancy with
 * the donor's history. The release gate reads both, and also checks that a
 * verified grouping result states this group (0012, item 4).
 */
export async function setDeterminedGroup(
  tx: Queryable,
  ctx: RequestContext,
  donationId: string,
  group: { readonly abo: string; readonly rh: string } | null,
  discrepancyNote: string | null,
): Promise<void> {
  await tx.query(
    `UPDATE donations
        SET determined_abo = $2::abo_group, determined_rh = $3::rh_factor,
            group_discrepancy = $4, group_discrepancy_note = $5, updated_by = $6
      WHERE id = $1`,
    [
      donationId,
      group?.abo ?? null,
      group?.rh ?? null,
      discrepancyNote !== null,
      discrepancyNote,
      ctx.userId,
    ],
  );
}

/** Mandatory testing complete (every assay verified), and whether it passed. */
export async function setTestingStatus(
  tx: Queryable,
  ctx: RequestContext,
  donationId: string,
  status: { readonly complete: boolean; readonly passed: boolean },
): Promise<void> {
  await tx.query(
    `UPDATE donations
        SET screening_complete_at = CASE WHEN $2::boolean THEN COALESCE(screening_complete_at, now()) END,
            screening_passed = CASE WHEN $2::boolean THEN $3::boolean END,
            updated_by = $4
      WHERE id = $1`,
    [donationId, status.complete, status.passed, ctx.userId],
  );
}

/** Components have been prepared from the donation. */
export async function markProcessed(
  tx: Queryable,
  ctx: RequestContext,
  donationId: string,
): Promise<void> {
  await tx.query(
    `UPDATE donations SET status = 'processed', updated_by = $2
      WHERE id = $1 AND status IN ('collected', 'in_processing')`,
    [donationId, ctx.userId],
  );
}

export interface DonationSummary {
  readonly id: string;
  readonly din: string;
  readonly kind: DonationKind;
  readonly status: string;
  readonly collectedAt: string;
  readonly collectedBy: string | null;
  readonly donor: donors.DonorSummary | null;
}

/** Where an in-house unit came from, for the unit's own view. */
export async function donationSummary(
  tx: Queryable,
  ctx: RequestContext,
  crypto: ModuleDeps['crypto'],
  facilityId: string,
  donationId: string,
): Promise<DonationSummary | null> {
  const result = await tx.query<DonationRow>(
    `SELECT ${DONATION_COLUMNS}
       FROM donations d LEFT JOIN reason_codes rc ON rc.id = d.discard_reason_code_id
      WHERE d.id = $1 AND d.facility_id = $2`,
    [donationId, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const donorMap = await donors.donorSummaries(tx, ctx, crypto, facilityId, [row.donor_id]);
  const names = await staffNames(tx, [row.collected_by]);
  return {
    id: row.id,
    din: row.din,
    kind: row.kind,
    status: row.status,
    collectedAt: row.collection_started_at,
    collectedBy: nameOf(names, row.collected_by),
    donor: donorMap.get(row.donor_id) ?? null,
  };
}
