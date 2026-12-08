/**
 * Inventory rules. Pure.
 */

export const BLOOD_GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/**
 * Red-cell holdings below which a group is shown as low. OPERATIONAL
 * PARAMETERS, not clinical ones, and the facility's to set
 * (facility:threshold:manage, stored in facilities.settings under
 * `minimumRedCellHoldings`). These defaults exist only so a new facility's
 * screen is not blank; they mean nothing about any real blood bank's demand.
 */
export const DEFAULT_MINIMUM_HOLDINGS: Readonly<Record<BloodGroup, number>> = {
  'O-': 10,
  'O+': 20,
  'A-': 4,
  'A+': 12,
  'B-': 3,
  'B+': 8,
  'AB-': 1,
  'AB+': 3,
};

export function groupLabel(abo: string, rh: string): BloodGroup | null {
  const label = `${abo}${rh === 'positive' ? '+' : rh === 'negative' ? '-' : '?'}`;
  return (BLOOD_GROUPS as readonly string[]).includes(label) ? (label as BloodGroup) : null;
}

/** Minimums from facility settings, falling back per group to the defaults. */
export function minimumHoldings(settings: unknown): Record<BloodGroup, number> {
  const out: Record<BloodGroup, number> = { ...DEFAULT_MINIMUM_HOLDINGS };
  if (settings === null || typeof settings !== 'object') return out;
  const configured = (settings as Record<string, unknown>)['minimumRedCellHoldings'];
  if (configured === null || typeof configured !== 'object') return out;
  for (const group of BLOOD_GROUPS) {
    const value = (configured as Record<string, unknown>)[group];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) out[group] = value;
  }
  return out;
}
