/**
 * Testing rules. Pure.
 *
 * A grouping result is not typed in as "O negative". The bench records what
 * it saw — the forward group (cells against antisera), the reverse group
 * (plasma against known cells) and the RhD reaction — and the group is
 * INTERPRETED from those. Forward and reverse disagreeing is the classic sign
 * of a mislabelled sample or a weak antigen, and it must never be resolved by
 * the software preferring one reading: it is recorded as indeterminate, which
 * holds the release gate until a person repeats the test.
 */

import type { Finding } from '../shared.js';

export type AboGroup = 'A' | 'B' | 'AB' | 'O';
export type RhFactor = 'positive' | 'negative';

export interface GroupingReading {
  readonly forwardAbo: AboGroup | null;
  /** Required for a donation. A confirmatory group on a unit segment is forward-only. */
  readonly reverseAbo: AboGroup | null;
  readonly rhD: RhFactor | 'indeterminate' | null;
}

export interface GroupingInterpretation {
  /**
   * 'negative' means "no discrepancy found: the group stands" — the
   * convention the probes use, since test_outcome has no word for a group.
   * 'indeterminate' blocks release (it is in every assay's blocking outcomes).
   */
  readonly outcome: 'negative' | 'indeterminate';
  readonly abo: AboGroup | null;
  readonly rh: RhFactor | null;
  readonly findings: Finding[];
}

export function interpretGrouping(
  reading: GroupingReading,
  subject: 'donation' | 'unit',
): GroupingInterpretation {
  const findings: Finding[] = [];

  if (reading.forwardAbo === null) {
    findings.push({
      code: 'FORWARD_GROUP_MISSING',
      reason: 'No forward ABO group was recorded.',
      requiredAction: 'Repeat the forward grouping.',
    });
  }
  if (subject === 'donation' && reading.reverseAbo === null) {
    findings.push({
      code: 'REVERSE_GROUP_MISSING',
      reason: 'A donation is grouped forward AND reverse; no reverse group was recorded.',
      requiredAction: 'Perform the reverse grouping on the donor plasma.',
    });
  }
  if (
    reading.forwardAbo !== null &&
    reading.reverseAbo !== null &&
    reading.forwardAbo !== reading.reverseAbo
  ) {
    findings.push({
      code: 'FORWARD_REVERSE_DISCREPANT',
      reason: `Forward group ${reading.forwardAbo} does not match reverse group ${reading.reverseAbo}.`,
      requiredAction: 'Repeat both groupings on a fresh sample. Do not choose between them.',
    });
  }
  if (reading.rhD === null || reading.rhD === 'indeterminate') {
    findings.push({
      code: 'RHD_INDETERMINATE',
      reason: 'The RhD type could not be determined.',
      requiredAction: 'Repeat the RhD typing; refer weak or partial D for investigation.',
    });
  }

  if (
    findings.length > 0 ||
    reading.forwardAbo === null ||
    reading.rhD === null ||
    reading.rhD === 'indeterminate'
  ) {
    return { outcome: 'indeterminate', abo: null, rh: null, findings };
  }
  return { outcome: 'negative', abo: reading.forwardAbo, rh: reading.rhD, findings };
}

/** What a marker assay may record. 'pending' is not a result; 'not_done' is not one either. */
export const MARKER_OUTCOMES = ['non_reactive', 'reactive', 'indeterminate', 'invalid'] as const;
export type MarkerOutcome = (typeof MARKER_OUTCOMES)[number];

export interface PanelState {
  readonly mandatoryTestIds: readonly string[];
  readonly liveResults: ReadonlyArray<{
    readonly testDefinitionId: string;
    readonly verification: 'unverified' | 'verified' | 'rejected';
    readonly blocking: boolean;
  }>;
}

/**
 * Is the donation's mandatory testing complete, and did it pass? Complete
 * means every mandatory assay has a VERIFIED live result; an empty panel is
 * never complete, because "nothing outstanding" over nothing is not a result.
 */
export function testingCompletion(state: PanelState): { complete: boolean; passed: boolean } {
  if (state.mandatoryTestIds.length === 0) return { complete: false, passed: false };
  const complete = state.mandatoryTestIds.every((id) =>
    state.liveResults.some((r) => r.testDefinitionId === id && r.verification === 'verified'),
  );
  if (!complete) return { complete: false, passed: false };
  const passed = state.liveResults
    .filter((r) => state.mandatoryTestIds.includes(r.testDefinitionId))
    .every((r) => !r.blocking);
  return { complete: true, passed };
}

/** The group a donation was determined as, against the donor's recorded history. */
export function groupDiscrepancyNote(
  determined: { readonly abo: AboGroup; readonly rh: RhFactor },
  history: { readonly abo: string; readonly rh: string } | null,
): string | null {
  if (history === null) return null;
  if (history.abo === determined.abo && history.rh === determined.rh) return null;
  return `Determined ${determined.abo} ${determined.rh}; donor history ${history.abo} ${history.rh}.`;
}
