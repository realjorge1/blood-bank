/**
 * Release-gate tests.
 *
 * These are violation attempts, not demonstrations. Each one tries to get an
 * unsafe unit to `available` and asserts that it is refused — and, where it
 * matters, refused *for the right reason*. A test that only asserted
 * `blockers.length > 0` would pass even if the gate blocked for an unrelated
 * reason, which is how a real gate rots.
 */

import { describe, expect, it } from 'vitest';

import {
  MANDATORY_MARKER_TESTS,
  type GroupingResult,
  type ReleaseGateInput,
  isRecordClearForRelease,
  releaseActBlockers,
  unitReleaseBlockers,
} from './release-gate';
import type { Consignment, Supplier, TestResult } from './types';

const NOW = '2026-11-22T10:00:00.000Z';
const WELL_IN_DATE = '2026-12-20T10:00:00.000Z';
const ALREADY_EXPIRED = '2026-11-21T10:00:00.000Z';

const SCIENTIST = 'user-scientist';
const VERIFIER = 'user-verifier';
const QUALITY_OFFICER = 'user-quality';

function clearResult(testCode: string): TestResult {
  return {
    id: `res-${testCode}`,
    testCode,
    outcome: 'non_reactive',
    recordedBy: SCIENTIST,
    recordedAt: '2026-11-21T09:00:00.000Z',
    verifiedBy: VERIFIER,
    verifiedAt: '2026-11-21T11:00:00.000Z',
    note: null,
  };
}

/** A complete, verified, clear in-house panel. */
function fullPanel(): TestResult[] {
  return [
    ...MANDATORY_MARKER_TESTS.map(clearResult),
    { ...clearResult('antibody_screen'), outcome: 'negative' },
  ];
}

function agreedGrouping(): GroupingResult {
  return {
    forwardAbo: 'O',
    reverseAbo: 'O',
    rhD: 'negative',
    recordedBy: SCIENTIST,
    recordedAt: '2026-11-21T09:00:00.000Z',
    verifiedBy: VERIFIER,
    verifiedAt: '2026-11-21T11:00:00.000Z',
  };
}

const SUPPLIER: Supplier = {
  id: 'sup-1',
  name: 'National Blood Service',
  registrationNumber: 'NBS-0001',
  active: true,
};

function goodConsignment(): Consignment {
  return {
    id: 'con-1',
    reference: 'CON-2026-000014',
    supplierId: SUPPLIER.id,
    receivedAt: '2026-11-20T08:00:00.000Z',
    receivedBy: 'user-store',
    releaseCertificateReference: 'NBS-REL-88213',
    coldChainIntactOnArrival: true,
    inspectionNote: null,
  };
}

/** A unit that should sail through the in-house gate. */
function clearInHouse(): ReleaseGateInput {
  return {
    unit: {
      origin: 'in_house',
      status: 'quarantined',
      componentClass: 'red_cells',
      abo: 'O',
      rh: 'negative',
      expiresAt: WELL_IN_DATE,
      labelVerified: true,
      results: fullPanel(),
    },
    grouping: agreedGrouping(),
    consignment: null,
    supplier: null,
    now: NOW,
  };
}

/** A unit that should sail through the external gate. */
function clearExternal(): ReleaseGateInput {
  return {
    unit: {
      origin: 'external',
      status: 'quarantined',
      componentClass: 'red_cells',
      abo: 'O',
      rh: 'negative',
      expiresAt: WELL_IN_DATE,
      labelVerified: true,
      // No marker panel: the supplier performed and certified it.
      results: [],
    },
    grouping: agreedGrouping(),
    consignment: goodConsignment(),
    supplier: SUPPLIER,
    now: NOW,
  };
}

function codes(input: ReleaseGateInput): string[] {
  return unitReleaseBlockers(input).map((b) => b.code);
}

// ---------------------------------------------------------------------------

