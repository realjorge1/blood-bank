/**
 * M4 — inventory, cold chain and external receipt. The roadmap's acceptance
 * tests, attempted through the API:
 *
 *  - the expiry sweep transitions units at expiry and writes ledger and audit;
 *  - a quarantined unit must physically sit in a quarantine store;
 *  - an excursion holds affected units and cannot close until each is decided;
 *  - a received unit cannot be released without documentation, an accepted
 *    cold chain and a verified confirmatory group — each refusal naming what
 *    is outstanding — nor with a group that contradicts its label;
 *  - whoever booked a consignment in cannot release its units.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExpirySweep } from '../src/modules/inventory/expiry.js';
import { createHarness, reason, type Harness, type Role } from './support/harness.js';

let h: Harness;
let serial = 0;

beforeAll(async () => {
  h = await createHarness();
}, 240_000);

afterAll(async () => {
  await h.close();
});

const MARKERS = ['HIV_AG_AB', 'HBSAG', 'HCV_AB', 'SYPHILIS', 'MALARIA'] as const;

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details: { blockingReasons: string[]; requiredAction: string };
  };
}
interface UnitDetailBody {
  unit: {
    id: string;
    unitNumber: string;
    status: string;
    location: { code: string } | null;
    heldByExcursion: boolean;
  };
  provenance: {
    origin: string;
    donation?: { din: string; donor: { donorNumber: string } | null } | null;
    consignment?: { supplierReference: string } | null;
  };
  release: { blockers: Array<{ code: string; reason: string }>; releasable: boolean };
  movements: Array<{ kind: string; system: boolean }>;
  excursionHold: { reference: string } | null;
  openDiscard: { id: string } | null;
}

function loc(code: string): string {
  const id = h.locations.get(code);
  if (id === undefined) throw new Error(`no location ${code}`);
  return id;
}

/** A unit through the whole M2/M3 path: quarantined, labelled, tested, verified. */
async function readyUnit(product = 'RBCLR', quarantine = 'QFRIDGE'): Promise<string> {
  serial += 1;
  const donor = await h.as('bb_officer').post<{ donor: { id: string } }>('/donors', {
    givenName: 'Stock',
    familyName: `Unit${String(serial)}`,
    dateOfBirth: '1980-01-01',
    sexAtBirth: 'male',
    nationalId: `INV-${String(serial)}`,
    consentVersion: 'CF-2026-1',
    confirmNotDuplicate: true,
  });
  const donorId = donor.body.donor.id;
  const screening = await h
    .as('bb_officer')
    .post<{ screening: { id: string } }>(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      vitals: { haemoglobinGdl: '14.2' },
      passed: true,
    });
  const donation = await h.as('bb_officer').post<{ id: string }>('/donations', {
    donorId,
    screeningId: screening.body.screening.id,
  });
  await h.as('bb_officer').post(`/donations/${donation.body.id}/complete`, { volumeMl: 450 });

  const ids: string[] = [];
  for (const code of MARKERS) {
    const r = await h.as('lab_scientist').post<{ result: { id: string } }>('/test-results', {
      donationId: donation.body.id,
      testCode: code,
      outcome: 'non_reactive',
    });
    ids.push(r.body.result.id);
  }
  const g = await h.as('lab_scientist').post<{ result: { id: string } }>('/test-results', {
    donationId: donation.body.id,
    testCode: 'ABO_RH',
    grouping: { forwardAbo: 'O', reverseAbo: 'O', rhD: 'positive' },
  });
  ids.push(g.body.result.id);
  for (const id of ids)
    await h.as('bb_admin').post(`/test-results/${id}/verify`, { decision: 'verify' });

  const units = await h
    .as('lab_scientist')
    .post<Array<{ id: string; unitNumber: string }>>(`/donations/${donation.body.id}/components`, {
      components: [{ productCode: product, locationId: loc(quarantine) }],
    });
  const unit = units.body[0];
  if (unit === undefined) throw new Error(JSON.stringify(units.body));
  await h.as('lab_scientist').post(`/units/${unit.id}/label`);
  await h.as('lab_scientist').post(`/units/${unit.id}/label/verify`, { scanned: unit.unitNumber });
  return unit.id;
}

