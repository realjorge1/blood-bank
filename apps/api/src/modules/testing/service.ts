/**
 * Testing (M3): recording, verifying and amending results, and the donation
 * group they determine.
 *
 * Four rules carry the weight here, each enforced twice:
 *
 *  - A result is verified by a second person (SOD-1): checked here with a
 *    message, and by test_results_distinct_verifier.
 *  - A result is never edited; it is superseded with a reason
 *    (test_results_enforce_immutability, 0012).
 *  - A result cannot be amended once a unit relying on it is in stock: the
 *    unit must come out of stock first, so stock and record never disagree.
 *  - A donation's group comes from a verified grouping result and nothing
 *    else, and the gate checks that it does (0012, item 4).
 */

import { InvariantViolationError, NotFoundError, ValidationError } from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import {
  assertDistinctActors,
  assertTestVerifierDistinct,
} from '../../core/separation-of-duties.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import * as donations from '../donations/service.js';
import * as donors from '../donors/service.js';
import { nameOf, staffNames, type Finding, type ModuleDeps } from '../shared.js';
import {
  applyGroupToDonationUnits,
  clearGroupOnDonationUnits,
  findUnit,
  releasedUnitsOf,
} from '../units/lifecycle.js';
import {
  groupDiscrepancyNote,
  interpretGrouping,
  testingCompletion,
  type GroupingReading,
  type MarkerOutcome,
} from './domain.js';

// ---------------------------------------------------------------------------
// Rows and views
// ---------------------------------------------------------------------------

interface ResultRow {
  id: string;
  test_definition_id: string;
  test_code: string;
  test_name: string;
  category: string;
  subject_kind: 'donation' | 'unit' | 'patient';
  donation_id: string | null;
  blood_unit_id: string | null;
  outcome: string;
  blocking: boolean;
  result_detail: Record<string, unknown>;
  abo_result: string | null;
  rh_result: string | null;
  assay_name: string | null;
  assay_lot: string | null;
  analyser_id: string | null;
  tested_at: string | null;
  recorded_by: string | null;
  recorded_at: string | null;
  verification: 'unverified' | 'verified' | 'rejected' | 'amended';
  verified_by: string | null;
  verified_at: string | null;
  supersedes_id: string | null;
  amendment_reason: string | null;
  created_at: string;
}

const RESULT_COLUMNS = `
  tr.id, tr.test_definition_id, td.code AS test_code, td.name AS test_name,
  td.category::text AS category, tr.subject_kind::text AS subject_kind, tr.donation_id,
  tr.blood_unit_id, tr.outcome::text AS outcome,
  (tr.outcome = ANY (td.blocking_outcomes)) AS blocking, tr.result_detail,
  tr.abo_result::text AS abo_result, tr.rh_result::text AS rh_result, tr.assay_name,
  tr.assay_lot, tr.analyser_id, tr.tested_at, tr.recorded_by, tr.recorded_at,
  tr.verification::text AS verification, tr.verified_by, tr.verified_at, tr.supersedes_id,
  tr.amendment_reason, tr.created_at`;

export interface ResultView {
  readonly id: string;
  readonly testCode: string;
  readonly testName: string;
  readonly category: string;
  readonly subject: { readonly kind: 'donation' | 'unit'; readonly id: string };
  readonly outcome: string;
  /** The assay treats this outcome as blocking release. */
  readonly blocking: boolean;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly reading: Record<string, unknown>;
  readonly assayLot: string | null;
  readonly testedAt: string | null;
  readonly recordedBy: string | null;
  readonly recordedById: string | null;
  readonly recordedAt: string | null;
  readonly verification: 'unverified' | 'verified' | 'rejected' | 'amended';
  readonly verifiedBy: string | null;
  readonly verifiedAt: string | null;
  readonly supersedesId: string | null;
  readonly amendmentReason: string | null;
}