describe('the baseline cases are genuinely clear', () => {
  it('releases a fully tested, verified, in-date in-house unit', () => {
    expect(unitReleaseBlockers(clearInHouse())).toEqual([]);
    expect(isRecordClearForRelease(clearInHouse())).toBe(true);
  });

  it('releases a certified, inspected, confirmed-group external unit', () => {
    expect(unitReleaseBlockers(clearExternal())).toEqual([]);
    expect(isRecordClearForRelease(clearExternal())).toBe(true);
  });
});

describe('an untested in-house unit cannot be released', () => {
  /**
   * The defect this guards against: a gate that asks "is anything in the
   * result set reactive?" answers "no" for an empty set. An untested unit then
   * passes silently. The gate must demand each test by name.
   */
  it('blocks an empty panel once per mandatory test, naming each one', () => {
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, results: [] },
    };

    const blockers = unitReleaseBlockers(input);
    const missing = blockers.filter((b) => b.code === 'MANDATORY_TEST_MISSING');

    expect(missing).toHaveLength(MANDATORY_MARKER_TESTS.length);
    expect(blockers.map((b) => b.code)).toContain('ANTIBODY_SCREEN_MISSING');

    // Each mandatory test is named in the reason text, so the bench knows
    // exactly which tube to run.
    for (const label of [
      'HIV 1/2',
      'Hepatitis B surface antigen',
      'Hepatitis C',
      'Syphilis',
      'Malaria',
    ]) {
      expect(missing.some((b) => b.reason.includes(label))).toBe(true);
    }
  });

  it('blocks when a single mandatory test is absent', () => {
    const withoutHcv = fullPanel().filter((r) => r.testCode !== 'hcv');
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, results: withoutHcv },
    };

    const blockers = unitReleaseBlockers(input);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.code).toBe('MANDATORY_TEST_MISSING');
    expect(blockers[0]?.reason).toContain('Hepatitis C');
  });

  it.each(['reactive', 'indeterminate', 'invalid', 'pending', 'not_done'] as const)(
    'blocks a mandatory test recorded as "%s"',
    (outcome) => {
      const panel = fullPanel().map((r) => (r.testCode === 'hiv_1_2' ? { ...r, outcome } : r));
      const input: ReleaseGateInput = {
        ...clearInHouse(),
        unit: { ...clearInHouse().unit, results: panel },
      };

      const blockers = unitReleaseBlockers(input);
      expect(blockers.map((b) => b.code)).toEqual(['MANDATORY_TEST_NOT_CLEAR']);
      expect(blockers[0]?.reason).toContain('HIV 1/2');
    },
  );

  it('blocks a result that nobody independently verified', () => {
    const panel = fullPanel().map((r) =>
      r.testCode === 'syphilis' ? { ...r, verifiedBy: null, verifiedAt: null } : r,
    );
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, results: panel },
    };

    expect(codes(input)).toEqual(['TEST_NOT_VERIFIED']);
  });

  it('blocks a positive antibody screen pending identification', () => {
    const panel = fullPanel().map((r) =>
      r.testCode === 'antibody_screen' ? { ...r, outcome: 'positive' as const } : r,
    );
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, results: panel },
    };

    expect(codes(input)).toEqual(['ANTIBODY_SCREEN_POSITIVE']);
  });
});

