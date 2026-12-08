/**
 * Eligibility tests.
 *
 * The assessment is advisory, so these do not assert that anyone is accepted
 * or deferred — only that a finding is raised where one is due, and never
 * silently dropped. The cases that matter are the ones a tired assessor at the
 * end of a clinic would miss: a deferral entered months ago, an interval two
 * days short, a boundary value.
 */

import { describe, expect, it } from 'vitest';

import {
  ELIGIBILITY_THRESHOLDS,
  MINIMUM_INTERVAL_DAYS,
  activeDeferral,
  ageInYears,
  assessEligibility,
  daysBetween,
  nextEligibleDate,
} from './eligibility';
import type { Deferral, DonationVitals, Donor } from './types';

const TODAY = '2026-11-22';

function donor(overrides: Partial<Donor> = {}): Donor {
  return {
    id: 'dnr-1',
    donorNumber: 'HAEM-D-000001',
    givenName: 'Test',
    familyName: 'Donor',
    dateOfBirth: '1992-05-14',
    sex: 'female',
    phone: '+234 8000000000',
    abo: 'O',
    rh: 'negative',
    groupConfirmed: true,
    firstDonationOn: '2018-03-02',
    lastDonationOn: '2026-08-01',
    lifetimeDonations: 9,
    deferrals: [],
    ...overrides,
  };
}

function vitals(overrides: Partial<DonationVitals> = {}): DonationVitals {
  return {
    weightKg: 68,
    haemoglobinGdl: 13.4,
    systolicMmHg: 122,
    diastolicMmHg: 78,
    pulseBpm: 72,
    temperatureC: 36.6,
    ...overrides,
  };
}

function codes(assessment: ReturnType<typeof assessEligibility>): string[] {
  return assessment.findings.map((f) => f.code);
}

function assess(d: Donor, v: DonationVitals | null = vitals()) {
  return assessEligibility({ donor: d, kind: 'whole_blood', vitals: v, today: TODAY });
}

// ---------------------------------------------------------------------------

describe('date arithmetic', () => {
  it('counts whole days between calendar dates', () => {
    expect(daysBetween('2026-11-01', '2026-11-22')).toBe(21);
    expect(daysBetween('2026-11-22', '2026-11-22')).toBe(0);
    expect(daysBetween('2026-11-22', '2026-11-01')).toBe(-21);
  });

  it('gives completed years, not rounded ones', () => {
    // Birthday not yet reached this year.
    expect(ageInYears('1992-12-01', '2026-11-22')).toBe(33);
    // Birthday today.
    expect(ageInYears('1992-11-22', '2026-11-22')).toBe(34);
    // Birthday passed.
    expect(ageInYears('1992-01-02', '2026-11-22')).toBe(34);
  });

  it('computes the next eligible date from the interval', () => {
    expect(nextEligibleDate('2026-11-01', 'whole_blood')).toBe('2026-12-27');
    expect(nextEligibleDate(null, 'whole_blood')).toBeNull();
  });
});

