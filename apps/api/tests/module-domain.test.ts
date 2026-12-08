/**
 * The pure rules behind M2-M4, tested without a database: identity crypto and
 * its rotation path, eligibility, grouping interpretation, expiry and
 * processing, and the release gate's words.
 */

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPhiCrypto,
  identityFingerprint,
  normalisePhone,
  soundex,
} from '../src/core/phi-crypto.js';
import { assessReading, excursionSeverity } from '../src/modules/cold-chain/domain.js';
import {
  collectionTimeProblem,
  eyeReadableDin,
  screeningProblem,
} from '../src/modules/donations/domain.js';
import {
  deferralEnd,
  deferralInForce,
  donationBlockers,
  nextEligibleDate,
} from '../src/modules/donors/domain.js';
import { minimumHoldings } from '../src/modules/inventory/domain.js';
import { interpretGrouping, testingCompletion } from '../src/modules/testing/domain.js';
import {
  describeReleaseBlocker,
  expiryAfterModification,
  expiryAtPreparation,
  labelMatches,
} from '../src/modules/units/domain.js';

describe('identity crypto', () => {
  const key1 = randomBytes(32);
  const key2 = randomBytes(32);
  const index = randomBytes(32);
  const v1 = createPhiCrypto({
    encryptionKeys: new Map([[1, key1]]),
    activeKeyId: 1,
    blindIndexKey: index,
  });

  it('round-trips, and never produces the same ciphertext twice', () => {
    const a = v1.encrypt('Wanjiku');
    const b = v1.encrypt('Wanjiku');
    expect(a.equals(b)).toBe(false);
    expect(v1.decrypt(a)).toBe('Wanjiku');
  });

  it('refuses a ciphertext that has been altered', () => {
    const c = v1.encrypt('Kamau');
    c[c.length - 1] = (c[c.length - 1] ?? 0) ^ 0x01;
    expect(() => v1.decrypt(c)).toThrow();
  });

  it('refuses a ciphertext relabelled with another key id', () => {
    const c = v1.encrypt('Otieno');
    c[1] = 2;
    const both = createPhiCrypto({
      encryptionKeys: new Map([
        [1, key1],
        [2, key2],
      ]),
      activeKeyId: 2,
      blindIndexKey: index,
    });
    expect(() => both.decrypt(c)).toThrow();
  });

  it('rotates: old values stay readable under the retired key and re-encrypt to the new one', () => {
    const old = v1.encrypt('Achieng');
    const rotated = createPhiCrypto({
      encryptionKeys: new Map([
        [1, key1],
        [2, key2],
      ]),
      activeKeyId: 2,
      blindIndexKey: index,
    });
    expect(rotated.decrypt(old)).toBe('Achieng');
    expect(rotated.needsReencryption(old)).toBe(true);

    const moved = rotated.reencrypt(old);
    expect(rotated.needsReencryption(moved)).toBe(false);
    expect(rotated.decrypt(moved)).toBe('Achieng');

    // Once the old key is gone, only re-encrypted values remain readable —
    // which is why a key leaves the retired list only after the job ran.
    const onlyNew = createPhiCrypto({
      encryptionKeys: new Map([[2, key2]]),
      activeKeyId: 2,
      blindIndexKey: index,
    });
    expect(onlyNew.decrypt(moved)).toBe('Achieng');
    expect(() => onlyNew.decrypt(old)).toThrow(/not configured/);
  });

  it('blind-indexes per field, so the same value in two fields does not match', () => {
    expect(
      v1.blindIndex('phone', '254712345678').equals(v1.blindIndex('national_id', '254712345678')),
    ).toBe(false);
    expect(normalisePhone('+254 712 345 678')).toBe(normalisePhone('254712345678'));
  });

  it('builds a deliberately lossy duplicate fingerprint', () => {
    expect(soundex('Wanjiku')).toBe(soundex('Wanjikuu'));
    expect(identityFingerprint('Wanjiku', 'Grace', '1990-04-12')).toBe(
      identityFingerprint('Wanjikuu', 'Gloria', '1990-09-01'),
    );
  });
});

