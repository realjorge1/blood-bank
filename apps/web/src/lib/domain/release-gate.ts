/**
 * The release gate — the single most important gate in the product.
 *
 * A unit becoming `available` is the moment the system says "this may go into
 * a patient". Everything here exists to make that transition refuse by
 * default. Pure functions, no I/O, so every blocker is testable without a
 * database.
 *
 * This is the UI's mirror of `app.unit_release_blockers` (migration 0011). It
 * is a *presentation* of the gate, so staff can see what is outstanding before
 * they act. It is not the enforcement point: the database and the service
 * re-evaluate on write, and the client is a convenience, not a control.
 *
 * Two rules govern the shape of this file:
 *
 *  1. **Provenance branches exactly once.** An `in_house` unit was collected
 *     here and carries a donation and a full test panel; an `external` unit
 *     was released by its supplier and carries a certificate instead. The two
 *     take different gates. The branch is the single `switch` in
 *     `unitReleaseBlockers`, and it branches on `origin` — never on whether a
 *     `donationId` happens to be null. See ADR-0009 and probe PROV-5.
 *
 *  2. **The in-house gate proves absence of findings by NAME, not by
 *     counting.** A gate written as "no result in this set is reactive" passes
 *     an empty set, which is an untested unit. So the panel is enumerated and
 *     each mandatory test must be *present*, *clear* and *verified*. An empty
 *     panel is the most-blocked state there is, not a pass.
 */

import type { SafetyBlocker } from './blockers';
import type {
  AboGroup,
  ComponentClass,
  RhFactor,
  TestOutcome,
  UnitOrigin,
  UnitStatus,
} from './enums';
import { isExpired } from './expiry';
import type { Consignment, Instant, Supplier, TestResult } from './types';

/** A reason a unit may not be released, and what to do about it. */
export type ReleaseBlocker = SafetyBlocker;

/** Infectious-marker tests that must be complete and clear on an in-house unit. */
export const MANDATORY_MARKER_TESTS = ['hiv_1_2', 'hbsag', 'hcv', 'syphilis', 'malaria'] as const;
export type MandatoryMarkerTest = (typeof MANDATORY_MARKER_TESTS)[number];

export const TEST_LABELS: Readonly<Record<string, string>> = {
  hiv_1_2: 'HIV 1/2',
  hbsag: 'Hepatitis B surface antigen',
  hcv: 'Hepatitis C',
  syphilis: 'Syphilis',
  malaria: 'Malaria',
  antibody_screen: 'Antibody screen',
};

/** The only outcome that clears an infectious-marker test. */
const CLEAR_MARKER_OUTCOME: TestOutcome = 'non_reactive';

/**
 * ABO/Rh grouping performed on the unit itself.
 *
 * Forward (cells against known antisera) and reverse (serum against known
 * cells) must agree. A discrepancy is the classic signal of a mislabelled or
 * mis-sampled unit, and it blocks release until resolved.
 */
export interface GroupingResult {
  readonly forwardAbo: AboGroup | null;
  readonly reverseAbo: AboGroup | null;
  readonly rhD: 'positive' | 'negative' | 'indeterminate' | null;
  readonly recordedBy: string;
  readonly recordedAt: Instant;
  readonly verifiedBy: string | null;
  readonly verifiedAt: Instant | null;
}

export interface ReleaseGateUnit {
  readonly origin: UnitOrigin;
  readonly status: UnitStatus;
  readonly componentClass: ComponentClass;
  /** The group on the label. Must match what grouping determined. */
  readonly abo: AboGroup;
  readonly rh: RhFactor;
  readonly expiresAt: Instant;
  readonly labelVerified: boolean;
  readonly results: readonly TestResult[];
}

export interface ReleaseGateInput {
  readonly unit: ReleaseGateUnit;
  readonly grouping: GroupingResult | null;
  /** Present for an `external` unit. Absence is itself a blocker. */
  readonly consignment: Consignment | null;
  readonly supplier: Supplier | null;
  /** Server time. Never the browser's. */
  readonly now: Instant;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * Everything standing between this unit's record and `available`.
 *
 * An empty array means the record is clear. It does NOT by itself mean the
 * release may proceed: `releaseActBlockers` adds the checks that depend on who
 * is acting.
 */
export function unitReleaseBlockers(input: ReleaseGateInput): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [...provenanceIndependentBlockers(input)];

