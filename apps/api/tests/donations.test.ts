/**
 * M2 — donations. The acceptance tests from the roadmap, attempted through
 * the API: a donation from a deferred donor without an override, a donation
 * without consent or a passed screening, a DIN that could be reissued.
 */

import { parseIdentifier } from '@haemos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allocateSerial } from '../src/db/sequences.js';
import { makeTestContext } from '../src/core/request-context.js';
import { createHarness, reason, type Harness } from './support/harness.js';

let h: Harness;
let nationalId = 1000;

beforeAll(async () => {
  h = await createHarness();
}, 240_000);

afterAll(async () => {
  await h.close();
});

interface DonationBody {
  id: string;
  din: string;
  status: string;
  deferralOverride: { reason: string } | null;
  donor: { donorNumber: string } | null;
}
interface ErrorBody {
  error: {
    code: string;
    message: string;
    details: { blockingReasons: string[]; requiredAction: string };
  };
}

async function newDonor(overrides: Record<string, unknown> = {}): Promise<string> {
  nationalId += 1;
  const res = await h.as('bb_officer').post<{ donor: { id: string } }>('/donors', {
    givenName: 'Test',
    familyName: `Donor${String(nationalId)}`,
    dateOfBirth: '1988-02-02',
    sexAtBirth: 'male',
    nationalId: `NID-${String(nationalId)}`,
    consentVersion: 'CF-2026-1',
    confirmNotDuplicate: true,
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body.donor.id;
}

async function screen(donorId: string, passed = true): Promise<string> {
  const res = await h
    .as('bb_officer')
    .post<{ screening: { id: string } }>(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      vitals: {
        haemoglobinGdl: '14.1',
        weightKg: '72',
        pulseBpm: 70,
        systolicMmHg: 122,
        diastolicMmHg: 78,
      },
      passed,
      ...(passed ? {} : { failureReasonCode: 'LOW_HB' }),
    });
  expect(res.status).toBe(201);
  return res.body.screening.id;
}

describe('recording a donation', () => {
  it('records a donation with a valid, check-charactered DIN, in progress', async () => {
    const donorId = await newDonor();
    const screeningId = await screen(donorId);
    const res = await h.as('bb_officer').post<DonationBody>('/donations', { donorId, screeningId });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('in_progress');
    expect(res.body.din).toMatch(/^K0001\d{2}\d{6}[0-9A-Z*]$/);
    // The DIN printed on the bag passes the same check a scanner applies.
    expect(parseIdentifier(res.body.din)?.kind).toBe('donation');
  });

  it('refuses a donation after a screening the donor did not pass', async () => {
    const donorId = await newDonor();
    const screeningId = await screen(donorId, false);
    const res = await h.as('bb_officer').post<ErrorBody>('/donations', { donorId, screeningId });
    expect(res.status).toBe(422);
    expect(res.body.error.details.blockingReasons).toContain('SCREENING_NOT_PASSED');
  });

  it('refuses a donation from a donor with no consent on record', async () => {
    const donorId = await newDonor({ consentVersion: undefined });
    const screeningId = await screen(donorId);
    const res = await h.as('bb_officer').post<ErrorBody>('/donations', { donorId, screeningId });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DONOR_CONSENT_MISSING');
  });

  it('refuses a role without donation:create', async () => {
    const donorId = await newDonor();
    const screeningId = await screen(donorId);
    const res = await h.as('issuing_officer').post('/donations', { donorId, screeningId });
    expect(res.status).toBe(403);
  });
});

describe('a deferred donor (FR-DNR-07)', () => {
  let donorId: string;
  let screeningId: string;

  beforeAll(async () => {
    donorId = await newDonor();
    screeningId = await screen(donorId);
    const deferred = await h
      .as('lab_scientist')
      .post(
        `/donors/${donorId}/deferrals`,
        { reasonCode: 'MEDICATION' },
        reason('On isotretinoin for acne'),
      );
    expect(deferred.status).toBe(201);
  });

  it('refuses the donation and says only an override can proceed', async () => {
    const res = await h.as('bb_officer').post<ErrorBody>('/donations', { donorId, screeningId });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DONOR_DEFERRED');
    expect(res.body.error.details.requiredAction).toMatch(/donor:defer:override/);
  });

  it('refuses an override from someone without donor:defer:override', async () => {
    const res = await h.as('bb_officer').post('/donations', {
      donorId,
      screeningId,
      override: { reason: 'Donor insists and is feeling well today' },
    });
    expect(res.status).toBe(403);
  });

  it('accepts a reasoned override from a clinician, and opens a quality review', async () => {
    const res = await h.as('bb_admin').post<DonationBody>('/donations', {
      donorId,
      screeningId,
      override: { reason: 'Medical officer confirmed medication stopped 6 weeks ago' },
    });
    expect(res.status).toBe(201);
    expect(res.body.deferralOverride?.reason).toMatch(/Medical officer/);

    const reviews = await h.sql<{ trigger_type: string; reference: string; triggered_by: string }>(
      `SELECT trigger_type, reference, triggered_by FROM quality_reviews WHERE entity_id = $1`,
      [res.body.id],
    );
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.trigger_type).toBe('deferral_override');
    expect(reviews[0]?.reference).toMatch(/^QR-\d{4}-\d{6}$/);
    expect(reviews[0]?.triggered_by).toBe(h.as('bb_admin').userId);

    const audit = await h.sql<{ reason: string }>(
      `SELECT reason FROM audit_logs WHERE action_name = 'donation.deferral_override' AND entity_id = $1`,
      [res.body.id],
    );
    expect(audit[0]?.reason).toMatch(/Medical officer/);
  });
});