function toView(row: ResultRow, names: ReadonlyMap<string, string>): ResultView {
  return {
    id: row.id,
    testCode: row.test_code,
    testName: row.test_name,
    category: row.category,
    subject:
      row.subject_kind === 'unit'
        ? { kind: 'unit', id: row.blood_unit_id ?? '' }
        : { kind: 'donation', id: row.donation_id ?? '' },
    outcome: row.outcome,
    blocking: row.blocking,
    group:
      row.abo_result === null || row.rh_result === null
        ? null
        : { abo: row.abo_result, rh: row.rh_result },
    reading: row.result_detail,
    assayLot: row.assay_lot,
    testedAt: row.tested_at,
    recordedBy: nameOf(names, row.recorded_by),
    recordedById: row.recorded_by,
    recordedAt: row.recorded_at,
    verification: row.verification,
    verifiedBy: nameOf(names, row.verified_by),
    verifiedAt: row.verified_at,
    supersedesId: row.supersedes_id,
    amendmentReason: row.amendment_reason,
  };
}

async function viewsOf(tx: Queryable, rows: readonly ResultRow[]): Promise<ResultView[]> {
  const names = await staffNames(
    tx,
    rows.flatMap((r) => [r.recorded_by, r.verified_by]),
  );
  return rows.map((r) => toView(r, names));
}

