/**
 * Stock by expiry week — what the overview's chart draws.
 *
 * The shelf question a blood bank plans around is "what expires when?", so
 * this counts units by the week in which they expire, from now. Issuable units
 * (released, on the shelf) are split by provenance — collected here, received
 * from a supplier — and units still held back (quarantined, in preparation,
 * or reserved for a patient) are counted separately, to draw below the axis.
 *
 * Pure and presentation-only. Nothing here decides anything: whether a unit
 * may be issued is the issue gate's answer, not this chart's.
 *
 * Two counts sit outside the weeks and are returned rather than dropped, so a
 * chart that cannot show them can still say they exist:
 *  - `beyond`: units expiring after the last week drawn (frozen plasma keeps
 *    for a year, and would flatten every other line if it were plotted);
 *  - `pastExpiryOnShelf`: units whose expiry has passed but whose status still
 *    says available or held back. The expiry sweep should have caught them,
 *    so they are surfaced, never folded silently into a week.
 */

import type { UnitOrigin, UnitStatus } from './domain/enums';
import type { Instant } from './domain/types';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const ISSUABLE: ReadonlySet<UnitStatus> = new Set(['available']);
const HELD_BACK: ReadonlySet<UnitStatus> = new Set(['quarantined', 'in_preparation', 'reserved']);

export interface HorizonUnit {
  readonly status: UnitStatus;
  readonly origin: UnitOrigin;
  readonly expiresAt: Instant;
}

export interface HorizonWeek {
  /** 0 = expires within the next seven days. */
  readonly index: number;
  /** The start of the week, as an instant. */
  readonly startsAt: Instant;
  readonly collected: number;
  readonly received: number;
  readonly heldBack: number;
}

export interface ExpiryHorizon {
  readonly weeks: readonly HorizonWeek[];
  readonly issuable: number;
  readonly heldBack: number;
  readonly beyond: number;
  readonly pastExpiryOnShelf: number;
}

export function expiryHorizon(
  units: readonly HorizonUnit[],
  now: Instant,
  weekCount = 6,
): ExpiryHorizon {
  const nowMs = Date.parse(now);
  const weeks = Array.from({ length: weekCount }, (_, index) => ({
    index,
    startsAt: new Date(nowMs + index * WEEK_MS).toISOString(),
    collected: 0,
    received: 0,
    heldBack: 0,
  }));

  let issuable = 0;
  let heldBack = 0;
  let beyond = 0;
  let pastExpiryOnShelf = 0;

  for (const unit of units) {
    const isIssuable = ISSUABLE.has(unit.status);
    const isHeld = HELD_BACK.has(unit.status);
    if (!isIssuable && !isHeld) continue;

    const remaining = Date.parse(unit.expiresAt) - nowMs;
    if (remaining <= 0) {
      pastExpiryOnShelf += 1;
      continue;
    }

    if (isIssuable) issuable += 1;
    else heldBack += 1;

    const week = weeks[Math.floor(remaining / WEEK_MS)];
    if (week === undefined) {
      beyond += 1;
      continue;
    }

    if (isHeld) week.heldBack += 1;
    else if (unit.origin === 'in_house') week.collected += 1;
    else week.received += 1;
  }

  return { weeks, issuable, heldBack, beyond, pastExpiryOnShelf };
}
