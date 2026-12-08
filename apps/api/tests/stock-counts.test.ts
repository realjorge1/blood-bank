/**
 * Stock counts (FR-INV-08), attempted through the API.
 *
 * Each test tries to make a count lie, or to make it act on a doubt:
 *
 *  - a misread label must record nothing, never resolve to another bag;
 *  - a bag counted twice, or counted outside the count's area, is refused;
 *  - a variance cannot be recorded until the person holding the bag says
 *    what they see;
 *  - a bag the record holds as stock that nobody found is withdrawn from
 *    issuable stock at completion — location unknown — and comes back only
 *    through the ordinary acts, by being placed somewhere again;
 *  - a bag the record says was discarded, found on a shelf, is "unexpected"
 *    and the counter is told not to use it;
 *  - the person who counted cannot reconcile (SOD-10), and nor can anyone
 *    without the authority, and reconciling needs a reason;
 *  - two counts cannot run at once.
 */

import { formatDin, formatUnitNumber } from '@haemos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    details: {
      blockingReasons?: string[];
      requiredAction?: string;
      outcome?: string;
      reference?: string;
    };
  };
}

interface CountBody {
  id: string;
  reference: string;
  status: string;
  expectedCount: number | null;
  countedCount: number | null;
  varianceCount: number | null;
  tally: Record<string, number>;
  youMayReconcile: boolean;
  lines: Array<{ outcome: string; note: string | null; unit: { unitNumber: string } | null }>;
  outstanding: Array<{ unitNumber: string }> | null;
  outstandingTotal: number | null;
}

interface ScanBody {
  outcome: string;
  finding: string;
  requiredAction: string | null;
  line: { outcome: string };
}

interface UnitBody {
  unit: { id: string; unitNumber: string; status: string; location: { code: string } | null };
  movements: Array<{ kind: string; reason: string | null }>;
}

function loc(code: string): string {
  const id = h.locations.get(code);
  if (id === undefined) throw new Error(`no location ${code}`);
  return id;
}

