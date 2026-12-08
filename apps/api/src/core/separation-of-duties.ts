/**
 * Separation-of-duties guards.
 *
 * These are checked here first, so the operator gets a clear message naming
 * what is required, and again in the database, so the rule holds whatever code
 * path ran (RBAC §6). Belt and braces is the correct posture: the application
 * layer provides the explanation, the database provides the guarantee.
 */

import { InvariantViolationError } from './errors.js';
import type { RequestContext } from './request-context.js';

export interface DistinctActorArgs {
  /** The rule being enforced, e.g. 'SOD-4'. */
  readonly rule: string;
  /** The person about to act. */
  readonly actorId: string;
  /** The person who performed the counterpart step. */
  readonly counterpartId: string | null | undefined;
  /** What the actor is trying to do, for the message. */
  readonly action: string;
  /** What the counterpart did, for the message. */
  readonly counterpartAction: string;
  /** What the operator should do instead. */
  readonly requiredAction: string;
}

/**
 * Assert that two steps are performed by different people.
 *
 * Holding both roles is fine; using both on the same record is not. That
 * distinction is why this is a record-level check and not a role-level one.
 */
export function assertDistinctActors(args: DistinctActorArgs): void {
  if (args.counterpartId === null || args.counterpartId === undefined) return;
  if (args.actorId !== args.counterpartId) return;

  throw new InvariantViolationError(
    'SAME_ACTOR_FORBIDDEN',
    `You ${args.counterpartAction} and therefore cannot also ${args.action}.`,
    {
      blockingReasons: [`${args.rule}: the same person performed both steps`],
      requiredAction: args.requiredAction,
    },
  );
}

/** SOD-1 */
export function assertTestVerifierDistinct(ctx: RequestContext, recordedBy: string | null): void {
  assertDistinctActors({
    rule: 'SOD-1',
    actorId: ctx.userId,
    counterpartId: recordedBy,
    action: 'verify it',
    counterpartAction: 'recorded this result',
    requiredAction: 'Ask another qualified scientist to verify this result.',
  });
}

/** SOD-2 */
export function assertCrossmatchVerifierDistinct(
  ctx: RequestContext,
  performedBy: string | null,
): void {
  assertDistinctActors({
    rule: 'SOD-2',
    actorId: ctx.userId,
    counterpartId: performedBy,
    action: 'verify it',
    counterpartAction: 'performed this crossmatch',
    requiredAction: 'Ask another qualified scientist to verify this crossmatch.',
  });
}

/** SOD-3 */
export function assertReleaserNotTester(
  ctx: RequestContext,
  gatingResultRecorders: readonly string[],
): void {
  if (!gatingResultRecorders.includes(ctx.userId)) return;

  throw new InvariantViolationError(
    'SAME_ACTOR_FORBIDDEN',
    'You recorded a test result that gates this release and therefore cannot release the unit.',
    {
      blockingReasons: ['SOD-3: the releaser recorded a gating test result'],
      requiredAction: 'Refer the release to the quality officer or the blood bank administrator.',
    },
  );
}

/** SOD-4 */
export function assertCheckerDistinctFromIssuer(ctx: RequestContext, issuedBy: string): void {
  assertDistinctActors({
    rule: 'SOD-4',
    actorId: ctx.userId,
    counterpartId: issuedBy,
    action: 'act as the independent checker',
    counterpartAction: 'are the issuing officer for this issue',
    requiredAction: 'Ask a second qualified member of staff present to perform the check.',
  });
}

/** SOD-6 */
export function assertDiscardApproverDistinct(ctx: RequestContext, requestedBy: string): void {
  assertDistinctActors({
    rule: 'SOD-6',
    actorId: ctx.userId,
    counterpartId: requestedBy,
    action: 'approve it',
    counterpartAction: 'requested this discard',
    requiredAction: 'Refer the discard to the quality officer or blood bank administrator.',
  });
}

/**
 * SOD-10: a stock count is reconciled by someone who did not count it.
 *
 * Reconciliation accepts the variance report with a reason. If the person
 * who scanned the shelf could also sign off what the scan found, a miscount
 * could be accepted by the one person least placed to see it — which is how
 * a record quietly "corrects" itself into agreement with a mistake. The
 * database refuses it too (stock_counts_reconciler_independent).
 */
export function assertCountReconcilerIndependent(
  ctx: RequestContext,
  startedBy: string,
  counters: readonly string[],
): void {
  if (ctx.userId !== startedBy && !counters.includes(ctx.userId)) return;

  throw new InvariantViolationError(
    'SAME_ACTOR_FORBIDDEN',
    ctx.userId === startedBy
      ? 'You started this count and therefore cannot also reconcile it.'
      : 'You scanned units in this count and therefore cannot also reconcile it.',
    {
      blockingReasons: ['SOD-10: the reconciler took part in the count'],
      requiredAction:
        'Refer the reconciliation to a quality officer or administrator who did not count.',
    },
  );
}

/**
 * SOD-8: privilege-escalation guard.
 *
 * A user may not grant a permission they do not themselves hold. Without this,
 * any user who can assign roles can assign themselves everything, which makes
 * the whole matrix decorative.
 */
export function assertNoPrivilegeEscalation(
  ctx: RequestContext,
  permissionsBeingGranted: readonly string[],
): void {
  const escalations = permissionsBeingGranted.filter((p) => !ctx.permissions.has(p));

  if (escalations.length === 0) return;

  throw new InvariantViolationError(
    'SAME_ACTOR_FORBIDDEN',
    'You cannot grant a permission you do not hold yourself.',
    {
      blockingReasons: escalations.map((p) => `SOD-8: you do not hold ${p}`),
      requiredAction:
        'Ask someone who holds these permissions to make the grant, or request them for yourself first.',
    },
  );
}

/**
 * `single_operator_mode`: the escape hatch for a facility too small to satisfy
 * a rule on a given shift (a lone night-shift scientist).
 *
 * Never silent and never the default. Using it raises a quality review item,
 * notifies management, and is recorded against the named individual. The
 * alternative — staff working around the software because it blocks a
 * legitimate action — would lose the record entirely, which is worse.
 */
export interface SingleOperatorDecision {
  readonly permitted: boolean;
  readonly requiresQualityReview: boolean;
  readonly reason: string;
}

export function evaluateSingleOperatorMode(
  facilitySettings: { singleOperatorRules?: readonly string[] } | null,
  rule: string,
): SingleOperatorDecision {
  const enabled = facilitySettings?.singleOperatorRules?.includes(rule) ?? false;

  return enabled
    ? {
        permitted: true,
        requiresQualityReview: true,
        reason: `single_operator_mode is enabled for ${rule} at this facility`,
      }
    : {
        permitted: false,
        requiresQualityReview: false,
        reason: `single_operator_mode is not enabled for ${rule}`,
      };
}
