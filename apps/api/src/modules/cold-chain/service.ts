/**
 * Cold chain (M4, FR-INV-06/07): temperature readings, excursions, and the
 * review that decides what happens to every unit an excursion touched.
 *
 * When a reading falls outside a device's range, an excursion opens and every
 * unit then in that device — or on a shelf inside it — is recorded against it
 * with no disposition. Those units are HELD: the release gate, a reservation
 * and an issue all refuse them (0012, section E) until a holder of
 * temperature:excursion:review records, for each one, retained, quarantined
 * pending tests, or discarded. The excursion cannot close until every one has
 * a disposition — checked here and again by trigger.
 *
 * Nothing is auto-quarantined: quarantine is physical, and moving bags is
 * something a person does.
 */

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
import { recordMovement } from '../../db/ledger.js';
import { allocateSerial, formatReference } from '../../db/sequences.js';
import * as inventory from '../inventory/service.js';
import {
  assertStorageSuits,
  findLocation,
  nameOf,
  staffNames,
  type ModuleDeps,
} from '../shared.js';
import { assertTransition, findUnit } from '../units/lifecycle.js';
import { assessReading, excursionSeverity, minutesBetween, readingTimeProblem } from './domain.js';

interface DeviceRow {
  id: string;
  code: string;
  name: string;
  path: string;
  kind: string;
  temp_min_c: string | null;
  temp_max_c: string | null;
}

