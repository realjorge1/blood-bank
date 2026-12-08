/**
 * Donor rules. Pure: no I/O, no clock — `today` is an argument, so a
 * workstation with a wrong date cannot turn an ineligible donor eligible.
 *
 * Two kinds of output, kept apart on purpose:
 *
 *  - FINDINGS are advisory (architecture §9: no clinical decision by
 *    machine). Vitals out of range, an age outside the usual limits: the
 *    screener reads them, examines the donor and records a decision.
 *
 *  - DONATION BLOCKERS are enforced, because each is either a decision a
 *    person already recorded (a deferral) or an objective rule (the minimum
 *    interval, recorded consent). The first two can be overridden by a named
 *    holder of donor:defer:override with a reason, which raises a quality
 *    review; consent cannot be overridden at all.
 *
 * The thresholds match the web app's eligibility screen
 * (apps/web/src/lib/domain/eligibility.ts) so the screen and the server agree.
 * They are conventional adult whole-blood criteria and a starting point for
 * configuration; the facility's medical director owns them.
 */

import type { Finding } from '../shared.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const ELIGIBILITY_THRESHOLDS = {
  minAgeYears: 18,
  maxAgeYears: 65,
  maxFirstTimeAgeYears: 60,
  minWeightKg: 50,
  minHaemoglobinFemaleGdl: 12.5,
  minHaemoglobinMaleGdl: 13.0,
  maxHaemoglobinGdl: 20.0,
  systolicRangeMmHg: [100, 180] as const,
  diastolicRangeMmHg: [60, 100] as const,
  pulseRangeBpm: [50, 100] as const,
  maxTemperatureC: 37.5,
} as const;

export type DonationKind =
  | 'whole_blood'
  | 'apheresis_platelet'
  | 'apheresis_plasma'
  | 'apheresis_red_cell'
  | 'autologous'
  | 'therapeutic';

export const MINIMUM_INTERVAL_DAYS: Readonly<Record<DonationKind, number>> = {
  whole_blood: 56,
  apheresis_red_cell: 112,
  apheresis_platelet: 14,
  apheresis_plasma: 14,
  // Prescribed collections follow a clinical timetable, not a donor interval.
  autologous: 0,
  therapeutic: 0,
};

export type SexAtBirth = 'male' | 'female' | 'intersex' | 'undisclosed';

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

