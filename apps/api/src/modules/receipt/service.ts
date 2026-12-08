/**
 * External receipt (M4, FR-RCV): suppliers, consignments, and the units that
 * arrive on them.
 *
 * Booking a consignment in is a CUSTODY act — it records what physically
 * arrived and in what condition — held by unit:receive:external. Trusting it
 * is a different act: releasing its units is unit:release, by a different
 * person (SOD-3, enforced on unit_releases since 0011). A received unit
 * enters quarantine like every other unit, and the release gate's external
 * branch decides when it may leave.
 */

import { parseIdentifier } from '@haemos/contracts';
import { InvariantViolationError, NotFoundError, ValidationError } from '../../core/errors.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { recordMovement } from '../../db/ledger.js';
import {
  assertStorageSuits,
  findLocation,
  isUuid,
  loadFacility,
  nameOf,
  staffNames,
  type ModuleDeps,
} from '../shared.js';
import { findUnit, releaseStatus, type ReleaseStatus } from '../units/lifecycle.js';

const HOUR_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export interface SupplierView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isbt128FacilityCode: string | null;
  readonly status: 'active' | 'suspended' | 'closed';
  readonly licenceNumber: string | null;
  readonly licenceExpiresOn: string | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly contactEmail: string | null;
}

interface SupplierRow {
  id: string;
  code: string;
  name: string;
  isbt128_facility_code: string | null;
  status: 'active' | 'suspended' | 'closed';
  licence_number: string | null;
  licence_expires_on: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
}

const SUPPLIER_COLUMNS = `id, code, name, isbt128_facility_code, status::text AS status, licence_number,
  licence_expires_on, contact_name, contact_phone, contact_email`;

function supplierView(row: SupplierRow): SupplierView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isbt128FacilityCode: row.isbt128_facility_code,
    status: row.status,
    licenceNumber: row.licence_number,
    licenceExpiresOn: row.licence_expires_on,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
  };
}

async function findSupplier(
  tx: Queryable,
  facilityId: string,
  ref: string,
  lock = false,
): Promise<SupplierRow> {
  const byId = isUuid(ref);
  const result = await tx.query<SupplierRow>(
    `SELECT ${SUPPLIER_COLUMNS} FROM external_suppliers
      WHERE facility_id = $1 AND ${byId ? 'id = $2' : 'code = $2'} ${lock ? 'FOR UPDATE' : ''}`,
    [facilityId, byId ? ref : ref.trim().toUpperCase()],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', `No supplier ${ref} is registered here.`);
  }
  return row;
}

export async function listSuppliers(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<SupplierView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<SupplierRow>(
      `SELECT ${SUPPLIER_COLUMNS} FROM external_suppliers WHERE facility_id = $1 ORDER BY name`,
      [facilityId],
    );
    return rows.rows.map(supplierView);
  });
}

export interface SupplierInput {
  readonly code: string;
  readonly name: string;
  readonly isbt128FacilityCode?: string | undefined;
  readonly licenceNumber?: string | undefined;
  readonly licenceExpiresOn?: string | undefined;
  readonly contactName?: string | undefined;
  readonly contactPhone?: string | undefined;
  readonly contactEmail?: string | undefined;
}

export async function registerSupplier(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: SupplierInput,
): Promise<SupplierView> {
  const facilityId = requireFacility(ctx);
  return withTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    if (!facility.receivesExternalUnits) {
      throw new InvariantViolationError(
        'FACILITY_CANNOT_RECEIVE',
        'This facility is not configured to receive units from external suppliers.',
        {
          blockingReasons: ['FACILITY_DOES_NOT_RECEIVE'],
          requiredAction: 'Enable external receipt for the facility first.',
        },
      );
    }
    const inserted = await tx.query<SupplierRow>(
      `INSERT INTO external_suppliers
         (facility_id, code, name, isbt128_facility_code, licence_number, licence_expires_on,
          contact_name, contact_phone, contact_email, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING ${SUPPLIER_COLUMNS}`,
      [
        facilityId,
        input.code.trim().toUpperCase(),
        input.name.trim(),
        input.isbt128FacilityCode?.trim().toUpperCase() ?? null,
        input.licenceNumber ?? null,
        input.licenceExpiresOn ?? null,
        input.contactName ?? null,
        input.contactPhone ?? null,
        input.contactEmail ?? null,
        ctx.userId,
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) throw new Error('supplier insert returned no row');
    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'supplier.register',
      entityType: 'external_supplier',
      entityId: row.id,
      entityLabel: row.code,
      changes: { name: row.name, isbt128FacilityCode: row.isbt128_facility_code },
    });
    return supplierView(row);
  });
}

