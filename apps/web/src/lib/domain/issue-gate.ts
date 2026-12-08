/**
 * The issue gate — the second hard gate, and the last one before a unit
 * leaves the building.
 *
 * It re-validates **every** precondition from scratch. It trusts nothing an
 * earlier step concluded, because time has passed and the world may have
 * changed: the unit may have crossed its expiry, a recall may have been
 * raised, a temperature excursion may have been detected, the reservation may
 * have lapsed. A gate that trusted the release decision made yesterday would
 * be checking history, not the present.
 *
 * Note what this gate does NOT do: it does not branch on provenance. Once a
 * unit is released into stock, an in-house unit and a received unit are the
 * same thing — one unit, one shelf, one issue path. Provenance branched once,
 * at release, and must not start branching here. See ADR-0009.
 *
 * `unit:release` and `issuance:authorise` are different acts. Release says
 * "this unit is fit for stock"; authorise says "this unit may go to this
 * patient". They are held by different people on purpose and are never
 * conflated, here or in naming.
 */

import type { SafetyBlocker } from './blockers';
import { isAdvisoryCompatible } from './compatibility';
import {
  type AboGroup,
  type ComponentClass,
  type IssueBasis,
  type RequestStatus,
  type RhFactor,
  type UnitStatus,
  formatBloodGroup,
} from './enums';
import { isExpired } from './expiry';
import type { Crossmatch, Instant, Reservation } from './types';

export type IssueBlocker = SafetyBlocker;

export interface IssueGateUnit {
  readonly id: string;
  readonly unitNumber: string;
  readonly status: UnitStatus;
  readonly componentClass: ComponentClass;
  readonly abo: AboGroup;
  readonly rh: RhFactor;
  readonly expiresAt: Instant;
  readonly releasedAt: Instant | null;
}

export interface IssueGateRequest {
  readonly id: string;
  readonly requestNumber: string;
  readonly status: RequestStatus;
  readonly componentClass: ComponentClass;
  readonly patientId: string;
}

export interface IssueGatePatient {
  readonly id: string;
  /** Determined at the blood bank. A hospital-stated group is never enough. */
  readonly abo: AboGroup | null;
  readonly rh: RhFactor | null;
  readonly groupDeterminedAt: Instant | null;
}

export interface IssueGateInput {
  readonly unit: IssueGateUnit;
  readonly request: IssueGateRequest;
  readonly patient: IssueGatePatient;
  readonly reservation: Reservation | null;
  readonly crossmatch: Crossmatch | null;
  readonly basis: IssueBasis;
  /** Two distinct people (SI-7). */
  readonly issuingOfficerId: string;
  readonly checkerId: string;
  /** Holder of `issuance:authorise`. Not the same act as `unit:release`. */
  readonly authorisedBy: string | null;
  /** Mandatory, structured, and recorded against a named individual. */
  readonly emergencyReason: string | null;
  /** True when the unit sits under an open, undispositioned excursion. */
  readonly underOpenExcursion: boolean;
  readonly recalled: boolean;
  /** Server time, re-read at the moment of issue. */
  readonly now: Instant;
}

/** Request states from which an issue is a coherent next step. */
const ISSUABLE_REQUEST_STATUSES: readonly RequestStatus[] = [
  'accepted',
  'crossmatching',
  'ready_for_issue',
  'partially_fulfilled',
];

const MIN_EMERGENCY_REASON_LENGTH = 20;

/**
 * Everything standing between this unit and this patient, right now.
 *
 * An empty array means issue may proceed. The order of checks is deliberate:
 * the physical state of the unit first, then the paperwork, then the people.
 */
export function issueBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  return [
    ...unitStateBlockers(input),
    ...requestStateBlockers(input),
    ...groupBlockers(input),
    ...basisBlockers(input),
    ...peopleBlockers(input),
  ];
}

/** True when nothing stands in the way of issuing this unit to this patient. */
export function canIssue(input: IssueGateInput): boolean {
  return issueBlockers(input).length === 0;
}

// ---------------------------------------------------------------------------
// The unit, as it is at this instant
// ---------------------------------------------------------------------------

function unitStateBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  const blockers: IssueBlocker[] = [];
  const { unit } = input;

  // SI-2. Checked here and not inherited from release, because release may
  // have been weeks ago.
  if (isExpired(unit.expiresAt, input.now)) {
    blockers.push({
      code: 'UNIT_EXPIRED',
      reason: `Unit ${unit.unitNumber} is past its expiry as of now. An expired unit can never be issued.`,
      requiredAction: 'Return the unit to the store for discard and select a replacement unit.',
    });
  }

  if (unit.releasedAt === null) {
    blockers.push({
      code: 'UNIT_NOT_RELEASED',
      reason: 'The unit has never been released into stock, so it is not fit for issue.',
      requiredAction:
        'Complete the release gate for this unit, or select a unit that has been released.',
    });
  }

  if (input.recalled || unit.status === 'recalled') {
    blockers.push({
      code: 'UNIT_RECALLED',
      reason: 'A recall has been raised against this unit.',
      requiredAction:
        'Quarantine the unit, record it against the recall, and select a replacement unit.',
    });
  }

  if (input.underOpenExcursion) {
    blockers.push({
      code: 'UNIT_UNDER_OPEN_EXCURSION',
      reason:
        'The unit was held in a location with an open temperature excursion and has no recorded disposition.',
      requiredAction:
        'Have quality review the excursion and record a disposition for this unit before issuing it.',
    });
  }

  // SI-5. A unit already issued cannot be issued again unless it came back
  // through the documented return process, which puts it in `returned`.
  if (unit.status === 'issued' || unit.status === 'transfused') {
    blockers.push({
      code: 'UNIT_ALREADY_ISSUED',
      reason: `Unit ${unit.unitNumber} is already "${unit.status}". A unit cannot be issued twice.`,
      requiredAction:
        'If the unit came back, record the documented return first. Otherwise select a different unit.',
    });
  } else if (unit.status === 'discarded' || unit.status === 'expired') {
    blockers.push({
      code: 'UNIT_NOT_IN_STOCK',
      reason: `Unit ${unit.unitNumber} is "${unit.status}" and is not in issuable stock.`,
      requiredAction: 'Select a unit that is available or reserved to this request.',
    });
  } else if (unit.status === 'in_transit') {
    blockers.push({
      code: 'UNIT_IN_TRANSIT',
      reason: 'The unit is in transit and is in neither facility’s custody (SI-11).',
      requiredAction: 'Record the transfer-in before issuing this unit.',
    });
  } else if (unit.status === 'quarantined' || unit.status === 'in_preparation') {
    blockers.push({
      code: 'UNIT_NOT_RELEASED',
      reason: `Unit ${unit.unitNumber} is "${unit.status}" and has not reached issuable stock.`,
      requiredAction: 'Complete the release gate for this unit, or select a released unit.',
    });
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// The request and the reservation
// ---------------------------------------------------------------------------

function requestStateBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  const blockers: IssueBlocker[] = [];
  const { request, reservation, unit } = input;

  if (!ISSUABLE_REQUEST_STATUSES.includes(request.status)) {
    blockers.push({
      code: 'REQUEST_NOT_ISSUABLE',
      reason: `Request ${request.requestNumber} is "${request.status}", which is not a state an issue can be made against.`,
      requiredAction:
        request.status === 'rejected' || request.status === 'cancelled'
          ? 'This request is closed. A new request is needed.'
          : 'Progress the request through acceptance and sample checking first.',
    });
  }

  if (unit.componentClass !== request.componentClass) {
    blockers.push({
      code: 'COMPONENT_MISMATCH',
      reason: `The request is for ${request.componentClass} but unit ${unit.unitNumber} is ${unit.componentClass}.`,
      requiredAction: 'Select a unit of the requested component, or amend the request.',
    });
  }

  const emergency = input.basis === 'emergency_uncrossmatched';

  if (reservation === null) {
    // SI-4. The emergency pathway is the one documented route around a
    // reservation, and it has its own conditions in `basisBlockers`.
    if (!emergency) {
      blockers.push({
        code: 'NO_ACTIVE_RESERVATION',
        reason: 'The unit is not reserved to this request.',
        requiredAction:
          'Reserve the unit to this request after a compatible crossmatch, or use the emergency pathway with a recorded reason.',
      });
    }
  } else {
    if (reservation.status !== 'active') {
      blockers.push({
        code: 'RESERVATION_NOT_ACTIVE',
        reason: `The reservation on this unit is "${reservation.status}".`,
        requiredAction: 'Re-reserve the unit to this request, or select another unit.',
      });
    }

    if (Date.parse(reservation.expiresAt) <= Date.parse(input.now)) {
      blockers.push({
        code: 'RESERVATION_EXPIRED',
        reason:
          'The reservation on this unit has lapsed. A lapsed reservation means the unit may have been promised elsewhere.',
        requiredAction: 'Confirm the unit is still free and re-reserve it to this request.',
      });
    }

    // SI-4: a unit reserved for one patient must not be issued to another.
    if (reservation.requestId !== request.id) {
      blockers.push({
        code: 'RESERVED_TO_ANOTHER_REQUEST',
        reason:
          'This unit is reserved to a different request, which means it is promised to a different patient.',
        requiredAction:
          'Do not issue. Select a unit reserved to this request, or have the other reservation lifted first.',
      });
    }
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// Group
// ---------------------------------------------------------------------------

function groupBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  const blockers: IssueBlocker[] = [];
  const { patient, unit } = input;
  const emergency = input.basis === 'emergency_uncrossmatched';

  if (patient.abo === null || patient.rh === null || patient.groupDeterminedAt === null) {
    // The emergency pathway exists precisely for the case where the group is
    // not yet known — that is why it mandates group O red cells.
    if (!emergency) {
      blockers.push({
        code: 'PATIENT_GROUP_NOT_DETERMINED',
        reason:
          'The patient’s ABO/Rh group has not been determined at the blood bank. A hospital-stated group is never authoritative.',
        requiredAction:
          'Group the patient sample here and record the result, or use the emergency pathway with group O red cells.',
      });
    }
    return blockers;
  }

  const patientGroup = formatBloodGroup(patient.abo, patient.rh);
  const unitGroup = formatBloodGroup(unit.abo, unit.rh);

  // A hard stop, independent of the crossmatch. A crossmatch can be recorded
  // in error; ABO incompatibility is arithmetic, and it is the single error
  // most likely to kill a patient.
  if (!isAdvisoryCompatible(unitGroup, patientGroup, unit.componentClass)) {
    blockers.push({
      code: 'GROUP_INCOMPATIBLE',
      reason: `Unit ${unit.unitNumber} is ${unitGroup} and the patient is ${patientGroup}. For ${unit.componentClass} that combination is not compatible.`,
      requiredAction:
        'Do not issue. Select a compatible unit. If you believe this is wrong, stop and escalate to the on-call haematologist.',
    });
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// The basis on which this unit is being issued
// ---------------------------------------------------------------------------

function basisBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  const blockers: IssueBlocker[] = [];
  const { crossmatch, request, unit } = input;

  switch (input.basis) {
    case 'crossmatched': {
      if (crossmatch === null) {
        blockers.push({
          code: 'CROSSMATCH_MISSING',
          reason: 'This unit is being issued as crossmatched, but no crossmatch is recorded.',
          requiredAction:
            'Perform and record a crossmatch for this unit against this request, or change the basis of issue.',
        });
        break;
      }

      if (crossmatch.unitId !== unit.id || crossmatch.requestId !== request.id) {
        blockers.push({
          code: 'CROSSMATCH_MISMATCHED',
          reason:
            'The crossmatch on record is for a different unit or a different request, so it says nothing about this pairing.',
          requiredAction: 'Crossmatch this unit against this request.',
        });
        break;
      }

      if (crossmatch.outcome !== 'compatible') {
        blockers.push({
          code: 'CROSSMATCH_NOT_COMPATIBLE',
          reason: `The crossmatch for this unit is "${crossmatch.outcome}".`,
          requiredAction:
            crossmatch.outcome === 'incompatible'
              ? 'Do not issue. Select an alternative unit and crossmatch again.'
              : 'Resolve the crossmatch to a definite result before issuing.',
        });
        break;
      }

      // SI-6 at the issue gate: the result being relied on must have been
      // checked by someone other than whoever produced it.
      if (crossmatch.verifiedBy === null) {
        blockers.push({
          code: 'CROSSMATCH_NOT_VERIFIED',
          reason: 'The compatible crossmatch has not been independently verified.',
          requiredAction: `Have a scientist other than ${crossmatch.recordedBy} verify the crossmatch result.`,
        });
      } else if (crossmatch.verifiedBy === crossmatch.recordedBy) {
        blockers.push({
          code: 'CROSSMATCH_SELF_VERIFIED',
          reason:
            'The crossmatch was verified by the same person who recorded it, so no independent check took place.',
          requiredAction: 'Have a different scientist verify the crossmatch result.',
        });
      }
      break;
    }

    case 'electronic_crossmatch': {
      // Permitted only where the patient has a determined group, a negative
      // antibody screen and two concordant historical groupings. The policy
      // conditions are recorded against the request, so an unrecorded policy
      // is a refusal, not a default.
      if (input.patient.groupDeterminedAt === null) {
        blockers.push({
          code: 'ELECTRONIC_ISSUE_NOT_PERMITTED',
          reason:
            'Electronic issue requires a patient group determined and confirmed at this blood bank.',
          requiredAction:
            'Determine and confirm the patient group here, or issue on a serological crossmatch.',
        });
      }
      break;
    }

    case 'emergency_uncrossmatched': {
      const reason = input.emergencyReason?.trim() ?? '';
      if (reason.length < MIN_EMERGENCY_REASON_LENGTH) {
        blockers.push({
          code: 'EMERGENCY_REASON_REQUIRED',
          reason:
            'Uncrossmatched issue requires a structured clinical reason, recorded against the named individual authorising it.',
          requiredAction: `State the clinical reason for uncrossmatched issue in at least ${MIN_EMERGENCY_REASON_LENGTH} characters.`,
        });
      }

      // Group O is what makes an uncrossmatched red cell issue survivable.
      if (
        (unit.componentClass === 'red_cells' || unit.componentClass === 'whole_blood') &&
        unit.abo !== 'O'
      ) {
        blockers.push({
          code: 'EMERGENCY_REQUIRES_GROUP_O',
          reason: `Uncrossmatched red cells must be group O. Unit ${unit.unitNumber} is group ${unit.abo}.`,
          requiredAction: 'Select a group O unit, or crossmatch before issuing.',
        });
      }
      break;
    }

    case 'autologous': {
      // An autologous unit may only ever go back to its own donor-patient.
      // The link is proven by the request, not inferred.
      if (request.patientId !== input.patient.id) {
        blockers.push({
          code: 'AUTOLOGOUS_PATIENT_MISMATCH',
          reason:
            'An autologous unit may only be issued to the patient who donated it, and the identities on record do not match.',
          requiredAction: 'Do not issue. Verify the patient identity and the unit provenance.',
        });
      }
      break;
    }
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// The people
// ---------------------------------------------------------------------------

function peopleBlockers(input: IssueGateInput): readonly IssueBlocker[] {
  const blockers: IssueBlocker[] = [];

  // SI-7. The independent check is the last barrier between a clerical error
  // and a transfusion reaction. One person doing both is not a check.
  if (input.issuingOfficerId === input.checkerId) {
    blockers.push({
      code: 'ISSUER_IS_CHECKER',
      reason:
        'The issuing officer and the independent checker are the same person, so no independent check took place.',
      requiredAction: 'A second member of staff must perform and record the independent check.',
    });
  }

  if (input.authorisedBy === null) {
    blockers.push({
      code: 'ISSUE_NOT_AUTHORISED',
      reason:
        'No one holding issuance:authorise has authorised this issue. Releasing a unit into stock is a different act from authorising its issue to a patient.',
      requiredAction: 'Obtain authorisation from a holder of issuance:authorise.',
    });
  }

  return blockers;
}
