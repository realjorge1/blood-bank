/**
 * Stock counts (FR-INV-08).
 *
 * A count is started for the whole facility or one area of it, then filled a
 * scanned bag at a time by anyone with `inventory:count` — several people may
 * scan into the same count, and every line names who scanned it. Completing
 * it records every bag the record placed in the area that nobody scanned, and
 * withdraws those bags from issuable stock (0016 section F). Someone who took
 * no part reconciles it with a reason (SOD-10).
 *
 * The count never edits a record to agree with the shelf, or the reverse. A
 * misplaced bag is put back, or moved by the existing move act; a bag the
 * record says was discarded is handed to the quality officer. What the count
 * owns is the evidence: append-only lines, each explained where it differs.
 *
 * Every write locks the count row first, so a scan and a completion cannot
 * interleave: a bag scanned a moment before completion is counted, never
 * also withdrawn as missing.
 */

import { validateScan, type ErrorCode } from '@haemos/contracts';
import {
  ConflictError,
  InvariantViolationError,
  NotFoundError,
  ValidationError,
} from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { assertCountReconcilerIndependent } from '../../core/separation-of-duties.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { recordMovement } from '../../db/ledger.js';
import { allocateSerial, formatReference } from '../../db/sequences.js';
import {
  findLocation,
  isUuid,
  loadFacility,
  localDate,
  nameOf,
  raiseQualityReview,
  staffNames,
  type ModuleDeps,
} from '../shared.js';
import { UNIT_STATUS_LABELS, type UnitStatus } from '../units/domain.js';
import { assertTransition, findUnit } from '../units/lifecycle.js';
import {
  CUSTODY_STATUSES,
  WITHDRAWN_WHEN_MISSING,
  classifyScan,
  countTotals,
  guidanceFor,
  storageProblemAt,
  withinScope,
  type LineOutcome,
  type ScanOutcome,
} from './domain.js';

/** The custody statuses as a SQL list. Constants, never user input. */
const CUSTODY_SQL = [...CUSTODY_STATUSES].map((s) => `'${s}'`).join(', ');

/** Shown on screen while a count is open; the rest is counted, not listed. */
const OUTSTANDING_SHOWN = 500;

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export type CountStatus = 'in_progress' | 'pending_reconciliation' | 'reconciled' | 'abandoned';

