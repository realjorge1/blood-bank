/**
 * Mapping domain values to the four presentation tones.
 *
 * Presentation only. Nothing in here is ever the basis of a decision — a tone
 * is how a value is drawn, not what it means. Code that needs to know whether
 * a unit is issuable asks the gate, not the colour.
 *
 * Four tones and no more. Every one of them is rendered with an icon and a
 * word by `StateBadge`, because `cleared` and `blocked` are 4.1 ΔE apart under
 * deuteranopia — close enough to be the same colour for about one man in
 * twelve. See the note in `globals.css`.
 */

import type { ExpiryBand } from './domain/expiry';
import type { RequestStatus, RequestUrgency, TestOutcome, UnitStatus } from './domain/enums';

export type StateTone = 'cleared' | 'caution' | 'blocked' | 'neutral';

/** How a unit's status is drawn. */
export function unitStatusTone(status: UnitStatus): StateTone {
  switch (status) {
    case 'available':
      return 'cleared';
    case 'in_preparation':
    case 'quarantined':
    case 'in_transit':
      return 'caution';
    case 'expired':
    case 'discarded':
    case 'recalled':
      return 'blocked';
    case 'reserved':
    case 'issued':
    case 'transfused':
    case 'returned':
      return 'neutral';
  }
}

/** How a test result is drawn. A result that is not yet in is not "fine". */
export function testOutcomeTone(outcome: TestOutcome): StateTone {
  switch (outcome) {
    case 'non_reactive':
    case 'negative':
      return 'cleared';
    case 'reactive':
    case 'positive':
    case 'invalid':
      return 'blocked';
    case 'indeterminate':
    case 'pending':
    case 'not_done':
      return 'caution';
  }
}

export function requestStatusTone(status: RequestStatus): StateTone {
  switch (status) {
    case 'ready_for_issue':
    case 'fulfilled':
      return 'cleared';
    case 'rejected':
    case 'sample_rejected':
    case 'cancelled':
    case 'expired':
      return 'blocked';
    case 'awaiting_sample':
    case 'submitted':
      return 'caution';
    case 'draft':
    case 'accepted':
    case 'sample_received':
    case 'in_testing':
    case 'crossmatching':
    case 'partially_fulfilled':
      return 'neutral';
  }
}

/**
 * Urgency is a state of the request, not a severity of error, but an MTP call
 * genuinely is the most critical thing on the screen and should look like it.
 */
export function urgencyTone(urgency: RequestUrgency): StateTone {
  switch (urgency) {
    case 'routine':
      return 'neutral';
    case 'urgent':
      return 'caution';
    case 'emergency':
    case 'mtp':
      return 'blocked';
  }
}

export function expiryBandTone(band: ExpiryBand): StateTone {
  switch (band) {
    case 'ok':
      return 'cleared';
    case 'soon':
      return 'caution';
    case 'critical':
    case 'expired':
      return 'blocked';
  }
}

/**
 * How a stock count line is drawn. "Blocked" for every outcome that leaves a
 * bag unusable — not found (withdrawn), not stock, an unknown label — and the
 * word says which, so the badge is never read by its colour.
 */
export function countOutcomeState(outcome: string): {
  readonly tone: StateTone;
  readonly label: string;
} {
  switch (outcome) {
    case 'matched':
      return { tone: 'cleared', label: 'Where the record says' };
    case 'misplaced':
      return { tone: 'caution', label: 'Misplaced' };
    case 'unexpected':
      return { tone: 'blocked', label: 'Not stock — do not use' };
    case 'unknown_identifier':
      return { tone: 'blocked', label: 'Unknown label — do not use' };
    case 'missing':
      return { tone: 'blocked', label: 'Not found' };
    default:
      return { tone: 'neutral', label: humanise(outcome) };
  }
}

/** How a stock count's own status is drawn. */
export function countStatusState(status: string): {
  readonly tone: StateTone;
  readonly label: string;
} {
  switch (status) {
    case 'in_progress':
      return { tone: 'caution', label: 'Counting' };
    case 'pending_reconciliation':
      return { tone: 'caution', label: 'Awaiting reconciliation' };
    case 'reconciled':
      return { tone: 'cleared', label: 'Reconciled' };
    case 'abandoned':
      return { tone: 'neutral', label: 'Abandoned' };
    default:
      return { tone: 'neutral', label: humanise(status) };
  }
}

/** Replace underscores so an enum value can be read aloud. */
export function humanise(value: string): string {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