/**
 * Suspend or reinstate. A suspended supplier's units already in quarantine
 * stay there: the release gate refuses SUPPLIER_NOT_ACTIVE for each of them.
 */
export async function setSupplierStatus(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly status: 'active' | 'suspended'; readonly reason: string },
): Promise<SupplierView> {
  const facilityId = requireFacility(ctx);
  return withTransaction(deps.db, ctx, async (tx) => {
    const row = await findSupplier(tx, facilityId, ref, true);
    if (row.status === input.status) return supplierView(row);
    await tx.query(
      `UPDATE external_suppliers SET status = $2::facility_status, updated_by = $3 WHERE id = $1`,
      [row.id, input.status, ctx.userId],
    );
    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: input.status === 'suspended' ? 'supplier.suspend' : 'supplier.reinstate',
      entityType: 'external_supplier',
      entityId: row.id,
      entityLabel: row.code,
      stateBefore: row.status,
      stateAfter: input.status,
      reason: input.reason,
    });
    return supplierView({ ...row, status: input.status });
  });
}

// ---------------------------------------------------------------------------
// Consignments
// ---------------------------------------------------------------------------

export interface ReceivedUnit {
  readonly id: string;
  readonly unitNumber: string;
  readonly productCode: string;
  readonly status: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly expiresAt: string;
}

export interface ConsignmentView {
  readonly id: string;
  readonly supplier: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly status: string;
  };
  readonly receivedAt: string;
  readonly receivedBy: string | null;
  readonly supplierReference: string;
  readonly documentationReference: string;
  readonly declaredUnitCount: number | null;
  readonly enteredUnitCount: number;
  readonly transportTemperatureC: string | null;
  readonly coldChainAcceptable: boolean;
  readonly coldChainAssessment: string | null;
  readonly notes: string | null;
  readonly units: ReceivedUnit[];
}

interface ConsignmentRow {
  id: string;
  supplier_id: string;
  supplier_code: string;
  supplier_name: string;
  supplier_status: string;
  received_at: string;
  received_by: string;
  supplier_reference: string;
  documentation_reference: string;
  declared_unit_count: number | null;
  transport_temperature_c: string | null;
  cold_chain_acceptable: boolean;
  cold_chain_assessment: string | null;
  notes: string | null;
}

const CONSIGNMENT_COLUMNS = `
  ur.id, ur.supplier_id, es.code AS supplier_code, es.name AS supplier_name,
  es.status::text AS supplier_status, ur.received_at, ur.received_by, ur.supplier_reference,
  ur.documentation_reference, ur.declared_unit_count,
  ur.transport_temperature_c::text AS transport_temperature_c, ur.cold_chain_acceptable,
  ur.cold_chain_assessment, ur.notes`;

async function consignmentView(tx: Queryable, row: ConsignmentRow): Promise<ConsignmentView> {
  const units = await tx.query<{
    id: string;
    unit_number: string;
    product_code: string;
    status: string;
    abo_group: string | null;
    rh_factor: string | null;
    expires_at: string;
  }>(
    `SELECT bu.id, bu.unit_number, bp.code AS product_code, bu.status::text AS status,
            bu.abo_group::text AS abo_group, bu.rh_factor::text AS rh_factor, bu.expires_at
       FROM blood_units bu JOIN blood_products bp ON bp.id = bu.blood_product_id
      WHERE bu.unit_receipt_id = $1
      ORDER BY bu.created_at`,
    [row.id],
  );
  const names = await staffNames(tx, [row.received_by]);
  return {
    id: row.id,
    supplier: {
      id: row.supplier_id,
      code: row.supplier_code,
      name: row.supplier_name,
      status: row.supplier_status,
    },
    receivedAt: row.received_at,
    receivedBy: nameOf(names, row.received_by),
    supplierReference: row.supplier_reference,
    documentationReference: row.documentation_reference,
    declaredUnitCount: row.declared_unit_count,
    enteredUnitCount: units.rows.length,
    transportTemperatureC: row.transport_temperature_c,
    coldChainAcceptable: row.cold_chain_acceptable,
    coldChainAssessment: row.cold_chain_assessment,
    notes: row.notes,
    units: units.rows.map((u) => ({
      id: u.id,
      unitNumber: u.unit_number,
      productCode: u.product_code,
      status: u.status,
      group:
        u.abo_group === null || u.rh_factor === null ? null : { abo: u.abo_group, rh: u.rh_factor },
      expiresAt: u.expires_at,
    })),
  };
}