interface LocationBrief {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface CountView {
  readonly id: string;
  readonly reference: string;
  readonly status: CountStatus;
  /** Null for a whole-facility count. */
  readonly scope: (LocationBrief & { readonly path: string }) | null;
  readonly startedAt: string;
  readonly startedBy: string | null;
  readonly completedAt: string | null;
  readonly completedBy: string | null;
  readonly reconciledAt: string | null;
  readonly reconciledBy: string | null;
  readonly reconciliationNote: string | null;
  readonly abandonedAt: string | null;
  readonly abandonedBy: string | null;
  readonly abandonReason: string | null;
  readonly expectedCount: number | null;
  readonly countedCount: number | null;
  readonly varianceCount: number | null;
  readonly tally: Readonly<Record<LineOutcome, number>>;
  /**
   * False when the person asking took part (SOD-10) — courtesy for the screen;
   * the service and the database refuse regardless.
   */
  readonly youMayReconcile: boolean;
}

export interface CountLineView {
  readonly id: string;
  readonly outcome: LineOutcome;
  readonly unit: {
    readonly id: string;
    readonly unitNumber: string;
    readonly productName: string;
    readonly status: UnitStatus;
  } | null;
  readonly scannedIdentifier: string | null;
  readonly expectedLocation: LocationBrief | null;
  readonly foundLocation: LocationBrief | null;
  readonly expectedStatus: UnitStatus | null;
  readonly note: string | null;
  readonly countedAt: string;
  readonly countedBy: string | null;
}

export interface OutstandingUnit {
  readonly id: string;
  readonly unitNumber: string;
  readonly productName: string;
  readonly status: UnitStatus;
  readonly location: LocationBrief | null;
}

export interface CountDetail extends CountView {
  /** Newest first. */
  readonly lines: readonly CountLineView[];
  /** While open: what the record places in the area that nobody has scanned yet. */
  readonly outstanding: readonly OutstandingUnit[] | null;
  readonly outstandingTotal: number | null;
}

export interface ScanResult {
  readonly outcome: ScanOutcome;
  readonly finding: string;
  /** What to do with the bag in your hand. Null for a clean match. */
  readonly requiredAction: string | null;
  readonly line: CountLineView;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

interface CountRow {
  id: string;
  reference: string;
  status: CountStatus;
  scope_location_id: string | null;
  scope_code: string | null;
  scope_name: string | null;
  scope_path: string | null;
  started_at: string;
  started_by: string;
  completed_at: string | null;
  completed_by: string | null;
  reconciled_at: string | null;
  reconciled_by: string | null;
  reconciliation_note: string | null;
  abandoned_at: string | null;
  abandoned_by: string | null;
  abandon_reason: string | null;
  expected_count: number | null;
  counted_count: number | null;
  variance_count: number | null;
  tally: Partial<Record<LineOutcome, number>> | null;
  counters: string[] | null;
}

const COUNT_SELECT = `
  SELECT sc.id, sc.reference, sc.status::text AS status, sc.scope_location_id,
         sl.code AS scope_code, sl.name AS scope_name, sl.path AS scope_path,
         sc.started_at, sc.started_by, sc.completed_at, sc.completed_by,
         sc.reconciled_at, sc.reconciled_by, sc.reconciliation_note,
         sc.abandoned_at, sc.abandoned_by, sc.abandon_reason,
         sc.expected_count, sc.counted_count, sc.variance_count,
         (SELECT json_object_agg(t.outcome, t.n)
            FROM (SELECT outcome, count(*)::int AS n FROM stock_count_lines
                   WHERE stock_count_id = sc.id GROUP BY outcome) t) AS tally,
         (SELECT json_agg(DISTINCT l.counted_by)
            FROM stock_count_lines l WHERE l.stock_count_id = sc.id) AS counters
    FROM stock_counts sc
    LEFT JOIN storage_locations sl ON sl.id = sc.scope_location_id`;

async function findCountRow(
  tx: Queryable,
  facilityId: string,
  ref: string,
  lock: boolean,
): Promise<CountRow> {
  const byId = isUuid(ref);
  if (lock) {
    // Lock the row on its own: FOR UPDATE cannot sit beside the aggregates.
    const locked = await tx.query<{ id: string }>(
      `SELECT id FROM stock_counts
        WHERE facility_id = $1 AND ${byId ? 'id = $2' : 'reference = $2'}
        FOR UPDATE`,
      [facilityId, byId ? ref : ref.trim().toUpperCase()],
    );
    if (locked.rows[0] === undefined) throw countNotFound(ref);
  }
  const result = await tx.query<CountRow>(
    `${COUNT_SELECT}
      WHERE sc.facility_id = $1 AND ${byId ? 'sc.id = $2' : 'sc.reference = $2'}`,
    [facilityId, byId ? ref : ref.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined) throw countNotFound(ref);
  return row;
}

function countNotFound(ref: string): NotFoundError {
  return new NotFoundError('RESOURCE_NOT_FOUND', `No stock count ${ref} at this facility.`, {
    details: { requiredAction: 'Open the count from the list of stock counts.' },
  });
}

const EMPTY_TALLY: Readonly<Record<LineOutcome, number>> = {
  matched: 0,
  misplaced: 0,
  unexpected: 0,
  unknown_identifier: 0,
  missing: 0,
};

function countView(
  row: CountRow,
  ctx: RequestContext,
  names: ReadonlyMap<string, string>,
): CountView {
  const counters = row.counters ?? [];
  const tookPart =
    ctx.userId === row.started_by ||
    ctx.userId === row.completed_by ||
    counters.includes(ctx.userId);
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    scope:
      row.scope_location_id === null ||
      row.scope_code === null ||
      row.scope_name === null ||
      row.scope_path === null
        ? null
        : {
            id: row.scope_location_id,
            code: row.scope_code,
            name: row.scope_name,
            path: row.scope_path,
          },
    startedAt: row.started_at,
    startedBy: nameOf(names, row.started_by),
    completedAt: row.completed_at,
    completedBy: nameOf(names, row.completed_by),
    reconciledAt: row.reconciled_at,
    reconciledBy: nameOf(names, row.reconciled_by),
    reconciliationNote: row.reconciliation_note,
    abandonedAt: row.abandoned_at,
    abandonedBy: nameOf(names, row.abandoned_by),
    abandonReason: row.abandon_reason,
    expectedCount: row.expected_count,
    countedCount: row.counted_count,
    varianceCount: row.variance_count,
    tally: { ...EMPTY_TALLY, ...(row.tally ?? {}) },
    youMayReconcile:
      row.status === 'pending_reconciliation' &&
      ctx.permissions.has('inventory:count:reconcile') &&
      !tookPart,
  };
}

function namesFor(row: CountRow): Array<string | null> {
  return [row.started_by, row.completed_by, row.reconciled_by, row.abandoned_by];
}

export async function listCounts(deps: ModuleDeps, ctx: RequestContext): Promise<CountView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<CountRow>(
      `${COUNT_SELECT}
        WHERE sc.facility_id = $1
        ORDER BY sc.started_at DESC
        LIMIT 50`,
      [facilityId],
    );
    const names = await staffNames(tx, rows.rows.flatMap(namesFor));
    return rows.rows.map((row) => countView(row, ctx, names));
  });
}