async function findResult(
  tx: Queryable,
  facilityId: string,
  resultId: string,
  lock: boolean,
): Promise<ResultRow> {
  const result = await tx.query<ResultRow>(
    `SELECT ${RESULT_COLUMNS}
       FROM test_results tr
       JOIN test_definitions td ON td.id = tr.test_definition_id
      WHERE tr.id = $1 AND tr.facility_id = $2
      ${lock ? 'FOR UPDATE OF tr' : ''}`,
    [resultId, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That test result does not exist here.');
  }
  return row;
}

interface TestDefinitionRow {
  id: string;
  code: string;
  name: string;
  category: string;
  subject_kind: 'donation' | 'unit' | 'patient';
  is_mandatory_for_release: boolean;
  requires_verification: boolean;
}

async function findDefinition(
  tx: Queryable,
  facilityId: string,
  code: string,
): Promise<TestDefinitionRow> {
  const result = await tx.query<TestDefinitionRow>(
    `SELECT id, code, name, category::text AS category, subject_kind::text AS subject_kind,
            is_mandatory_for_release, requires_verification
       FROM test_definitions
      WHERE facility_id = $1 AND code = $2 AND is_active`,
    [facilityId, code.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new ValidationError(`There is no active assay ${code} at this facility.`, {
      fieldErrors: { testCode: ['choose an assay from the panel'] },
    });
  }
  return row;
}

// ---------------------------------------------------------------------------
// Derived donation state
// ---------------------------------------------------------------------------

/** Recompute "mandatory testing complete, and passed" for a donation. */
async function refreshTestingStatus(
  tx: Queryable,
  ctx: RequestContext,
  donation: donations.DonationForTesting,
  facilityId: string,
): Promise<void> {
  const panel = await tx.query<{ id: string }>(
    `SELECT td.id
       FROM test_panel_members pm
       JOIN test_definitions td ON td.id = pm.test_definition_id
      WHERE pm.facility_id = $1 AND pm.donation_kind = $2::donation_kind AND pm.is_required
        AND td.is_mandatory_for_release AND td.is_active
        AND pm.effective_from <= ($3::timestamptz)::date
        AND (pm.effective_to IS NULL OR pm.effective_to > ($3::timestamptz)::date)`,
    [facilityId, donation.kind, donation.collectionStartedAt],
  );
  const live = await tx.query<{
    test_definition_id: string;
    verification: 'unverified' | 'verified' | 'rejected';
    blocking: boolean;
  }>(
    `SELECT tr.test_definition_id, tr.verification::text AS verification,
            (tr.outcome = ANY (td.blocking_outcomes)) AS blocking
       FROM test_results tr
       JOIN test_definitions td ON td.id = tr.test_definition_id
      WHERE tr.donation_id = $1 AND tr.verification <> 'amended'`,
    [donation.id],
  );
  await donations.setTestingStatus(
    tx,
    ctx,
    donation.id,
    testingCompletion({
      mandatoryTestIds: panel.rows.map((r) => r.id),
      liveResults: live.rows.map((r) => ({
        testDefinitionId: r.test_definition_id,
        verification: r.verification,
        blocking: r.blocking,
      })),
    }),
  );
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

export interface RecordInput {
  readonly donationId?: string | undefined;
  readonly unitId?: string | undefined;
  readonly testCode: string;
  readonly outcome?: MarkerOutcome | undefined;
  readonly grouping?: GroupingReading | undefined;
  readonly assayName?: string | undefined;
  readonly assayLot?: string | undefined;
  readonly analyserId?: string | undefined;
  readonly testedAt?: string | undefined;
}

export interface RecordedResult {
  readonly result: ResultView;
  /** For a grouping: what made it indeterminate, if anything. */
  readonly findings: Finding[];
}

async function interpretInput(
  definition: TestDefinitionRow,
  input: RecordInput,
  subject: 'donation' | 'unit',
): Promise<{
  outcome: string;
  abo: string | null;
  rh: string | null;
  detail: Record<string, unknown>;
  findings: Finding[];
}> {
  if (definition.category === 'abo_rh_grouping') {
    if (input.grouping === undefined) {
      throw new ValidationError(
        `${definition.name} is recorded as forward, reverse and RhD readings.`,
        {
          fieldErrors: { grouping: ['enter the forward group, reverse group and RhD reaction'] },
        },
      );
    }
    const interpreted = interpretGrouping(input.grouping, subject);
    return {
      outcome: interpreted.outcome,
      abo: interpreted.abo,
      rh: interpreted.rh,
      detail: { ...input.grouping },
      findings: interpreted.findings,
    };
  }

  if (input.outcome === undefined) {
    throw new ValidationError(`${definition.name} needs an outcome.`, {
      fieldErrors: { outcome: ['choose non-reactive, reactive, indeterminate or invalid'] },
    });
  }
  return Promise.resolve({ outcome: input.outcome, abo: null, rh: null, detail: {}, findings: [] });
}

async function insertResult(
  tx: Queryable,
  ctx: RequestContext,
  facilityId: string,
  definition: TestDefinitionRow,
  subject: { readonly kind: 'donation' | 'unit'; readonly id: string },
  interpreted: {
    outcome: string;
    abo: string | null;
    rh: string | null;
    detail: Record<string, unknown>;
  },
  input: RecordInput,
  supersedes: { readonly id: string; readonly reason: string } | null,
): Promise<string> {
  const result = await tx.query<{ id: string }>(
    `INSERT INTO test_results
       (facility_id, test_definition_id, subject_kind, donation_id, blood_unit_id, outcome,
        result_detail, abo_result, rh_result, assay_name, assay_lot, analyser_id,
        recorded_by, recorded_at, tested_at, supersedes_id, amendment_reason)
     VALUES ($1, $2, $3::test_subject_kind, $4, $5, $6::test_outcome, $7::jsonb, $8::abo_group,
             $9::rh_factor, $10, $11, $12, $13, now(), COALESCE($14::timestamptz, now()), $15, $16)
     RETURNING id`,
    [
      facilityId,
      definition.id,
      subject.kind,
      subject.kind === 'donation' ? subject.id : null,
      subject.kind === 'unit' ? subject.id : null,
      interpreted.outcome,
      JSON.stringify(interpreted.detail),
      interpreted.abo,
      interpreted.rh,
      input.assayName ?? null,
      input.assayLot ?? null,
      input.analyserId ?? null,
      ctx.userId,
      input.testedAt ?? null,
      supersedes?.id ?? null,
      supersedes?.reason ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('result insert returned no row');
  return id;
}

/** Resolve the subject of a new result: exactly one of donation or unit. */
async function resolveSubject(
  tx: Queryable,
  facilityId: string,
  input: RecordInput,
  definition: TestDefinitionRow,
): Promise<
  | { kind: 'donation'; donation: donations.DonationForTesting }
  | { kind: 'unit'; id: string; label: string }
> {
  if ((input.donationId === undefined) === (input.unitId === undefined)) {
    throw new ValidationError('A result is about exactly one donation or one unit.', {
      fieldErrors: { subject: ['give a donationId or a unitId, not both'] },
    });
  }
  if (input.donationId !== undefined) {
    if (definition.subject_kind !== 'donation') {
      throw new ValidationError(`${definition.name} is performed on a unit, not a donation.`, {
        fieldErrors: { testCode: ['choose a donation assay'] },
      });
    }
    const donation = await donations.lockDonationForTesting(tx, facilityId, input.donationId);
    if (donation.status === 'in_progress' || donation.status === 'discarded') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${donation.din} is ${donation.status.replace(/_/g, ' ')}; results are recorded on a collected donation.`,
        {
          blockingReasons: [`DONATION_${donation.status.toUpperCase()}`],
          requiredAction:
            donation.status === 'in_progress'
              ? 'Complete the collection first.'
              : 'A discarded donation is not tested.',
        },
      );
    }
    return { kind: 'donation', donation };
  }

  if (definition.subject_kind !== 'unit') {
    throw new ValidationError(`${definition.name} is performed on a donation, not a unit.`, {
      fieldErrors: { testCode: ['choose a unit assay, such as the confirmatory group'] },
    });
  }
  const unit = await findUnit(tx, facilityId, input.unitId ?? '', { lock: true });
  return { kind: 'unit', id: unit.id, label: unit.unitNumber };
}

export async function recordResult(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: RecordInput,
): Promise<RecordedResult> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const definition = await findDefinition(tx, facilityId, input.testCode);
    const subject = await resolveSubject(tx, facilityId, input, definition);
    const subjectKind = subject.kind;
    const interpreted = await interpretInput(definition, input, subjectKind);

    const id = await insertResult(
      tx,
      ctx,
      facilityId,
      definition,
      subject.kind === 'donation'
        ? { kind: 'donation', id: subject.donation.id }
        : { kind: 'unit', id: subject.id },
      interpreted,
      input,
      null,
    );

    if (subject.kind === 'donation')
      await refreshTestingStatus(tx, ctx, subject.donation, facilityId);

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'test.record',
      entityType: subject.kind === 'donation' ? 'donation' : 'blood_unit',
      entityId: subject.kind === 'donation' ? subject.donation.id : subject.id,
      entityLabel: subject.kind === 'donation' ? subject.donation.din : subject.label,
      changes: {
        resultId: id,
        testCode: definition.code,
        outcome: interpreted.outcome,
        group: interpreted.abo === null ? null : `${interpreted.abo} ${interpreted.rh ?? ''}`,
      },
    });

    const row = await findResult(tx, facilityId, id, false);
    return {
      result: (await viewsOf(tx, [row]))[0] ?? toView(row, new Map()),
      findings: interpreted.findings,
    };
  });
}

// ---------------------------------------------------------------------------
// Verification (SOD-1)
// ---------------------------------------------------------------------------

export async function verifyResult(
  deps: ModuleDeps,
  ctx: RequestContext,
  resultId: string,
  input: { readonly decision: 'verify' | 'reject'; readonly note?: string | undefined },
): Promise<ResultView> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const row = await findResult(tx, facilityId, resultId, true);

    if (row.verification !== 'unverified') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `This ${row.test_name} result is already ${row.verification}.`,
        {
          blockingReasons: [`RESULT_${row.verification.toUpperCase()}`],
          requiredAction: 'To correct it, amend the result; a decision already recorded stands.',
        },
      );
    }

    // SOD-1, with a message first; test_results_distinct_verifier is the guarantee.
    assertTestVerifierDistinct(ctx, row.recorded_by);

    if (input.decision === 'reject' && (input.note ?? '').trim().length < 10) {
      throw new ValidationError('A rejected result must say what is wrong with it.', {
        fieldErrors: { note: ['give a reason of at least 10 characters'] },
      });
    }

    await tx.query(
      `UPDATE test_results
          SET verification = $2::verification_state, verified_by = $3, verified_at = now()
        WHERE id = $1`,
      [row.id, input.decision === 'verify' ? 'verified' : 'rejected', ctx.userId],
    );

    let entityLabel: string | null = null;

    if (row.subject_kind === 'donation' && row.donation_id !== null) {
      const donation = await donations.lockDonationForTesting(tx, facilityId, row.donation_id);
      entityLabel = donation.din;

      // A verified grouping that STATES a group determines the donation's group.
      if (
        input.decision === 'verify' &&
        row.category === 'abo_rh_grouping' &&
        row.abo_result !== null &&
        row.rh_result !== null
      ) {
        const group = { abo: row.abo_result, rh: row.rh_result };
        const { history } = await donors.applyDeterminedGroup(
          tx,
          ctx,
          facilityId,
          donation.donorId,
          donation.id,
          group,
        );
        const note = groupDiscrepancyNote(
          group as { abo: 'A' | 'B' | 'AB' | 'O'; rh: 'positive' | 'negative' },
          history,
        );
        await donations.setDeterminedGroup(tx, ctx, donation.id, group, note);
        await applyGroupToDonationUnits(tx, donation.id, group);
      }

      await refreshTestingStatus(tx, ctx, donation, facilityId);
    }

    await writeAudit(tx, ctx, {
      action: 'verify',
      actionName: input.decision === 'verify' ? 'test.verify' : 'test.reject',
      entityType: row.subject_kind === 'unit' ? 'blood_unit' : 'donation',
      entityId: row.subject_kind === 'unit' ? row.blood_unit_id : row.donation_id,
      entityLabel,
      changes: { resultId: row.id, testCode: row.test_code, outcome: row.outcome },
      stateBefore: 'unverified',
      stateAfter: input.decision === 'verify' ? 'verified' : 'rejected',
      ...(input.decision === 'reject' ? { reason: input.note ?? null } : {}),
    });

    const updated = await findResult(tx, facilityId, row.id, false);
    return (await viewsOf(tx, [updated]))[0] ?? toView(updated, new Map());
  });
}

// ---------------------------------------------------------------------------
// Amendment: supersede and retain
// ---------------------------------------------------------------------------

export async function amendResult(
  deps: ModuleDeps,
  ctx: RequestContext,
  resultId: string,
  input: Omit<RecordInput, 'donationId' | 'unitId' | 'testCode'>,
): Promise<RecordedResult> {
  const facilityId = requireFacility(ctx);
  // test:amend is reason-requiring, so authorize() has already insisted on one.
  const reason = ctx.reason ?? '';

  return withTransaction(deps.db, ctx, async (tx) => {
    const old = await findResult(tx, facilityId, resultId, true);
    if (old.verification === 'amended') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        'This result has already been superseded.',
        {
          blockingReasons: ['RESULT_ALREADY_AMENDED'],
          requiredAction: 'Amend the result that replaced it.',
        },
      );
    }

    // A result a unit in stock relied on is not changed under it.
    const released = await releasedUnitsOf(
      tx,
      old.subject_kind === 'unit'
        ? { unitId: old.blood_unit_id ?? '' }
        : { donationId: old.donation_id ?? '' },
    );
    if (released.length > 0) {
      throw new InvariantViolationError(
        'AMENDMENT_AFTER_RELEASE',
        `Units relying on this result are already in stock: ${released.join(', ')}.`,
        {
          blockingReasons: released.map((u) => `RELEASED:${u}`),
          requiredAction:
            'Quarantine or recall those units first, so stock is never held against a result being changed.',
        },
      );
    }

    const definition = await findDefinition(tx, facilityId, old.test_code);
    const subject =
      old.subject_kind === 'unit'
        ? ({ kind: 'unit', id: old.blood_unit_id ?? '' } as const)
        : ({ kind: 'donation', id: old.donation_id ?? '' } as const);
    const interpreted = await interpretInput(
      definition,
      { ...input, testCode: old.test_code },
      subject.kind,
    );

    // Order matters: the old row leaves the "one live result" index before
    // the new one enters it.
    await tx.query(`UPDATE test_results SET verification = 'amended' WHERE id = $1`, [old.id]);
    const id = await insertResult(
      tx,
      ctx,
      facilityId,
      definition,
      subject,
      interpreted,
      { ...input, testCode: old.test_code },
      {
        id: old.id,
        reason,
      },
    );

    let entityLabel: string | null = null;
    if (subject.kind === 'donation') {
      const donation = await donations.lockDonationForTesting(tx, facilityId, subject.id);
      entityLabel = donation.din;
      // A grouping that set the donation's group no longer does: the group
      // returns to undetermined until the replacement is verified.
      if (definition.category === 'abo_rh_grouping' && old.verification === 'verified') {
        await donations.setDeterminedGroup(tx, ctx, donation.id, null, null);
        await clearGroupOnDonationUnits(tx, donation.id);
      }
      await refreshTestingStatus(tx, ctx, donation, facilityId);
    }

    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'test.amend',
      entityType: subject.kind === 'unit' ? 'blood_unit' : 'donation',
      entityId: subject.id,
      entityLabel,
      changes: {
        supersededResultId: old.id,
        newResultId: id,
        testCode: old.test_code,
        outcomeBefore: old.outcome,
        outcomeAfter: interpreted.outcome,
      },
      reason,
    });

    const row = await findResult(tx, facilityId, id, false);
    return {
      result: (await viewsOf(tx, [row]))[0] ?? toView(row, new Map()),
      findings: interpreted.findings,
    };
  });
}

// ---------------------------------------------------------------------------
// Group discrepancy (FR-TST-02)
// ---------------------------------------------------------------------------

/**
 * Resolve a donation-versus-history discrepancy by finding the HISTORY wrong.
 * (If the new grouping is wrong, the resolution is an amendment instead.) The
 * person resolving it may not be the person who recorded the grouping: the
 * decision that a donor's recorded group was wrong takes two people.
 */
export async function resolveGroupDiscrepancy(
  deps: ModuleDeps,
  ctx: RequestContext,
  donationRef: string,
): Promise<{ readonly din: string; readonly group: { abo: string; rh: string } }> {
  const facilityId = requireFacility(ctx);
  const reason = ctx.reason ?? '';

  return withTransaction(deps.db, ctx, async (tx) => {
    const donation = await donations.lockDonationForTesting(tx, facilityId, donationRef);
    if (!donation.groupDiscrepancy || donation.group === null) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${donation.din} has no open group discrepancy.`,
        {
          blockingReasons: ['NO_DISCREPANCY'],
          requiredAction: 'Nothing to resolve.',
        },
      );
    }

    const grouping = await tx.query<{ recorded_by: string | null }>(
      `SELECT tr.recorded_by
         FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
        WHERE tr.donation_id = $1 AND td.category = 'abo_rh_grouping'
          AND tr.verification = 'verified'`,
      [donation.id],
    );
    for (const row of grouping.rows) {
      assertDistinctActors({
        rule: 'SOD-1',
        actorId: ctx.userId,
        counterpartId: row.recorded_by,
        action: 'resolve the discrepancy it raised',
        counterpartAction: 'recorded the grouping on this donation',
        requiredAction: 'Refer the discrepancy to another scientist or the quality officer.',
      });
    }

    const corrected = await donors.correctDonorGroupHistory(
      tx,
      ctx,
      facilityId,
      donation.donorId,
      donation.group,
    );
    await donations.setDeterminedGroup(tx, ctx, donation.id, donation.group, null);

    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'donation.group_discrepancy.resolve',
      entityType: 'donation',
      entityId: donation.id,
      entityLabel: donation.din,
      changes: {
        donorNumber: corrected.donorNumber,
        historyBefore: corrected.previous,
        historyAfter: donation.group,
      },
      reason,
    });

    return { din: donation.din, group: donation.group };
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface PanelLine {
  readonly testCode: string;
  readonly testName: string;
  readonly category: string;
  readonly mandatory: boolean;
  readonly current: ResultView | null;
  /** Earlier, superseded results for the same assay — kept and shown. */
  readonly history: ResultView[];
}

export interface DonationTesting {
  readonly donationId: string;
  readonly din: string;
  readonly kind: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly groupDiscrepancy: boolean;
  readonly panel: PanelLine[];
  readonly completion: { readonly complete: boolean; readonly passed: boolean };
}

export async function donationTesting(
  deps: ModuleDeps,
  ctx: RequestContext,
  donationRef: string,
): Promise<DonationTesting> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const found = await tx.query<{ id: string }>(
      `SELECT id FROM donations WHERE facility_id = $1 AND (id::text = $2 OR din = upper($2))`,
      [facilityId, donationRef],
    );
    const donationId = found.rows[0]?.id;
    if (donationId === undefined) {
      throw new NotFoundError('DONATION_NOT_FOUND', `No donation ${donationRef} at this facility.`);
    }
    const donation = await tx.query<{
      din: string;
      kind: string;
      collection_started_at: string;
      determined_abo: string | null;
      determined_rh: string | null;
      group_discrepancy: boolean;
    }>(
      `SELECT din, kind::text AS kind, collection_started_at, determined_abo::text AS determined_abo,
              determined_rh::text AS determined_rh, group_discrepancy
         FROM donations WHERE id = $1`,
      [donationId],
    );
    const d = donation.rows[0];
    if (d === undefined) throw new NotFoundError('DONATION_NOT_FOUND', 'Donation not found.');

    const definitions = await tx.query<{
      id: string;
      code: string;
      name: string;
      category: string;
      mandatory: boolean;
    }>(
      `SELECT td.id, td.code, td.name, td.category::text AS category,
              EXISTS (
                SELECT 1 FROM test_panel_members pm
                 WHERE pm.test_definition_id = td.id AND pm.donation_kind = $2::donation_kind
                   AND pm.is_required AND pm.effective_from <= ($3::timestamptz)::date
                   AND (pm.effective_to IS NULL OR pm.effective_to > ($3::timestamptz)::date)
              ) AND td.is_mandatory_for_release AS mandatory
         FROM test_definitions td
        WHERE td.facility_id = $1 AND td.subject_kind = 'donation' AND td.is_active
        ORDER BY td.category, td.name`,
      [facilityId, d.kind, d.collection_started_at],
    );
    const results = await tx.query<ResultRow>(
      `SELECT ${RESULT_COLUMNS}
         FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
        WHERE tr.donation_id = $1
        ORDER BY tr.created_at DESC`,
      [donationId],
    );
    const views = await viewsOf(tx, results.rows);

    const panel = definitions.rows.map((def) => {
      const forTest = views.filter((v) => v.testCode === def.code);
      return {
        testCode: def.code,
        testName: def.name,
        category: def.category,
        mandatory: def.mandatory,
        current: forTest.find((v) => v.verification !== 'amended') ?? null,
        history: forTest.filter((v) => v.verification === 'amended'),
      };
    });

    return {
      donationId,
      din: d.din,
      kind: d.kind,
      group:
        d.determined_abo === null || d.determined_rh === null
          ? null
          : { abo: d.determined_abo, rh: d.determined_rh },
      groupDiscrepancy: d.group_discrepancy,
      panel,
      completion: testingCompletion({
        mandatoryTestIds: definitions.rows.filter((r) => r.mandatory).map((r) => r.id),
        liveResults: results.rows
          .filter((r) => r.verification !== 'amended')
          .map((r) => ({
            testDefinitionId: r.test_definition_id,
            verification: r.verification as 'unverified' | 'verified' | 'rejected',
            blocking: r.blocking,
          })),
      }),
    };
  });
}

