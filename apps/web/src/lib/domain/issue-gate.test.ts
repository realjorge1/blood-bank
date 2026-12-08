/**
 * Issue-gate tests.
 *
 * Each case is an attempt to get a unit out of the door that should not go,
 * and asserts the specific refusal. The safety invariants from the product
 * requirements are named in the describe blocks so a reviewer can trace each
 * one to a test.
 */

import { describe, expect, it } from 'vitest';

import { type IssueGateInput, canIssue, issueBlockers } from './issue-gate';
import type { Crossmatch, Reservation } from './types';

const NOW = '2026-11-22T10:00:00.000Z';
const IN_DATE = '2026-12-20T10:00:00.000Z';
const EXPIRED = '2026-11-22T09:59:59.000Z';

const SCIENTIST = 'user-scientist';
const VERIFIER = 'user-verifier';
const ISSUER = 'user-issuer';
const CHECKER = 'user-checker';
const APPROVER = 'user-approver';

const REQUEST_ID = 'req-1';
const UNIT_ID = 'unit-1';
const PATIENT_ID = 'pat-1';

function reservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'rsv-1',
    unitId: UNIT_ID,
    requestId: REQUEST_ID,
    status: 'active',
    reservedAt: '2026-11-22T08:00:00.000Z',
    expiresAt: '2026-11-23T08:00:00.000Z',
    reservedBy: SCIENTIST,
    ...overrides,
  };
}

function crossmatch(overrides: Partial<Crossmatch> = {}): Crossmatch {
  return {
    id: 'xm-1',
    requestId: REQUEST_ID,
    unitId: UNIT_ID,
    outcome: 'compatible',
    method: 'column_agglutination',
    recordedBy: SCIENTIST,
    recordedAt: '2026-11-22T09:00:00.000Z',
    verifiedBy: VERIFIER,
    verifiedAt: '2026-11-22T09:30:00.000Z',
    ...overrides,
  };
}

/** An issue that should proceed: everything in place, everyone distinct. */
function clearIssue(): IssueGateInput {
  return {
    unit: {
      id: UNIT_ID,
      unitNumber: 'HAEM12612000041K-E0336',
      status: 'reserved',
      componentClass: 'red_cells',
      abo: 'A',
      rh: 'positive',
      expiresAt: IN_DATE,
      releasedAt: '2026-11-21T14:00:00.000Z',
    },
    request: {
      id: REQUEST_ID,
      requestNumber: 'REQ-2026-000118',
      status: 'ready_for_issue',
      componentClass: 'red_cells',
      patientId: PATIENT_ID,
    },
    patient: {
      id: PATIENT_ID,
      abo: 'A',
      rh: 'positive',
      groupDeterminedAt: '2026-11-22T08:30:00.000Z',
    },
    reservation: reservation(),
    crossmatch: crossmatch(),
    basis: 'crossmatched',
    issuingOfficerId: ISSUER,
    checkerId: CHECKER,
    authorisedBy: APPROVER,
    emergencyReason: null,
    underOpenExcursion: false,
    recalled: false,
    now: NOW,
  };
}

function codes(input: IssueGateInput): string[] {
  return issueBlockers(input).map((b) => b.code);
}

// ---------------------------------------------------------------------------

describe('the baseline issue is genuinely clear', () => {
  it('permits a crossmatched, reserved, authorised issue', () => {
    expect(issueBlockers(clearIssue())).toEqual([]);
    expect(canIssue(clearIssue())).toBe(true);
  });
});

describe('SI-2: a unit expired at the instant of issue cannot be issued', () => {
  it('refuses a unit that expired one second ago', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, expiresAt: EXPIRED } })).toContain(
      'UNIT_EXPIRED',
    );
  });

  it('refuses a unit expiring exactly now', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, expiresAt: NOW } })).toContain('UNIT_EXPIRED');
  });

  /**
   * The point of re-validating: the unit was fine when it was released and
   * fine when it was crossmatched. Only `now` has changed.
   */
  it('does not inherit the earlier conclusion that the unit was in date', () => {
    const base = clearIssue();
    const later: IssueGateInput = { ...base, now: '2027-01-05T10:00:00.000Z' };
    expect(codes(later)).toContain('UNIT_EXPIRED');
  });
});