interface OutstandingRow {
  id: string;
  unit_number: string;
  product_name: string;
  status: UnitStatus;
  location_id: string | null;
  location_code: string | null;
  location_name: string | null;
}

/**
 * Bags the record places in the count's area, in custody, that this count has
 * no line for. For a whole-facility count that includes bags whose location
 * is already unknown: they are still expected somewhere.
 */
async function outstandingUnits(
  tx: Queryable,
  facilityId: string,
  count: CountRow,
  limit: number | null,
): Promise<OutstandingRow[]> {
  const result = await tx.query<OutstandingRow>(
    `SELECT bu.id, bu.unit_number, bp.name AS product_name, bu.status::text AS status,
            bu.location_id, sl.code AS location_code, sl.name AS location_name
       FROM blood_units bu
       JOIN blood_products bp ON bp.id = bu.blood_product_id
       LEFT JOIN storage_locations sl ON sl.id = bu.location_id
      WHERE bu.facility_id = $1
        AND bu.status IN (${CUSTODY_SQL})
        AND ($2::text IS NULL OR sl.path = $2 OR starts_with(sl.path, $2 || '/'))
        AND NOT EXISTS (SELECT 1 FROM stock_count_lines l
                         WHERE l.stock_count_id = $3 AND l.blood_unit_id = bu.id)
      ORDER BY sl.path NULLS LAST, bu.unit_number
      ${limit === null ? '' : `LIMIT ${String(limit)}`}`,
    [facilityId, count.scope_path, count.id],
  );
  return result.rows;
}

