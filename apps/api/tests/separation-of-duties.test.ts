/**
 * Separation-of-duties guard tests.
 *
 * Each case asserts both halves of the rule: that the same actor is refused,
 * AND that a different actor is permitted. A guard that refuses everything
 * would pass a one-sided test while making the system unusable — which is the
 * failure mode that leads to staff working around the software.
 */

import { describe, expect, it } from 'vitest';
import { makeTestContext } from '../src/core/request-context.js';
import {
  assertCheckerDistinctFromIssuer,
  assertCrossmatchVerifierDistinct,
  assertDiscardApproverDistinct,
  assertDistinctActors,
  assertNoPrivilegeEscalation,
  assertReleaserNotTester,
  assertTestVerifierDistinct,
  evaluateSingleOperatorMode,
} from '../src/core/separation-of-duties.js';
import { InvariantViolationError } from '../src/core/errors.js';

const ALICE = '00000000-0000-0000-0000-00000000a11c';
const BOB = '00000000-0000-0000-0000-00000000b0b0';

const alice = makeTestContext({ userId: ALICE, displayName: 'A. Mwangi' });

describe('SOD-1 — test verification', () => {
  it('refuses the recorder verifying their own result', () => {
    expect(() => assertTestVerifierDistinct(alice, ALICE)).toThrow(InvariantViolationError);
  });

  it('permits a different scientist to verify', () => {
    expect(() => assertTestVerifierDistinct(alice, BOB)).not.toThrow();
  });

  it('permits verification when no recorder is known yet', () => {
    expect(() => assertTestVerifierDistinct(alice, null)).not.toThrow();
  });

  it('produces an error naming the rule and the required action', () => {
    try {
      assertTestVerifierDistinct(alice, ALICE);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(InvariantViolationError);
      const invariant = error as InvariantViolationError;
      expect(invariant.code).toBe('SAME_ACTOR_FORBIDDEN');
      expect(invariant.httpStatus).toBe(422);
      expect(JSON.stringify(invariant.details)).toContain('SOD-1');
      // The operator must be told what to do, not merely that it failed.
      expect(JSON.stringify(invariant.details)).toMatch(/another qualified scientist/i);
    }
  });
});

describe('SOD-2 — crossmatch verification', () => {
  it('refuses the performer verifying their own crossmatch', () => {
    expect(() => assertCrossmatchVerifierDistinct(alice, ALICE)).toThrow(/cannot also verify it/i);
  });

  it('permits a different scientist', () => {
    expect(() => assertCrossmatchVerifierDistinct(alice, BOB)).not.toThrow();
  });
});

describe('SOD-3 — the releaser must not be a tester', () => {
  it('refuses release by someone who recorded a gating result', () => {
    expect(() => assertReleaserNotTester(alice, [BOB, ALICE])).toThrow(
      /recorded a test result that gates this release/i,
    );
  });

  it('permits release by someone who recorded nothing for this unit', () => {
    expect(() => assertReleaserNotTester(alice, [BOB])).not.toThrow();
  });

  it('permits release when no gating results were recorded by a person', () => {
    expect(() => assertReleaserNotTester(alice, [])).not.toThrow();
  });
});

describe('SOD-4 — the independent check at issue', () => {
  it('refuses the issuer acting as their own checker', () => {
    expect(() => assertCheckerDistinctFromIssuer(alice, ALICE)).toThrow(/independent checker/i);
  });

  it('permits a second member of staff', () => {
    expect(() => assertCheckerDistinctFromIssuer(alice, BOB)).not.toThrow();
  });
});

describe('SOD-6 — discard approval', () => {
  it('refuses the requester approving their own discard', () => {
    expect(() => assertDiscardApproverDistinct(alice, ALICE)).toThrow(/approve it/i);
  });

  it('permits a different approver', () => {
    expect(() => assertDiscardApproverDistinct(alice, BOB)).not.toThrow();
  });
});

describe('SOD-8 — privilege escalation', () => {
  const granter = makeTestContext({
    userId: ALICE,
    permissions: new Set(['user:role:assign', 'unit:read', 'donor:read']),
  });

  it('refuses granting a permission the granter does not hold', () => {
    expect(() => assertNoPrivilegeEscalation(granter, ['unit:release'])).toThrow(
      /cannot grant a permission you do not hold/i,
    );
  });

  it('names each permission that would be an escalation', () => {
    try {
      assertNoPrivilegeEscalation(granter, ['unit:release', 'issuance:issue', 'unit:read']);
      expect.unreachable('should have thrown');
    } catch (error) {
      const detail = JSON.stringify((error as InvariantViolationError).details);
      expect(detail).toContain('unit:release');
      expect(detail).toContain('issuance:issue');
      // A permission the granter does hold is not an escalation.
      expect(detail).not.toContain('you do not hold unit:read');
    }
  });

  it('permits granting permissions the granter holds', () => {
    expect(() => assertNoPrivilegeEscalation(granter, ['unit:read', 'donor:read'])).not.toThrow();
  });

  it('permits an empty grant', () => {
    expect(() => assertNoPrivilegeEscalation(granter, [])).not.toThrow();
  });
});

describe('assertDistinctActors', () => {
  it('treats a null counterpart as no conflict', () => {
    expect(() =>
      assertDistinctActors({
        rule: 'SOD-X',
        actorId: ALICE,
        counterpartId: null,
        action: 'do the thing',
        counterpartAction: 'did the other thing',
        requiredAction: 'ask someone else',
      }),
    ).not.toThrow();
  });

  it('treats an undefined counterpart as no conflict', () => {
    expect(() =>
      assertDistinctActors({
        rule: 'SOD-X',
        actorId: ALICE,
        counterpartId: undefined,
        action: 'do the thing',
        counterpartAction: 'did the other thing',
        requiredAction: 'ask someone else',
      }),
    ).not.toThrow();
  });
});

describe('single_operator_mode', () => {
  it('is refused by default', () => {
    // The default must be the safe one: a facility that has not opted in does
    // not get a silent bypass.
    const decision = evaluateSingleOperatorMode(null, 'SOD-1');
    expect(decision.permitted).toBe(false);
    expect(decision.requiresQualityReview).toBe(false);
  });

  it('is refused when enabled for a different rule', () => {
    const decision = evaluateSingleOperatorMode({ singleOperatorRules: ['SOD-4'] }, 'SOD-1');
    expect(decision.permitted).toBe(false);
  });

  it('always raises a quality review when it does permit', () => {
    const decision = evaluateSingleOperatorMode({ singleOperatorRules: ['SOD-1'] }, 'SOD-1');
    expect(decision.permitted).toBe(true);
    // Permitted but never silent.
    expect(decision.requiresQualityReview).toBe(true);
    expect(decision.reason).toContain('SOD-1');
  });
});
