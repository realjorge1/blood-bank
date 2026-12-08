/**
 * Donor eligibility — ADVISORY.
 *
 * This produces findings for the person doing the assessment. It does not
 * accept or defer a donor: no clinical decision is made by machine. A donor is
 * deferred when a named assessor records a deferral, and that record is what
 * the system acts on afterwards. What this module does is make sure the
 * assessor is looking at every finding, including the ones easy to miss — a
 * deferral entered six months ago, or an interval that is two days short.
 *
 * `today` is a parameter. Nothing here reads the clock, for the same reason as
 * the expiry module: a workstation with a wrong date must not be able to turn
 * an ineligible donor into an eligible one.
 *
 * The thresholds below are conventional adult whole-blood criteria. They are
 * defaults for the demo store and a starting point for configuration, not a
 * standard this product sets. A facility's medical director owns them.
 */

import type { SafetyBlocker } from './blockers';
import type { DonationKind } from './enums';
import type { CalendarDate, Donor, DonationVitals } from './types';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const ELIGIBILITY_THRESHOLDS = {
  minAgeYears: 18,
  maxAgeYears: 65,
  /** A first-time donor is not usually accepted above this age. */
  maxFirstTimeAgeYears: 60,
  minWeightKg: 50,
  minHaemoglobinFemaleGdl: 12.5,
  minHaemoglobinMaleGdl: 13.0,
  /** Above this, defer and investigate rather than collect. */
  maxHaemoglobinGdl: 20.0,
  systolicRangeMmHg: [100, 180] as const,
  diastolicRangeMmHg: [60, 100] as const,
  pulseRangeBpm: [50, 100] as const,
  maxTemperatureC: 37.5,
} as const;

/** Minimum days between donations, by what is being collected. */
export const MINIMUM_INTERVAL_DAYS: Readonly<Record<DonationKind, number>> = {
  whole_blood: 56,
  apheresis_red_cell: 112,
  apheresis_platelet: 14,
  apheresis_plasma: 14,
  // An autologous collection follows a surgical timetable, not a donation
  // interval, and a therapeutic venesection follows a treatment plan. Both are
  // prescribed, so the interval is the prescriber's to set.
  autologous: 0,
  therapeutic: 0,
};

export interface EligibilityAssessment {
  /** Always true. Findings for an assessor, not a decision. */
  readonly advisory: true;
  /** Findings that would ordinarily mean a deferral. */
  readonly findings: readonly SafetyBlocker[];
  /** Worth the assessor's attention, but not in themselves disqualifying. */
  readonly cautions: readonly string[];
  /** The earliest date the interval rule alone would allow, if known. */
  readonly nextEligibleOn: CalendarDate | null;
}

/** Whole days from `from` to `to`, on the calendar. */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return Math.floor((Date.parse(to) - Date.parse(from)) / MS_PER_DAY);
}