export function ageInYears(dateOfBirth: string, on: string): number {
  const [by = 0, bm = 0, bd = 0] = dateOfBirth.split('-').map(Number);
  const [y = 0, m = 0, d = 0] = on.split('-').map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** Field problems with a registration. Empty means acceptable. */
export function registrationProblems(input: {
  readonly dateOfBirth: string;
  readonly today: string;
}): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (daysBetween(input.dateOfBirth, input.today) < 0) {
    problems['dateOfBirth'] = ['is in the future'];
  } else if (ageInYears(input.dateOfBirth, input.today) > 120) {
    problems['dateOfBirth'] = ['is more than 120 years ago; check the year'];
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Deferrals
// ---------------------------------------------------------------------------

export interface DeferralView {
  readonly id: string;
  readonly kind: 'temporary' | 'permanent';
  readonly reason: string;
  readonly startsOn: string;
  /** Last day deferred, INCLUSIVE. Null for permanent. */
  readonly endsOn: string | null;
  readonly liftedAt: string | null;
}

/**
 * The deferral in force on `on`, if any. The end date is inclusive — the safe
 * reading of a boundary — matching the database trigger
 * (donations_enforce_deferral) and the eligibility screen.
 */
export function deferralInForce(
  deferrals: readonly DeferralView[],
  on: string,
): DeferralView | undefined {
  return deferrals.find(
    (d) =>
      d.liftedAt === null &&
      daysBetween(d.startsOn, on) >= 0 &&
      (d.endsOn === null || daysBetween(on, d.endsOn) >= 0),
  );
}

/** Ends on: from the reason's standard duration, unless given. */
export function deferralEnd(args: {
  readonly kind: 'temporary' | 'permanent';
  readonly startsOn: string;
  readonly days: number | null;
  readonly requestedEnd: string | null;
}): { ok: true; endsOn: string | null } | { ok: false; problem: string } {
  if (args.kind === 'permanent') {
    return args.requestedEnd === null
      ? { ok: true, endsOn: null }
      : { ok: false, problem: 'a permanent deferral has no end date' };
  }
  if (args.requestedEnd !== null) {
    return daysBetween(args.startsOn, args.requestedEnd) >= 0
      ? { ok: true, endsOn: args.requestedEnd }
      : { ok: false, problem: 'the end date is before the start date' };
  }
  if (args.days === null) {
    return { ok: false, problem: 'this reason has no standard duration; give an end date' };
  }
  return { ok: true, endsOn: addDays(args.startsOn, args.days) };
}

// ---------------------------------------------------------------------------
// Intervals
// ---------------------------------------------------------------------------

/** The first date the interval rule allows another donation of this kind. */
export function nextEligibleDate(
  lastDonationDate: string | null,
  kind: DonationKind,
): string | null {
  if (lastDonationDate === null) return null;
  const days = MINIMUM_INTERVAL_DAYS[kind];
  return days === 0 ? null : addDays(lastDonationDate, days);
}

// ---------------------------------------------------------------------------
// Vitals and eligibility — ADVISORY
// ---------------------------------------------------------------------------

export interface Vitals {
  readonly haemoglobinGdl: string | null;
  readonly weightKg: string | null;
  readonly temperatureC: string | null;
  readonly pulseBpm: number | null;
  readonly systolicMmHg: number | null;
  readonly diastolicMmHg: number | null;
}

export function vitalsFindings(vitals: Vitals, sex: SexAtBirth): Finding[] {
  const t = ELIGIBILITY_THRESHOLDS;
  const findings: Finding[] = [];

  if (vitals.haemoglobinGdl !== null) {
    const hb = Number(vitals.haemoglobinGdl);
    // Where sex is not recorded as female, the higher threshold applies: an
    // unknown is resolved on the side that protects the donor.
    const min = sex === 'female' ? t.minHaemoglobinFemaleGdl : t.minHaemoglobinMaleGdl;
    if (hb < min) {
      findings.push({
        code: 'HAEMOGLOBIN_LOW',
        reason: `Haemoglobin ${vitals.haemoglobinGdl} g/dL is below ${String(min)} g/dL.`,
        requiredAction: 'Do not collect today. Defer with reason LOW_HB and give dietary advice.',
      });
    } else if (hb > t.maxHaemoglobinGdl) {
      findings.push({
        code: 'HAEMOGLOBIN_HIGH',
        reason: `Haemoglobin ${vitals.haemoglobinGdl} g/dL is above ${String(t.maxHaemoglobinGdl)} g/dL.`,
        requiredAction: 'Do not collect. Refer the donor for medical review.',
      });
    }
  }

  if (vitals.weightKg !== null && Number(vitals.weightKg) < t.minWeightKg) {
    findings.push({
      code: 'WEIGHT_LOW',
      reason: `Weight ${vitals.weightKg} kg is below ${String(t.minWeightKg)} kg.`,
      requiredAction: 'Do not collect a full unit. Defer the donor.',
    });
  }

  if (vitals.temperatureC !== null && Number(vitals.temperatureC) > t.maxTemperatureC) {
    findings.push({
      code: 'TEMPERATURE_HIGH',
      reason: `Temperature ${vitals.temperatureC} °C is above ${String(t.maxTemperatureC)} °C.`,
      requiredAction: 'Do not collect. Defer with reason RECENT_ILLNESS.',
    });
  }

  const [pulseMin, pulseMax] = t.pulseRangeBpm;
  if (vitals.pulseBpm !== null && (vitals.pulseBpm < pulseMin || vitals.pulseBpm > pulseMax)) {
    findings.push({
      code: 'PULSE_OUT_OF_RANGE',
      reason: `Pulse ${String(vitals.pulseBpm)} bpm is outside ${String(pulseMin)}-${String(pulseMax)} bpm.`,
      requiredAction: 'Re-check after the donor has rested. Do not collect if it persists.',
    });
  }

  const [sysMin, sysMax] = t.systolicRangeMmHg;
  const [diaMin, diaMax] = t.diastolicRangeMmHg;
  if (
    (vitals.systolicMmHg !== null &&
      (vitals.systolicMmHg < sysMin || vitals.systolicMmHg > sysMax)) ||
    (vitals.diastolicMmHg !== null &&
      (vitals.diastolicMmHg < diaMin || vitals.diastolicMmHg > diaMax))
  ) {
    findings.push({
      code: 'BLOOD_PRESSURE_OUT_OF_RANGE',
      reason: `Blood pressure ${String(vitals.systolicMmHg ?? '?')}/${String(vitals.diastolicMmHg ?? '?')} mmHg is outside ${String(sysMin)}-${String(sysMax)}/${String(diaMin)}-${String(diaMax)}.`,
      requiredAction: 'Re-check after the donor has rested. Do not collect if it persists.',
    });
  }

  return findings;
}

export interface EligibilityInput {
  readonly dateOfBirth: string;
  readonly sex: SexAtBirth;
  readonly deferrals: readonly DeferralView[];
  readonly firstDonationDate: string | null;
  readonly lastDonationDate: string | null;
  readonly consentGiven: boolean;
  readonly kind: DonationKind;
  readonly today: string;
}

export interface EligibilityAssessment {
  /** Always true: findings for an assessor, not a decision. */
  readonly advisory: true;
  readonly findings: Finding[];
  readonly nextEligibleOn: string | null;
}

export function assessEligibility(input: EligibilityInput): EligibilityAssessment {
  const findings: Finding[] = [...donationBlockers(input).all];
  const t = ELIGIBILITY_THRESHOLDS;
  const age = ageInYears(input.dateOfBirth, input.today);

  if (age < t.minAgeYears) {
    findings.push({
      code: 'BELOW_MINIMUM_AGE',
      reason: `The donor is ${String(age)}, below the minimum donor age of ${String(t.minAgeYears)}.`,
      requiredAction: 'Do not collect. Check the date of birth against an identity document.',
    });
  } else if (age > t.maxAgeYears) {
    findings.push({
      code: 'ABOVE_MAXIMUM_AGE',
      reason: `The donor is ${String(age)}, above the usual maximum of ${String(t.maxAgeYears)}.`,
      requiredAction: 'Collect only with the medical officer’s documented approval.',
    });
  } else if (input.firstDonationDate === null && age > t.maxFirstTimeAgeYears) {
    findings.push({
      code: 'FIRST_TIME_ABOVE_AGE',
      reason: `A first-time donor aged ${String(age)} is above the usual first-time limit of ${String(t.maxFirstTimeAgeYears)}.`,
      requiredAction: 'Collect only with the medical officer’s documented approval.',
    });
  }

  const nextByInterval = nextEligibleDate(input.lastDonationDate, input.kind);
  const deferral = deferralInForce(input.deferrals, input.today);
  const deferredUntil =
    deferral === undefined ? null : deferral.endsOn === null ? null : addDays(deferral.endsOn, 1);

  const candidates = [nextByInterval, deferredUntil].filter((d): d is string => d !== null);
  const nextEligibleOn =
    deferral !== undefined && deferral.endsOn === null
      ? null
      : candidates.length === 0
        ? null
        : candidates.reduce((a, b) => (a > b ? a : b));

  return { advisory: true, findings, nextEligibleOn };
}

export interface DonationBlockers {
  /** A named override (donor:defer:override, with a reason) may proceed past these. */
  readonly overridable: Finding[];
  /** Nothing proceeds past these. */
  readonly hard: Finding[];
  readonly all: Finding[];
}

export function donationBlockers(input: EligibilityInput): DonationBlockers {
  const overridable: Finding[] = [];
  const hard: Finding[] = [];

  if (!input.consentGiven) {
    hard.push({
      code: 'DONOR_CONSENT_MISSING',
      reason: 'No current consent to donate is recorded for this donor.',
      requiredAction: 'Take consent with the current consent form and record it before collecting.',
    });
  }

  const deferral = deferralInForce(input.deferrals, input.today);
  if (deferral !== undefined) {
    overridable.push({
      code: 'DONOR_DEFERRED',
      reason:
        deferral.kind === 'permanent'
          ? `The donor is permanently deferred: ${deferral.reason}.`
          : `The donor is deferred until ${deferral.endsOn ?? 'an unrecorded date'}: ${deferral.reason}.`,
      requiredAction:
        deferral.kind === 'permanent'
          ? 'Do not collect. Explain the deferral to the donor.'
          : 'Do not collect today. Tell the donor the date they may return.',
    });
  }

  const next = nextEligibleDate(input.lastDonationDate, input.kind);
  if (next !== null && daysBetween(input.today, next) > 0) {
    overridable.push({
      code: 'DONATION_INTERVAL_NOT_MET',
      reason: `The minimum interval since the last donation on ${input.lastDonationDate ?? '?'} has not passed; the donor may give again from ${next}.`,
      requiredAction: 'Do not collect today. Tell the donor the date they may return.',
    });
  }

  return { overridable, hard, all: [...hard, ...overridable] };
}
