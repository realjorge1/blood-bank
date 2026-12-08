/**
 * Components (M3): preparing units from a donation, labelling them,
 * processing them, and releasing them into stock.
 *
 * Release is the act everything else in this module exists to make safe.
 * The service asks the gate (`app.unit_release_blockers`, the function the
 * transition trigger runs) and refuses in words; checks who is releasing
 * (SOD-3) and refuses in words; and then writes, inside the same transaction,
 * where the trigger asks the gate again and the unit_releases trigger checks
 * SOD-3 again. Three answers to one question, and all three must be yes.
 */

import { formatUnitNumber, parseIdentifier } from '@haemos/contracts';
import { InvariantViolationError, ValidationError } from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { recordMovement } from '../../db/ledger.js';
import * as donations from '../donations/service.js';
import { assertStorageSuits, findLocation, type Finding, type ModuleDeps } from '../shared.js';
import {
  describeReleaseBlocker,
  expiryAfterModification,
  expiryAtPreparation,
  labelMatches,
  MODIFICATION_LABELS,
  type ExpiryAnchor,
  type ModificationKind,
} from '../units/domain.js';
import {
  assertTransition,
  findUnit,
  releaseActBlockers,
  releaseBlockerCodes,
  releaseStatus,
  type ReleaseStatus,
  type UnitRecord,
} from '../units/lifecycle.js';

interface ProductRow {
  id: string;
  code: string;
  name: string;
  component: string;
  shelf_life_hours: number;
  expiry_anchor: ExpiryAnchor;
  min_c: string;
  max_c: string;
  nominal_volume_ml: number | null;
  requires_leucodepletion: boolean;
  is_active: boolean;
}