describe('deferrals are found whenever they are in force', () => {
  const permanent: Deferral = {
    id: 'def-p',
    donorId: 'dnr-1',
    kind: 'permanent',
    reason: 'Confirmed reactive marker.',
    startsOn: '2020-01-01',
    endsOn: null,
    recordedBy: 'stf-q',
  };

  const temporary: Deferral = {
    id: 'def-t',
    donorId: 'dnr-1',
    kind: 'temporary',
    reason: 'Recent travel.',
    startsOn: '2026-10-01',
    endsOn: '2026-12-31',
    recordedBy: 'stf-n',
  };

  it('finds a permanent deferral however old it is', () => {
    expect(activeDeferral(donor({ deferrals: [permanent] }), TODAY)?.id).toBe('def-p');
  });

  it('finds a temporary deferral inside its window', () => {
    expect(activeDeferral(donor({ deferrals: [temporary] }), TODAY)?.id).toBe('def-t');
  });

  it('includes the final day of a temporary deferral', () => {
    const endsToday: Deferral = { ...temporary, endsOn: TODAY };
    expect(activeDeferral(donor({ deferrals: [endsToday] }), TODAY)?.id).toBe('def-t');
  });

  it('ignores a deferral that has lapsed', () => {
    const lapsed: Deferral = { ...temporary, endsOn: '2026-11-21' };
    expect(activeDeferral(donor({ deferrals: [lapsed] }), TODAY)).toBeUndefined();
  });

  it('ignores a deferral that has not started', () => {
    const future: Deferral = { ...temporary, startsOn: '2026-12-01' };
    expect(activeDeferral(donor({ deferrals: [future] }), TODAY)).toBeUndefined();
  });

  it('raises a finding and says what to tell the donor', () => {
    const assessment = assess(donor({ deferrals: [permanent] }));
    expect(codes(assessment)).toContain('PERMANENTLY_DEFERRED');
    expect(assessment.findings[0]?.requiredAction).toContain('Do not collect');
  });

  it('tells a temporarily deferred donor when they may return', () => {
    const assessment = assess(donor({ deferrals: [temporary] }));
    const finding = assessment.findings.find((f) => f.code === 'TEMPORARILY_DEFERRED');
    expect(finding?.reason).toContain('2026-12-31');
  });
});

describe('age', () => {
  it('raises a finding below the minimum age', () => {
    expect(codes(assess(donor({ dateOfBirth: '2011-01-01' })))).toContain('UNDER_AGE');
  });

  it('accepts the minimum age exactly', () => {
    const eighteenToday = `${2026 - ELIGIBILITY_THRESHOLDS.minAgeYears}-11-22`;
    expect(codes(assess(donor({ dateOfBirth: eighteenToday })))).not.toContain('UNDER_AGE');
  });

  it('raises a finding above the routine upper age limit', () => {
    expect(codes(assess(donor({ dateOfBirth: '1955-01-01' })))).toContain('OVER_AGE');
  });

  it('cautions on a first-time donor between the first-time and upper limits', () => {
    // 62 on the test date: inside the routine range, above the first-time
    // limit of 60. A donor past 65 gets OVER_AGE instead, which is the
    // stronger finding and supersedes this caution.
    const assessment = assess(donor({ dateOfBirth: '1964-01-01', lifetimeDonations: 0 }));

    expect(codes(assessment)).not.toContain('OVER_AGE');
    expect(assessment.cautions.join(' ')).toContain('medical officer');
  });

  it('gives a first-time donor past the upper limit the stronger finding only', () => {
    const assessment = assess(donor({ dateOfBirth: '1955-01-01', lifetimeDonations: 0 }));

    expect(codes(assessment)).toContain('OVER_AGE');
    expect(assessment.cautions.join(' ')).not.toContain('medical officer');
  });
});

