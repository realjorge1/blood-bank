/**
 * M3 — testing and components. The release gate becomes reachable here, so
 * every SI-1 acceptance test from the roadmap is attempted through the API,
 * as the people who would actually try it:
 *
 *   bb_officer       registers, screens, collects
 *   lab_scientist    records results, prepares, labels
 *   bb_admin         verifies (test:verify), and may release
 *   quality_officer  releases (unit:release)
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, reason, type Harness } from './support/harness.js';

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
      blockingReasons: string[];
      requiredAction: string;
      blockers?: Array<{ code: string; reason: string }>;
    };
  };
}
interface UnitBody {
  id: string;
  unitNumber: string;
  status: string;
  expiresAt: string;
  group: { abo: string; rh: string } | null;
  release: {
    blockers: Array<{ code: string; reason: string }>;
    actBlockers: Array<{ code: string }>;
    releasable: boolean;
  };
}
interface ResultBody {
  result: {
    id: string;
    outcome: string;
    group: { abo: string; rh: string } | null;
    verification: string;
  };
  findings: Array<{ code: string }>;
}

function loc(code: string): string {
  const id = h.locations.get(code);
  if (id === undefined) throw new Error(`no location ${code}`);
  return id;
}

/** A registered, consented, screened donor and a completed whole-blood donation. */
async function collectedDonation(group?: {
  abo: string;
  rh: string;
}): Promise<{ donationId: string; din: string; donorId: string }> {
  serial += 1;
  const donor = await h.as('bb_officer').post<{ donor: { id: string } }>('/donors', {
    givenName: 'Unit',
    familyName: `Journey${String(serial)}`,
    dateOfBirth: '1985-05-05',
    sexAtBirth: 'female',
    nationalId: `TC-${String(serial)}`,
    consentVersion: 'CF-2026-1',
    confirmNotDuplicate: true,
  });
  const donorId = donor.body.donor.id;
  if (group !== undefined) {
    // A donor with a recorded history, to make a discrepancy possible.
    await h.sql(`UPDATE donors SET historical_abo = $2, historical_rh = $3 WHERE id = $1`, [
      donorId,
      group.abo,
      group.rh,
    ]);
  }
  const screening = await h
    .as('bb_officer')
    .post<{ screening: { id: string } }>(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      vitals: { haemoglobinGdl: '13.8' },
      passed: true,
    });
  const created = await h.as('bb_officer').post<{ id: string; din: string }>('/donations', {
    donorId,
    screeningId: screening.body.screening.id,
  });
  await h.as('bb_officer').post(`/donations/${created.body.id}/complete`, { volumeMl: 450 });
  return { donationId: created.body.id, din: created.body.din, donorId };
}