describe('provenance selects the gate, and nothing else does', () => {
  /**
   * ADR-0009 / PROV-5. The in-house gate counts a full panel; the external
   * gate does not demand one. If provenance were inferred from a missing
   * donation link, an in-house unit whose link was null would silently take
   * the external gate — and an untested unit would be released on a
   * certificate that does not exist.
   */
  it('does not demand a marker panel from a received unit', () => {
    // Same empty result set that produced six blockers for an in-house unit.
    const blockers = unitReleaseBlockers(clearExternal());
    expect(blockers).toEqual([]);
  });

  it('demands a marker panel from a collected unit even when everything else is in place', () => {
    const asInHouse: ReleaseGateInput = {
      ...clearExternal(),
      unit: { ...clearExternal().unit, origin: 'in_house' },
    };

    // Flipping origin alone turns a clear record into a blocked one. That is
    // the proof that origin — not the presence of a consignment or a donation
    // — is what selects the gate.
    const blockers = unitReleaseBlockers(asInHouse);
    expect(blockers.filter((b) => b.code === 'MANDATORY_TEST_MISSING')).toHaveLength(
      MANDATORY_MARKER_TESTS.length,
    );
  });

  it('blocks a received unit with no supplier release certificate', () => {
    const input: ReleaseGateInput = {
      ...clearExternal(),
      consignment: { ...goodConsignment(), releaseCertificateReference: null },
    };

    expect(codes(input)).toEqual(['SUPPLIER_RELEASE_CERTIFICATE_MISSING']);
  });

  it('blocks a received unit whose arrival inspection is outstanding', () => {
    const input: ReleaseGateInput = {
      ...clearExternal(),
      consignment: { ...goodConsignment(), coldChainIntactOnArrival: null },
    };

    expect(codes(input)).toEqual(['RECEIPT_INSPECTION_OUTSTANDING']);
  });

  it('blocks a received unit whose cold chain was breached in transit', () => {
    const input: ReleaseGateInput = {
      ...clearExternal(),
      consignment: { ...goodConsignment(), coldChainIntactOnArrival: false },
    };

    expect(codes(input)).toEqual(['COLD_CHAIN_BREACH_ON_ARRIVAL']);
  });

  it('blocks a received unit from a supplier that is no longer registered', () => {
    const input: ReleaseGateInput = {
      ...clearExternal(),
      supplier: { ...SUPPLIER, active: false },
    };

    expect(codes(input)).toEqual(['SUPPLIER_NOT_ACTIVE']);
  });

  it('blocks a received unit with no consignment, and says so once', () => {
    const input: ReleaseGateInput = { ...clearExternal(), consignment: null };
    const blockers = unitReleaseBlockers(input);

    expect(blockers.map((b) => b.code)).toEqual(['CONSIGNMENT_MISSING']);
  });

  it('demands a confirmatory group determined here, not the supplier label', () => {
    const input: ReleaseGateInput = { ...clearExternal(), grouping: null };
    const blockers = unitReleaseBlockers(input);

    expect(blockers.map((b) => b.code)).toEqual(['GROUPING_NOT_RECORDED']);
    expect(blockers[0]?.requiredAction).toContain('supplier-stated group is not sufficient');
  });
});

describe('grouping discrepancies block both provenances', () => {
  it.each(['in_house', 'external'] as const)(
    'blocks a forward/reverse disagreement (%s)',
    (origin) => {
      const base = origin === 'in_house' ? clearInHouse() : clearExternal();
      const input: ReleaseGateInput = {
        ...base,
        grouping: { ...agreedGrouping(), forwardAbo: 'A', reverseAbo: 'O' },
      };

      const blockers = unitReleaseBlockers(input);
      expect(blockers.map((b) => b.code)).toContain('GROUPING_DISCREPANT');
      expect(blockers.some((b) => b.requiredAction.startsWith('Do not release'))).toBe(true);
    },
  );

  it('blocks when the label disagrees with the determined ABO group', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = {
      ...base,
      unit: { ...base.unit, abo: 'A' },
    };

    expect(codes(input)).toContain('LABEL_GROUP_MISMATCH');
  });

  it('blocks when the label disagrees with the determined Rh type', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = {
      ...base,
      unit: { ...base.unit, rh: 'positive' },
    };

    expect(codes(input)).toContain('LABEL_RH_MISMATCH');
  });

  it('blocks indeterminate Rh typing', () => {
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      grouping: { ...agreedGrouping(), rhD: 'indeterminate' },
    };

    expect(codes(input)).toContain('RH_INDETERMINATE');
  });

  it('blocks grouping that was never independently verified', () => {
    const input: ReleaseGateInput = {
      ...clearInHouse(),
      grouping: { ...agreedGrouping(), verifiedBy: null, verifiedAt: null },
    };

    expect(codes(input)).toEqual(['GROUPING_NOT_VERIFIED']);
  });
});

