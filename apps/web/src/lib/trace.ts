/**
 * The forward trace's last step: where a bag is now, in words.
 *
 * Display only. The status and the location are the API's; this decides how
 * they are read aloud. It never decides what may happen to a unit.
 *
 * Two cases deserve care, because a trace is read by someone looking for a
 * bag — at a look-back, or when a donor's later test comes back reactive:
 *
 * - A unit in custody with no location was not found at a stock count. The
 *   trace says so, rather than leaving the location blank, which would read
 *   as "somewhere in the fridge".
 * - A unit that has left custody (issued, transfused, in transit) has no
 *   location here by design. Issue is module M6: until it exists, the trace
 *   ends at the blood bank and says where the next record will come from.
 */

import type { UnitStatus } from './domain/enums';

export interface TraceDestination {
  /** One line: where the bag is, or what became of it. */
  readonly where: string;
  /** A second line when the first needs one. */
  readonly detail: string | null;
}

const IN_CUSTODY: ReadonlySet<UnitStatus> = new Set([
  'in_preparation',
  'quarantined',
  'available',
  'reserved',
  'expired',
  'recalled',
  'returned',
]);

export function traceDestination(
  status: UnitStatus,
  location: { readonly name: string } | null,
): TraceDestination {
  if (IN_CUSTODY.has(status)) {
    if (location === null) {
      return {
        where: 'Location unknown',
        detail: 'Not found at a stock count. Withdrawn from stock until it is found.',
      };
    }
    switch (status) {
      case 'available':
        return { where: location.name, detail: 'In stock, issuable' };
      case 'reserved':
        return { where: location.name, detail: 'Reserved for a patient' };
      case 'quarantined':
      case 'in_preparation':
        return { where: location.name, detail: 'Not issuable until released' };
      case 'expired':
        return { where: location.name, detail: 'Expired on the shelf: awaiting discard' };
      case 'recalled':
        return { where: location.name, detail: 'Recalled: held where it stands' };
      case 'returned':
        return { where: location.name, detail: 'Returned: awaiting assessment' };
      default:
        return { where: location.name, detail: null };
    }
  }

  switch (status) {
    case 'discarded':
      return { where: 'Discarded', detail: 'The trace ends here: the bag was destroyed.' };
    case 'in_transit':
      return { where: 'In transit', detail: 'Held by neither facility until received.' };
    case 'issued':
    case 'transfused':
      return {
        where: 'Left the blood bank',
        detail: 'The recipient is recorded at issue (module M6).',
      };
    default:
      return { where: '—', detail: null };
  }
}