async function findProduct(tx: Queryable, facilityId: string, code: string): Promise<ProductRow> {
  const result = await tx.query<ProductRow>(
    `SELECT id, code, name, component::text AS component, shelf_life_hours, expiry_anchor,
            storage_temp_min_c::text AS min_c, storage_temp_max_c::text AS max_c,
            nominal_volume_ml, requires_leucodepletion, is_active
       FROM blood_products WHERE facility_id = $1 AND code = $2`,
    [facilityId, code.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined || !row.is_active) {
    throw new ValidationError(`${code} is not an active product at this facility.`, {
      fieldErrors: { productCode: ['choose a product from the catalogue'] },
    });
  }
  return row;
}

export interface UnitOutcome {
  readonly id: string;
  readonly unitNumber: string;
  readonly status: string;
  readonly productCode: string;
  readonly productName: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly expiresAt: string;
  readonly labelPrintedAt: string | null;
  readonly labelVerifiedAt: string | null;
  readonly releasedAt: string | null;
  readonly release: ReleaseStatus;
}

async function outcome(tx: Queryable, ctx: RequestContext, unit: UnitRecord): Promise<UnitOutcome> {
  return {
    id: unit.id,
    unitNumber: unit.unitNumber,
    status: unit.status,
    productCode: unit.productCode,
    productName: unit.productName,
    group:
      unit.aboGroup === null || unit.rhFactor === null
        ? null
        : { abo: unit.aboGroup, rh: unit.rhFactor },
    expiresAt: unit.expiresAt,
    labelPrintedAt: unit.labelPrintedAt,
    labelVerifiedAt: unit.labelVerifiedAt,
    releasedAt: unit.releasedAt,
    release: await releaseStatus(tx, ctx, unit),
  };
}

// ---------------------------------------------------------------------------
// Preparation (FR-CMP-01..03)
// ---------------------------------------------------------------------------

export interface PrepareInput {
  readonly components: ReadonlyArray<{
    readonly productCode: string;
    readonly volumeMl?: number | undefined;
    /** A quarantine store whose temperature suits this product. */
    readonly locationId: string;
  }>;
}

export async function prepareComponents(
  deps: ModuleDeps,
  ctx: RequestContext,
  donationRef: string,
  input: PrepareInput,
): Promise<UnitOutcome[]> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const donation = await donations.lockDonationForTesting(tx, facilityId, donationRef);
    if (!['collected', 'in_processing', 'processed'].includes(donation.status)) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Donation ${donation.din} is ${donation.status.replace(/_/g, ' ')}; components are prepared from a collected donation.`,
        {
          blockingReasons: [`DONATION_${donation.status.toUpperCase()}`],
          requiredAction:
            donation.status === 'in_progress'
              ? 'Complete the collection first.'
              : 'A discarded donation is not processed.',
        },
      );
    }

    const preparedAt = new Date().toISOString();
    const created: UnitOutcome[] = [];

    for (const component of input.components) {
      const product = await findProduct(tx, facilityId, component.productCode);
      const expiry = expiryAtPreparation({
        anchor: product.expiry_anchor,
        shelfLifeHours: product.shelf_life_hours,
        collectedAt: donation.collectionStartedAt,
        preparedAt,
        productName: product.name,
      });
      if (!expiry.ok) {
        throw new InvariantViolationError('ILLEGAL_STATE_TRANSITION', expiry.finding.reason, {
          blockingReasons: [expiry.finding.code],
          requiredAction: expiry.finding.requiredAction,
        });
      }
      if (Date.parse(expiry.expiresAt) <= Date.now()) {
        throw new InvariantViolationError(
          'UNIT_EXPIRED',
          `${product.name} from donation ${donation.din} would already be past its expiry.`,
          {
            blockingReasons: ['EXPIRED_AT_PREPARATION'],
            requiredAction: 'Do not prepare it. Record the donation’s fate for this component.',
          },
        );
      }

      const location = await findLocation(tx, facilityId, component.locationId);
      assertStorageSuits(
        location,
        { name: product.name, minC: product.min_c, maxC: product.max_c },
        'quarantine',
      );

      const unitNumber = formatUnitNumber(donation.din, product.code);
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO blood_units
           (facility_id, unit_number, din, donation_id, blood_product_id, status, abo_group,
            rh_factor, volume_ml, is_leucodepleted, collected_at, prepared_at, expires_at,
            location_id, quarantined_at, quarantine_reason, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, 'quarantined', $6::abo_group, $7::rh_factor, $8, $9, $10,
                 $11, $12, $13, $11, 'Awaiting mandatory testing and release', $14, $14)
         RETURNING id`,
        [
          facilityId,
          unitNumber,
          donation.din,
          donation.id,
          product.id,
          donation.group?.abo ?? null,
          donation.group?.rh ?? null,
          component.volumeMl ?? product.nominal_volume_ml,
          product.requires_leucodepletion,
          donation.collectionStartedAt,
          preparedAt,
          expiry.expiresAt,
          location.id,
          ctx.userId,
        ],
      );
      const unitId = inserted.rows[0]?.id;
      if (unitId === undefined) throw new Error('unit insert returned no row');

      await recordMovement(tx, ctx, {
        unitId,
        facilityId,
        kind: 'create',
        statusBefore: null,
        statusAfter: 'quarantined',
        locationAfter: location.id,
        reasonDetail: `Prepared from donation ${donation.din}`,
      });
      await writeAudit(tx, ctx, {
        action: 'create',
        actionName: 'unit.prepare',
        entityType: 'blood_unit',
        entityId: unitId,
        entityLabel: unitNumber,
        changes: {
          din: donation.din,
          productCode: product.code,
          expiresAt: expiry.expiresAt,
          location: location.code,
        },
        stateAfter: 'quarantined',
      });

      created.push(await outcome(tx, ctx, await findUnit(tx, facilityId, unitId, { lock: false })));
    }

    await donations.markProcessed(tx, ctx, donation.id);
    return created;
  });
}

// ---------------------------------------------------------------------------
// Labels (FR-BAR-05)
// ---------------------------------------------------------------------------

export interface UnitLabel {
  readonly unitNumber: string;
  /** What the barcode encodes: exactly the unit number. */
  readonly barcodeValue: string;
  readonly din: string;
  readonly productCode: string;
  readonly productName: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly collectedAt: string;
  readonly expiresAt: string;
  readonly volumeMl: number | null;
  readonly attributes: readonly string[];
  /** A label for a unit not yet released says so, in words, on the label. */
  readonly quarantined: boolean;
}

const LABELLABLE = new Set(['in_preparation', 'quarantined', 'available', 'reserved']);

