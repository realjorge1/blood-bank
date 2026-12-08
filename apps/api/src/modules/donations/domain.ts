/**
 * Donation rules. Pure: `now` is an argument.
 */

import type { Finding } from '../shared.js';

const MINUTE = 60 * 1000;

/** How far back a collection may be recorded: paper fallback after an outage. */
export const RETROSPECTIVE_LIMIT_HOURS = 72;
/** Clock skew between a workstation and the server, tolerated. */
const FUTURE_TOLERANCE_MINUTES = 5;
/** A screening older than this does not support a collection. */
export const SCREENING_VALIDITY_HOURS = 24;

export function collectionTimeProblem(startedAt: Date, now: Date): Finding | null {
  if (startedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MINUTES * MINUTE) {
    return {
      code: 'COLLECTION_IN_FUTURE',
      reason: 'The collection start time is in the future.',
      requiredAction: 'Check the time entered. Collections are recorded as they happen or after.',
    };
  }
  if (now.getTime() - startedAt.getTime() > RETROSPECTIVE_LIMIT_HOURS * 60 * MINUTE) {
    return {
      code: 'COLLECTION_TOO_OLD',
      reason: `The collection started more than ${String(RETROSPECTIVE_LIMIT_HOURS)} hours ago.`,
      requiredAction: 'Record an older collection through a deviation, with quality.',
    };
  }
  return null;
}

/**
 * Does this screening justify this collection? It must be the same donor's,
 * passed by the screener, and taken shortly before. A screening that ended in
 * a "did not pass" is a record of why someone did NOT give blood.
 */
export function screeningProblem(args: {
  readonly screening: {
    readonly donorId: string;
    readonly screenedAt: string;
    readonly passed: boolean;
  } | null;
  readonly donorId: string;
  readonly collectionStartedAt: Date;
}): Finding | null {
  const { screening } = args;
  if (screening === null) {
    return {
      code: 'SCREENING_REQUIRED',
      reason: 'No pre-donation screening was found for this collection.',
      requiredAction: 'Screen the donor and record the result before collecting.',
    };
  }
  if (screening.donorId !== args.donorId) {
    return {
      code: 'SCREENING_OTHER_DONOR',
      reason: 'The screening selected belongs to a different donor.',
      requiredAction: 'Check the donor in the chair against the screening record.',
    };
  }
  if (!screening.passed) {
    return {
      code: 'SCREENING_NOT_PASSED',
      reason: 'The donor did not pass the screening selected.',
      requiredAction: 'Do not collect. Record a deferral if one applies.',
    };
  }
  const age = args.collectionStartedAt.getTime() - Date.parse(screening.screenedAt);
  if (age < -FUTURE_TOLERANCE_MINUTES * MINUTE) {
    return {
      code: 'SCREENING_AFTER_COLLECTION',
      reason: 'The screening is dated after the collection started.',
      requiredAction: 'Screen before collecting. Check the times entered.',
    };
  }
  if (age > SCREENING_VALIDITY_HOURS * 60 * MINUTE) {
    return {
      code: 'SCREENING_EXPIRED',
      reason: `The screening is more than ${String(SCREENING_VALIDITY_HOURS)} hours old.`,
      requiredAction: 'Screen the donor again today.',
    };
  }
  return null;
}

export function completionProblem(args: {
  readonly startedAt: string;
  readonly endedAt: Date;
  readonly now: Date;
}): Finding | null {
  if (args.endedAt.getTime() < Date.parse(args.startedAt)) {
    return {
      code: 'COLLECTION_ENDS_BEFORE_START',
      reason: 'The collection end time is before its start time.',
      requiredAction: 'Check the times entered.',
    };
  }
  if (args.endedAt.getTime() > args.now.getTime() + FUTURE_TOLERANCE_MINUTES * MINUTE) {
    return {
      code: 'COLLECTION_IN_FUTURE',
      reason: 'The collection end time is in the future.',
      requiredAction: 'Check the time entered.',
    };
  }
  return null;
}

/**
 * The eye-readable form printed under the barcode: prefix, year, serial,
 * check character, grouped so a person reading it aloud cannot lose a digit.
 */
export function eyeReadableDin(din: string): string {
  return `${din.slice(0, 5)} ${din.slice(5, 7)} ${din.slice(7, 13)} ${din.slice(13)}`;
}