describe('interval between donations', () => {
  it('raises a finding when the interval is short', () => {
    // 21 days ago, against a 56-day minimum.
    const assessment = assess(donor({ lastDonationOn: '2026-11-01' }));
    const finding = assessment.findings.find((f) => f.code === 'INTERVAL_TOO_SHORT');

    expect(finding).toBeDefined();
    expect(finding?.reason).toContain('21 days ago');
    expect(finding?.requiredAction).toContain('2026-12-27');
  });

  it('accepts the interval exactly', () => {
    const exactly = new Date(Date.parse(TODAY) - MINIMUM_INTERVAL_DAYS.whole_blood * 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(codes(assess(donor({ lastDonationOn: exactly })))).not.toContain('INTERVAL_TOO_SHORT');
  });

  it('applies the apheresis interval to an apheresis donation', () => {
    const assessment = assessEligibility({
      donor: donor({ lastDonationOn: '2026-11-15' }),
      kind: 'apheresis_platelet',
      vitals: vitals(),
      today: TODAY,
    });
    // 7 days, against a 14-day platelet minimum.
    expect(codes(assessment)).toContain('INTERVAL_TOO_SHORT');
  });

  it('raises nothing on interval for a first-time donor', () => {
    expect(codes(assess(donor({ lastDonationOn: null, lifetimeDonations: 0 })))).not.toContain(
      'INTERVAL_TOO_SHORT',
    );
  });
});

describe('vitals', () => {
  it('says so plainly when no vitals have been recorded', () => {
    const assessment = assess(donor(), null);
    expect(codes(assessment)).toContain('VITALS_NOT_RECORDED');
  });

  it('raises a finding below the minimum weight', () => {
    expect(codes(assess(donor(), vitals({ weightKg: 47 })))).toContain('UNDERWEIGHT');
  });

  it('applies the female haemoglobin threshold to a female donor', () => {
    const d = donor({ sex: 'female' });
    expect(codes(assess(d, vitals({ haemoglobinGdl: 12.4 })))).toContain('HAEMOGLOBIN_LOW');
    expect(codes(assess(d, vitals({ haemoglobinGdl: 12.6 })))).not.toContain('HAEMOGLOBIN_LOW');
  });

  it('applies the male haemoglobin threshold to a male donor', () => {
    const d = donor({ sex: 'male' });
    // 12.8 clears the female threshold but not the male one.
    expect(codes(assess(d, vitals({ haemoglobinGdl: 12.8 })))).toContain('HAEMOGLOBIN_LOW');
    expect(codes(assess(d, vitals({ haemoglobinGdl: 13.1 })))).not.toContain('HAEMOGLOBIN_LOW');
  });

  it('refers an unusually high haemoglobin rather than collecting', () => {
    const assessment = assess(donor(), vitals({ haemoglobinGdl: 21 }));
    const finding = assessment.findings.find((f) => f.code === 'HAEMOGLOBIN_HIGH');
    expect(finding?.requiredAction).toContain('investigation');
  });

  it.each([
    [{ systolicMmHg: 95 }],
    [{ systolicMmHg: 190 }],
    [{ diastolicMmHg: 55 }],
    [{ diastolicMmHg: 110 }],
  ])('raises a finding for blood pressure %o', (override) => {
    expect(codes(assess(donor(), vitals(override)))).toContain('BLOOD_PRESSURE_OUT_OF_RANGE');
  });

  it.each([[{ pulseBpm: 44 }], [{ pulseBpm: 115 }]])(
    'raises a finding for pulse %o',
    (override) => {
      expect(codes(assess(donor(), vitals(override)))).toContain('PULSE_OUT_OF_RANGE');
    },
  );

  it('raises a finding for a febrile donor', () => {
    expect(codes(assess(donor(), vitals({ temperatureC: 37.9 })))).toContain('FEBRILE');
  });

  it('raises nothing for a donor who is entirely within range', () => {
    expect(assess(donor()).findings).toEqual([]);
  });
});

describe('the assessment is advisory and says so', () => {
  it('marks the result advisory', () => {
    expect(assess(donor()).advisory).toBe(true);
  });

  it('gives every finding a reason and a required action', () => {
    const assessment = assess(
      donor({ dateOfBirth: '2012-01-01', lastDonationOn: '2026-11-20' }),
      vitals({ weightKg: 40, haemoglobinGdl: 9, temperatureC: 39, pulseBpm: 130 }),
    );

    expect(assessment.findings.length).toBeGreaterThan(4);
    for (const finding of assessment.findings) {
      expect(finding.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(finding.reason.length).toBeGreaterThan(15);
      expect(finding.requiredAction.length).toBeGreaterThan(15);
    }
  });

  it('notes an unconfirmed group as a caution, not a finding', () => {
    const assessment = assess(donor({ groupConfirmed: false }));
    expect(codes(assessment)).not.toContain('GROUP_NOT_CONFIRMED');
    expect(assessment.cautions.join(' ')).toContain('released on its own result');
  });
});