async function releasedUnit(to = 'FRIDGE1'): Promise<string> {
  const id = await readyUnit();
  const res = await h.as('quality_officer').post(`/units/${id}/release`, { locationId: loc(to) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return id;
}

const detail = (id: string, as: Role = 'bb_admin') => h.as(as).get<UnitDetailBody>(`/units/${id}`);

// ---------------------------------------------------------------------------

describe('custody', () => {
  it('lists available stock soonest-expiry first, and shows a unit’s whole story', async () => {
    const id = await releasedUnit();
    const list = await h
      .as('inventory_officer')
      .get<{ data: Array<{ id: string; expiresAt: string }> }>('/units?status=available');
    expect(list.status).toBe(200);
    const expiries = list.body.data.map((u) => Date.parse(u.expiresAt));
    expect([...expiries].sort((a, b) => a - b)).toEqual(expiries);

    const unit = await detail(id);
    expect(unit.body.unit.location?.code).toBe('FRIDGE1');
    expect(unit.body.provenance.origin).toBe('in_house');
    expect(unit.body.provenance.donation?.donor?.donorNumber).toMatch(/^KBB01-D-/);
    expect(unit.body.movements.map((m) => m.kind)).toContain('release');
  });

  it('moves stock between issue fridges, but never into quarantine storage or the wrong temperature', async () => {
    const id = await releasedUnit();
    expect(
      (
        await h
          .as('inventory_officer')
          .post(`/units/${id}/relocate`, { locationId: loc('FRIDGE2') })
      ).status,
    ).toBe(200);

    const intoQuarantine = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/units/${id}/relocate`, { locationId: loc('QFRIDGE') });
    expect(intoQuarantine.status).toBe(422);
    expect(intoQuarantine.body.error.code).toBe('STORAGE_LOCATION_UNSUITABLE');

    const intoFreezer = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/units/${id}/relocate`, { locationId: loc('FREEZER1') });
    expect(intoFreezer.status).toBe(422);
    expect(intoFreezer.body.error.message).toMatch(/kept at 2 to 6 °C/);
  });

  it('quarantines into the quarantine store with a reason, and releases back only through the gate', async () => {
    const id = await releasedUnit();
    const unexplained = await h
      .as('issuing_officer')
      .post(`/units/${id}/quarantine`, { locationId: loc('QFRIDGE') });
    expect(unexplained.status).toBe(400);

    const notQuarantine = await h
      .as('issuing_officer')
      .post<ErrorBody>(
        `/units/${id}/quarantine`,
        { locationId: loc('FRIDGE2') },
        reason('Bag looks discoloured on inspection'),
      );
    expect(notQuarantine.status).toBe(422);
    expect(notQuarantine.body.error.code).toBe('QUARANTINE_LOCATION_REQUIRED');

    const held = await h
      .as('issuing_officer')
      .post<UnitDetailBody>(
        `/units/${id}/quarantine`,
        { locationId: loc('QFRIDGE') },
        reason('Bag looks discoloured on inspection'),
      );
    expect(held.status).toBe(200);
    expect(held.body.unit.status).toBe('quarantined');

    const back = await h
      .as('quality_officer')
      .post(`/units/${id}/release`, { locationId: loc('FRIDGE1') });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
  });

  it('discards only with a second person’s approval (SOD-6)', async () => {
    const id = await releasedUnit();
    const requested = await h
      .as('bb_admin')
      .post<UnitDetailBody>(
        `/units/${id}/discard-requests`,
        { reasonCode: 'LEAK' },
        reason('Port seal leaking onto the shelf'),
      );
    expect(requested.status).toBe(201);
    const discardId = requested.body.openDiscard?.id ?? '';

    const self = await h
      .as('bb_admin')
      .post<ErrorBody>(
        `/discard-requests/${discardId}/approve`,
        {},
        reason('Leak confirmed on inspection'),
      );
    expect(self.status).toBe(422);
    expect(self.body.error.code).toBe('SAME_ACTOR_FORBIDDEN');

    const noAuthority = await h
      .as('lab_scientist')
      .post(`/discard-requests/${discardId}/approve`, {}, reason('Leak confirmed on inspection'));
    expect(noAuthority.status).toBe(403);

    const approved = await h
      .as('quality_officer')
      .post<UnitDetailBody>(
        `/discard-requests/${discardId}/approve`,
        {},
        reason('Leak confirmed on inspection'),
      );
    expect(approved.status).toBe(200);
    expect(approved.body.unit.status).toBe('discarded');
    expect(approved.body.unit.location).toBeNull();
  });

  it('recalls with a reason', async () => {
    const id = await releasedUnit();
    const res = await h
      .as('quality_officer')
      .post<UnitDetailBody>(
        `/units/${id}/recall`,
        {},
        reason('Donor look-back: later donation reactive'),
      );
    expect(res.status).toBe(200);
    expect(res.body.unit.status).toBe('recalled');
  });

  it('sweeps expired stock to expired, as the system, with ledger and audit', async () => {
    const id = await releasedUnit();
    // Shortening expiry is permitted (only extension is refused).
    // (Never before collection: blood_units_expiry_after_collection.)
    await h.sql(
      `UPDATE blood_units SET expires_at = collected_at + interval '1 millisecond' WHERE id = $1`,
      [id],
    );

    const outcome = await runExpirySweep(h.db);
    expect(outcome.expired).toBeGreaterThanOrEqual(1);

    const unit = await detail(id);
    expect(unit.body.unit.status).toBe('expired');
    const sweep = unit.body.movements.find((m) => m.kind === 'expire');
    expect(sweep?.system).toBe(true);

    const audit = await h.sql<{ is_system_generated: boolean }>(
      `SELECT is_system_generated FROM audit_logs WHERE action_name = 'unit.expire' AND entity_id = $1`,
      [id],
    );
    expect(audit[0]?.is_system_generated).toBe(true);
  });
});

describe('cold chain', () => {
  let stock: string;
  let quarantined: string;
  let excursionId: string;

  beforeAll(async () => {
    stock = await releasedUnit('FRIDGE2');
    quarantined = await readyUnit();
  });

  it('records an in-range reading without opening anything', async () => {
    const res = await h
      .as('issuing_officer')
      .post<{ excursion: unknown }>(`/locations/${loc('FRIDGE2')}/temperature-readings`, {
        temperatureC: '4.1',
      });
    expect(res.status).toBe(201);
    expect(res.body.excursion).toBeNull();
  });

  it('opens an excursion on an out-of-range reading and holds every unit in the device', async () => {
    const res = await h
      .as('issuing_officer')
      .post<{ excursion: { id: string; reference: string; opened: boolean; unitsHeld: number } }>(
        `/locations/${loc('FRIDGE2')}/temperature-readings`,
        { temperatureC: '9.6' },
      );
    expect(res.status).toBe(201);
    expect(res.body.excursion.opened).toBe(true);
    expect(res.body.excursion.reference).toMatch(/^EXC-\d{4}-\d{6}$/);
    expect(res.body.excursion.unitsHeld).toBeGreaterThanOrEqual(1);
    excursionId = res.body.excursion.id;

    const unit = await detail(stock);
    expect(unit.body.unit.heldByExcursion).toBe(true);
    expect(unit.body.excursionHold?.reference).toBe(res.body.excursion.reference);
  });

  it('holds a quarantined unit out of release while its excursion is undecided', async () => {
    const q = await h
      .as('issuing_officer')
      .post<{ excursion: { id: string } }>(`/locations/${loc('QFRIDGE')}/temperature-readings`, {
        temperatureC: '8.9',
      });
    const res = await h
      .as('quality_officer')
      .post<ErrorBody>(`/units/${quarantined}/release`, { locationId: loc('FRIDGE1') });
    expect(res.status).toBe(422);
    expect(res.body.error.details.blockingReasons).toContain('TEMPERATURE_EXCURSION_UNRESOLVED');

    // Decide it, end the excursion, and the gate opens again.
    await h
      .as('issuing_officer')
      .post(`/locations/${loc('QFRIDGE')}/temperature-readings`, { temperatureC: '4.0' });
    const decided = await h
      .as('quality_officer')
      .post(`/excursions/${q.body.excursion.id}/units/${quarantined}/disposition`, {
        disposition: 'retained',
        reason: 'Peak 8.9 °C for under 30 minutes; within validated tolerance',
      });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const released = await h
      .as('quality_officer')
      .post(`/units/${quarantined}/release`, { locationId: loc('FRIDGE1') });
    expect(released.status, JSON.stringify(released.body)).toBe(200);
  });

  it('refuses to close while the device is still out of range, or any unit undecided', async () => {
    const ongoing = await h
      .as('quality_officer')
      .post<ErrorBody>(`/excursions/${excursionId}/close`, {
        rootCause: 'Door seal failed overnight',
        correctiveAction: 'Seal replaced',
      });
    expect(ongoing.status).toBe(422);
    expect(ongoing.body.error.details.blockingReasons).toContain('EXCURSION_ONGOING');

    await h
      .as('issuing_officer')
      .post(`/locations/${loc('FRIDGE2')}/temperature-readings`, { temperatureC: '4.3' });
    const pending = await h
      .as('quality_officer')
      .post<ErrorBody>(`/excursions/${excursionId}/close`, {
        rootCause: 'Door seal failed overnight',
        correctiveAction: 'Seal replaced',
      });
    expect(pending.status).toBe(422);
    expect(pending.body.error.code).toBe('EXCURSION_UNITS_PENDING');
  });

  it('lets only a reviewer decide each unit, then closes', async () => {
    const scientist = await h
      .as('lab_scientist')
      .post(`/excursions/${excursionId}/units/${stock}/disposition`, {
        disposition: 'retained',
        reason: 'Within tolerance for the exposure measured',
      });
    expect(scientist.status).toBe(403);

    const excursion = await h
      .as('quality_officer')
      .get<{ units: Array<{ unitId: string }> }>(`/excursions/${excursionId}`);
    for (const u of excursion.body.units) {
      const res = await h
        .as('quality_officer')
        .post(`/excursions/${excursionId}/units/${u.unitId}/disposition`, {
          disposition: 'retained',
          reason: 'Peak 9.6 °C for 40 minutes; within validated tolerance',
        });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }

    const closed = await h
      .as('quality_officer')
      .post<{ status: string }>(`/excursions/${excursionId}/close`, {
        rootCause: 'Door seal failed overnight',
        correctiveAction: 'Seal replaced; door alarm fitted',
      });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('closed_acceptable');
    expect((await detail(stock)).body.unit.heldByExcursion).toBe(false);
  });
});

describe('exposure: no unit sits in an out-of-range device unrecorded', () => {
  // Found by driving the web app end to end (migration 0014). FRIDGE2's
  // excursion above is closed and the fridge back in range when this starts.
  let first: { id: string; reference: string };
  let retained: string;

  beforeAll(async () => {
    retained = await releasedUnit('FRIDGE2');
    const res = await h
      .as('issuing_officer')
      .post<{ excursion: { id: string; reference: string; opened: boolean } }>(
        `/locations/${loc('FRIDGE2')}/temperature-readings`,
        { temperatureC: '9.1' },
      );
    expect(res.body.excursion.opened, JSON.stringify(res.body)).toBe(true);
    first = res.body.excursion;
  });

  it('refuses to release a unit into a device whose excursion is still running', async () => {
    const id = await readyUnit();
    const res = await h
      .as('quality_officer')
      .post<ErrorBody>(`/units/${id}/release`, { locationId: loc('FRIDGE2') });
    expect(res.status).toBe(422);
    expect(res.body.error.details.blockingReasons).toContain('DEVICE_EXCURSION_RUNNING');
    expect(res.body.error.message).toContain(first.reference);
  });

  it('refuses to move a unit into it', async () => {
    const id = await releasedUnit('FRIDGE1');
    const res = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/units/${id}/relocate`, { locationId: loc('FRIDGE2') });
    expect(res.status).toBe(422);
    expect(res.body.error.details.blockingReasons).toContain('DEVICE_EXCURSION_RUNNING');
    expect((await detail(id)).body.unit.location?.code).toBe('FRIDGE1');
  });

  it('refuses it in the database too, whatever code path tries', async () => {
    const id = await releasedUnit('FRIDGE1');
    await expect(
      h.sql(`UPDATE blood_units SET location_id = $2 WHERE id = $1`, [id, loc('FRIDGE2')]),
    ).rejects.toThrow(/running/);
  });

  it('opens a NEW excursion when a device back in range goes out again, and holds what was added', async () => {
    await h
      .as('issuing_officer')
      .post(`/locations/${loc('FRIDGE2')}/temperature-readings`, { temperatureC: '4.2' });
    const decided = await h
      .as('quality_officer')
      .post(`/excursions/${first.id}/units/${retained}/disposition`, {
        disposition: 'retained',
        reason: 'Peak 9.1 °C for under 20 minutes; within validated tolerance',
      });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);

    // In range again, so a unit may go in.
    const added = await releasedUnit('FRIDGE2');

    const again = await h
      .as('issuing_officer')
      .post<{ excursion: { id: string; reference: string; opened: boolean; unitsHeld: number } }>(
        `/locations/${loc('FRIDGE2')}/temperature-readings`,
        { temperatureC: '10.4' },
      );
    expect(again.body.excursion.opened).toBe(true);
    expect(again.body.excursion.reference).not.toBe(first.reference);

    // Both are held by the new exposure — including the one retained after
    // the first, whose decision covered only the first.
    for (const id of [added, retained]) {
      const unit = await detail(id);
      expect(unit.body.unit.heldByExcursion, id).toBe(true);
      expect(unit.body.excursionHold?.reference).toBe(again.body.excursion.reference);
    }
  });
});

describe('units received from a supplier (FR-RCV)', () => {
  let supplierId: string;
  let consignmentId: string;

  beforeAll(async () => {
    const supplier = await h.as('bb_admin').post<{ id: string }>('/suppliers', {
      code: 'NBTS',
      name: 'National Blood Transfusion Service',
      isbt128FacilityCode: 'W1234',
    });
    expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
    supplierId = supplier.body.id;

    const consignment = await h.as('inventory_officer').post<{ id: string }>('/consignments', {
      supplierId,
      supplierReference: 'DN-2026-0042',
      documentationReference: 'REL-2026-0042',
      declaredUnitCount: 3,
      transportTemperatureC: '4.5',
      coldChainAcceptable: true,
    });
    expect(consignment.status, JSON.stringify(consignment.body)).toBe(201);
    consignmentId = consignment.body.id;
  });

  const collected = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();

  const receive = (unitNumber: string, abo = 'A', rh = 'positive') =>
    h
      .as('inventory_officer')
      .post<{ unitId: string; release: { blockers: Array<{ code: string }> } } & ErrorBody>(
        `/consignments/${consignmentId}/units`,
        {
          unitNumber,
          productCode: 'RBCLR',
          supplierProductCode: 'E0336V00',
          abo,
          rh,
          collectedAt: collected,
          expiresAt: expires,
          locationId: loc('QFRIDGE'),
        },
      );

  it('refuses a consignment refused on temperature without a written assessment', async () => {
    const res = await h.as('inventory_officer').post('/consignments', {
      supplierId,
      supplierReference: 'DN-2026-0043',
      documentationReference: 'REL-2026-0043',
      coldChainAcceptable: false,
    });
    expect(res.status).toBe(400);
  });

  it('refuses a label whose expiry is beyond the product’s shelf life', async () => {
    const res = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/consignments/${consignmentId}/units`, {
        unitNumber: 'W123426100001',
        productCode: 'RBCLR',
        abo: 'A',
        rh: 'positive',
        collectedAt: collected,
        expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        locationId: loc('QFRIDGE'),
      });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('EXPIRY_EXTENSION_FORBIDDEN');
  });

  it('receives into quarantine and names everything outstanding', async () => {
    const res = await receive('W123426100002');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const codes = res.body.release.blockers.map((b) => b.code);
    expect(codes).toContain('LABEL_NOT_VERIFIED');
    expect(codes).toContain('GROUP_CONFIRMATION_MISSING');
  });

  it('releases once the label is scanned and a second scientist verifies the confirmatory group — but not by whoever booked it in', async () => {
    const received = await receive('W123426100003');
    const unitId = received.body.unitId;

    expect(
      (
        await h
          .as('inventory_officer')
          .post(`/units/${unitId}/label/verify`, { scanned: 'w123426100003' })
      ).status,
    ).toBe(200);
    const confirm = await h.as('lab_scientist').post<{ result: { id: string } }>('/test-results', {
      unitId,
      testCode: 'ABO_RH_CONFIRM',
      grouping: { forwardAbo: 'A', reverseAbo: null, rhD: 'positive' },
    });
    expect(confirm.status, JSON.stringify(confirm.body)).toBe(201);

    const unverified = await h.as('quality_officer').get<UnitDetailBody>(`/units/${unitId}`);
    expect(unverified.body.release.blockers.map((b) => b.code)).toContain(
      'GROUP_CONFIRMATION_AWAITING_VERIFICATION',
    );

    await h
      .as('bb_admin')
      .post(`/test-results/${confirm.body.result.id}/verify`, { decision: 'verify' });

    const released = await h
      .as('quality_officer')
      .post<UnitDetailBody & { status: string }>(`/units/${unitId}/release`, {
        locationId: loc('FRIDGE1'),
      });
    expect(released.status, JSON.stringify(released.body)).toBe(200);

    const unit = await detail(unitId);
    expect(unit.body.provenance.origin).toBe('external');
    expect(unit.body.provenance.consignment?.supplierReference).toBe('DN-2026-0042');
  });

  it('refuses release of a unit whose confirmatory group contradicts its label', async () => {
    const received = await receive('W123426100004', 'A', 'positive');
    const unitId = received.body.unitId;
    await h
      .as('inventory_officer')
      .post(`/units/${unitId}/label/verify`, { scanned: 'W123426100004' });
    const confirm = await h.as('lab_scientist').post<{ result: { id: string } }>('/test-results', {
      unitId,
      testCode: 'ABO_RH_CONFIRM',
      grouping: { forwardAbo: 'O', reverseAbo: null, rhD: 'negative' },
    });
    await h
      .as('bb_admin')
      .post(`/test-results/${confirm.body.result.id}/verify`, { decision: 'verify' });

    const res = await h
      .as('quality_officer')
      .post<ErrorBody>(`/units/${unitId}/release`, { locationId: loc('FRIDGE1') });
    expect(res.status).toBe(422);
    expect(res.body.error.details.blockingReasons).toContain('GROUP_CONFIRMATION_DISCREPANT');
  });

  it('refuses release by the person who booked the consignment in (SOD-3)', async () => {
    // bb_admin books this one in, then tries to release a unit from it.
    const consignment = await h.as('bb_admin').post<{ id: string }>('/consignments', {
      supplierId,
      supplierReference: 'DN-2026-0050',
      documentationReference: 'REL-2026-0050',
      coldChainAcceptable: true,
    });
    const received = await h
      .as('bb_admin')
      .post<{ unitId: string }>(`/consignments/${consignment.body.id}/units`, {
        unitNumber: 'W123426100005',
        productCode: 'RBCLR',
        abo: 'B',
        rh: 'negative',
        collectedAt: collected,
        expiresAt: expires,
        locationId: loc('QFRIDGE'),
      });
    const unitId = received.body.unitId;
    await h.as('bb_admin').post(`/units/${unitId}/label/verify`, { scanned: 'W123426100005' });
    const confirm = await h.as('lab_scientist').post<{ result: { id: string } }>('/test-results', {
      unitId,
      testCode: 'ABO_RH_CONFIRM',
      grouping: { forwardAbo: 'B', reverseAbo: null, rhD: 'negative' },
    });
    await h
      .as('quality_officer')
      .post(`/test-results/${confirm.body.result.id}/verify`, { decision: 'verify' })
      .catch(() => undefined);
    await h
      .as('bb_admin')
      .post(`/test-results/${confirm.body.result.id}/verify`, { decision: 'verify' });

    const res = await h
      .as('bb_admin')
      .post<ErrorBody>(`/units/${unitId}/release`, { locationId: loc('FRIDGE1') });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SAME_ACTOR_FORBIDDEN');
    expect(res.body.error.details.blockingReasons).toContain('SOD_3_RECEIVED_CONSIGNMENT');
  });
});