async function custodyInArea(tx: Queryable, facilityId: string, count: CountRow): Promise<number> {
  const result = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM blood_units bu
       LEFT JOIN storage_locations sl ON sl.id = bu.location_id
      WHERE bu.facility_id = $1
        AND bu.status IN (${CUSTODY_SQL})
        AND ($2::text IS NULL OR sl.path = $2 OR starts_with(sl.path, $2 || '/'))`,
    [facilityId, count.scope_path],
  );
  return result.rows[0]?.n ?? 0;
}

interface LineRow {
  id: string;
  outcome: LineOutcome;
  blood_unit_id: string | null;
  unit_number: string | null;
  product_name: string | null;
  unit_status: UnitStatus | null;
  scanned_identifier: string | null;
  expected_location_id: string | null;
  expected_code: string | null;
  expected_name: string | null;
  found_location_id: string | null;
  found_code: string | null;
  found_name: string | null;
  expected_status: UnitStatus | null;
  variance_detail: string | null;
  counted_at: string;
  counted_by: string;
}

const LINE_SELECT = `
  SELECT l.id, l.outcome, l.blood_unit_id, bu.unit_number, bp.name AS product_name,
         bu.status::text AS unit_status, l.scanned_identifier,
         l.expected_location_id, el.code AS expected_code, el.name AS expected_name,
         l.found_location_id, fl.code AS found_code, fl.name AS found_name,
         l.expected_status::text AS expected_status, l.variance_detail,
         l.counted_at, l.counted_by
    FROM stock_count_lines l
    LEFT JOIN blood_units bu ON bu.id = l.blood_unit_id
    LEFT JOIN blood_products bp ON bp.id = bu.blood_product_id
    LEFT JOIN storage_locations el ON el.id = l.expected_location_id
    LEFT JOIN storage_locations fl ON fl.id = l.found_location_id`;

function brief(id: string | null, code: string | null, name: string | null): LocationBrief | null {
  return id === null || code === null || name === null ? null : { id, code, name };
}

function lineView(row: LineRow, names: ReadonlyMap<string, string>): CountLineView {
  return {
    id: row.id,
    outcome: row.outcome,
    unit:
      row.blood_unit_id === null ||
      row.unit_number === null ||
      row.product_name === null ||
      row.unit_status === null
        ? null
        : {
            id: row.blood_unit_id,
            unitNumber: row.unit_number,
            productName: row.product_name,
            status: row.unit_status,
          },
    scannedIdentifier: row.scanned_identifier,
    expectedLocation: brief(row.expected_location_id, row.expected_code, row.expected_name),
    foundLocation: brief(row.found_location_id, row.found_code, row.found_name),
    expectedStatus: row.expected_status,
    note: row.variance_detail,
    countedAt: row.counted_at,
    countedBy: nameOf(names, row.counted_by),
  };
}

export async function getCount(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<CountDetail> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const row = await findCountRow(tx, facilityId, ref, false);
    const lines = await tx.query<LineRow>(
      `${LINE_SELECT} WHERE l.stock_count_id = $1 ORDER BY l.counted_at DESC, l.id DESC`,
      [row.id],
    );
    const open = row.status === 'in_progress';
    const outstanding = open
      ? await outstandingUnits(tx, facilityId, row, OUTSTANDING_SHOWN + 1)
      : null;
    const outstandingTotal =
      outstanding === null
        ? null
        : outstanding.length > OUTSTANDING_SHOWN
          ? (await outstandingUnits(tx, facilityId, row, null)).length
          : outstanding.length;

    const names = await staffNames(tx, [...namesFor(row), ...lines.rows.map((l) => l.counted_by)]);
    return {
      ...countView(row, ctx, names),
      lines: lines.rows.map((l) => lineView(l, names)),
      outstanding:
        outstanding === null
          ? null
          : outstanding.slice(0, OUTSTANDING_SHOWN).map((u) => ({
              id: u.id,
              unitNumber: u.unit_number,
              productName: u.product_name,
              status: u.status,
              location: brief(u.location_id, u.location_code, u.location_name),
            })),
      outstandingTotal,
    };
  });
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

export async function startCount(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: { readonly scopeLocationId?: string | undefined },
): Promise<CountDetail> {
  const facilityId = requireFacility(ctx);

  const year = await withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    return Number(localDate(new Date(), facility.timezone).slice(0, 4));
  });
  const reference = formatReference(
    'SC',
    year,
    await allocateSerial(deps.db, ctx, facilityId, 'count', String(year)),
  );

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const open = await tx.query<{ reference: string }>(
      `SELECT reference FROM stock_counts WHERE facility_id = $1 AND status = 'in_progress'`,
      [facilityId],
    );
    const running = open.rows[0];
    if (running !== undefined) {
      // The partial unique index refuses this too; this says which count to join.
      throw new ConflictError(
        'STOCK_COUNT_ALREADY_OPEN',
        `Stock count ${running.reference} is already in progress here.`,
        {
          details: {
            reference: running.reference,
            requiredAction: `Scan into ${running.reference}, or complete or abandon it before starting another.`,
          },
        },
      );
    }

    const scope =
      input.scopeLocationId === undefined
        ? null
        : await findLocation(tx, facilityId, input.scopeLocationId);

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO stock_counts (facility_id, reference, scope_location_id, started_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [facilityId, reference, scope?.id ?? null, ctx.userId],
    );
    const countId = inserted.rows[0]?.id;
    if (countId === undefined) throw new Error('stock count insert returned no row');

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'stock_count.start',
      entityType: 'stock_count',
      entityId: countId,
      entityLabel: reference,
      changes: { scope: scope?.code ?? 'whole facility' },
      stateAfter: 'in_progress',
    });
    return countId;
  });

  return getCount(deps, ctx, id);
}

// ---------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------

function assertOpen(row: CountRow): void {
  if (row.status === 'in_progress') return;
  throw new InvariantViolationError(
    'STOCK_COUNT_NOT_OPEN',
    `Stock count ${row.reference} is ${row.status.replace(/_/g, ' ')} and is not taking scans.`,
    {
      blockingReasons: [`COUNT_${row.status.toUpperCase()}`],
      requiredAction: 'Start a new count if the shelf needs counting again.',
      entity: { type: 'stock_count', id: row.id, label: row.reference },
    },
  );
}

export async function recordScan(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: {
    readonly scanned: string;
    readonly locationId: string;
    readonly note?: string | undefined;
  },
): Promise<ScanResult> {
  const facilityId = requireFacility(ctx);

  // A misread label is not evidence of a bag. It is refused before anything
  // is looked up, so it can never resolve to a different real unit.
  const scan = validateScan(input.scanned, 'unit');
  if (!scan.ok) {
    throw new InvariantViolationError(
      scan.code as ErrorCode,
      `${scan.message} Nothing was recorded.`,
      {
        blockingReasons: [scan.code],
        requiredAction:
          'Scan the label again. If it will not read, set the bag aside for the quality officer.',
      },
    );
  }
  const unitNumber = scan.parsed.value;
  const note = input.note?.trim() ?? '';

  const recorded = await withTransaction(deps.db, ctx, async (tx) => {
    const count = await findCountRow(tx, facilityId, ref, true);
    assertOpen(count);

    const found = await findLocation(tx, facilityId, input.locationId);
    if (!withinScope(found.path, count.scope_path)) {
      throw new ValidationError(
        `${found.name} is outside ${count.scope_name ?? 'the area'} this count covers.`,
        { fieldErrors: { locationId: ['choose a location inside the count’s area'] } },
      );
    }

    const units = await tx.query<{
      id: string;
      status: UnitStatus;
      location_id: string | null;
      location_name: string | null;
      location_path: string | null;
      product_name: string;
      product_min_c: string;
      product_max_c: string;
    }>(
      `SELECT bu.id, bu.status::text AS status, bu.location_id, sl.name AS location_name,
              sl.path AS location_path, bp.name AS product_name,
              bp.storage_temp_min_c::text AS product_min_c,
              bp.storage_temp_max_c::text AS product_max_c
         FROM blood_units bu
         JOIN blood_products bp ON bp.id = bu.blood_product_id
         LEFT JOIN storage_locations sl ON sl.id = bu.location_id
        WHERE bu.facility_id = $1 AND bu.unit_number = $2`,
      [facilityId, unitNumber],
    );
    const unit = units.rows[0] ?? null;

    // Counted already? Say where and by whom, rather than a bare refusal: a
    // bag counted in two places is itself something the quality officer
    // needs to hear about.
    const earlier = await tx.query<{ found: string | null; at: string; by: string }>(
      `SELECT fl.name AS found, l.counted_at AS at, l.counted_by AS by
         FROM stock_count_lines l
         LEFT JOIN storage_locations fl ON fl.id = l.found_location_id
        WHERE l.stock_count_id = $1
          AND ${unit === null ? 'l.blood_unit_id IS NULL AND l.scanned_identifier = $2' : 'l.blood_unit_id = $2'}`,
      [count.id, unit === null ? unitNumber : unit.id],
    );
    const before = earlier.rows[0];
    if (before !== undefined) {
      const names = await staffNames(tx, [before.by]);
      throw new ConflictError(
        'UNIT_ALREADY_COUNTED',
        `${unitNumber} was already counted${before.found === null ? '' : ` in ${before.found}`} by ${nameOf(names, before.by) ?? 'someone'}.`,
        {
          details: {
            requiredAction:
              before.found !== null && before.found !== found.name
                ? 'It was scanned somewhere else before. Tell the quality officer: one bag cannot be in two places.'
                : 'Count the next bag.',
          },
        },
      );
    }

    const outcome = classifyScan(
      unit === null ? null : { status: unit.status, recordedPath: unit.location_path },
      found.path,
    );
    const storageProblem =
      unit !== null && CUSTODY_STATUSES.has(unit.status)
        ? storageProblemAt(found, {
            status: unit.status,
            productName: unit.product_name,
            productMinC: unit.product_min_c,
            productMaxC: unit.product_max_c,
          })
        : null;
    const guidance = guidanceFor(outcome, {
      unitNumber,
      status: unit?.status ?? null,
      statusLabel: unit === null ? null : UNIT_STATUS_LABELS[unit.status].toLowerCase(),
      recordedLocation: unit?.location_name ?? null,
      foundLocation: found.name,
      storageProblem,
    });

    // Anything but a clean match is explained by the person holding the bag,
    // before it is recorded. Nothing is written until they have.
    if (outcome !== 'matched' && note.length < 10) {
      throw new InvariantViolationError(
        'COUNT_VARIANCE_UNEXPLAINED',
        `${guidance.finding} Nothing was recorded yet.`,
        {
          blockingReasons: [`COUNT_${outcome.toUpperCase()}`],
          requiredAction:
            `${guidance.requiredAction ?? ''} Then describe what you found, in at least 10 characters, and record the scan again.`.trim(),
          extra: { outcome, finding: guidance.finding, actionForBag: guidance.requiredAction },
        },
      );
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO stock_count_lines
         (stock_count_id, blood_unit_id, scanned_identifier, expected_location_id,
          found_location_id, expected_status, outcome, variance_detail, counted_by)
       VALUES ($1, $2, $3, $4, $5, $6::unit_status, $7, $8, $9)
       RETURNING id`,
      [
        count.id,
        unit?.id ?? null,
        unitNumber,
        unit?.location_id ?? null,
        found.id,
        unit?.status ?? null,
        outcome,
        note === '' ? null : note,
        ctx.userId,
      ],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('stock count line insert returned no row');

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'stock_count.scan',
      entityType: 'stock_count',
      entityId: count.id,
      entityLabel: count.reference,
      changes: { unitNumber, outcome, location: found.code },
      ...(note === '' ? {} : { reason: note }),
    });
    return { id, outcome, guidance };
  });

  const line = await withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<LineRow>(`${LINE_SELECT} WHERE l.id = $1`, [recorded.id]);
    const row = rows.rows[0];
    if (row === undefined) throw new Error('recorded line not found');
    return lineView(row, await staffNames(tx, [row.counted_by]));
  });

  return {
    outcome: recorded.outcome,
    finding: recorded.guidance.finding,
    requiredAction: recorded.guidance.requiredAction,
    line,
  };
}

