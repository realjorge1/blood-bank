/**
 * Stock counts (FR-INV-08): the pure rules.
 *
 * A count compares the shelf with the record, one scanned bag at a time, and
 * says where they disagree. It never decides that the shelf is right and the
 * record wrong, or the reverse: every disagreement is a line a person explains,
 * and the variance report is signed off by someone who did not count (SOD-10).
 *
 * The one thing a count does to a unit is conservative: a bag it did not find
 * is withdrawn from issuable stock (see 0016, section F).
 */

import type { UnitStatus } from '../units/domain.js';

/**
 * Statuses in which a bag is in this facility's physical custody, and so may
 * be on a shelf. Issued, transfused, discarded and in-transit bags are not:
 * finding one of those on a shelf is itself the finding.
 */
export const CUSTODY_STATUSES: ReadonlySet<UnitStatus> = new Set<UnitStatus>([
  'in_preparation',
  'quarantined',
  'available',
  'reserved',
  'expired',
  'recalled',
  'returned',
]);

/** Statuses a missing bag is withdrawn from, into quarantine. */
export const WITHDRAWN_WHEN_MISSING: ReadonlySet<UnitStatus> = new Set<UnitStatus>([
  'available',
  'reserved',
]);

export type ScanOutcome = 'matched' | 'misplaced' | 'unexpected' | 'unknown_identifier';
export type LineOutcome = ScanOutcome | 'missing';

/** True when `path` is the location `scopePath`, or inside it. A null scope is the whole facility. */
export function withinScope(path: string, scopePath: string | null): boolean {
  if (scopePath === null) return true;
  return path === scopePath || path.startsWith(`${scopePath}/`);
}

export interface ScannedUnit {
  readonly status: UnitStatus;
  /** The path of the location the record holds it at; null when unknown. */
  readonly recordedPath: string | null;
}

/**
 * What one scan shows.
 *
 * The record and the shelf agree when one location contains the other.
 * Counting "Fridge 1" as a whole finds a bag recorded on "Fridge 1 / Shelf B"
 * where the record says; so does finding a bag recorded only as "Fridge 1"
 * on Shelf B inside it — the record was less precise, not wrong. A bag
 * recorded on Shelf B and found on Shelf A disagrees, even in the same fridge:
 * the next person will look on Shelf B.
 */
export function classifyScan(unit: ScannedUnit | null, foundPath: string): ScanOutcome {
  if (unit === null) return 'unknown_identifier';
  if (!CUSTODY_STATUSES.has(unit.status)) return 'unexpected';
  if (unit.recordedPath === null) return 'misplaced';
  return withinScope(unit.recordedPath, foundPath) || withinScope(foundPath, unit.recordedPath)
    ? 'matched'
    : 'misplaced';
}

export interface FoundLocation {
  readonly name: string;
  readonly inQuarantineStore: boolean;
  readonly device: { readonly name: string; readonly minC: string; readonly maxC: string } | null;
}

export interface CountedProduct {
  readonly status: UnitStatus;
  readonly productName: string;
  readonly productMinC: string;
  readonly productMaxC: string;
}

/**
 * Is anything wrong with where this bag was found, beyond its being somewhere
 * other than the record says? The same rules the API applies to a move
 * (`assertStorageSuits`), asked of a place the bag already is: a platelet bag
 * found in a 4 °C fridge has been ruined by being there, whatever the record
 * says, and a quarantined bag in an issue fridge is one pick from a patient.
 *
 * Advice for the person holding the bag. It changes nothing by itself.
 */