export async function unitTesting(
  deps: ModuleDeps,
  ctx: RequestContext,
  unitRef: string,
): Promise<ResultView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, unitRef, { lock: false });
    const rows = await tx.query<ResultRow>(
      `SELECT ${RESULT_COLUMNS}
         FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
        WHERE tr.blood_unit_id = $1
        ORDER BY tr.created_at DESC`,
      [unit.id],
    );
    return viewsOf(tx, rows.rows);
  });
}

export interface WorklistItem {
  readonly result: ResultView;
  /** DIN or unit number: what is written on the tube or bag. */
  readonly subjectLabel: string;
  /** False when the person asking recorded it, and so may not verify it. */
  readonly youMayVerify: boolean;
}

/** Results waiting for a second person, oldest first. */
export async function verificationWorklist(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<WorklistItem[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<ResultRow & { subject_label: string }>(
      `SELECT ${RESULT_COLUMNS}, COALESCE(d.din, bu.unit_number) AS subject_label
         FROM test_results tr
         JOIN test_definitions td ON td.id = tr.test_definition_id
         LEFT JOIN donations d ON d.id = tr.donation_id
         LEFT JOIN blood_units bu ON bu.id = tr.blood_unit_id
        WHERE tr.facility_id = $1 AND tr.verification = 'unverified' AND tr.outcome <> 'pending'
        ORDER BY tr.recorded_at
        LIMIT 200`,
      [facilityId],
    );
    const views = await viewsOf(tx, rows.rows);
    return rows.rows.map((row, i) => ({
      result: views[i] ?? toView(row, new Map()),
      subjectLabel: row.subject_label,
      youMayVerify: row.recorded_by !== ctx.userId && ctx.permissions.has('test:verify'),
    }));
  });
}