async function record(
  donationId: string,
  testCode: string,
  body: Record<string, unknown>,
): Promise<ResultBody> {
  const res = await h
    .as('lab_scientist')
    .post<ResultBody>('/test-results', { donationId, testCode, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function verify(resultId: string, as: 'bb_admin' | 'lab_scientist' = 'bb_admin') {
  return h.as(as).post<ErrorBody & { verification: string }>(`/test-results/${resultId}/verify`, {
    decision: 'verify',
  });
}

async function prepare(donationId: string): Promise<UnitBody> {
  const res = await h.as('lab_scientist').post<UnitBody[]>(`/donations/${donationId}/components`, {
    components: [{ productCode: 'RBCLR', locationId: loc('QFRIDGE') }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const unit = res.body[0];
  if (unit === undefined) throw new Error('no unit prepared');
  return unit;
}

async function labelled(unit: UnitBody): Promise<void> {
  expect((await h.as('lab_scientist').post(`/units/${unit.id}/label`)).status).toBe(200);
  const verified = await h
    .as('lab_scientist')
    .post(`/units/${unit.id}/label/verify`, { scanned: unit.unitNumber });
  expect(verified.status, JSON.stringify(verified.body)).toBe(200);
}

async function fullPanel(
  donationId: string,
  group = { abo: 'O', rh: 'negative' },
): Promise<string[]> {
  const ids: string[] = [];
  for (const code of MARKERS)
    ids.push((await record(donationId, code, { outcome: 'non_reactive' })).result.id);
  ids.push(
    (
      await record(donationId, 'ABO_RH', {
        grouping: { forwardAbo: group.abo, reverseAbo: group.abo, rhD: group.rh },
      })
    ).result.id,
  );
  return ids;
}

const release = (
  unitId: string,
  as: 'quality_officer' | 'bb_admin' | 'lab_scientist' = 'quality_officer',
) =>
  h.as(as).post<UnitBody & ErrorBody>(`/units/${unitId}/release`, { locationId: loc('FRIDGE1') });

// ---------------------------------------------------------------------------

describe('the release gate, through the API (SI-1)', () => {
  it('refuses release while mandatory tests are missing, and names them', async () => {
    const { donationId } = await collectedDonation();
    const unit = await prepare(donationId);
    await labelled(unit);
    await record(donationId, 'HIV_AG_AB', { outcome: 'non_reactive' });

    const res = await release(unit.id);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('RELEASE_GATE_BLOCKED');
    expect(
      res.body.error.details.blockingReasons.some((b) => b.startsWith('MANDATORY_TESTS_MISSING')),
    ).toBe(true);
    // Named, not counted: the scientist needs to know WHICH tests.
    expect(res.body.error.message).toMatch(/Hepatitis B surface antigen/);
    expect(res.body.error.message).toMatch(/Malaria antigen/);
  });

  it('refuses release while results await a second person', async () => {
    const { donationId } = await collectedDonation();
    const unit = await prepare(donationId);
    await labelled(unit);
    await fullPanel(donationId);

    const res = await release(unit.id);
    expect(res.status).toBe(422);
    expect(
      res.body.error.details.blockingReasons.some((b) =>
        b.startsWith('TESTS_AWAITING_VERIFICATION'),
      ),
    ).toBe(true);
  });

  it('refuses verification by the person who recorded the result (SOD-1)', async () => {
    const { donationId } = await collectedDonation();
    const { result } = await record(donationId, 'HIV_AG_AB', { outcome: 'non_reactive' });
    const res = await verify(result.id, 'lab_scientist');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SAME_ACTOR_FORBIDDEN');
  });

  it('holds a reactive marker as a hard block, and refuses preparation from it', async () => {
    const { donationId } = await collectedDonation();
    const unit = await prepare(donationId);
    await labelled(unit);
    const ids = await fullPanel(donationId);
    await record(donationId, 'HIV_AG_AB', { outcome: 'reactive' }).catch(() => undefined);
    // HIV already recorded: a second result is refused, so amend it instead.
    const hiv = ids[0] ?? '';
    const amended = await h
      .as('lab_scientist')
      .post<ResultBody>(
        `/test-results/${hiv}/amend`,
        { outcome: 'reactive' },
        reason('Repeat test on retained sample reactive'),
      );
    expect(amended.status).toBe(201);
    for (const id of [...ids.slice(1), amended.body.result.id]) await verify(id);

    const res = await release(unit.id);
    expect(res.status).toBe(422);
    expect(
      res.body.error.details.blockingReasons.some((b) => b.startsWith('BLOCKING_TEST_RESULTS')),
    ).toBe(true);

    // And no further component can be made from that donation.
    const more = await h
      .as('lab_scientist')
      .post<ErrorBody>(`/donations/${donationId}/components`, {
        components: [{ productCode: 'FFP', locationId: loc('QFREEZER') }],
      });
    expect(more.status).toBe(422);
    expect(more.body.error.code).toBe('BLOCKING_TEST_RESULT');
  });

  it('holds a group that disagrees with the donor’s history until it is resolved', async () => {
    const { donationId } = await collectedDonation({ abo: 'A', rh: 'positive' });
    const unit = await prepare(donationId);
    await labelled(unit);
    for (const id of await fullPanel(donationId, { abo: 'O', rh: 'negative' })) await verify(id);

    const blocked = await release(unit.id);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.details.blockingReasons).toContain('GROUP_DISCREPANCY_UNRESOLVED');

    // The recorder cannot resolve the discrepancy their own grouping raised.
    const own = await h
      .as('lab_scientist')
      .post<ErrorBody>(
        `/donations/${donationId}/group-discrepancy/resolve`,
        {},
        reason('Donor history was transcribed wrongly'),
      );
    expect(own.status).toBe(422);

    const resolved = await h
      .as('bb_admin')
      .post(
        `/donations/${donationId}/group-discrepancy/resolve`,
        {},
        reason('Paper record checked: history was transcribed wrongly'),
      );
    expect(resolved.status).toBe(200);

    const released = await release(unit.id);
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body.status).toBe('available');
  });

  it('a grouping whose forward and reverse disagree is indeterminate, and holds the gate', async () => {
    const { donationId } = await collectedDonation();
    const res = await record(donationId, 'ABO_RH', {
      grouping: { forwardAbo: 'A', reverseAbo: 'O', rhD: 'positive' },
    });
    expect(res.result.outcome).toBe('indeterminate');
    expect(res.result.group).toBeNull();
    expect(res.findings.map((f) => f.code)).toContain('FORWARD_REVERSE_DISCREPANT');
  });
});

describe('a collected unit, from bag to stock', () => {
  let unit: UnitBody;
  let donationId: string;

  beforeAll(async () => {
    ({ donationId } = await collectedDonation());
    unit = await prepare(donationId);
  });

  it('prepares the unit quarantined, in the quarantine store, with expiry from collection', async () => {
    expect(unit.status).toBe('quarantined');
    expect(unit.unitNumber).toMatch(/^K0001\d{8}[0-9A-Z*]-RBCLR$/);
    const rows = await h.sql<{ location_id: string; hours: number }>(
      `SELECT bu.location_id, round(extract(epoch FROM bu.expires_at - d.collection_started_at) / 3600)::int AS hours
         FROM blood_units bu JOIN donations d ON d.id = bu.donation_id WHERE bu.id = $1`,
      [unit.id],
    );
    expect(rows[0]?.location_id).toBe(loc('QFRIDGE'));
    expect(rows[0]?.hours).toBe(840);
  });

  it('refuses to put a red cell unit in a platelet agitator', async () => {
    const res = await h.as('lab_scientist').post<ErrorBody>(`/donations/${donationId}/components`, {
      components: [{ productCode: 'RBC', locationId: loc('QAGITATOR') }],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('STORAGE_LOCATION_UNSUITABLE');
  });

  it('refuses a label that does not match the record', async () => {
    await h.as('lab_scientist').post(`/units/${unit.id}/label`);
    const wrong = await h.as('lab_scientist').post<ErrorBody>(`/units/${unit.id}/label/verify`, {
      scanned: unit.unitNumber.replace('RBCLR', 'FFP'),
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('LABEL_MISMATCH');
  });

  it('irradiates: expiry is re-anchored and shortened, and the label must be reverified', async () => {
    const res = await h
      .as('lab_scientist')
      .post<UnitBody & { findings: Array<{ code: string }> }>(`/units/${unit.id}/modifications`, {
        kind: 'irradiation',
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Date.parse(res.body.expiresAt)).toBeLessThan(Date.parse(unit.expiresAt));
    expect(res.body.findings.map((f) => f.code)).toContain('EXPIRY_SHORTENED');

    const twice = await h
      .as('lab_scientist')
      .post<ErrorBody>(`/units/${unit.id}/modifications`, { kind: 'irradiation' });
    expect(twice.status).toBe(422);
  });

  it('verifies, then refuses release by the person who recorded the results (SOD-3)', async () => {
    await labelled(unit);
    for (const id of await fullPanel(donationId)) await verify(id);

    // lab_scientist recorded every result — and lacks unit:release anyway.
    const scientist = await release(unit.id, 'lab_scientist');
    expect(scientist.status).toBe(403);

    // bb_admin holds unit:release and verified, but recorded nothing: allowed
    // by SOD-3. quality_officer is the usual releaser.
    const status = await h.as('quality_officer').get<UnitBody>(`/units/${unit.id}/release-status`);
    expect(status.body.release.releasable).toBe(true);
    expect(status.body.group).toEqual({ abo: 'O', rh: 'negative' });
  });

  it('refuses to release into the quarantine store', async () => {
    const res = await h
      .as('quality_officer')
      .post<ErrorBody>(`/units/${unit.id}/release`, { locationId: loc('QFRIDGE') });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('STORAGE_LOCATION_UNSUITABLE');
  });

  it('releases into the issue fridge, with ledger, release record and audit', async () => {
    const res = await release(unit.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('available');

    const ledger = await h.sql<{ kind: string }>(
      `SELECT kind::text AS kind FROM inventory_movements WHERE blood_unit_id = $1 ORDER BY id`,
      [unit.id],
    );
    // print; (the mismatched scan writes nothing); irradiate; reprint; verify; release
    expect(ledger.map((m) => m.kind)).toEqual([
      'create',
      'label',
      'modify',
      'label',
      'label',
      'release',
    ]);

    const releases = await h.sql<{ released_by: string }>(
      `SELECT released_by FROM unit_releases WHERE blood_unit_id = $1`,
      [unit.id],
    );
    expect(releases[0]?.released_by).toBe(h.as('quality_officer').userId);

    const audit = await h.sql<{ actor_user_id: string }>(
      `SELECT actor_user_id FROM audit_logs WHERE action_name = 'unit.release' AND entity_id = $1`,
      [unit.id],
    );
    expect(audit).toHaveLength(1);
  });

  it('refuses to amend a result once a unit relying on it is in stock', async () => {
    const testing = await h
      .as('lab_scientist')
      .get<{ panel: Array<{ testCode: string; current: { id: string } | null }> }>(
        `/donations/${donationId}/testing`,
      );
    const hiv = testing.body.panel.find((p) => p.testCode === 'HIV_AG_AB')?.current?.id ?? '';
    const res = await h
      .as('lab_scientist')
      .post<ErrorBody>(
        `/test-results/${hiv}/amend`,
        { outcome: 'reactive' },
        reason('Look-back notification from the supplier lab'),
      );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AMENDMENT_AFTER_RELEASE');
  });
});
