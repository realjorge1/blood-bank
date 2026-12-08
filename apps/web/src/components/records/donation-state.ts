import type { StateTone } from '@/lib/presentation';

/**
 * A donation's state for a StateBadge. "Cleared" only once its components
 * are prepared AND its panel is complete and passed; a failed panel or a
 * discard is blocked; everything in between is still in progress.
 */
export function donationTone(status: string, testingPassed: boolean | null): StateTone {
  if (status === 'discarded' || testingPassed === false) return 'blocked';
  if (status === 'processed' && testingPassed === true) return 'cleared';
  return 'caution';
}