export function storageProblemAt(
  found: FoundLocation,
  unit: CountedProduct,
): { readonly text: string; readonly action: string } | null {
  if (unit.status === 'quarantined' && !found.inQuarantineStore) {
    return {
      text: `${found.name} is not quarantine storage, and a quarantined bag must not sit with issuable stock.`,
      action: 'Move it to the quarantine store now.',
    };
  }
  if (unit.status === 'available' && found.inQuarantineStore) {
    return {
      text: `${found.name} is quarantine storage.`,
      action: 'Move it back to issuable stock, or quarantine it in the record if it belongs here.',
    };
  }
  if (found.device === null) {
    return {
      text: `${found.name} is not inside a temperature-controlled device.`,
      action: 'Quarantine the unit for assessment: its storage temperature is unknown.',
    };
  }
  const c = (value: string): string => String(Number(value));
  if (
    Number(found.device.minC) < Number(unit.productMinC) ||
    Number(found.device.maxC) > Number(unit.productMaxC)
  ) {
    return {
      text: `${found.device.name} holds ${c(found.device.minC)} to ${c(found.device.maxC)} °C, and ${unit.productName} must be kept at ${c(unit.productMinC)} to ${c(unit.productMaxC)} °C.`,
      action:
        'Quarantine the unit for assessment: it may have been stored at the wrong temperature.',
    };
  }
  return null;
}

export interface OutcomeGuidance {
  /** What the scan showed, in one sentence. */
  readonly finding: string;
  /** What to do with the bag in your hand. Null for a clean match. */
  readonly requiredAction: string | null;
}

/**
 * What the counter is told, with the bag in their hand. Worded for the
 * physical act, because that is what happens next.
 */
export function guidanceFor(
  outcome: ScanOutcome,
  args: {
    readonly unitNumber: string;
    readonly status: UnitStatus | null;
    readonly statusLabel: string | null;
    readonly recordedLocation: string | null;
    readonly foundLocation: string;
    /** What is wrong with where it was found, and what to do, if anything is. */
    readonly storageProblem: { readonly text: string; readonly action: string } | null;
  },
): OutcomeGuidance {
  switch (outcome) {
    case 'matched':
      return args.storageProblem === null
        ? { finding: `${args.unitNumber} is where the record says.`, requiredAction: null }
        : {
            finding: `${args.unitNumber} is where the record says, but ${args.storageProblem.text}`,
            requiredAction: args.storageProblem.action,
          };
    case 'misplaced': {
      if (args.recordedLocation === null) {
        return {
          finding: `${args.unitNumber} was recorded as not found at an earlier count, and is here.`,
          requiredAction:
            'Move it to the quarantine store and tell the quality officer. It returns to stock only through the release gate.',
        };
      }
      const base = `${args.unitNumber} is recorded at ${args.recordedLocation}, but was found in ${args.foundLocation}.`;
      return args.storageProblem === null
        ? {
            finding: base,
            requiredAction: `Put it back in ${args.recordedLocation}, or move it in the record if it belongs here.`,
          }
        : {
            finding: `${base} ${args.storageProblem.text}`,
            requiredAction: args.storageProblem.action,
          };
    }
    case 'unexpected':
      return {
        finding: `${args.unitNumber} is on the shelf, but the record says it is ${args.statusLabel ?? 'not in stock'}.`,
        requiredAction:
          'Do not use it. Take it out of stock, keep it apart, and give it to the quality officer.',
      };
    case 'unknown_identifier':
      return {
        finding: `No unit numbered ${args.unitNumber} is recorded at this facility.`,
        requiredAction: 'Do not use it. Keep the bag apart and give it to the quality officer.',
      };
  }
}

export interface CountTotals {
  readonly expected: number;
  readonly counted: number;
  readonly variance: number;
}

/**
 * The variance report's three figures.
 *
 * - expected: bags the record placed in the count's area when it closed;
 * - counted: bags actually scanned, whatever they turned out to be;
 * - variance: lines that were anything but a clean match.
 */
export function countTotals(expectedInArea: number, outcomes: readonly LineOutcome[]): CountTotals {
  return {
    expected: expectedInArea,
    counted: outcomes.filter((o) => o !== 'missing').length,
    variance: outcomes.filter((o) => o !== 'matched').length,
  };
}