describe('SI-5: a unit cannot be issued twice', () => {
  it.each(['issued', 'transfused'] as const)('refuses a unit already "%s"', (status) => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, status } })).toContain('UNIT_ALREADY_ISSUED');
  });

  it('permits a unit that came back through the documented return', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, status: 'returned' } })).toEqual([]);
  });

  it.each(['discarded', 'expired'] as const)('refuses a unit that is "%s"', (status) => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, status } })).toContain('UNIT_NOT_IN_STOCK');
  });
});

describe('SI-4: a unit goes to the patient it was reserved for', () => {
  it('refuses a unit reserved to a different request', () => {
    const base = clearIssue();
    const input = { ...base, reservation: reservation({ requestId: 'req-other' }) };

    const blockers = issueBlockers(input);
    expect(blockers.map((b) => b.code)).toContain('RESERVED_TO_ANOTHER_REQUEST');
    expect(blockers.some((b) => b.requiredAction.startsWith('Do not issue'))).toBe(true);
  });

  it('refuses an unreserved unit outside the emergency pathway', () => {
    const base = clearIssue();
    expect(codes({ ...base, reservation: null })).toContain('NO_ACTIVE_RESERVATION');
  });

  it('refuses a lapsed reservation, because the unit may be promised elsewhere', () => {
    const base = clearIssue();
    const input = {
      ...base,
      reservation: reservation({ expiresAt: '2026-11-22T09:00:00.000Z' }),
    };
    expect(codes(input)).toContain('RESERVATION_EXPIRED');
  });

  it.each(['consumed', 'expired', 'cancelled'] as const)(
    'refuses a reservation in state "%s"',
    (status) => {
      const base = clearIssue();
      expect(codes({ ...base, reservation: reservation({ status }) })).toContain(
        'RESERVATION_NOT_ACTIVE',
      );
    },
  );
});

describe('SI-6: the result being relied on was checked by someone else', () => {
  it('refuses an issue with no crossmatch on a crossmatched basis', () => {
    const base = clearIssue();
    expect(codes({ ...base, crossmatch: null })).toContain('CROSSMATCH_MISSING');
  });

  it('refuses an incompatible crossmatch', () => {
    const base = clearIssue();
    const blockers = issueBlockers({
      ...base,
      crossmatch: crossmatch({ outcome: 'incompatible' }),
    });
    expect(blockers.map((b) => b.code)).toContain('CROSSMATCH_NOT_COMPATIBLE');
    expect(blockers.some((b) => b.requiredAction.startsWith('Do not issue'))).toBe(true);
  });

  it.each(['pending', 'inconclusive'] as const)('refuses a "%s" crossmatch', (outcome) => {
    const base = clearIssue();
    expect(codes({ ...base, crossmatch: crossmatch({ outcome }) })).toContain(
      'CROSSMATCH_NOT_COMPATIBLE',
    );
  });

  it('refuses an unverified crossmatch', () => {
    const base = clearIssue();
    expect(
      codes({ ...base, crossmatch: crossmatch({ verifiedBy: null, verifiedAt: null }) }),
    ).toContain('CROSSMATCH_NOT_VERIFIED');
  });

  it('refuses a crossmatch verified by the person who recorded it', () => {
    const base = clearIssue();
    expect(codes({ ...base, crossmatch: crossmatch({ verifiedBy: SCIENTIST }) })).toContain(
      'CROSSMATCH_SELF_VERIFIED',
    );
  });

  it('refuses a crossmatch belonging to another unit', () => {
    const base = clearIssue();
    expect(codes({ ...base, crossmatch: crossmatch({ unitId: 'unit-other' }) })).toContain(
      'CROSSMATCH_MISMATCHED',
    );
  });

  it('refuses a crossmatch belonging to another request', () => {
    const base = clearIssue();
    expect(codes({ ...base, crossmatch: crossmatch({ requestId: 'req-other' }) })).toContain(
      'CROSSMATCH_MISMATCHED',
    );
  });
});