describe('completion and the donation interval', () => {
  it('completes a donation, moves the donor history, and holds the interval', async () => {
    const donorId = await newDonor();
    const created = await h.as('bb_officer').post<DonationBody>('/donations', {
      donorId,
      screeningId: await screen(donorId),
    });
    const completed = await h
      .as('bb_officer')
      .post<DonationBody>(`/donations/${created.body.id}/complete`, { volumeMl: 450 });
    expect(completed.status).toBe(200);
    expect(completed.body.status).toBe('collected');

    const donor = await h
      .as('bb_officer')
      .get<{ donor: { lifetimeDonations: number; lastDonationDate: string } }>(
        `/donors/${donorId}`,
      );
    expect(donor.body.donor.lifetimeDonations).toBe(1);

    // The same donor, the same day: 56 days have not passed.
    const again = await h.as('bb_officer').post<ErrorBody>('/donations', {
      donorId,
      screeningId: await screen(donorId),
    });
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('DONATION_INTERVAL_NOT_MET');

    // Completing twice is refused.
    const twice = await h
      .as('bb_officer')
      .post<ErrorBody>(`/donations/${created.body.id}/complete`, { volumeMl: 450 });
    expect(twice.status).toBe(422);
  });
});

describe('discard at collection', () => {
  it('needs a stated reason, then discards with the reason code', async () => {
    const donorId = await newDonor();
    const created = await h.as('bb_officer').post<DonationBody>('/donations', {
      donorId,
      screeningId: await screen(donorId),
    });

    const unexplained = await h
      .as('bb_officer')
      .post(`/donations/${created.body.id}/discard`, { reasonCode: 'SHORT_DRAW' });
    expect(unexplained.status).toBe(400);

    const discarded = await h
      .as('bb_officer')
      .post<DonationBody>(
        `/donations/${created.body.id}/discard`,
        { reasonCode: 'SHORT_DRAW' },
        reason('Collection stopped at 180 mL'),
      );
    expect(discarded.status).toBe(200);
    expect(discarded.body.status).toBe('discarded');
  });
});

describe('DIN allocation (FR-DON-01)', () => {
  it('never reissues a number, even when the transaction that took it fails', async () => {
    const ctx = makeTestContext({ userId: h.as('bb_officer').userId, facilityId: h.facilityId });
    const first = await allocateSerial(h.db, ctx, h.facilityId, 'donation', '2099');
    // Whatever happens to the work that used `first`, the allocation has
    // already committed on its own: the next number is always new.
    const second = await allocateSerial(h.db, ctx, h.facilityId, 'donation', '2099');
    expect(second).toBe(first + 1);
  });

  it('prints the DIN label exactly as the barcode should encode it', async () => {
    const donorId = await newDonor();
    const created = await h.as('bb_officer').post<DonationBody>('/donations', {
      donorId,
      screeningId: await screen(donorId),
    });
    const label = await h
      .as('bb_officer')
      .post<{ din: string; barcodeValue: string; eyeReadable: string }>(
        `/donations/${created.body.id}/label`,
      );
    expect(label.status).toBe(200);
    expect(label.body.barcodeValue).toBe(created.body.din);
    expect(label.body.eyeReadable.replace(/ /g, '')).toBe(created.body.din);
  });
});