describe('donor eligibility', () => {
  const deferral = {
    id: 'd1',
    kind: 'temporary' as const,
    reason: 'Low Hb',
    startsOn: '2026-11-01',
    endsOn: '2026-11-14',
    liftedAt: null,
  };

  it('treats a deferral end date as inclusive — the safe reading', () => {
    expect(deferralInForce([deferral], '2026-11-14')).toBeDefined();
    expect(deferralInForce([deferral], '2026-11-15')).toBeUndefined();
    expect(
      deferralInForce([{ ...deferral, liftedAt: '2026-11-05T09:00:00Z' }], '2026-11-10'),
    ).toBeUndefined();
  });

  it('ends a temporary deferral by its reason’s standard duration, and never a permanent one', () => {
    expect(
      deferralEnd({ kind: 'temporary', startsOn: '2026-11-01', days: 90, requestedEnd: null }),
    ).toEqual({ ok: true, endsOn: '2027-01-30' });
    expect(
      deferralEnd({
        kind: 'permanent',
        startsOn: '2026-11-01',
        days: null,
        requestedEnd: '2027-01-01',
      }).ok,
    ).toBe(false);
  });

  it('enforces consent absolutely and the deferral and interval overridably', () => {
    const blockers = donationBlockers({
      dateOfBirth: '1990-01-01',
      sex: 'female',
      deferrals: [deferral],
      firstDonationDate: '2026-10-01',
      lastDonationDate: '2026-10-01',
      consentGiven: false,
      kind: 'whole_blood',
      today: '2026-11-10',
    });
    expect(blockers.hard.map((f) => f.code)).toEqual(['DONOR_CONSENT_MISSING']);
    expect(blockers.overridable.map((f) => f.code)).toEqual([
      'DONOR_DEFERRED',
      'DONATION_INTERVAL_NOT_MET',
    ]);
    expect(nextEligibleDate('2026-10-01', 'whole_blood')).toBe('2026-11-26');
  });
});

describe('donations', () => {
  it('refuses a screening the donor did not pass, or one more than a day old', () => {
    const at = new Date('2026-11-29T10:00:00Z');
    expect(
      screeningProblem({
        screening: { donorId: 'a', screenedAt: '2026-11-29T09:00:00Z', passed: false },
        donorId: 'a',
        collectionStartedAt: at,
      })?.code,
    ).toBe('SCREENING_NOT_PASSED');
    expect(
      screeningProblem({
        screening: { donorId: 'a', screenedAt: '2026-11-27T09:00:00Z', passed: true },
        donorId: 'a',
        collectionStartedAt: at,
      })?.code,
    ).toBe('SCREENING_EXPIRED');
    expect(
      screeningProblem({
        screening: { donorId: 'b', screenedAt: '2026-11-29T09:00:00Z', passed: true },
        donorId: 'a',
        collectionStartedAt: at,
      })?.code,
    ).toBe('SCREENING_OTHER_DONOR');
  });

  it('refuses a collection from the future', () => {
    expect(
      collectionTimeProblem(new Date('2026-11-29T12:00:00Z'), new Date('2026-11-29T10:00:00Z'))
        ?.code,
    ).toBe('COLLECTION_IN_FUTURE');
    expect(eyeReadableDin('K000126000123X')).toBe('K0001 26 000123 X');
  });
});

describe('grouping', () => {
  it('determines a group only when forward, reverse and RhD agree', () => {
    expect(
      interpretGrouping({ forwardAbo: 'O', reverseAbo: 'O', rhD: 'negative' }, 'donation'),
    ).toMatchObject({ outcome: 'negative', abo: 'O', rh: 'negative' });
    expect(
      interpretGrouping({ forwardAbo: 'A', reverseAbo: 'O', rhD: 'positive' }, 'donation'),
    ).toMatchObject({ outcome: 'indeterminate', abo: null });
    expect(
      interpretGrouping({ forwardAbo: 'A', reverseAbo: null, rhD: 'positive' }, 'donation').outcome,
    ).toBe('indeterminate');
    expect(
      interpretGrouping({ forwardAbo: 'A', reverseAbo: null, rhD: 'positive' }, 'unit').outcome,
    ).toBe('negative');
    expect(
      interpretGrouping({ forwardAbo: 'B', reverseAbo: 'B', rhD: 'indeterminate' }, 'donation')
        .outcome,
    ).toBe('indeterminate');
  });

  it('never calls an empty panel complete', () => {
    expect(testingCompletion({ mandatoryTestIds: [], liveResults: [] })).toEqual({
      complete: false,
      passed: false,
    });
    expect(
      testingCompletion({
        mandatoryTestIds: ['hiv', 'abo'],
        liveResults: [
          { testDefinitionId: 'hiv', verification: 'verified', blocking: true },
          { testDefinitionId: 'abo', verification: 'verified', blocking: false },
        ],
      }),
    ).toEqual({ complete: true, passed: false });
  });
});

