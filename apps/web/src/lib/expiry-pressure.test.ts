/**
 * Expiry pressure counts what a person should use first. The tests pin the
 * three ways it could mislead: counting a bag that cannot be issued, folding
 * an expired bag into "soon", and a cut-off list passing for a complete one.
 */

import { describe, expect, it } from 'vitest';

import type { UnitRow, UnitView } from './data/gateway';
import { assessExpiry } from './domain/expiry';
import type { ComponentClass, UnitStatus } from './domain/enums';
import { expiryPressure, wastageCategoryLabel } from './expiry-pressure';

const NOW = '2026-11-29T12:00:00.000Z';
const HOUR = 60 * 60 * 1000;

let n = 0;
function row(status: UnitStatus, componentClass: ComponentClass, hoursLeft: number): UnitRow {
  n += 1;
  const expiresAt = new Date(Date.parse(NOW) + hoursLeft * HOUR).toISOString();
  const unit = {
    id: `u${String(n)}`,
    unitNumber: `K0001260000${String(n).padStart(3, '0')}X-RBCLR`,
    status,
    componentClass,
    productName: 'Product',
    expiresAt,
  } as unknown as UnitView;
  return {
    unit,
    group: 'O-',
    expiry: assessExpiry(expiresAt, NOW, componentClass),
    location: null,
    releaseBlockerCount: null,
  };
}

describe('expiryPressure', () => {
  it('counts only issuable stock: a quarantined or reserved bag cannot be used first', () => {
    const p = expiryPressure(
      [
        row('available', 'red_cells', 10),
        row('quarantined', 'red_cells', 10),
        row('reserved', 'red_cells', 10),
      ],
      { truncated: false },
    );
    expect(p.critical).toBe(1);
    expect(p.first).toHaveLength(1);
  });

  it('measures "soon" per component: 30 hours is soon for platelets, comfortable for plasma', () => {
    const p = expiryPressure(
      [row('available', 'platelets', 30), row('available', 'plasma', 30 * 24 + 200)],
      { truncated: false },
    );
    expect(p.soon).toBe(1);
    expect(p.byComponent).toEqual([{ componentClass: 'platelets', critical: 0, soon: 1 }]);
  });

  it('never counts an expired bag as pressure — that is the sweep’s miss, shown elsewhere', () => {
    const p = expiryPressure([row('available', 'red_cells', -1)], { truncated: false });
    expect(p.critical + p.soon).toBe(0);
  });

  it('lists soonest first', () => {
    const p = expiryPressure(
      [row('available', 'red_cells', 100), row('available', 'red_cells', 5)],
      { truncated: false },
    );
    expect(p.first.map((r) => r.expiry.hoursRemaining)).toEqual([5, 100]);
  });

  it('says when it was computed from a list that may have been cut off', () => {
    expect(expiryPressure([], { truncated: true }).atLeast).toBe(true);
    expect(expiryPressure([], { truncated: false }).atLeast).toBe(false);
  });
});

describe('wastageCategoryLabel', () => {
  it('reads every seeded category aloud, and does not drop an unknown one', () => {
    for (const c of [
      'collection',
      'expiry',
      'testing',
      'storage',
      'quality',
      'handling',
      'issue',
    ]) {
      expect(wastageCategoryLabel(c)).not.toBe(c);
    }
    expect(wastageCategoryLabel('new_category')).toBe('new category');
  });
});