export interface AssayDefinition {
  readonly code: string;
  readonly name: string;
  readonly category: string;
  readonly subjectKind: string;
  readonly mandatoryForRelease: boolean;
  readonly requiresVerification: boolean;
}

export async function listAssays(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<AssayDefinition[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<{
      code: string;
      name: string;
      category: string;
      subject_kind: string;
      is_mandatory_for_release: boolean;
      requires_verification: boolean;
    }>(
      `SELECT code, name, category::text AS category, subject_kind::text AS subject_kind,
              is_mandatory_for_release, requires_verification
         FROM test_definitions WHERE facility_id = $1 AND is_active
        ORDER BY subject_kind, category, name`,
      [facilityId],
    );
    return rows.rows.map((r) => ({
      code: r.code,
      name: r.name,
      category: r.category,
      subjectKind: r.subject_kind,
      mandatoryForRelease: r.is_mandatory_for_release,
      requiresVerification: r.requires_verification,
    }));
  });
}

/**
 * The results a unit's release rests on, for the unit's own view. Branches on
 * origin, never on a missing donation link: an in-house unit's evidence is its
 * donation's panel, an external unit's is the confirmatory group on the unit.
 */
export async function liveResultsForUnit(
  tx: Queryable,
  unit: {
    readonly id: string;
    readonly origin: 'in_house' | 'external';
    readonly donationId: string | null;
  },
): Promise<ResultView[]> {
  let rows: ResultRow[];
  switch (unit.origin) {
    case 'in_house':
      rows = (
        await tx.query<ResultRow>(
          `SELECT ${RESULT_COLUMNS}
             FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
            WHERE tr.donation_id = $1 AND tr.verification <> 'amended'
            ORDER BY td.category, td.name`,
          [unit.donationId],
        )
      ).rows;
      break;
    case 'external':
      rows = (
        await tx.query<ResultRow>(
          `SELECT ${RESULT_COLUMNS}
             FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
            WHERE tr.blood_unit_id = $1 AND tr.verification <> 'amended'
            ORDER BY td.category, td.name`,
          [unit.id],
        )
      ).rows;
      break;
  }
  return viewsOf(tx, rows);
}