  // The ONE provenance branch. Nothing above or below it looks at origin, and
  // nothing anywhere looks at whether a donation link is present.
  switch (input.unit.origin) {
    case 'in_house':
      blockers.push(...inHouseBlockers(input));
      break;
    case 'external':
      blockers.push(...externalBlockers(input));
      break;
  }

  return blockers;
}

/** True when the unit's record is clear for release. */
export function isRecordClearForRelease(input: ReleaseGateInput): boolean {
  return unitReleaseBlockers(input).length === 0;
}

/**
 * The gate as applied to an actual release by an actual person.
 *
 * Separation of duties lives here rather than in `unitReleaseBlockers` because
 * it is a property of the act, not of the record: the same record is clear for
 * one releaser and blocked for another. The releaser must not be anyone who
 * recorded or verified the evidence they are now releasing against.
 */
export function releaseActBlockers(
  input: ReleaseGateInput,
  releasingUserId: string,
): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [...unitReleaseBlockers(input)];

  const recordedByReleaser = input.unit.results.some((r) => r.recordedBy === releasingUserId);
  const groupedByReleaser = input.grouping?.recordedBy === releasingUserId;

  if (recordedByReleaser || groupedByReleaser) {
    blockers.push({
      code: 'RELEASER_RECORDED_EVIDENCE',
      reason:
        'The person releasing this unit also recorded test evidence for it. Release is an independent check of that evidence, so it cannot be the same person.',
      requiredAction: 'Ask a different holder of unit:release to review and release this unit.',
    });
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// Checks that hold for every unit, whatever its provenance
// ---------------------------------------------------------------------------

/** Statuses from which a release is a meaningful transition at all. */
const RELEASABLE_FROM: readonly UnitStatus[] = ['in_preparation', 'quarantined'];

function provenanceIndependentBlockers(input: ReleaseGateInput): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [];
  const { unit } = input;

  if (!RELEASABLE_FROM.includes(unit.status)) {
    blockers.push({
      code: 'STATUS_NOT_RELEASABLE',
      reason: `A unit can only be released from "in preparation" or "quarantined". This unit is "${unit.status}".`,
      requiredAction:
        unit.status === 'available'
          ? 'No action needed — this unit is already released.'
          : 'Check the movement ledger for how this unit reached its current status.',
    });
  }

  if (isExpired(unit.expiresAt, input.now)) {
    blockers.push({
      code: 'UNIT_EXPIRED',
      reason: 'The unit is past its expiry. An expired unit can never be released.',
      requiredAction: 'Discard the unit against a recorded reason.',
    });
  }

  if (!unit.labelVerified) {
    blockers.push({
      code: 'LABEL_NOT_VERIFIED',
      reason:
        'The printed label has not been scanned back and confirmed against the record, so what is on the bag is unproven.',
      requiredAction: 'Scan the unit label to verify it against this record.',
    });
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// In-house gate: collected here, so this facility owns the whole test panel
// ---------------------------------------------------------------------------

function inHouseBlockers(input: ReleaseGateInput): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [...groupingBlockers(input, 'in_house')];

  // Enumerated by name. An empty `results` array yields one blocker per
  // mandatory test, which is the entire point: a unit with no results is the
  // most-blocked unit in the system, not the least.
  for (const testCode of MANDATORY_MARKER_TESTS) {
    const label = TEST_LABELS[testCode] ?? testCode;
    const result = input.unit.results.find((r) => r.testCode === testCode);

    if (result === undefined) {
      blockers.push({
        code: 'MANDATORY_TEST_MISSING',
        reason: `${label} has no result recorded. Mandatory screening is incomplete.`,
        requiredAction: `Record the ${label} result for this unit.`,
      });
      continue;
    }

    if (result.outcome !== CLEAR_MARKER_OUTCOME) {
      blockers.push({
        code: 'MANDATORY_TEST_NOT_CLEAR',
        reason: `${label} is "${result.outcome}". Only a non-reactive result clears a mandatory screening test.`,
        requiredAction:
          result.outcome === 'pending' || result.outcome === 'not_done'
            ? `Complete the ${label} test and record the result.`
            : `Refer this unit to quality review. A reactive or indeterminate ${label} result requires a documented disposition and donor notification.`,
      });
      continue;
    }

    if (result.verifiedBy === null) {
      blockers.push({
        code: 'TEST_NOT_VERIFIED',
        reason: `${label} is recorded but not independently verified.`,
        requiredAction: `Have a scientist other than ${result.recordedBy} verify the ${label} result.`,
      });
    }
  }

  // Antibody screen. Modelled separately because a positive screen is not a
  // discard — it is a unit with a clinically significant antibody that needs
  // investigation and may still be usable with a restriction.
  const screen = input.unit.results.find((r) => r.testCode === 'antibody_screen');
  if (screen === undefined) {
    blockers.push({
      code: 'ANTIBODY_SCREEN_MISSING',
      reason: 'No antibody screen result is recorded.',
      requiredAction: 'Record the antibody screen result for this unit.',
    });
  } else if (screen.outcome === 'positive' || screen.outcome === 'reactive') {
    blockers.push({
      code: 'ANTIBODY_SCREEN_POSITIVE',
      reason:
        'The antibody screen is positive. The antibody must be identified before this unit enters general stock.',
      requiredAction:
        'Complete antibody identification and record a disposition in quality review.',
    });
  } else if (screen.outcome === 'pending' || screen.outcome === 'not_done') {
    blockers.push({
      code: 'ANTIBODY_SCREEN_INCOMPLETE',
      reason: `The antibody screen is "${screen.outcome}".`,
      requiredAction: 'Complete the antibody screen and record the result.',
    });
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// External gate: the supplier performed and released the testing
// ---------------------------------------------------------------------------

function externalBlockers(input: ReleaseGateInput): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [];
  const { consignment, supplier } = input;

  // The full marker panel is deliberately NOT re-demanded here. The supplier
  // performed it and certified the release; re-running it is not what makes an
  // external unit safe. What makes it safe is a registered supplier, a
  // certificate, an intact cold chain on arrival, and a confirmatory group
  // determined HERE. That is why the gate differs — not because fewer checks
  // apply, but because different evidence exists.

  if (supplier === null) {
    blockers.push({
      code: 'SUPPLIER_UNKNOWN',
      reason: 'The unit is recorded as received but no supplier is linked to it.',
      requiredAction: 'Link the consignment to a registered supplier before releasing.',
    });
  } else if (!supplier.active) {
    blockers.push({
      code: 'SUPPLIER_NOT_ACTIVE',
      reason: `${supplier.name} is not currently a registered active supplier.`,
      requiredAction:
        'Confirm the supplier registration with quality before releasing any unit from this consignment.',
    });
  }

  if (consignment === null) {
    blockers.push({
      code: 'CONSIGNMENT_MISSING',
      reason:
        'No receipt consignment is linked to this unit, so there is no record of how or when it arrived.',
      requiredAction: 'Record the receipt consignment for this unit.',
    });
    // Everything below reads the consignment. Stop rather than report
    // cascading blockers that all say the same thing.
    return blockers;
  }

  if (consignment.releaseCertificateReference === null) {
    blockers.push({
      code: 'SUPPLIER_RELEASE_CERTIFICATE_MISSING',
      reason:
        'The supplier release certificate for this consignment is not recorded. For a received unit, that certificate is the evidence that testing was completed and the unit released.',
      requiredAction:
        'Obtain and record the supplier release certificate reference against consignment ' +
        `${consignment.reference}.`,
    });
  }

  if (consignment.coldChainIntactOnArrival === null) {
    blockers.push({
      code: 'RECEIPT_INSPECTION_OUTSTANDING',
      reason: 'The arrival cold-chain inspection for this consignment has not been recorded.',
      requiredAction: `Inspect consignment ${consignment.reference} and record the cold-chain outcome.`,
    });
  } else if (!consignment.coldChainIntactOnArrival) {
    blockers.push({
      code: 'COLD_CHAIN_BREACH_ON_ARRIVAL',
      reason:
        'The arrival inspection recorded a cold-chain breach for this consignment. Units in it are not releasable on receipt evidence alone.',
      requiredAction:
        'Refer the consignment to quality review for a documented disposition against each unit.',
    });
  }

  blockers.push(...groupingBlockers(input, 'external'));

  return blockers;
}

// ---------------------------------------------------------------------------
// Grouping, shared by both gates
// ---------------------------------------------------------------------------

/**
 * ABO/Rh grouping checks.
 *
 * Both provenances require a group determined in this laboratory — for an
 * in-house unit it is the primary determination, for an external unit it is a
 * confirmation of what the supplier labelled. The checks themselves are the
 * same, so they live in one place; only the wording of the required action
 * differs, because the person reading it is doing a different job.
 */
function groupingBlockers(input: ReleaseGateInput, origin: UnitOrigin): readonly ReleaseBlocker[] {
  const blockers: ReleaseBlocker[] = [];
  const { grouping, unit } = input;
  const what = origin === 'external' ? 'Confirmatory ABO/Rh grouping' : 'ABO/Rh grouping';

  if (grouping === null) {
    blockers.push({
      code: 'GROUPING_NOT_RECORDED',
      reason: `${what} has not been performed on this unit.`,
      requiredAction:
        origin === 'external'
          ? 'Perform a confirmatory ABO/Rh group on this unit in this laboratory. A supplier-stated group is not sufficient on its own.'
          : 'Perform forward and reverse ABO grouping and Rh D typing, and record the results.',
    });
    return blockers;
  }

  if (grouping.forwardAbo === null || grouping.reverseAbo === null) {
    blockers.push({
      code: 'GROUPING_INCOMPLETE',
      reason: 'ABO grouping is incomplete: both a forward and a reverse group are required.',
      requiredAction: 'Record the missing forward or reverse ABO group.',
    });
  } else if (grouping.forwardAbo !== grouping.reverseAbo) {
    blockers.push({
      code: 'GROUPING_DISCREPANT',
      reason: `Forward group (${grouping.forwardAbo}) and reverse group (${grouping.reverseAbo}) do not agree. A discrepancy may mean the unit or the sample is mislabelled.`,
      requiredAction:
        'Do not release. Resolve the discrepancy and record the resolution in quality review.',
    });
  }

  if (grouping.rhD === null) {
    blockers.push({
      code: 'RH_NOT_DETERMINED',
      reason: 'Rh D type has not been recorded.',
      requiredAction: 'Perform Rh D typing and record the result.',
    });
  } else if (grouping.rhD === 'indeterminate') {
    blockers.push({
      code: 'RH_INDETERMINATE',
      reason:
        'Rh D typing is indeterminate. The unit cannot be labelled with a group it does not reliably have.',
      requiredAction: 'Repeat Rh D typing. If still indeterminate, refer to quality review.',
    });
  }

  // The label must say what the laboratory found. This is the check that
  // catches a transcription error between bench and bag.
  if (grouping.forwardAbo !== null && grouping.forwardAbo === grouping.reverseAbo) {
    if (grouping.forwardAbo !== unit.abo) {
      blockers.push({
        code: 'LABEL_GROUP_MISMATCH',
        reason: `The unit is labelled ${unit.abo} but grouping determined ${grouping.forwardAbo}.`,
        requiredAction:
          'Do not release. Quarantine the unit and investigate the labelling discrepancy.',
      });
    }
  }
  if (grouping.rhD !== null && grouping.rhD !== 'indeterminate' && grouping.rhD !== unit.rh) {
    blockers.push({
      code: 'LABEL_RH_MISMATCH',
      reason: `The unit is labelled Rh ${unit.rh} but typing determined Rh ${grouping.rhD}.`,
      requiredAction:
        'Do not release. Quarantine the unit and investigate the labelling discrepancy.',
    });
  }

  if (grouping.verifiedBy === null) {
    blockers.push({
      code: 'GROUPING_NOT_VERIFIED',
      reason: `${what} is recorded but not independently verified.`,
      requiredAction: `Have a scientist other than ${grouping.recordedBy} verify the grouping result.`,
    });
  }

  return blockers;
}