describe('SI-7: the issuing officer and the checker are different people', () => {
  it('refuses one person doing both halves of the check', () => {
    const base = clearIssue();
    expect(codes({ ...base, checkerId: ISSUER })).toContain('ISSUER_IS_CHECKER');
  });
});

describe('release and authorise are different acts', () => {
  it('refuses an unauthorised issue even when the unit is released and crossmatched', () => {
    const base = clearIssue();
    const blockers = issueBlockers({ ...base, authorisedBy: null });

    expect(blockers.map((b) => b.code)).toContain('ISSUE_NOT_AUTHORISED');
    expect(blockers.find((b) => b.code === 'ISSUE_NOT_AUTHORISED')?.reason).toContain(
      'different act',
    );
  });

  it('refuses a unit that was never released into stock', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, releasedAt: null } })).toContain(
      'UNIT_NOT_RELEASED',
    );
  });

  it.each(['quarantined', 'in_preparation'] as const)('refuses a unit still "%s"', (status) => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, status } })).toContain('UNIT_NOT_RELEASED');
  });
});

describe('ABO compatibility is a hard stop, independent of the crossmatch', () => {
  /**
   * A crossmatch result can be recorded in error. ABO incompatibility is
   * arithmetic, and it is the error most likely to kill the patient, so it is
   * checked separately and refuses even when a "compatible" crossmatch exists.
   */
  it('refuses group B red cells for a group A patient despite a verified compatible crossmatch', () => {
    const base = clearIssue();
    const input: IssueGateInput = { ...base, unit: { ...base.unit, abo: 'B' } };

    const blockers = issueBlockers(input);
    expect(blockers.map((b) => b.code)).toContain('GROUP_INCOMPATIBLE');
    expect(blockers.find((b) => b.code === 'GROUP_INCOMPATIBLE')?.requiredAction).toContain(
      'escalate',
    );
  });

  it('refuses Rh-positive red cells for an Rh-negative patient', () => {
    const base = clearIssue();
    const input: IssueGateInput = {
      ...base,
      patient: { ...base.patient, rh: 'negative' },
      unit: { ...base.unit, rh: 'positive' },
    };
    expect(codes(input)).toContain('GROUP_INCOMPATIBLE');
  });

  it('permits group O red cells for a group A patient', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, abo: 'O', rh: 'negative' } })).toEqual([]);
  });

  it('refuses issue when the patient was never grouped here', () => {
    const base = clearIssue();
    const blockers = issueBlockers({
      ...base,
      patient: { id: PATIENT_ID, abo: null, rh: null, groupDeterminedAt: null },
    });

    expect(blockers.map((b) => b.code)).toContain('PATIENT_GROUP_NOT_DETERMINED');
    expect(blockers.find((b) => b.code === 'PATIENT_GROUP_NOT_DETERMINED')?.reason).toContain(
      'never authoritative',
    );
  });

  it('refuses a unit of the wrong component for the request', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, componentClass: 'platelets' } })).toContain(
      'COMPONENT_MISMATCH',
    );
  });
});

describe('the emergency pathway is modelled, not forbidden', () => {
  function emergency(overrides: Partial<IssueGateInput> = {}): IssueGateInput {
    const base = clearIssue();
    return {
      ...base,
      basis: 'emergency_uncrossmatched',
      crossmatch: null,
      reservation: null,
      unit: { ...base.unit, status: 'available', abo: 'O', rh: 'negative' },
      patient: { id: PATIENT_ID, abo: null, rh: null, groupDeterminedAt: null },
      emergencyReason: 'Massive obstetric haemorrhage, group not yet available.',
      ...overrides,
    };
  }

  it('permits uncrossmatched group O with a recorded reason and an authorisation', () => {
    expect(issueBlockers(emergency())).toEqual([]);
  });

  it('refuses uncrossmatched issue with no reason', () => {
    expect(codes(emergency({ emergencyReason: null }))).toContain('EMERGENCY_REASON_REQUIRED');
  });

  it('refuses a token reason', () => {
    expect(codes(emergency({ emergencyReason: 'emergency' }))).toContain(
      'EMERGENCY_REASON_REQUIRED',
    );
  });

  it('refuses non-group-O red cells on the uncrossmatched pathway', () => {
    const input = emergency();
    const blockers = issueBlockers({ ...input, unit: { ...input.unit, abo: 'A' } });
    expect(blockers.map((b) => b.code)).toContain('EMERGENCY_REQUIRES_GROUP_O');
  });

  it('still requires an authorising individual in an emergency', () => {
    expect(codes(emergency({ authorisedBy: null }))).toContain('ISSUE_NOT_AUTHORISED');
  });

  it('still requires two distinct people in an emergency', () => {
    expect(codes(emergency({ checkerId: ISSUER }))).toContain('ISSUER_IS_CHECKER');
  });

  it('still refuses an expired unit in an emergency', () => {
    const input = emergency();
    expect(codes({ ...input, unit: { ...input.unit, expiresAt: EXPIRED } })).toContain(
      'UNIT_EXPIRED',
    );
  });
});