// ---------------------------------------------------------------------------
// Complete
// ---------------------------------------------------------------------------

export async function completeCount(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly missingNote?: string | undefined },
): Promise<CountDetail> {
  const facilityId = requireFacility(ctx);
  const note = input.missingNote?.trim() ?? '';

  // A variance opens a quality review, and a review's reference is allocated
  // before the transaction that uses it, like every human-readable number.
  // So look first; the transaction looks again under the count's lock.
  const precheck = await withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const row = await findCountRow(tx, facilityId, ref, false);
    const outstanding = await outstandingUnits(tx, facilityId, row, 1);
    const facility = await loadFacility(tx, facilityId);
    return {
      needsReview:
        outstanding.length > 0 ||
        (row.tally?.unexpected ?? 0) > 0 ||
        (row.tally?.unknown_identifier ?? 0) > 0,
      year: Number(localDate(new Date(), facility.timezone).slice(0, 4)),
    };
  });
  const reviewReference = precheck.needsReview
    ? formatReference(
        'QR',
        precheck.year,
        await allocateSerial(deps.db, ctx, facilityId, 'quality_review', String(precheck.year)),
      )
    : null;

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const count = await findCountRow(tx, facilityId, ref, true);
    assertOpen(count);

    const outstanding = await outstandingUnits(tx, facilityId, count, null);
    if (outstanding.length > 0 && note.length < 10) {
      const listed = outstanding.slice(0, 20).map((u) => u.unit_number);
      throw new InvariantViolationError(
        'COUNT_VARIANCE_UNEXPLAINED',
        `${String(outstanding.length)} bag${outstanding.length === 1 ? '' : 's'} the record places in this area ${outstanding.length === 1 ? 'was' : 'were'} not scanned.`,
        {
          blockingReasons:
            outstanding.length > 20
              ? [...listed, `and ${String(outstanding.length - 20)} more`]
              : listed,
          requiredAction:
            'Look for them first. If they cannot be found, describe the search in at least 10 characters and complete again: each will be withdrawn from stock into quarantine, location unknown, until it is found.',
        },
      );
    }

    const expectedInArea = await custodyInArea(tx, facilityId, count);

    let withdrawn = 0;
    for (const candidate of outstanding) {
      // Re-read under the unit's lock: between the list and now it may have
      // been issued or moved, and a count must not withdraw a bag that
      // legitimately left.
      const unit = await findUnit(tx, facilityId, candidate.id, { lock: true });
      if (!CUSTODY_STATUSES.has(unit.status)) continue;

      const to: UnitStatus = WITHDRAWN_WHEN_MISSING.has(unit.status) ? 'quarantined' : unit.status;
      await assertTransition(tx, ctx, unit, to, 'count_adjust', 'withdrawn after a stock count');
      const detail = `Not found at stock count ${count.reference}: ${note}`;

      await tx.query(
        `INSERT INTO stock_count_lines
           (stock_count_id, blood_unit_id, scanned_identifier, expected_location_id,
            found_location_id, expected_status, outcome, variance_detail, counted_by)
         VALUES ($1, $2, NULL, $3, NULL, $4::unit_status, 'missing', $5, $6)`,
        [count.id, unit.id, unit.locationId, unit.status, note, ctx.userId],
      );
      // Location cleared and marked as lost by this count (0016 section F).
      // A bag already lost at an earlier count keeps the first count's mark:
      // that is when it was last known to be somewhere.
      await tx.query(
        `UPDATE blood_units
            SET status = $2::unit_status, location_id = NULL,
                location_unknown_since = coalesce(location_unknown_since, now()),
                location_unknown_count_id = coalesce(location_unknown_count_id, $6),
                quarantined_at = CASE WHEN $3 THEN now() ELSE quarantined_at END,
                quarantine_reason = CASE WHEN $3 THEN $4 ELSE quarantine_reason END,
                updated_by = $5
          WHERE id = $1`,
        [unit.id, to, to !== unit.status, detail, ctx.userId, count.id],
      );
      await recordMovement(tx, ctx, {
        unitId: unit.id,
        facilityId,
        kind: 'count_adjust',
        statusBefore: unit.status,
        statusAfter: to,
        locationBefore: unit.locationId,
        locationAfter: null,
        reasonDetail: detail,
        stockCountId: count.id,
      });
      await writeAudit(tx, ctx, {
        action: 'state_change',
        actionName: 'unit.count.not_found',
        entityType: 'blood_unit',
        entityId: unit.id,
        entityLabel: unit.unitNumber,
        stateBefore: unit.status,
        stateAfter: to,
        changes: { stockCount: count.reference, withdrawnFromStock: to !== unit.status },
        reason: note,
      });
      if (to !== unit.status) withdrawn += 1;
    }

    const outcomes = await tx.query<{ outcome: LineOutcome }>(
      `SELECT outcome FROM stock_count_lines WHERE stock_count_id = $1`,
      [count.id],
    );
    const lineOutcomes = outcomes.rows.map((r) => r.outcome);
    const totals = countTotals(expectedInArea, lineOutcomes);
    const missing = lineOutcomes.filter((o) => o === 'missing').length;
    const unexpected = lineOutcomes.filter(
      (o) => o === 'unexpected' || o === 'unknown_identifier',
    ).length;

    await tx.query(
      `UPDATE stock_counts
          SET status = 'pending_reconciliation', completed_at = now(), completed_by = $2,
              expected_count = $3, counted_count = $4, variance_count = $5
        WHERE id = $1`,
      [count.id, ctx.userId, totals.expected, totals.counted, totals.variance],
    );
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'stock_count.complete',
      entityType: 'stock_count',
      entityId: count.id,
      entityLabel: count.reference,
      stateBefore: 'in_progress',
      stateAfter: 'pending_reconciliation',
      changes: { ...totals, missing, withdrawnFromStock: withdrawn, unexpected },
      ...(note === '' ? {} : { reason: note }),
    });

    if (missing > 0 || unexpected > 0) {
      if (reviewReference === null) {
        // A bag was scanned between the look and the lock. Nothing is lost:
        // the transaction rolls back and the next attempt allocates a review.
        throw new ConflictError(
          'CONCURRENT_MODIFICATION',
          'The count changed while it was being completed.',
          { details: { retryable: true, requiredAction: 'Complete the count again.' } },
        );
      }
      await raiseQualityReview(tx, {
        facilityId,
        reference: reviewReference,
        triggerType: 'stock_variance',
        severity: withdrawn > 0 || unexpected > 0 ? 'high' : 'medium',
        entityType: 'stock_count',
        entityId: count.id,
        triggeredBy: ctx.userId,
        detail: `Stock count ${count.reference}: ${String(missing)} expected bag(s) not found (${String(withdrawn)} withdrawn from issuable stock), ${String(unexpected)} bag(s) on the shelf that the record does not hold as stock.`,
      });
    }

    return count.id;
  });

  return getCount(deps, ctx, id);
}