/** A unit through the whole M2/M3 path, released into `to`. */
async function releasedUnit(
  to = 'FRIDGE2',
  product = 'RBCLR',
  quarantine = 'QFRIDGE',
): Promise<{ id: string; unitNumber: string }> {
  serial += 1;
  const donor = await h.as('bb_officer').post<{ donor: { id: string } }>('/donors', {
    givenName: 'Count',
    familyName: `Unit${String(serial)}`,
    dateOfBirth: '1981-02-02',
    sexAtBirth: 'female',
    nationalId: `CNT-${String(serial)}`,
    consentVersion: 'CF-2026-1',
    confirmNotDuplicate: true,
  });
  const donorId = donor.body.donor.id;
  const screening = await h
    .as('bb_officer')
    .post<{ screening: { id: string } }>(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      vitals: { haemoglobinGdl: '13.9' },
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
    grouping: { forwardAbo: 'A', reverseAbo: 'A', rhD: 'positive' },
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
  const released = await h
    .as('quality_officer')
    .post(`/units/${unit.id}/release`, { locationId: loc(to) });
  expect(released.status, JSON.stringify(released.body)).toBe(200);
  return unit;
}

async function start(as: Role, scope: string | null = 'FRIDGE2'): Promise<CountBody> {
  const res = await h
    .as(as)
    .post<CountBody>('/stock-counts', scope === null ? {} : { scopeLocationId: loc(scope) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const scan = (as: Role, countId: string, scanned: string, at: string, note?: string) =>
  h.as(as).post<ScanBody & ErrorBody>(`/stock-counts/${countId}/lines`, {
    scanned,
    locationId: loc(at),
    ...(note === undefined ? {} : { note }),
  });

const getCount = (id: string) => h.as('bb_admin').get<CountBody>(`/stock-counts/${id}`);
const unitOf = (id: string) => h.as('bb_admin').get<UnitBody>(`/units/${id}`);

async function abandon(countId: string): Promise<void> {
  const res = await h
    .as('inventory_officer')
    .post(`/stock-counts/${countId}/abandon`, { reason: 'Test finished with this count' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** A well-formed unit number, with a correct check character, that no bag carries. */
function unknownUnitNumber(): string {
  return formatUnitNumber(formatDin('K0001', 2026, 999_999), 'RBCLR');
}

/** The same number with its check character changed: a misread. */
function misread(unitNumber: string): string {
  const [din = '', product = ''] = unitNumber.split('-');
  const check = din.slice(-1);
  const wrong = check === '0' ? '1' : '0';
  return `${din.slice(0, -1)}${wrong}-${product}`;
}

// ---------------------------------------------------------------------------

describe('one count at a time', () => {
  it('refuses a second count while one is open, and names the open one', async () => {
    const first = await start('inventory_officer');
    const second = await h
      .as('bb_officer')
      .post<ErrorBody>('/stock-counts', { scopeLocationId: loc('FRIDGE1') });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('STOCK_COUNT_ALREADY_OPEN');
    expect(second.body.error.details.reference).toBe(first.reference);

    await abandon(first.id);
    const again = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/stock-counts/${first.id}/abandon`, { reason: 'Second attempt to close' });
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('STOCK_COUNT_NOT_OPEN');
  });

  it('a role that does not count cannot start one', async () => {
    const res = await h.as('lab_scientist').post('/stock-counts', {});
    expect(res.status).toBe(403);
  });
});

describe('scanning', () => {
  it('matches a bag where the record says; a misread label records nothing', async () => {
    const unit = await releasedUnit();
    const count = await start('inventory_officer');

    const bad = await scan('inventory_officer', count.id, misread(unit.unitNumber), 'FRIDGE2');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('SCAN_UNRECOGNISED');
    expect((await getCount(count.id)).body.lines).toHaveLength(0);

    const good = await scan('inventory_officer', count.id, unit.unitNumber, 'FRIDGE2');
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    expect(good.body.outcome).toBe('matched');
    expect(good.body.requiredAction).toBeNull();

    const twice = await scan('bb_officer', count.id, unit.unitNumber, 'FRIDGE2');
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('UNIT_ALREADY_COUNTED');

    const outside = await scan('inventory_officer', count.id, unknownUnitNumber(), 'FRIDGE1');
    expect(outside.status).toBe(400);

    await abandon(count.id);
  });

  it('will not record a misplaced bag until the counter says what they see', async () => {
    const elsewhere = await releasedUnit('FRIDGE1');
    const count = await start('inventory_officer');

    const silent = await scan('inventory_officer', count.id, elsewhere.unitNumber, 'FRIDGE2');
    expect(silent.status).toBe(422);
    expect(silent.body.error.code).toBe('COUNT_VARIANCE_UNEXPLAINED');
    expect(silent.body.error.details.outcome).toBe('misplaced');
    expect(silent.body.error.message).toContain('Issue fridge 1');
    expect((await getCount(count.id)).body.lines).toHaveLength(0);

    const explained = await scan(
      'inventory_officer',
      count.id,
      elsewhere.unitNumber,
      'FRIDGE2',
      'On the top shelf of fridge 2, label intact',
    );
    expect(explained.status, JSON.stringify(explained.body)).toBe(201);
    expect(explained.body.outcome).toBe('misplaced');
    expect(explained.body.requiredAction).toContain('Issue fridge 1');

    await abandon(count.id);
  });

  it('warns when a bag sits at the wrong temperature for its product', async () => {
    const platelets = await releasedUnit('AGITATOR1', 'PLT', 'QAGITATOR');
    const count = await start('inventory_officer');
    const res = await scan(
      'inventory_officer',
      count.id,
      platelets.unitNumber,
      'FRIDGE2',
      'Platelet bag found in fridge 2',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.outcome).toBe('misplaced');
    expect(res.body.finding).toMatch(/must be kept at 20 to 24/);
    expect(res.body.requiredAction).toMatch(/quarantine the unit/i);
    await abandon(count.id);
  });

  it('a discarded bag on a shelf is unexpected, and the counter is told not to use it', async () => {
    const unit = await releasedUnit();
    const requested = await h
      .as('bb_admin')
      .post<{ openDiscard: { id: string } | null }>(
        `/units/${unit.id}/discard-requests`,
        { reasonCode: 'LEAK' },
        reason('Bag leaking from the port'),
      );
    await h
      .as('quality_officer')
      .post(
        `/discard-requests/${requested.body.openDiscard?.id ?? ''}/approve`,
        {},
        reason('Leak confirmed on inspection'),
      );

    const count = await start('inventory_officer');
    const res = await scan(
      'inventory_officer',
      count.id,
      unit.unitNumber,
      'FRIDGE2',
      'Bag back on the shelf after discard',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.outcome).toBe('unexpected');
    expect(res.body.requiredAction).toMatch(/do not use it/i);
    await abandon(count.id);
  });

  it('a well-formed label no bag here carries is kept as evidence, explained', async () => {
    const count = await start('inventory_officer');
    const silent = await scan('inventory_officer', count.id, unknownUnitNumber(), 'FRIDGE2');
    expect(silent.status).toBe(422);
    const res = await scan(
      'inventory_officer',
      count.id,
      unknownUnitNumber(),
      'FRIDGE2',
      'Label from another blood service, bag set aside',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.outcome).toBe('unknown_identifier');
    await abandon(count.id);
  });
});

describe('completing a count', () => {
  it('withdraws a bag nobody found from issuable stock, location unknown', async () => {
    const found = await releasedUnit();
    const lost = await releasedUnit();
    const count = await start('inventory_officer');

    const open = await getCount(count.id);
    expect(open.body.outstanding?.map((u) => u.unitNumber)).toEqual(
      expect.arrayContaining([found.unitNumber, lost.unitNumber]),
    );

    expect((await scan('inventory_officer', count.id, found.unitNumber, 'FRIDGE2')).status).toBe(
      201,
    );

    // Completing with bags unaccounted for needs the search described first.
    const silent = await h
      .as('inventory_officer')
      .post<ErrorBody>(`/stock-counts/${count.id}/complete`, {});
    expect(silent.status).toBe(422);
    expect(silent.body.error.code).toBe('COUNT_VARIANCE_UNEXPLAINED');
    expect(silent.body.error.details.blockingReasons).toContain(lost.unitNumber);
    expect((await unitOf(lost.id)).body.unit.status).toBe('available');

    const done = await h
      .as('inventory_officer')
      .post<CountBody>(`/stock-counts/${count.id}/complete`, {
        missingNote: 'Searched fridge 2, fridge 1 and the issue bench',
      });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.status).toBe('pending_reconciliation');
    expect(done.body.tally.missing).toBeGreaterThanOrEqual(1);
    expect(done.body.varianceCount).toBe(done.body.tally.missing);

    // The phantom is gone from stock: quarantined, nowhere, and the ledger says why.
    const after = await unitOf(lost.id);
    expect(after.body.unit.status).toBe('quarantined');
    expect(after.body.unit.location).toBeNull();
    const adjust = after.body.movements.find((m) => m.kind === 'count_adjust');
    expect(adjust?.reason).toContain(count.reference);
    expect((await unitOf(found.id)).body.unit.status).toBe('available');

    const review = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM quality_reviews
        WHERE trigger_type = 'stock_variance' AND entity_id = $1`,
      [count.id],
    );
    expect(review[0]?.n).toBe(1);

    // Scanning after completion is refused: the evidence is closed.
    const late = await scan('inventory_officer', count.id, lost.unitNumber, 'FRIDGE2');
    expect(late.status).toBe(422);
    expect(late.body.error.code).toBe('STOCK_COUNT_NOT_OPEN');

    // Found later: placing it again is the ordinary move, and it ends "unknown".
    const moved = await h
      .as('inventory_officer')
      .post<UnitBody>(`/units/${lost.id}/relocate`, { locationId: loc('QFRIDGE') });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const marker = await h.sql<{ since: string | null }>(
      `SELECT location_unknown_since AS since FROM blood_units WHERE id = $1`,
      [lost.id],
    );
    expect(marker[0]?.since).toBeNull();

    // Reconcile, so later tests can count again.
    const reconciled = await h
      .as('quality_officer')
      .post<CountBody>(
        `/stock-counts/${count.id}/reconcile`,
        {},
        reason('Lost bag found in the quarantine fridge'),
      );
    expect(reconciled.status, JSON.stringify(reconciled.body)).toBe(200);
  });

  it('a clean count reconciles with no review and nothing withdrawn', async () => {
    const count = await start('inventory_officer', 'FREEZER1');
    const done = await h
      .as('inventory_officer')
      .post<CountBody>(`/stock-counts/${count.id}/complete`, {});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.varianceCount).toBe(0);
    const review = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM quality_reviews WHERE entity_id = $1`,
      [count.id],
    );
    expect(review[0]?.n).toBe(0);
    const ok = await h
      .as('bb_admin')
      .post(`/stock-counts/${count.id}/reconcile`, {}, reason('Empty freezer confirmed empty'));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

describe('reconciliation (SOD-10)', () => {
  it('refuses whoever took part, anyone without authority, and a missing reason', async () => {
    const unit = await releasedUnit();
    // The quality officer counts this one, so may not reconcile it.
    const count = await start('quality_officer');
    expect((await scan('quality_officer', count.id, unit.unitNumber, 'FRIDGE2')).status).toBe(201);
    const done = await h
      .as('inventory_officer')
      .post<CountBody>(`/stock-counts/${count.id}/complete`, {
        missingNote: 'Every other bag in fridge 2 checked twice',
      });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const asCounter = await h
      .as('quality_officer')
      .post<ErrorBody>(
        `/stock-counts/${count.id}/reconcile`,
        {},
        reason('Signing off my own count'),
      );
    expect(asCounter.status).toBe(422);
    expect(asCounter.body.error.code).toBe('SAME_ACTOR_FORBIDDEN');
    expect(asCounter.body.error.details.blockingReasons?.[0]).toMatch(/SOD-10/);

    const asCompleter = await h
      .as('inventory_officer')
      .post(`/stock-counts/${count.id}/reconcile`, {}, reason('No authority to sign this'));
    expect(asCompleter.status).toBe(403);

    const noReason = await h.as('bb_admin').post(`/stock-counts/${count.id}/reconcile`, {});
    expect(noReason.status).toBe(400);

    const view = await h.as('quality_officer').get<CountBody>(`/stock-counts/${count.id}`);
    expect(view.body.youMayReconcile).toBe(false);

    const ok = await h
      .as('bb_admin')
      .post<CountBody>(
        `/stock-counts/${count.id}/reconcile`,
        {},
        reason('Variance reviewed with the inventory officer'),
      );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('reconciled');

    const twice = await h
      .as('bb_admin')
      .post<ErrorBody>(`/stock-counts/${count.id}/reconcile`, {}, reason('Second sign-off'));
    expect(twice.status).toBe(422);
  });
});