describe('the world may have changed since release', () => {
  it('refuses a recalled unit', () => {
    const base = clearIssue();
    expect(codes({ ...base, recalled: true })).toContain('UNIT_RECALLED');
  });

  it('refuses a unit under an open temperature excursion with no disposition', () => {
    const base = clearIssue();
    expect(codes({ ...base, underOpenExcursion: true })).toContain('UNIT_UNDER_OPEN_EXCURSION');
  });

  it('refuses a unit in transit, owned by neither facility', () => {
    const base = clearIssue();
    expect(codes({ ...base, unit: { ...base.unit, status: 'in_transit' } })).toContain(
      'UNIT_IN_TRANSIT',
    );
  });

  it.each(['rejected', 'cancelled', 'draft', 'submitted', 'sample_rejected'] as const)(
    'refuses an issue against a request that is "%s"',
    (status) => {
      const base = clearIssue();
      expect(codes({ ...base, request: { ...base.request, status } })).toContain(
        'REQUEST_NOT_ISSUABLE',
      );
    },
  );
});

describe('provenance does not reach the issue path', () => {
  /**
   * ADR-0009. Release branched on origin exactly once. After that there is one
   * shelf and one issue path, so the issue gate has no notion of provenance at
   * all — there is no field here to branch on, which is the strongest form the
   * guarantee can take. This test exists so that adding one is a visible,
   * deliberate change rather than a quiet drift.
   */
  it('exposes no provenance field on the issue gate input', () => {
    const input: Record<string, unknown> = { ...clearIssue() };
    const unit: Record<string, unknown> = { ...clearIssue().unit };

    expect(Object.keys(input)).not.toContain('origin');
    expect(Object.keys(unit)).not.toContain('origin');
    expect(Object.keys(unit)).not.toContain('donationId');
    expect(Object.keys(unit)).not.toContain('consignmentId');
  });
});

describe('every blocker is actionable', () => {
  it('gives every blocker a code, a reason and a required action', () => {
    const base = clearIssue();
    const disasters: IssueGateInput[] = [
      {
        ...base,
        unit: { ...base.unit, status: 'issued', expiresAt: EXPIRED, releasedAt: null, abo: 'B' },
        reservation: reservation({ requestId: 'req-other', status: 'expired' }),
        crossmatch: crossmatch({ outcome: 'incompatible' }),
        request: { ...base.request, status: 'rejected' },
        checkerId: ISSUER,
        authorisedBy: null,
        recalled: true,
        underOpenExcursion: true,
      },
      { ...base, basis: 'emergency_uncrossmatched', emergencyReason: '', crossmatch: null },
      {
        ...base,
        basis: 'electronic_crossmatch',
        patient: { ...base.patient, groupDeterminedAt: null },
      },
    ];

    const all = disasters.flatMap((input) => issueBlockers(input));
    expect(all.length).toBeGreaterThan(10);

    for (const blocker of all) {
      expect(blocker.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(blocker.reason.length).toBeGreaterThan(20);
      expect(blocker.requiredAction.length).toBeGreaterThan(20);
    }
  });
});