// ---------------------------------------------------------------------------
// Reconcile, abandon
// ---------------------------------------------------------------------------

/** Accept the variance report, with a reason, as someone who did not count (SOD-10). */
export async function reconcileCount(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<CountDetail> {
  const facilityId = requireFacility(ctx);
  // inventory:count:reconcile is reason-requiring: authorization has already
  // refused a missing or trivial one.
  const reason = ctx.reason ?? '';

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const count = await findCountRow(tx, facilityId, ref, true);
    if (count.status !== 'pending_reconciliation') {
      throw new InvariantViolationError(
        'STOCK_COUNT_NOT_OPEN',
        `Stock count ${count.reference} is ${count.status.replace(/_/g, ' ')}, not awaiting reconciliation.`,
        {
          blockingReasons: [`COUNT_${count.status.toUpperCase()}`],
          requiredAction:
            count.status === 'in_progress'
              ? 'Complete the count first.'
              : 'Nothing to do: this count is closed.',
        },
      );
    }
    assertCountReconcilerIndependent(ctx, count.started_by, [
      ...(count.counters ?? []),
      ...(count.completed_by === null ? [] : [count.completed_by]),
    ]);

    await tx.query(
      `UPDATE stock_counts
          SET status = 'reconciled', reconciled_at = now(), reconciled_by = $2,
              reconciliation_note = $3
        WHERE id = $1`,
      [count.id, ctx.userId, reason],
    );
    await writeAudit(tx, ctx, {
      action: 'authorise',
      actionName: 'stock_count.reconcile',
      entityType: 'stock_count',
      entityId: count.id,
      entityLabel: count.reference,
      stateBefore: 'pending_reconciliation',
      stateAfter: 'reconciled',
      changes: {
        expected: count.expected_count,
        counted: count.counted_count,
        variance: count.variance_count,
      },
      reason,
    });
    return count.id;
  });

  return getCount(deps, ctx, id);
}

/** Stop a count without completing it. Its lines stay, as evidence; no unit is touched. */
export async function abandonCount(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly reason: string },
): Promise<CountDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const count = await findCountRow(tx, facilityId, ref, true);
    assertOpen(count);
    await tx.query(
      `UPDATE stock_counts
          SET status = 'abandoned', abandoned_at = now(), abandoned_by = $2, abandon_reason = $3
        WHERE id = $1`,
      [count.id, ctx.userId, input.reason],
    );
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'stock_count.abandon',
      entityType: 'stock_count',
      entityId: count.id,
      entityLabel: count.reference,
      stateBefore: 'in_progress',
      stateAfter: 'abandoned',
      reason: input.reason,
    });
    return count.id;
  });

  return getCount(deps, ctx, id);
}
