/**
 * The shape every safety refusal takes.
 *
 * Non-negotiable: an error names what is wrong AND what to do about it. Both
 * fields are required, and no gate in this app may return a blocker without
 * them. Someone reads these with a patient waiting; a message that stops at
 * "not permitted" sends them to find a person instead of a solution.
 */
export interface SafetyBlocker {
  /** Stable, machine-readable. Mirrors the constraint or rule name. */
  readonly code: string;
  /** What is wrong, in the reader's language. */
  readonly reason: string;
  /** The next concrete step. Never empty. */
  readonly requiredAction: string;
}

/** True when nothing stands in the way. */
export function isClear(blockers: readonly SafetyBlocker[]): boolean {
  return blockers.length === 0;
}

/** The distinct codes present, for display and for counting. */
export function blockerCodes(blockers: readonly SafetyBlocker[]): readonly string[] {
  return [...new Set(blockers.map((b) => b.code))];
}

/** Items that a gate refused for exactly the same reasons. */
export interface BlockerGroup<T> {
  readonly members: readonly T[];
  readonly blockers: readonly SafetyBlocker[];
}

/**
 * Group items whose blocker lists are IDENTICAL — same codes, same reasons,
 * same required actions, in the same order.
 *
 * Why this exists: a request with twelve candidate units, eleven of them
 * unreserved and uncrossmatched, used to render eleven copies of the same two
 * refusals. A wall of identical red teaches the reader to stop reading red,
 * and the one refusal that differs is then the one they skim past. Showing
 * each distinct refusal once, with every unit it applies to listed beneath
 * it, keeps every word on screen and makes the odd one out stand out.
 *
 * Why the match is on the full text and not on the codes: a reason may be
 * specific to its unit ("expired at 14:00"). Two units with the same codes
 * but different reasons are different refusals, and merging them would show
 * one unit a reason that belongs to another. Exact equality can only fail to
 * merge, never merge wrongly.
 *
 * Every item appears in exactly one group, and both the groups and the
 * members within them keep the order they arrived in.
 */
export function groupByIdenticalBlockers<T>(
  items: readonly T[],
  blockersOf: (item: T) => readonly SafetyBlocker[],
): readonly BlockerGroup<T>[] {
  const groups = new Map<string, { members: T[]; blockers: readonly SafetyBlocker[] }>();

  for (const item of items) {
    const blockers = blockersOf(item);
    const signature = JSON.stringify(blockers.map((b) => [b.code, b.reason, b.requiredAction]));

    const existing = groups.get(signature);
    if (existing === undefined) {
      groups.set(signature, { members: [item], blockers });
    } else {
      existing.members.push(item);
    }
  }

  return [...groups.values()];
}