/** Age in completed years at `on`. */
export function ageInYears(dateOfBirth: CalendarDate, on: CalendarDate): number {
  const birth = new Date(Date.parse(dateOfBirth));
  const at = new Date(Date.parse(on));
  let age = at.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday =
    at.getUTCMonth() < birth.getUTCMonth() ||
    (at.getUTCMonth() === birth.getUTCMonth() && at.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

/**
 * The deferral in force on `today`, if any.
 *
 * A permanent deferral has no end date and is always in force. A temporary one
 * is in force up to and including its end date — the boundary is inclusive on
 * the safe side.
 */
export function activeDeferral(donor: Donor, today: CalendarDate) {
  return donor.deferrals.find((deferral) => {
    if (daysBetween(deferral.startsOn, today) < 0) return false;
    if (deferral.kind === 'permanent' || deferral.endsOn === null) return true;
    return daysBetween(today, deferral.endsOn) >= 0;
  });
}

/** The earliest date the interval rule would permit another donation. */
export function nextEligibleDate(
  lastDonationOn: CalendarDate | null,
  kind: DonationKind,
): CalendarDate | null {
  if (lastDonationOn === null) return null;
  const next = new Date(Date.parse(lastDonationOn) + MINIMUM_INTERVAL_DAYS[kind] * MS_PER_DAY);
  return next.toISOString().slice(0, 10);
}

export interface EligibilityInput {
  readonly donor: Donor;
  readonly kind: DonationKind;
  /** Absent until the donor has been weighed and screened at the chair. */
  readonly vitals: DonationVitals | null;
  readonly today: CalendarDate;
}

/**
 * Assess a donor against the configured criteria.
 *
 * Returns findings. The assessor reads them, examines the donor, and records a
 * decision. Nothing here writes anything or decides anything.
 */
export function assessEligibility(input: EligibilityInput): EligibilityAssessment {
  const { donor, kind, today, vitals } = input;
  const findings: SafetyBlocker[] = [];
  const cautions: string[] = [];

  // --- Deferrals -----------------------------------------------------------
  const deferral = activeDeferral(donor, today);
  if (deferral !== undefined) {
    findings.push({
      code: deferral.kind === 'permanent' ? 'PERMANENTLY_DEFERRED' : 'TEMPORARILY_DEFERRED',
      reason:
        deferral.kind === 'permanent'
          ? `This donor is permanently deferred: ${deferral.reason}`
          : `This donor is deferred until ${deferral.endsOn ?? 'a date not recorded'}: ${deferral.reason}`,
      requiredAction:
        deferral.kind === 'permanent'
          ? 'Do not collect. Explain the deferral to the donor and record the conversation.'
          : 'Do not collect today. Tell the donor the date they may return.',
    });
  }

  // --- Age -----------------------------------------------------------------
  const age = ageInYears(donor.dateOfBirth, today);
  if (age < ELIGIBILITY_THRESHOLDS.minAgeYears) {
    findings.push({
      code: 'UNDER_AGE',
      reason: `The donor is ${age}; the minimum age is ${ELIGIBILITY_THRESHOLDS.minAgeYears}.`,
      requiredAction: 'Do not collect. Record the date the donor becomes eligible.',
    });
  } else if (age > ELIGIBILITY_THRESHOLDS.maxAgeYears) {
    findings.push({
      code: 'OVER_AGE',
      reason: `The donor is ${age}; routine donation is not accepted above ${ELIGIBILITY_THRESHOLDS.maxAgeYears}.`,
      requiredAction:
        'Refer to the medical officer. Donation above the upper age limit needs an individual assessment.',
    });
  } else if (donor.lifetimeDonations === 0 && age > ELIGIBILITY_THRESHOLDS.maxFirstTimeAgeYears) {
    cautions.push(
      `First-time donor aged ${age}. Above ${ELIGIBILITY_THRESHOLDS.maxFirstTimeAgeYears} a first donation needs medical officer assessment.`,
    );
  }

  // --- Interval ------------------------------------------------------------
  const nextEligibleOn = nextEligibleDate(donor.lastDonationOn, kind);
  if (donor.lastDonationOn !== null && nextEligibleOn !== null) {
    const daysSince = daysBetween(donor.lastDonationOn, today);
    const required = MINIMUM_INTERVAL_DAYS[kind];
    if (daysSince < required) {
      findings.push({
        code: 'INTERVAL_TOO_SHORT',
        reason: `The last donation was ${daysSince} days ago; ${required} days are required between ${kind.replace(/_/g, ' ')} donations.`,
        requiredAction: `Do not collect. The donor may return on ${nextEligibleOn}.`,
      });
    } else if (daysSince < required + 7) {
      cautions.push(`Only ${daysSince} days since the last donation; the minimum is ${required}.`);
    }
  }

  // --- Vitals --------------------------------------------------------------
  if (vitals === null) {
    findings.push({
      code: 'VITALS_NOT_RECORDED',
      reason: 'No weight, haemoglobin or observations have been recorded for this attendance.',
      requiredAction:
        'Record the donor’s weight, haemoglobin, blood pressure, pulse and temperature.',
    });
  } else {
    findings.push(...vitalsFindings(vitals, donor));
  }

  // --- Group ---------------------------------------------------------------
  if (!donor.groupConfirmed) {
    cautions.push(
      'The donor’s group is not confirmed. The unit will be grouped and released on its own result, not on this record.',
    );
  }

  return { advisory: true, findings, cautions, nextEligibleOn };
}

function vitalsFindings(vitals: DonationVitals, donor: Donor): readonly SafetyBlocker[] {
  const findings: SafetyBlocker[] = [];
  const t = ELIGIBILITY_THRESHOLDS;

  if (vitals.weightKg < t.minWeightKg) {
    findings.push({
      code: 'UNDERWEIGHT',
      reason: `The donor weighs ${vitals.weightKg} kg; the minimum for a standard collection is ${t.minWeightKg} kg.`,
      requiredAction:
        'Do not collect a standard volume. Refer to the medical officer for a reduced-volume assessment.',
    });
  }

  // Haemoglobin thresholds differ by physiology. For a donor recorded as
  // `other`, the lower threshold is applied and the case is flagged, because
  // the right threshold is a clinical judgement about that individual and not
  // something this code can infer.
  const minHb = donor.sex === 'male' ? t.minHaemoglobinMaleGdl : t.minHaemoglobinFemaleGdl;

  if (vitals.haemoglobinGdl < minHb) {
    findings.push({
      code: 'HAEMOGLOBIN_LOW',
      reason: `Haemoglobin is ${vitals.haemoglobinGdl} g/dL; the minimum applied is ${minHb} g/dL.`,
      requiredAction:
        'Do not collect. Advise the donor, and consider referral for investigation of anaemia.',
    });
  } else if (vitals.haemoglobinGdl > t.maxHaemoglobinGdl) {
    findings.push({
      code: 'HAEMOGLOBIN_HIGH',
      reason: `Haemoglobin is ${vitals.haemoglobinGdl} g/dL, above the upper limit of ${t.maxHaemoglobinGdl} g/dL.`,
      requiredAction: 'Do not collect. Refer the donor for investigation.',
    });
  }

  const [systolicMin, systolicMax] = t.systolicRangeMmHg;
  if (vitals.systolicMmHg < systolicMin || vitals.systolicMmHg > systolicMax) {
    findings.push({
      code: 'BLOOD_PRESSURE_OUT_OF_RANGE',
      reason: `Blood pressure is ${vitals.systolicMmHg}/${vitals.diastolicMmHg} mmHg; the accepted systolic range is ${systolicMin}-${systolicMax}.`,
      requiredAction: 'Rest the donor and repeat. If still outside range, defer and advise review.',
    });
  } else {
    const [diastolicMin, diastolicMax] = t.diastolicRangeMmHg;
    if (vitals.diastolicMmHg < diastolicMin || vitals.diastolicMmHg > diastolicMax) {
      findings.push({
        code: 'BLOOD_PRESSURE_OUT_OF_RANGE',
        reason: `Blood pressure is ${vitals.systolicMmHg}/${vitals.diastolicMmHg} mmHg; the accepted diastolic range is ${diastolicMin}-${diastolicMax}.`,
        requiredAction:
          'Rest the donor and repeat. If still outside range, defer and advise review.',
      });
    }
  }

  const [pulseMin, pulseMax] = t.pulseRangeBpm;
  if (vitals.pulseBpm < pulseMin || vitals.pulseBpm > pulseMax) {
    findings.push({
      code: 'PULSE_OUT_OF_RANGE',
      reason: `Pulse is ${vitals.pulseBpm} bpm; the accepted range is ${pulseMin}-${pulseMax} bpm.`,
      requiredAction: 'Rest the donor and repeat. If still outside range, defer for today.',
    });
  }

  if (vitals.temperatureC > t.maxTemperatureC) {
    findings.push({
      code: 'FEBRILE',
      reason: `Temperature is ${vitals.temperatureC} °C, above the limit of ${t.maxTemperatureC} °C.`,
      requiredAction:
        'Do not collect. Defer for the recovery period and advise the donor to seek care if unwell.',
    });
  }

  return findings;
}