async function findConsignment(
  tx: Queryable,
  facilityId: string,
  id: string,
): Promise<ConsignmentRow> {
  const result = await tx.query<ConsignmentRow>(
    `SELECT ${CONSIGNMENT_COLUMNS}
       FROM unit_receipts ur JOIN external_suppliers es ON es.id = ur.supplier_id
      WHERE ur.id = $1 AND ur.facility_id = $2`,
    [id, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined)
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That consignment is not on record here.');
  return row;
}

/** For the inventory module's unit view: where an external unit came from. */
export async function consignmentSummary(
  tx: Queryable,
  facilityId: string,
  receiptId: string,
): Promise<ConsignmentView | null> {
  const result = await tx.query<ConsignmentRow>(
    `SELECT ${CONSIGNMENT_COLUMNS}
       FROM unit_receipts ur JOIN external_suppliers es ON es.id = ur.supplier_id
      WHERE ur.id = $1 AND ur.facility_id = $2`,
    [receiptId, facilityId],
  );
  const row = result.rows[0];
  return row === undefined ? null : consignmentView(tx, row);
}

export async function listConsignments(
  deps: ModuleDeps,
  ctx: RequestContext,
): Promise<ConsignmentView[]> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const rows = await tx.query<ConsignmentRow>(
      `SELECT ${CONSIGNMENT_COLUMNS}
         FROM unit_receipts ur JOIN external_suppliers es ON es.id = ur.supplier_id
        WHERE ur.facility_id = $1
        ORDER BY ur.received_at DESC
        LIMIT 100`,
      [facilityId],
    );
    const out: ConsignmentView[] = [];
    for (const row of rows.rows) out.push(await consignmentView(tx, row));
    return out;
  });
}

export async function getConsignment(
  deps: ModuleDeps,
  ctx: RequestContext,
  id: string,
): Promise<ConsignmentView> {
  const facilityId = requireFacility(ctx);
  return withReadOnlyTransaction(deps.db, ctx, async (tx) =>
    consignmentView(tx, await findConsignment(tx, facilityId, id)),
  );
}

export interface ConsignmentInput {
  readonly supplierId: string;
  readonly supplierReference: string;
  readonly documentationReference: string;
  readonly declaredUnitCount?: number | undefined;
  readonly transportTemperatureC?: string | undefined;
  readonly coldChainAcceptable: boolean;
  readonly coldChainAssessment?: string | undefined;
  readonly notes?: string | undefined;
}