export async function printUnitLabel(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<UnitLabel> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    if (!LABELLABLE.has(unit.status)) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        `Unit ${unit.unitNumber} is ${unit.status.replace(/_/g, ' ')} and is not relabelled.`,
        {
          blockingReasons: [`UNIT_${unit.status.toUpperCase()}`],
          requiredAction: 'Nothing to print.',
        },
      );
    }

    // A reprint before release must be verified again: the bag may now carry
    // a different label from the one that was scanned. After release the
    // verification stands (blood_units_released_has_label requires it).
    await tx.query(
      `UPDATE blood_units
          SET label_printed_at = now(),
              label_verified_at = CASE WHEN released_at IS NULL THEN NULL ELSE label_verified_at END,
              updated_by = $2
        WHERE id = $1`,
      [unit.id, ctx.userId],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'label',
      statusBefore: unit.status,
      statusAfter: unit.status,
      locationBefore: unit.locationId,
      locationAfter: unit.locationId,
      reasonDetail: unit.labelPrintedAt === null ? 'Label printed' : 'Label reprinted',
    });
    await writeAudit(tx, ctx, {
      action: 'print',
      actionName: 'unit.label.print',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      changes: { reprint: unit.labelPrintedAt !== null },
    });

    const attributes = [
      ...(unit.isIrradiated ? ['Irradiated'] : []),
      ...(unit.isLeucodepleted ? ['Leucodepleted'] : []),
      ...(unit.isWashed ? ['Washed'] : []),
    ];

    return {
      unitNumber: unit.unitNumber,
      barcodeValue: unit.unitNumber,
      din: unit.din,
      productCode: unit.productCode,
      productName: unit.productName,
      group:
        unit.aboGroup === null || unit.rhFactor === null
          ? null
          : { abo: unit.aboGroup, rh: unit.rhFactor },
      collectedAt: unit.collectedAt,
      expiresAt: unit.expiresAt,
      volumeMl: unit.volumeMl,
      attributes,
      quarantined: unit.releasedAt === null,
    };
  });
}

export async function verifyUnitLabel(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly scanned: string },
): Promise<UnitOutcome> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });

    switch (unit.origin) {
      case 'in_house':
        if (unit.labelPrintedAt === null) {
          throw new InvariantViolationError(
            'LABEL_MISMATCH',
            `No label has been printed for ${unit.unitNumber}.`,
            {
              blockingReasons: ['LABEL_NOT_PRINTED'],
              requiredAction: 'Print the label, fix it to the bag, then scan it.',
            },
          );
        }
        // Our own labels carry a check character: a misread fails here
        // before it is compared with anything.
        if (parseIdentifier(input.scanned)?.kind !== 'unit') {
          throw new InvariantViolationError(
            'LABEL_MISMATCH',
            'The scan is not a valid unit label.',
            {
              blockingReasons: ['SCAN_UNRECOGNISED'],
              requiredAction: 'Scan the label again. If it will not scan, reprint it.',
            },
          );
        }
        break;
      case 'external':
        // The supplier's label: its format is theirs, so the check is the
        // comparison below and nothing else.
        break;
    }

    if (!labelMatches(input.scanned, unit.unitNumber)) {
      throw new InvariantViolationError(
        'LABEL_MISMATCH',
        `The label scanned reads ${input.scanned.trim().toUpperCase()}, but this record is ${unit.unitNumber}.`,
        {
          blockingReasons: ['LABEL_DOES_NOT_MATCH_RECORD'],
          requiredAction:
            'Do not use this bag under this record. Find the right bag, or reprint the label.',
          entity: { type: 'blood_unit', id: unit.id, label: unit.unitNumber },
        },
      );
    }

    await tx.query(
      `UPDATE blood_units SET label_verified_at = now(), updated_by = $2 WHERE id = $1`,
      [unit.id, ctx.userId],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'label',
      statusBefore: unit.status,
      statusAfter: unit.status,
      locationBefore: unit.locationId,
      locationAfter: unit.locationId,
      reasonDetail: 'Label scanned and verified against the record',
    });
    await writeAudit(tx, ctx, {
      action: 'verify',
      actionName: 'unit.label.verify',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
    });

    return outcome(tx, ctx, await findUnit(tx, facilityId, unit.id, { lock: false }));
  });
}