async function findDevice(
  tx: Queryable,
  facilityId: string,
  id: string,
  options: { readonly lock?: boolean } = {},
): Promise<DeviceRow & { min: number; max: number }> {
  // Locked for a reading, so a unit being placed into the device at the same
  // instant waits for it (migration 0014, rule C) and a second reading cannot
  // open a second excursion alongside this one. NO KEY UPDATE, so foreign-key
  // checks against the device row are not blocked.
  const result = await tx.query<DeviceRow>(
    `SELECT id, code, name, path, kind::text AS kind, temp_min_c::text AS temp_min_c, temp_max_c::text AS temp_max_c
       FROM storage_locations WHERE id = $1 AND facility_id = $2${options.lock === true ? ' FOR NO KEY UPDATE' : ''}`,
    [id, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined)
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That storage location does not exist here.');
  if (row.kind !== 'device' || row.temp_min_c === null || row.temp_max_c === null) {
    throw new ValidationError(`${row.name} is not a temperature-controlled device.`, {
      fieldErrors: {
        locationId: ['record readings against the fridge, freezer or agitator itself'],
      },
    });
  }
  return { ...row, min: Number(row.temp_min_c), max: Number(row.temp_max_c) };
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

export interface ReadingOutcome {
  readonly reading: {
    readonly id: string;
    readonly temperatureC: string;
    readonly recordedAt: string;
    readonly outOfRange: boolean;
  };
  readonly range: { readonly minC: string; readonly maxC: string };
  /** The excursion this reading opened or extended, if any. */
  readonly excursion: {
    readonly id: string;
    readonly reference: string;
    readonly opened: boolean;
    readonly unitsHeld: number;
  } | null;
}

export async function recordReading(
  deps: ModuleDeps,
  ctx: RequestContext,
  locationId: string,
  input: {
    readonly temperatureC: string;
    readonly recordedAt?: string | undefined;
    readonly notes?: string | undefined;
  },
): Promise<ReadingOutcome> {
  const facilityId = requireFacility(ctx);
  const recordedAt = input.recordedAt === undefined ? new Date() : new Date(input.recordedAt);
  const problem = readingTimeProblem(recordedAt, new Date());
  if (problem !== null)
    throw new ValidationError(problem, { fieldErrors: { recordedAt: [problem] } });

  const temperature = Number(input.temperatureC);

  // An out-of-range reading may open an excursion, which needs a reference.
  // It is allocated before the transaction like every human-readable number;
  // if the excursion turns out to be open already, the number is a gap.
  const device = await withReadOnlyTransaction(deps.db, ctx, (tx) =>
    findDevice(tx, facilityId, locationId),
  );
  const outOfRange = assessReading(temperature, device.min, device.max).outOfRange;
  const year = recordedAt.getUTCFullYear();
  const reference = outOfRange
    ? formatReference(
        'EXC',
        year,
        await allocateSerial(deps.db, ctx, facilityId, 'excursion', String(year)),
      )
    : null;

  return withTransaction(deps.db, ctx, async (tx) => {
    const locked = await findDevice(tx, facilityId, locationId, { lock: true });
    const assessed = assessReading(temperature, locked.min, locked.max);

    const open = await tx.query<{
      id: string;
      reference: string;
      ended_at: string | null;
      started_at: string;
      min_c: string | null;
      max_c: string | null;
    }>(
      `SELECT id, reference, ended_at, started_at, min_temperature_c::text AS min_c, max_temperature_c::text AS max_c
         FROM temperature_excursions
        WHERE location_id = $1 AND status IN ('open', 'under_review') AND ended_at IS NULL
        ORDER BY started_at DESC LIMIT 1
        FOR UPDATE`,
      [locked.id],
    );
    // Only a RUNNING excursion is extended. A device that was read back in
    // range and goes out again is a new exposure, and gets a new excursion:
    // reopening the earlier one would leave its retained units "decided" for
    // an exposure they had not yet had.
    let excursion = open.rows[0] ?? null;
    let opened = false;
    let unitsHeld = 0;

    if (assessed.outOfRange && excursion === null) {
      if (reference === null) throw new Error('an excursion reference was not allocated');
      const created = await tx.query<{
        id: string;
        reference: string;
        ended_at: string | null;
        started_at: string;
        min_c: string | null;
        max_c: string | null;
      }>(
        `INSERT INTO temperature_excursions
           (facility_id, location_id, reference, severity, started_at, min_temperature_c,
            max_temperature_c, detected_by)
         VALUES ($1, $2, $3, $4::severity_level, $5, $6::numeric, $6::numeric, $7)
         RETURNING id, reference, ended_at, started_at, min_temperature_c::text AS min_c,
                   max_temperature_c::text AS max_c`,
        [
          facilityId,
          locked.id,
          reference,
          excursionSeverity(assessed.deviation),
          recordedAt.toISOString(),
          input.temperatureC,
          ctx.userId,
        ],
      );
      excursion = created.rows[0] ?? null;
      opened = true;

      if (excursion !== null) {
        // Every bag in the device or anywhere inside it, in custody.
        const held = await tx.query<{ id: string }>(
          `INSERT INTO excursion_affected_units (excursion_id, blood_unit_id, status_at_exposure)
           SELECT $1, bu.id, bu.status
             FROM blood_units bu JOIN storage_locations sl ON sl.id = bu.location_id
            WHERE sl.facility_id = $2 AND (sl.path = $3 OR sl.path LIKE $3 || '/%')
              AND bu.status IN ('in_preparation', 'quarantined', 'available', 'reserved', 'returned', 'recalled')
           RETURNING id`,
          [excursion.id, facilityId, locked.path],
        );
        unitsHeld = held.rows.length;
        await tx.query(`UPDATE temperature_excursions SET units_affected = $2 WHERE id = $1`, [
          excursion.id,
          unitsHeld,
        ]);
        await writeAudit(tx, ctx, {
          action: 'create',
          actionName: 'temperature.excursion.open',
          entityType: 'temperature_excursion',
          entityId: excursion.id,
          entityLabel: excursion.reference,
          changes: {
            device: locked.code,
            reading: input.temperatureC,
            range: `${locked.temp_min_c ?? '?'}..${locked.temp_max_c ?? '?'}`,
            unitsHeld,
          },
        });
      }
    } else if (excursion !== null) {
      if (assessed.outOfRange) {
        // Still out: extend the worst readings. Units now in the device are
        // recorded as exposed by the reading's trigger (0014, rule B).
        await tx.query(
          `UPDATE temperature_excursions
              SET min_temperature_c = LEAST(min_temperature_c, $2::numeric),
                  max_temperature_c = GREATEST(max_temperature_c, $2::numeric),
                  severity = GREATEST(severity, $3::severity_level)
            WHERE id = $1`,
          [excursion.id, input.temperatureC, excursionSeverity(assessed.deviation)],
        );
      } else {
        // Back in range: the excursion has an end, though not yet a review.
        await tx.query(
          `UPDATE temperature_excursions SET ended_at = $2, duration_minutes = $3 WHERE id = $1`,
          [
            excursion.id,
            recordedAt.toISOString(),
            minutesBetween(excursion.started_at, recordedAt.toISOString()),
          ],
        );
      }
    }

    const linkTo = assessed.outOfRange ? excursion : null;
    const reading = await tx.query<{ id: string }>(
      `INSERT INTO temperature_readings
         (facility_id, location_id, temperature_c, recorded_at, source, recorded_by,
          is_out_of_range, range_min_c, range_max_c, excursion_id, notes)
       VALUES ($1, $2, $3::numeric, $4, 'manual', $5, $6, $7::numeric, $8::numeric, $9, $10)
       RETURNING id::text AS id`,
      [
        facilityId,
        locked.id,
        input.temperatureC,
        recordedAt.toISOString(),
        ctx.userId,
        assessed.outOfRange,
        locked.temp_min_c,
        locked.temp_max_c,
        linkTo?.id ?? null,
        input.notes ?? null,
      ],
    );

    if (linkTo !== null && !opened) {
      // The reading's trigger has just recorded any unit placed since the last
      // one; report what is held now, not what was held when it opened.
      const held = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM excursion_affected_units
          WHERE excursion_id = $1 AND disposition = 'pending'`,
        [linkTo.id],
      );
      unitsHeld = held.rows[0]?.n ?? 0;
    }

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'temperature.record',
      entityType: 'storage_location',
      entityId: locked.id,
      entityLabel: locked.code,
      changes: { temperatureC: input.temperatureC, outOfRange: assessed.outOfRange },
    });

    return {
      reading: {
        id: reading.rows[0]?.id ?? '',
        temperatureC: input.temperatureC,
        recordedAt: recordedAt.toISOString(),
        outOfRange: assessed.outOfRange,
      },
      range: { minC: locked.temp_min_c ?? '', maxC: locked.temp_max_c ?? '' },
      excursion:
        excursion === null
          ? null
          : { id: excursion.id, reference: excursion.reference, opened, unitsHeld },
    };
  });
}

export async function recentReadings(
  deps: ModuleDeps,
  ctx: RequestContext,
  locationId: string,
): Promise<
  Array<{
    readonly id: string;
    readonly temperatureC: string;
    readonly recordedAt: string;
    readonly outOfRange: boolean;
    readonly recordedBy: string | null;
  }>
> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    await findDevice(tx, facilityId, locationId);
    const rows = await tx.query<{
      id: string;
      temperature_c: string;
      recorded_at: string;
      is_out_of_range: boolean;
      recorded_by: string | null;
    }>(
      `SELECT id::text AS id, temperature_c::text AS temperature_c, recorded_at, is_out_of_range, recorded_by
         FROM temperature_readings WHERE location_id = $1 ORDER BY recorded_at DESC LIMIT 96`,
      [locationId],
    );
    const names = await staffNames(
      tx,
      rows.rows.map((r) => r.recorded_by),
    );
    return rows.rows.map((r) => ({
      id: r.id,
      temperatureC: r.temperature_c,
      recordedAt: r.recorded_at,
      outOfRange: r.is_out_of_range,
      recordedBy: nameOf(names, r.recorded_by),
    }));
  });
}

// ---------------------------------------------------------------------------
// Excursions
// ---------------------------------------------------------------------------

export interface ExcursionSummary {
  readonly id: string;
  readonly reference: string;
  readonly location: { readonly id: string; readonly code: string; readonly name: string };
  readonly status: string;
  readonly severity: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly minTemperatureC: string | null;
  readonly maxTemperatureC: string | null;
  readonly durationMinutes: number | null;
  readonly unitsAffected: number;
  readonly unitsPending: number;
  readonly unitsDiscarded: number;
  readonly detectedBy: string | null;
  readonly reviewedBy: string | null;
  readonly rootCause: string | null;
  readonly correctiveAction: string | null;
}

interface ExcursionRow {
  id: string;
  reference: string;
  location_id: string;
  location_code: string;
  location_name: string;
  status: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  min_c: string | null;
  max_c: string | null;
  duration_minutes: number | null;
  units_affected: number;
  units_pending: number;
  units_discarded: number;
  detected_by: string | null;
  reviewed_by: string | null;
  root_cause: string | null;
  corrective_action: string | null;
}

const EXCURSION_COLUMNS = `
  te.id, te.reference, te.location_id, sl.code AS location_code, sl.name AS location_name,
  te.status::text AS status, te.severity::text AS severity, te.started_at, te.ended_at,
  te.min_temperature_c::text AS min_c, te.max_temperature_c::text AS max_c, te.duration_minutes,
  te.units_affected,
  (SELECT count(*)::int FROM excursion_affected_units WHERE excursion_id = te.id AND disposition = 'pending') AS units_pending,
  (SELECT count(*)::int FROM excursion_affected_units WHERE excursion_id = te.id AND disposition = 'discarded') AS units_discarded,
  te.detected_by, te.reviewed_by, te.root_cause, te.corrective_action`;

function excursionView(row: ExcursionRow, names: ReadonlyMap<string, string>): ExcursionSummary {
  return {
    id: row.id,
    reference: row.reference,
    location: { id: row.location_id, code: row.location_code, name: row.location_name },
    status: row.status,
    severity: row.severity,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    minTemperatureC: row.min_c,
    maxTemperatureC: row.max_c,
    durationMinutes: row.duration_minutes,
    unitsAffected: row.units_affected,
    unitsPending: row.units_pending,
    unitsDiscarded: row.units_discarded,
    detectedBy: nameOf(names, row.detected_by),
    reviewedBy: nameOf(names, row.reviewed_by),
    rootCause: row.root_cause,
    correctiveAction: row.corrective_action,
  };
}

export async function listExcursions(
  deps: ModuleDeps,
  ctx: RequestContext,
  query: { readonly open?: boolean | undefined },
): Promise<ExcursionSummary[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<ExcursionRow>(
      `SELECT ${EXCURSION_COLUMNS}
         FROM temperature_excursions te JOIN storage_locations sl ON sl.id = te.location_id
        WHERE te.facility_id = $1 ${query.open === true ? "AND te.status IN ('open', 'under_review')" : ''}
        ORDER BY te.started_at DESC LIMIT 200`,
      [facilityId],
    );
    const names = await staffNames(
      tx,
      rows.rows.flatMap((r) => [r.detected_by, r.reviewed_by]),
    );
    return rows.rows.map((r) => excursionView(r, names));
  });
}

export interface ExcursionDetail extends ExcursionSummary {
  readonly units: Array<{
    readonly unitId: string;
    readonly unitNumber: string;
    readonly productName: string;
    readonly statusAtExposure: string;
    readonly currentStatus: string;
    readonly disposition: string;
    readonly dispositionBy: string | null;
    readonly dispositionAt: string | null;
    readonly dispositionReason: string | null;
  }>;
}

async function loadExcursion(
  tx: Queryable,
  facilityId: string,
  id: string,
  lock = false,
): Promise<ExcursionRow> {
  const result = await tx.query<ExcursionRow>(
    `SELECT ${EXCURSION_COLUMNS}
       FROM temperature_excursions te JOIN storage_locations sl ON sl.id = te.location_id
      WHERE te.id = $1 AND te.facility_id = $2 ${lock ? 'FOR UPDATE OF te' : ''}`,
    [id, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined)
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That excursion is not on record here.');
  return row;
}

async function excursionDetail(
  tx: Queryable,
  facilityId: string,
  id: string,
): Promise<ExcursionDetail> {
  const row = await loadExcursion(tx, facilityId, id);
  const units = await tx.query<{
    unit_id: string;
    unit_number: string;
    product_name: string;
    status_at_exposure: string;
    current_status: string;
    disposition: string;
    disposition_by: string | null;
    disposition_at: string | null;
    disposition_reason: string | null;
  }>(
    `SELECT bu.id AS unit_id, bu.unit_number, bp.name AS product_name,
            eau.status_at_exposure::text AS status_at_exposure, bu.status::text AS current_status,
            eau.disposition, eau.disposition_by, eau.disposition_at, eau.disposition_reason
       FROM excursion_affected_units eau
       JOIN blood_units bu ON bu.id = eau.blood_unit_id
       JOIN blood_products bp ON bp.id = bu.blood_product_id
      WHERE eau.excursion_id = $1
      ORDER BY eau.disposition = 'pending' DESC, bu.unit_number`,
    [row.id],
  );
  const names = await staffNames(tx, [
    row.detected_by,
    row.reviewed_by,
    ...units.rows.map((u) => u.disposition_by),
  ]);
  return {
    ...excursionView(row, names),
    units: units.rows.map((u) => ({
      unitId: u.unit_id,
      unitNumber: u.unit_number,
      productName: u.product_name,
      statusAtExposure: u.status_at_exposure,
      currentStatus: u.current_status,
      disposition: u.disposition,
      dispositionBy: nameOf(names, u.disposition_by),
      dispositionAt: u.disposition_at,
      dispositionReason: u.disposition_reason,
    })),
  };
}

export async function getExcursion(
  deps: ModuleDeps,
  ctx: RequestContext,
  id: string,
): Promise<ExcursionDetail> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, (tx) => excursionDetail(tx, facilityId, id));
}

export interface DispositionInput {
  readonly disposition: 'retained' | 'quarantined_pending_test' | 'discarded';
  readonly reason: string;
  readonly quarantineLocationId?: string | undefined;
  readonly discardReasonCode?: string | undefined;
}

export async function dispositionUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  excursionId: string,
  unitRef: string,
  input: DispositionInput,
): Promise<ExcursionDetail> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const excursion = await loadExcursion(tx, facilityId, excursionId, true);
    const unit = await findUnit(tx, facilityId, unitRef, { lock: true });
    const affected = await tx.query<{ id: string; disposition: string }>(
      `SELECT id, disposition FROM excursion_affected_units
        WHERE excursion_id = $1 AND blood_unit_id = $2 FOR UPDATE`,
      [excursion.id, unit.id],
    );
    const row = affected.rows[0];
    if (row === undefined) {
      throw new NotFoundError(
        'RESOURCE_NOT_FOUND',
        `Unit ${unit.unitNumber} was not exposed to ${excursion.reference}.`,
      );
    }
    if (row.disposition !== 'pending') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Unit ${unit.unitNumber} already has a disposition: ${row.disposition}.`,
        {
          blockingReasons: ['ALREADY_DISPOSITIONED'],
          requiredAction: 'Nothing to do. A disposition is recorded once.',
        },
      );
    }

    switch (input.disposition) {
      case 'retained':
        break;

      case 'quarantined_pending_test':
        if (unit.status !== 'quarantined') {
          if (input.quarantineLocationId === undefined) {
            throw new ValidationError('Say where the unit is being quarantined.', {
              fieldErrors: {
                quarantineLocationId: ['choose the quarantine store the bag is moved to'],
              },
            });
          }
          await assertTransition(tx, ctx, unit, 'quarantined', 'quarantine', 'quarantined');
          const location = await findLocation(tx, facilityId, input.quarantineLocationId);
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
            [unit.id, `${excursion.reference}: ${input.reason}`, location.id, ctx.userId],
          );
          await recordMovement(tx, ctx, {
            unitId: unit.id,
            facilityId,
            kind: 'quarantine',
            statusBefore: unit.status,
            statusAfter: 'quarantined',
            locationBefore: unit.locationId,
            locationAfter: location.id,
            excursionId: excursion.id,
            reasonDetail: input.reason,
          });
        }
        break;

      case 'discarded':
        // The reviewer decides; a second person still approves the discard
        // itself (SOD-6). Until then the unit stays where it is, held.
        if (!ctx.permissions.has('unit:discard:request')) {
          throw new AuthorizationError(
            'PERMISSION_DENIED',
            'Recording a discard needs unit:discard:request.',
            {
              details: {
                requiredPermissions: ['unit:discard:request'],
                yourRoles: [...ctx.roleKeys],
              },
            },
          );
        }
        await inventory.insertDiscard(tx, ctx, facilityId, unit, {
          reasonCode: input.discardReasonCode ?? 'COLD_CHAIN',
          detail: `${excursion.reference}: ${input.reason}`,
        });
        break;
    }

    await tx.query(
      `UPDATE excursion_affected_units
          SET disposition = $2, disposition_at = now(), disposition_by = $3, disposition_reason = $4
        WHERE id = $1`,
      [row.id, input.disposition, ctx.userId, input.reason],
    );
    await tx.query(
      `UPDATE temperature_excursions SET status = 'under_review' WHERE id = $1 AND status = 'open'`,
      [excursion.id],
    );

    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'temperature.excursion.disposition',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      changes: { excursion: excursion.reference, disposition: input.disposition },
      reason: input.reason,
    });

    return excursionDetail(tx, facilityId, excursion.id);
  });
}

