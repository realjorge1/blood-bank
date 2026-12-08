/**
 * Expiry pressure: the issuable units to use first, for the overview.
 *
 * The bands are `assessExpiry`'s — per component class, because "soon" means
 * two days for a platelet and a month for frozen plasma. Only `available`
 * stock counts: a quarantined bag cannot be used first, and a reserved one is
 * already promised. A unit past its expiry is not "pressure", it is a unit
 * the expiry sweep has not reached; the overview shows those separately.
 *
 * Pure and presentation-only. First-expiry, first-out is advice to the
 * person choosing a bag; the issue gate decides whether one may go.
 */

import type { UnitRow } from './data/gateway';
import type { ComponentClass } from './domain/enums';

export interface ExpiryPressure {
  /** Issuable units inside their component's "critical" band. */
  readonly critical: number;
  /** Issuable units inside "soon" but not "critical". */
  readonly soon: number;
  readonly byComponent: ReadonlyArray<{
    readonly componentClass: ComponentClass;
    readonly critical: number;
    readonly soon: number;
  }>;
  /** The units to use first, soonest first. */
  readonly first: readonly UnitRow[];
  /**
   * True when the list it was computed from was cut off at the API's page
   * size, so the counts are "at least". Said on screen, never hidden.
   */
  readonly atLeast: boolean;
}

export function expiryPressure(
  rows: readonly UnitRow[],
  options: { readonly truncated: boolean; readonly show?: number },
): ExpiryPressure {
  const pressing = rows
    .filter(
      (row) =>
        row.unit.status === 'available' &&
        (row.expiry.band === 'critical' || row.expiry.band === 'soon'),
    )
    .sort((a, b) => a.expiry.hoursRemaining - b.expiry.hoursRemaining);

  const components = new Map<ComponentClass, { critical: number; soon: number }>();
  let critical = 0;
  let soon = 0;
  for (const row of pressing) {
    const entry = components.get(row.unit.componentClass) ?? { critical: 0, soon: 0 };
    if (row.expiry.band === 'critical') {
      entry.critical += 1;
      critical += 1;
    } else {
      entry.soon += 1;
      soon += 1;
    }
    components.set(row.unit.componentClass, entry);
  }

  return {
    critical,
    soon,
    byComponent: [...components.entries()]
      .map(([componentClass, counts]) => ({ componentClass, ...counts }))
      .sort((a, b) => b.critical + b.soon - (a.critical + a.soon)),
    first: pressing.slice(0, options.show ?? 6),
    atLeast: options.truncated,
  };
}

/** Wastage categories (`reason_codes.wastage_category`), read aloud. */
export const WASTAGE_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  collection: 'At collection',
  expiry: 'Reached expiry',
  testing: 'Failed testing',
  storage: 'Storage and cold chain',
  quality: 'Quality specification',
  handling: 'Handling and labelling',
  issue: 'Returned after issue',
  uncategorised: 'No category on the reason',
};

export function wastageCategoryLabel(category: string): string {
  return WASTAGE_CATEGORY_LABELS[category] ?? category.replace(/_/g, ' ');
}