describe('checks that hold whatever the provenance', () => {
  it.each(['in_house', 'external'] as const)('blocks an expired unit (%s)', (origin) => {
    const base = origin === 'in_house' ? clearInHouse() : clearExternal();
    const input: ReleaseGateInput = {
      ...base,
      unit: { ...base.unit, expiresAt: ALREADY_EXPIRED },
    };

    expect(codes(input)).toContain('UNIT_EXPIRED');
  });

  it('treats a unit expiring exactly now as expired', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = { ...base, unit: { ...base.unit, expiresAt: NOW } };

    expect(codes(input)).toContain('UNIT_EXPIRED');
  });

  it('blocks a unit whose label was never scanned back', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = { ...base, unit: { ...base.unit, labelVerified: false } };

    expect(codes(input)).toEqual(['LABEL_NOT_VERIFIED']);
  });

  it.each(['issued', 'discarded', 'transfused', 'recalled', 'in_transit'] as const)(
    'refuses to release from status "%s"',
    (status) => {
      const base = clearInHouse();
      const input: ReleaseGateInput = { ...base, unit: { ...base.unit, status } };

      expect(codes(input)).toContain('STATUS_NOT_RELEASABLE');
    },
  );

  it('says nothing is needed when the unit is already available', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = { ...base, unit: { ...base.unit, status: 'available' } };
    const blocker = unitReleaseBlockers(input).find((b) => b.code === 'STATUS_NOT_RELEASABLE');

    expect(blocker?.requiredAction).toContain('already released');
  });
});

describe('separation of duties is a property of the act, not the record', () => {
  it('lets an independent quality officer release a clear unit', () => {
    expect(releaseActBlockers(clearInHouse(), QUALITY_OFFICER)).toEqual([]);
  });

  it('refuses a releaser who recorded the test results', () => {
    const blockers = releaseActBlockers(clearInHouse(), SCIENTIST);

    expect(blockers.map((b) => b.code)).toEqual(['RELEASER_RECORDED_EVIDENCE']);
  });

  it('refuses a releaser who recorded the grouping', () => {
    const base = clearExternal();
    const blockers = releaseActBlockers(base, SCIENTIST);

    expect(blockers.map((b) => b.code)).toEqual(['RELEASER_RECORDED_EVIDENCE']);
  });

  it('keeps record blockers and act blockers distinct', () => {
    const base = clearInHouse();
    const input: ReleaseGateInput = { ...base, unit: { ...base.unit, labelVerified: false } };

    expect(unitReleaseBlockers(input)).toHaveLength(1);
    expect(releaseActBlockers(input, SCIENTIST)).toHaveLength(2);
  });
});

describe('every blocker is actionable', () => {
  /**
   * Non-negotiable #10. A blocker that names the problem without naming the
   * next step is read by someone with a patient waiting, and wastes the only
   * resource that matters.
   */
  const everyFailingShape: ReleaseGateInput[] = [
    {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, results: [], labelVerified: false },
      grouping: null,
    },
    { ...clearExternal(), consignment: null, supplier: null, grouping: null },
    {
      ...clearExternal(),
      consignment: {
        ...goodConsignment(),
        releaseCertificateReference: null,
        coldChainIntactOnArrival: false,
      },
      supplier: { ...SUPPLIER, active: false },
    },
    {
      ...clearInHouse(),
      unit: { ...clearInHouse().unit, status: 'issued', expiresAt: ALREADY_EXPIRED, abo: 'AB' },
      grouping: { ...agreedGrouping(), rhD: 'indeterminate', verifiedBy: null, verifiedAt: null },
    },
  ];

  it('gives every blocker a code, a reason and a required action', () => {
    const all = everyFailingShape.flatMap((input) => unitReleaseBlockers(input));
    expect(all.length).toBeGreaterThan(10);

    for (const blocker of all) {
      expect(blocker.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(blocker.reason.length).toBeGreaterThan(20);
      expect(blocker.requiredAction.length).toBeGreaterThan(20);
    }
  });
});