export async function closeExcursion(
  deps: ModuleDeps,
  ctx: RequestContext,
  id: string,
  input: { readonly rootCause: string; readonly correctiveAction: string },
): Promise<ExcursionDetail> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const excursion = await loadExcursion(tx, facilityId, id, true);
    if (excursion.status !== 'open' && excursion.status !== 'under_review') {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `${excursion.reference} is already closed.`,
        {
          blockingReasons: ['EXCURSION_CLOSED'],
          requiredAction: 'Nothing to do.',
        },
      );
    }
    if (excursion.ended_at === null) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `${excursion.location_name} has not been recorded back in range since ${excursion.reference} began.`,
        {
          blockingReasons: ['EXCURSION_ONGOING'],
          requiredAction: 'Record a reading inside the range before closing the excursion.',
        },
      );
    }
    if (excursion.units_pending > 0) {
      const pending = await tx.query<{ unit_number: string }>(
        `SELECT bu.unit_number FROM excursion_affected_units eau JOIN blood_units bu ON bu.id = eau.blood_unit_id
          WHERE eau.excursion_id = $1 AND eau.disposition = 'pending' ORDER BY bu.unit_number`,
        [excursion.id],
      );
      throw new InvariantViolationError(
        'EXCURSION_UNITS_PENDING',
        `${String(excursion.units_pending)} unit(s) exposed to ${excursion.reference} have no disposition.`,
        {
          blockingReasons: pending.rows.map((r) => `PENDING:${r.unit_number}`),
          requiredAction: 'Record retained, quarantined or discarded for each unit, then close.',
        },
      );
    }

    await tx.query(
      `UPDATE temperature_excursions
          SET status = $2::excursion_status, reviewed_at = now(), reviewed_by = $3,
              root_cause = $4, corrective_action = $5, units_discarded = $6
        WHERE id = $1`,
      [
        excursion.id,
        excursion.units_discarded > 0 ? 'closed_units_discarded' : 'closed_acceptable',
        ctx.userId,
        input.rootCause,
        input.correctiveAction,
        excursion.units_discarded,
      ],
    );
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'temperature.excursion.close',
      entityType: 'temperature_excursion',
      entityId: excursion.id,
      entityLabel: excursion.reference,
      stateBefore: excursion.status,
      stateAfter: excursion.units_discarded > 0 ? 'closed_units_discarded' : 'closed_acceptable',
      changes: {
        unitsAffected: excursion.units_affected,
        unitsDiscarded: excursion.units_discarded,
      },
      reason: input.rootCause,
    });

    return excursionDetail(tx, facilityId, excursion.id);
  });
}