// ---------------------------------------------------------------------------
// Processing (FR-CMP-06)
// ---------------------------------------------------------------------------

export interface ModificationInput {
  readonly kind: ModificationKind;
  readonly performedAt?: string | undefined;
  readonly equipmentId?: string | undefined;
  readonly method?: string | undefined;
  readonly notes?: string | undefined;
}

export interface ModificationOutcome extends UnitOutcome {
  /** Present when the expiry moved: the label on the bag is now wrong. */
  readonly findings: Finding[];
}

export async function recordModification(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: ModificationInput,
): Promise<ModificationOutcome> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    await assertTransition(tx, ctx, unit, unit.status, 'modify', 'processed');

    const performedAt = input.performedAt ?? new Date().toISOString();
    const alreadyApplied =
      (input.kind === 'irradiation' && unit.isIrradiated) ||
      (input.kind === 'leucodepletion' && unit.isLeucodepleted) ||
      (input.kind === 'washing' && unit.isWashed);

    const result = expiryAfterModification({
      kind: input.kind,
      componentClass: unit.componentClass,
      currentExpiry: unit.expiresAt,
      performedAt,
      alreadyApplied,
    });
    if (!result.ok) {
      throw new InvariantViolationError('ILLEGAL_STATE_TRANSITION', result.finding.reason, {
        blockingReasons: [result.finding.code],
        requiredAction: result.finding.requiredAction,
        entity: { type: 'blood_unit', id: unit.id, label: unit.unitNumber },
      });
    }

    await tx.query(
      `INSERT INTO unit_modifications
         (facility_id, blood_unit_id, kind, performed_at, performed_by, equipment_id, method,
          product_before_id, product_after_id, expires_at_before, expires_at_after, notes)
       VALUES ($1, $2, $3::unit_modification_kind, $4, $5, $6, $7, $8, $8, $9, $10, $11)`,
      [
        facilityId,
        unit.id,
        input.kind,
        performedAt,
        ctx.userId,
        input.equipmentId ?? null,
        input.method ?? null,
        unit.productId,
        unit.expiresAt,
        result.expiresAt,
        input.notes ?? null,
      ],
    );

    await tx.query(
      `UPDATE blood_units
          SET expires_at = $2,
              is_irradiated = is_irradiated OR $3,
              is_leucodepleted = is_leucodepleted OR $4,
              is_washed = is_washed OR $5,
              label_verified_at = CASE WHEN $6 AND released_at IS NULL THEN NULL ELSE label_verified_at END,
              updated_by = $7
        WHERE id = $1`,
      [
        unit.id,
        result.expiresAt,
        input.kind === 'irradiation',
        input.kind === 'leucodepletion',
        input.kind === 'washing',
        result.shortened,
        ctx.userId,
      ],
    );

    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'modify',
      statusBefore: unit.status,
      statusAfter: unit.status,
      locationBefore: unit.locationId,
      locationAfter: unit.locationId,
      reasonDetail: `${MODIFICATION_LABELS[input.kind]}${result.shortened ? `; expiry now ${result.expiresAt}` : ''}`,
    });
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'unit.modify',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      changes: { kind: input.kind, expiresBefore: unit.expiresAt, expiresAfter: result.expiresAt },
    });

    const findings: Finding[] = result.shortened
      ? [
          {
            code: 'EXPIRY_SHORTENED',
            reason: `${MODIFICATION_LABELS[input.kind]} shortened the expiry to ${result.expiresAt}; the label on the bag shows the old date.`,
            requiredAction: 'Reprint the label, fix it over the old one, and scan it to verify.',
          },
        ]
      : [];

    const updated = await findUnit(tx, facilityId, unit.id, { lock: false });
    return { ...(await outcome(tx, ctx, updated)), findings };
  });
}

// ---------------------------------------------------------------------------
// Release (SI-1, SOD-3)
// ---------------------------------------------------------------------------

export async function getReleaseStatus(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<UnitOutcome> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) =>
    outcome(tx, ctx, await findUnit(tx, facilityId, ref, { lock: false })),
  );
}

