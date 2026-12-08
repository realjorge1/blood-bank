import type { StateTone } from '@/lib/presentation';

/** An excursion's status, in words, for a StateBadge. */
export function excursionState(status: string): {
  readonly tone: StateTone;
  readonly label: string;
} {
  switch (status) {
    case 'open':
      return { tone: 'blocked', label: 'Open' };
    case 'under_review':
      return { tone: 'caution', label: 'Under review' };
    case 'closed_units_discarded':
      return { tone: 'cleared', label: 'Closed · units discarded' };
    case 'closed_acceptable':
      return { tone: 'cleared', label: 'Closed' };
    default:
      return { tone: 'neutral', label: status.replace(/_/g, ' ') };
  }
}