export async function bookConsignment(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: ConsignmentInput,
): Promise<ConsignmentView> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    if (!facility.receivesExternalUnits) {
      throw new InvariantViolationError(
        'FACILITY_CANNOT_RECEIVE',
        'This facility is not configured to receive units from external suppliers.',
        {
          blockingReasons: ['FACILITY_DOES_NOT_RECEIVE'],
          requiredAction: 'Enable external receipt for the facility first.',
        },
      );
    }
    const supplier = await findSupplier(tx, facilityId, input.supplierId);

    // Refusing the cold chain is a judgement that must be written down; the
    // database insists too (unit_receipts_rejection_reasoned).
    if (!input.coldChainAcceptable && (input.coldChainAssessment ?? '').trim().length < 10) {
      throw new ValidationError(
        'A consignment refused on temperature needs a written assessment.',
        {
          fieldErrors: {
            coldChainAssessment: ['record the reading and the state of the coolant and box'],
          },
        },
      );
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO unit_receipts
         (facility_id, supplier_id, received_by, supplier_reference, documentation_reference,
          declared_unit_count, transport_temperature_c, cold_chain_acceptable,
          cold_chain_assessment, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $9, $10)
       RETURNING id`,
      [
        facilityId,
        supplier.id,
        ctx.userId,
        input.supplierReference.trim(),
        input.documentationReference.trim(),
        input.declaredUnitCount ?? null,
        input.transportTemperatureC ?? null,
        input.coldChainAcceptable,
        input.coldChainAssessment ?? null,
        input.notes ?? null,
      ],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('consignment insert returned no row');

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'consignment.book_in',
      entityType: 'unit_receipt',
      entityId: id,
      entityLabel: input.supplierReference,
      changes: {
        supplier: supplier.code,
        documentationReference: input.documentationReference,
        coldChainAcceptable: input.coldChainAcceptable,
        declaredUnitCount: input.declaredUnitCount ?? null,
      },
    });

    return consignmentView(tx, await findConsignment(tx, facilityId, id));
  });
}

// ---------------------------------------------------------------------------
// Units received on a consignment
// ---------------------------------------------------------------------------

export interface ReceiveUnitInput {
  /** As scanned from the supplier's label. */
  readonly unitNumber: string;
  /** The local product this bag is. The mapping is a human judgement. */
  readonly productCode: string;
  /** The supplier's own product code, kept verbatim beside the mapping. */
  readonly supplierProductCode?: string | undefined;
  readonly abo: 'A' | 'B' | 'AB' | 'O';
  readonly rh: 'positive' | 'negative';
  readonly collectedAt: string;
  readonly expiresAt: string;
  readonly volumeMl?: number | undefined;
  /** A quarantine store suiting the product: received units start in quarantine. */
  readonly locationId: string;
}

export async function receiveUnit(
  deps: ModuleDeps,
  ctx: RequestContext,
  consignmentId: string,
  input: ReceiveUnitInput,
): Promise<{
  readonly unitId: string;
  readonly unitNumber: string;
  readonly release: ReleaseStatus;
}> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const consignment = await findConsignment(tx, facilityId, consignmentId);
    const product = await tx.query<{
      id: string;
      code: string;
      name: string;
      shelf_life_hours: number;
      min_c: string;
      max_c: string;
    }>(
      `SELECT id, code, name, shelf_life_hours, storage_temp_min_c::text AS min_c,
              storage_temp_max_c::text AS max_c
         FROM blood_products WHERE facility_id = $1 AND code = $2 AND is_active`,
      [facilityId, input.productCode.trim().toUpperCase()],
    );
    const p = product.rows[0];
    if (p === undefined) {
      throw new ValidationError(`${input.productCode} is not an active product here.`, {
        fieldErrors: { productCode: ['map the bag to a product in the local catalogue'] },
      });
    }

    const unitNumber = input.unitNumber.trim().toUpperCase();
    const collected = Date.parse(input.collectedAt);
    const expires = Date.parse(input.expiresAt);

    if (expires <= Date.now()) {
      throw new InvariantViolationError(
        'UNIT_EXPIRED',
        `${unitNumber} is already past the expiry on its label.`,
        {
          blockingReasons: ['RECEIVED_EXPIRED'],
          requiredAction:
            'Do not take it into stock. Return it to the supplier or request a discard.',
        },
      );
    }
    if (collected >= expires || collected > Date.now()) {
      throw new ValidationError('The collection date must be in the past and before the expiry.', {
        fieldErrors: { collectedAt: ['check the dates against the label'] },
      });
    }
    // A label expiry later than the mapped product's shelf life allows means
    // the mapping is wrong, or the label is: either way, not stock.
    if (expires > collected + p.shelf_life_hours * HOUR_MS) {
      throw new InvariantViolationError(
        'EXPIRY_EXTENSION_FORBIDDEN',
        `${unitNumber}'s label expiry is later than ${p.name} allows from its collection date.`,
        {
          blockingReasons: ['LABEL_EXPIRY_BEYOND_SHELF_LIFE'],
          requiredAction:
            'Check the product mapping and the label. If the label is wrong, quarantine the bag and contact the supplier.',
        },
      );
    }

    const location = await findLocation(tx, facilityId, input.locationId);
    assertStorageSuits(location, { name: p.name, minC: p.min_c, maxC: p.max_c }, 'quarantine');

    // The DIN is the supplier's when the label is ISBT-shaped; otherwise the
    // label number stands for it, as the reverse trace ends at the supplier.
    const parsed = parseIdentifier(unitNumber);
    const din = parsed?.din ?? unitNumber;

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO blood_units
         (facility_id, unit_number, din, origin, unit_receipt_id, supplier_product_code,
          blood_product_id, status, abo_group, rh_factor, volume_ml, collected_at, prepared_at,
          expires_at, location_id, quarantined_at, quarantine_reason, created_by, updated_by)
       VALUES ($1, $2, $3, 'external', $4, $5, $6, 'quarantined', $7::abo_group, $8::rh_factor,
               $9, $10, now(), $11, $12, now(), 'Received; awaiting release checks', $13, $13)
       RETURNING id`,
      [
        facilityId,
        unitNumber,
        din,
        consignment.id,
        input.supplierProductCode ?? null,
        p.id,
        input.abo,
        input.rh,
        input.volumeMl ?? null,
        input.collectedAt,
        input.expiresAt,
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
      reasonDetail: `Received from ${consignment.supplier_name} on ${consignment.supplier_reference}`,
    });
    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'unit.receive_external',
      entityType: 'blood_unit',
      entityId: unitId,
      entityLabel: unitNumber,
      changes: {
        consignment: consignment.supplier_reference,
        supplier: consignment.supplier_code,
        productCode: p.code,
        labelGroup: `${input.abo} ${input.rh}`,
        expiresAt: input.expiresAt,
      },
      stateAfter: 'quarantined',
    });

    const unit = await findUnit(tx, facilityId, unitId, { lock: false });
    return { unitId, unitNumber, release: await releaseStatus(tx, ctx, unit) };
  });
}