export async function releaseUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly locationId: string },
): Promise<UnitOutcome> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    // Locked first: every check below must see the unit as it is at the
    // moment of the write, not as it was when the screen was drawn.
    const unit = await findUnit(tx, facilityId, ref, { lock: true });
    await assertTransition(tx, ctx, unit, 'available', 'release', 'released into stock');

    const codes = await releaseBlockerCodes(tx, unit.id);
    if (codes.length > 0) {
      const status = await releaseStatus(tx, ctx, unit);
      const blockers =
        status.blockers.length > 0 ? status.blockers : codes.map((c) => describeReleaseBlocker(c));
      throw new InvariantViolationError(
        'RELEASE_GATE_BLOCKED',
        `Unit ${unit.unitNumber} cannot be released: ${blockers.map((b) => b.reason).join(' ')}`,
        {
          blockingReasons: codes,
          requiredAction: blockers.map((b) => b.requiredAction).join(' '),
          entity: { type: 'blood_unit', id: unit.id, label: unit.unitNumber },
          extra: { blockers },
        },
      );
    }

    const notYou = (await releaseActBlockers(tx, ctx, unit)).filter(
      (f) => f.code !== 'PERMISSION_REQUIRED',
    );
    if (notYou.length > 0) {
      throw new InvariantViolationError(
        'SAME_ACTOR_FORBIDDEN',
        notYou.map((f) => f.reason).join(' '),
        {
          blockingReasons: notYou.map((f) => f.code),
          requiredAction:
            notYou[0]?.requiredAction ?? 'Refer the release to another holder of unit:release.',
          entity: { type: 'blood_unit', id: unit.id, label: unit.unitNumber },
        },
      );
    }

    const location = await findLocation(tx, facilityId, input.locationId);
    assertStorageSuits(
      location,
      { name: unit.productName, minC: unit.productMinC, maxC: unit.productMaxC },
      'stock',
    );

    // The evidence as it stood, kept with the decision so an inspector can see
    // what the releaser saw without re-deriving it from data that has moved on.
    const evidence = await tx.query<{
      test_code: string;
      outcome: string;
      group: string | null;
      recorded_by: string | null;
      verified_by: string | null;
    }>(
      `SELECT td.code AS test_code, tr.outcome::text AS outcome,
              CASE WHEN tr.abo_result IS NULL THEN NULL ELSE tr.abo_result::text || ' ' || tr.rh_result::text END AS group,
              tr.recorded_by, tr.verified_by
         FROM test_results tr JOIN test_definitions td ON td.id = tr.test_definition_id
        WHERE (tr.donation_id = $1 OR tr.blood_unit_id = $2) AND tr.verification <> 'amended'
        ORDER BY td.code`,
      [unit.donationId, unit.id],
    );
    const checks = {
      gate: 'app.unit_release_blockers',
      blockers: [],
      origin: unit.origin,
      evaluatedAt: new Date().toISOString(),
      group: { abo: unit.aboGroup, rh: unit.rhFactor },
      results: evidence.rows,
    };

    await tx.query(
      `INSERT INTO unit_releases (facility_id, blood_unit_id, released_by, checks)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [facilityId, unit.id, ctx.userId, JSON.stringify(checks)],
    );
    await tx.query(
      `UPDATE blood_units
          SET status = 'available', released_at = now(), released_by = $2,
              release_checks = $3::jsonb, location_id = $4, updated_by = $2
        WHERE id = $1`,
      [unit.id, ctx.userId, JSON.stringify(checks), location.id],
    );
    await recordMovement(tx, ctx, {
      unitId: unit.id,
      facilityId,
      kind: 'release',
      statusBefore: 'quarantined',
      statusAfter: 'available',
      locationBefore: unit.locationId,
      locationAfter: location.id,
    });
    await writeAudit(tx, ctx, {
      action: 'authorise',
      actionName: 'unit.release',
      entityType: 'blood_unit',
      entityId: unit.id,
      entityLabel: unit.unitNumber,
      stateBefore: 'quarantined',
      stateAfter: 'available',
      changes: { location: location.code, origin: unit.origin, results: evidence.rows.length },
    });

    return outcome(tx, ctx, await findUnit(tx, facilityId, unit.id, { lock: false }));
  });
}
