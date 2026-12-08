/**
 * Shelf life and expiry.
 *
 * Every function here takes `now` as an argument. None of them reads the
 * clock. That is deliberate: expiry is compared against *server* time, not the
 * browser's, because a workstation with a wrong clock must not be able to make
 * an expired unit look issuable (NFR-06). The caller supplies the instant, and
 * the only place that instant comes from is the server.
 *
 * It also makes every band boundary testable without mocking time.
 */

import type { ComponentClass } from './enums';
import type { Instant } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_HOURS = 24;

/**
 * Maximum storage period from collection, in hours.
 *
 * These are the conventional figures for the anticoagulant/additive systems
 * this product assumes (CPD/SAGM red cells, room-temperature platelets).
 * They are a default for the demo store, not a substitute for the product
 * definition: a real unit carries the expiry its own product code dictates,
 * and `BloodUnit.expiresAt` is authoritative wherever the two differ.
 */
export const SHELF_LIFE_HOURS: Readonly<Record<ComponentClass, number>> = {
  whole_blood: 35 * DAY_HOURS,
  red_cells: 42 * DAY_HOURS,
  platelets: 5 * DAY_HOURS,
  plasma: 365 * DAY_HOURS,
  cryoprecipitate: 365 * DAY_HOURS,
  granulocytes: 24,
  // `other` has no conventional shelf life. The product definition must supply
  // one; this value exists only so the table is total.
  other: 35 * DAY_HOURS,
};

/** Hours remaining below which a unit needs attention today. */
const CRITICAL_HOURS: Readonly<Record<ComponentClass, number>> = {
  whole_blood: 24,
  red_cells: 24,
  platelets: 12,
  plasma: 24,
  cryoprecipitate: 24,
  granulocytes: 4,
  other: 24,
};

/** Hours remaining below which a unit should be prioritised for use. */
const SOON_HOURS: Readonly<Record<ComponentClass, number>> = {
  whole_blood: 7 * DAY_HOURS,
  red_cells: 7 * DAY_HOURS,
  platelets: 2 * DAY_HOURS,
  plasma: 30 * DAY_HOURS,
  cryoprecipitate: 30 * DAY_HOURS,
  granulocytes: 8,
  other: 7 * DAY_HOURS,
};

export type ExpiryBand = 'expired' | 'critical' | 'soon' | 'ok';

export interface ExpiryAssessment {
  readonly band: ExpiryBand;
  readonly expired: boolean;
  readonly hoursRemaining: number;
  readonly daysRemaining: number;
}

/** The instant a unit of `componentClass` collected at `collectedAt` expires. */
export function computeExpiry(collectedAt: Instant, componentClass: ComponentClass): Instant {
  const hours = SHELF_LIFE_HOURS[componentClass];
  return new Date(Date.parse(collectedAt) + hours * HOUR_MS).toISOString();
}

/**
 * Where `expiresAt` sits relative to `now`.
 *
 * A unit expiring exactly at `now` is expired. The boundary is closed on the
 * unsafe side on purpose: at the instant of issue the question is "is this
 * still in date", and "exactly now" is not.
 */
export function assessExpiry(
  expiresAt: Instant,
  now: Instant,
  componentClass: ComponentClass,
): ExpiryAssessment {
  const remainingMs = Date.parse(expiresAt) - Date.parse(now);
  const hoursRemaining = remainingMs / HOUR_MS;

  if (remainingMs <= 0) {
    return { band: 'expired', expired: true, hoursRemaining, daysRemaining: 0 };
  }

  const daysRemaining = Math.floor(hoursRemaining / DAY_HOURS);
  const band: ExpiryBand =
    hoursRemaining <= CRITICAL_HOURS[componentClass]
      ? 'critical'
      : hoursRemaining <= SOON_HOURS[componentClass]
        ? 'soon'
        : 'ok';

  return { band, expired: false, hoursRemaining, daysRemaining };
}

/** True when the unit is out of date at `now`. The single expiry predicate. */
export function isExpired(expiresAt: Instant, now: Instant): boolean {
  return Date.parse(expiresAt) - Date.parse(now) <= 0;
}

/** Short human form of the time left, e.g. "4 d", "18 h", "Expired". */
export function formatTimeRemaining(assessment: ExpiryAssessment): string {
  if (assessment.expired) return 'Expired';
  if (assessment.hoursRemaining < DAY_HOURS) return `${Math.floor(assessment.hoursRemaining)} h`;
  return `${assessment.daysRemaining} d`;
}