describe('units', () => {
  it('anchors expiry to collection, and refuses to guess an irradiation date', () => {
    const res = expiryAtPreparation({
      anchor: 'collection',
      shelfLifeHours: 840,
      collectedAt: '2026-11-01T08:00:00Z',
      preparedAt: '2026-11-01T12:00:00Z',
      productName: 'Red cells',
    });
    expect(res).toEqual({ ok: true, expiresAt: '2026-12-06T08:00:00.000Z' });
    expect(
      expiryAtPreparation({
        anchor: 'irradiation',
        shelfLifeHours: 336,
        collectedAt: '2026-11-01T08:00:00Z',
        preparedAt: '2026-11-01T12:00:00Z',
        productName: 'Irradiated red cells',
      }).ok,
    ).toBe(false);
  });

  it('lets processing only shorten expiry', () => {
    const shorten = expiryAfterModification({
      kind: 'irradiation',
      componentClass: 'red_cells',
      currentExpiry: '2026-12-06T08:00:00Z',
      performedAt: '2026-11-02T08:00:00Z',
      alreadyApplied: false,
    });
    expect(shorten).toEqual({ ok: true, expiresAt: '2026-11-16T08:00:00.000Z', shortened: true });
    // 3 days left: a 14-day rule leaves it with 3 days, never 14.
    const keep = expiryAfterModification({
      kind: 'irradiation',
      componentClass: 'red_cells',
      currentExpiry: '2026-11-05T08:00:00Z',
      performedAt: '2026-11-02T08:00:00Z',
      alreadyApplied: false,
    });
    expect(keep).toEqual({ ok: true, expiresAt: '2026-11-05T08:00:00Z', shortened: false });
    expect(
      expiryAfterModification({
        kind: 'washing',
        componentClass: 'plasma',
        currentExpiry: '2027-01-01T00:00:00Z',
        performedAt: '2026-11-02T08:00:00Z',
        alreadyApplied: false,
      }).ok,
    ).toBe(false);
  });

  it('matches a label exactly, ignoring only case and surrounding space', () => {
    expect(labelMatches(' k000126000123x-rbclr ', 'K000126000123X-RBCLR')).toBe(true);
    expect(labelMatches('K000126000123X-RBCLR-A', 'K000126000123X-RBCLR')).toBe(false);
  });

  it('explains every gate code, and refuses in words for one it does not know', () => {
    expect(
      describeReleaseBlocker('MANDATORY_TESTS_MISSING:2', {
        missingTests: ['HIV', 'HBsAg'],
        blockingResults: [],
        unverifiedTests: [],
      }).reason,
    ).toMatch(/HIV, HBsAg/);
    const unknown = describeReleaseBlocker('SOMETHING_NEW');
    expect(unknown.reason).toMatch(/does not recognise/);
    expect(unknown.requiredAction).toMatch(/Do not release/);
  });
});

describe('cold chain and stock', () => {
  it('measures how far outside the range a reading is', () => {
    expect(assessReading(9.6, 2, 6)).toEqual({
      outOfRange: true,
      deviation: expect.closeTo(3.6, 5) as number,
    });
    expect(assessReading(4, 2, 6).outOfRange).toBe(false);
    expect(excursionSeverity(3.6)).toBe('high');
  });

  it('takes minimum holdings from facility settings, defaulting per group', () => {
    const minimums = minimumHoldings({ minimumRedCellHoldings: { 'O-': 25, 'A+': -1 } });
    expect(minimums['O-']).toBe(25);
    expect(minimums['A+']).toBeGreaterThanOrEqual(0);
  });
});