describe('the stock position', () => {
  it('counts by group against the minimum holdings, and the queues that need a person', async () => {
    const res = await h.as('bb_admin').get<{
      redCells: Array<{ group: string; available: number; minimum: number }>;
      pendingDiscards: number;
      expiredOnShelf: number;
    }>('/inventory/summary');
    expect(res.status).toBe(200);
    expect(res.body.redCells).toHaveLength(8);
    expect(res.body.redCells.find((g) => g.group === 'O+')?.available).toBeGreaterThan(0);
    expect(res.body.expiredOnShelf).toBeGreaterThanOrEqual(1);
  });
});

describe('facility planning settings', () => {
  it('enforces permissions and shares red cell limits with the dashboard', async () => {
    const url = '/inventory/planning/limits';
    const body = { changes: { 'O+red_cells': 35, 'AB-platelets': 6 } };
    expect((await h.as('lab_scientist').post(url, body)).status).toBe(403);
    const role = h.as('inventory_officer');
    const saved = await role.post(url, body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const view = await role.get<{
      minimums: Record<string, number>;
      limits: Record<string, number>;
    }>('/inventory/planning');
    expect(view.body.minimums['O+']).toBe(35);
    expect(view.body.limits['AB-platelets']).toBe(6);
    const summary = await role.get<{ redCells: { group: string; minimum: number }[] }>(
      '/inventory/summary',
    );
    expect(summary.body.redCells.find((g) => g.group === 'O+')?.minimum).toBe(35);
    expect(
      (await role.post(url, { changes: { 'O+red_cells': null, 'AB-platelets': null } })).status,
    ).toBe(201);
  });
});

describe('wastage (FR-RPT-04)', () => {
  interface WastageBody {
    days: number;
    categories: Array<{ category: string; units: number; donations: number }>;
    unitsDiscarded: number;
    donationsDiscarded: number;
    expiredAwaitingDiscard: number;
  }
  const quality = (body: WastageBody) =>
    body.categories.find((c) => c.category === 'quality')?.units ?? 0;

  it('counts an approved discard under its cause, and not one whose request was rejected', async () => {
    const before = await h.as('inventory_officer').get<WastageBody>('/inventory/wastage?days=30');
    expect(before.status, JSON.stringify(before.body)).toBe(200);

    const kept = await releasedUnit();
    const lost = await releasedUnit();

    const proposed = await h
      .as('bb_admin')
      .post<UnitDetailBody>(
        `/units/${kept}/discard-requests`,
        { reasonCode: 'HAEMOLYSIS' },
        reason('Plasma looks pink against the light'),
      );
    const rejected = await h
      .as('quality_officer')
      .post(
        `/discard-requests/${proposed.body.openDiscard?.id ?? ''}/reject`,
        { reason: 'Lipaemic, not haemolysed: fit for use' },
        reason('Lipaemic, not haemolysed: fit for use'),
      );
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);

    const requested = await h
      .as('bb_admin')
      .post<UnitDetailBody>(
        `/units/${lost}/discard-requests`,
        { reasonCode: 'HAEMOLYSIS' },
        reason('Visible haemolysis after a fall from the shelf'),
      );
    const approved = await h
      .as('quality_officer')
      .post(
        `/discard-requests/${requested.body.openDiscard?.id ?? ''}/approve`,
        {},
        reason('Haemolysis confirmed on inspection'),
      );
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    const after = await h.as('inventory_officer').get<WastageBody>('/inventory/wastage?days=30');
    expect(quality(after.body)).toBe(quality(before.body) + 1);
    expect(after.body.unitsDiscarded).toBe(before.body.unitsDiscarded + 1);
    const snapshot = await h.as('inventory_officer').get<{
      shelf: { id: string }[];
      losses: { units: number }[];
      recorded: number;
      ledger: { opening: number; entered: number; left: number };
    }>('/inventory/planning?days=30');
    expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(200);
    const { shelf, losses, recorded, ledger } = snapshot.body;
    expect(shelf.map((row) => row.id)).not.toContain(requested.body.unit.unitNumber);
    expect(shelf.map((row) => row.id)).toContain(proposed.body.unit.unitNumber);
    expect(losses.reduce((n, row) => n + row.units, 0)).toBe(after.body.unitsDiscarded);
    expect(ledger.opening + ledger.entered - ledger.left).toBe(recorded);

    // Counts only: no unit identifier leaves the endpoint.
    const lostUnit = await detail(lost);
    expect(JSON.stringify(after.body)).not.toContain(lostUnit.body.unit.unitNumber);
  });

  it('refuses a window it was not built for', async () => {
    expect((await h.as('bb_admin').get('/inventory/wastage?days=0')).status).toBe(400);
    expect((await h.as('bb_admin').get('/inventory/wastage?days=400')).status).toBe(400);
  });
});
