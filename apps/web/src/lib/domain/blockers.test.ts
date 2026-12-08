/**
 * Grouping refusals for display.
 *
 * The danger in grouping is a unit shown under a refusal that is not its own,
 * or a unit dropped from the list altogether. Each test below tries to make
 * one of those happen.
 */

import { describe, expect, it } from 'vitest';

import { type SafetyBlocker, groupByIdenticalBlockers } from './blockers';

const NOT_RESERVED: SafetyBlocker = {
  code: 'NO_ACTIVE_RESERVATION',
  reason: 'The unit is not reserved to this request.',
  requiredAction: 'Reserve the unit to this request after a compatible crossmatch.',
};

const NO_CROSSMATCH: SafetyBlocker = {
  code: 'CROSSMATCH_MISSING',
  reason: 'No crossmatch is recorded.',
  requiredAction: 'Perform and record a crossmatch for this unit against this request.',
};

const expiredAt = (time: string): SafetyBlocker => ({
  code: 'UNIT_EXPIRED',
  reason: `The unit expired at ${time}.`,
  requiredAction: 'Quarantine the unit for discard and select another.',
});

interface Unit {
  readonly id: string;
  readonly blockers: readonly SafetyBlocker[];
}

const group = (units: readonly Unit[]) => groupByIdenticalBlockers(units, (u) => u.blockers);
const ids = (members: readonly Unit[]) => members.map((m) => m.id);

describe('grouping refusals never shows a unit a refusal that is not its own', () => {
  it('merges units whose refusals are identical', () => {
    const groups = group([
      { id: 'a', blockers: [NOT_RESERVED, NO_CROSSMATCH] },
      { id: 'b', blockers: [NOT_RESERVED, NO_CROSSMATCH] },
    ]);

    expect(groups).toHaveLength(1);
    expect(ids(groups[0]?.members ?? [])).toEqual(['a', 'b']);
  });

  it('keeps a unit with one extra blocker out of the group that lacks it', () => {
    const groups = group([
      { id: 'a', blockers: [NOT_RESERVED, NO_CROSSMATCH] },
      { id: 'b', blockers: [NOT_RESERVED, NO_CROSSMATCH, expiredAt('14:00')] },
    ]);

    expect(groups.map((g) => ids(g.members))).toEqual([['a'], ['b']]);
    expect(groups[1]?.blockers).toHaveLength(3);
  });

  it('does not merge on codes alone when the reasons differ', () => {
    const groups = group([
      { id: 'a', blockers: [expiredAt('14:00')] },
      { id: 'b', blockers: [expiredAt('16:30')] },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.blockers[0]?.reason).toContain('14:00');
    expect(groups[1]?.blockers[0]?.reason).toContain('16:30');
  });

  it('does not merge when only the required action differs', () => {
    const groups = group([
      { id: 'a', blockers: [NOT_RESERVED] },
      { id: 'b', blockers: [{ ...NOT_RESERVED, requiredAction: 'Something else.' }] },
    ]);

    expect(groups).toHaveLength(2);
  });
});

describe('grouping refusals never loses a unit', () => {
  it('places every unit in exactly one group, in arrival order', () => {
    const units: Unit[] = [
      { id: 'a', blockers: [NOT_RESERVED, NO_CROSSMATCH] },
      { id: 'b', blockers: [expiredAt('14:00')] },
      { id: 'c', blockers: [NOT_RESERVED, NO_CROSSMATCH] },
      { id: 'd', blockers: [] },
      { id: 'e', blockers: [expiredAt('14:00')] },
    ];

    const groups = group(units);
    const placed = groups.flatMap((g) => ids(g.members));

    expect([...placed].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(new Set(placed).size).toBe(placed.length);
    expect(groups.map((g) => ids(g.members))).toEqual([['a', 'c'], ['b', 'e'], ['d']]);
  });

  it('returns no groups for no items', () => {
    expect(group([])).toEqual([]);
  });
});
