/**
 * Expiry tests.
 *
 * The boundary is the point: a unit expiring "exactly now" is expired. The
 * boundary is closed on the unsafe side on purpose, because at the moment of
 * issue the question is "is this still in date", and exactly-now is not.
 */

import { describe, expect, it } from 'vitest';

import {
  SHELF_LIFE_HOURS,
  assessExpiry,
  computeExpiry,
  formatTimeRemaining,
  isExpired,
} from './expiry';
import { COMPONENT_CLASSES } from './enums';

const NOW = '2026-11-22T10:00:00.000Z';

function hoursFromNow(hours: number): string {
  return new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
}

describe('shelf life', () => {
  it('covers every component class, so the table cannot be partial', () => {
    for (const componentClass of COMPONENT_CLASSES) {
      expect(SHELF_LIFE_HOURS[componentClass]).toBeGreaterThan(0);
    }
  });

  it('gives platelets days and red cells weeks', () => {
    expect(SHELF_LIFE_HOURS.platelets).toBe(5 * 24);
    expect(SHELF_LIFE_HOURS.red_cells).toBe(42 * 24);
    expect(SHELF_LIFE_HOURS.granulocytes).toBe(24);
  });

  it('computes an expiry from the collection instant', () => {
    expect(computeExpiry('2026-11-01T08:00:00.000Z', 'platelets')).toBe('2026-11-06T08:00:00.000Z');
    expect(computeExpiry('2026-11-01T08:00:00.000Z', 'red_cells')).toBe('2026-12-13T08:00:00.000Z');
  });
});

describe('the expiry boundary is closed on the unsafe side', () => {
  it('treats a unit expiring exactly now as expired', () => {
    expect(isExpired(NOW, NOW)).toBe(true);
    expect(assessExpiry(NOW, NOW, 'red_cells').expired).toBe(true);
  });

  it('treats a unit expiring one millisecond from now as in date', () => {
    const almost = new Date(Date.parse(NOW) + 1).toISOString();
    expect(isExpired(almost, NOW)).toBe(false);
  });

  it('treats a unit that expired one millisecond ago as expired', () => {
    const just = new Date(Date.parse(NOW) - 1).toISOString();
    expect(isExpired(just, NOW)).toBe(true);
  });
});

describe('bands are component-aware', () => {
  it('calls red cells with 18 hours left critical', () => {
    expect(assessExpiry(hoursFromNow(18), NOW, 'red_cells').band).toBe('critical');
  });

  it('calls red cells with 5 days left soon', () => {
    expect(assessExpiry(hoursFromNow(5 * 24), NOW, 'red_cells').band).toBe('soon');
  });

  it('calls red cells with 20 days left fine', () => {
    expect(assessExpiry(hoursFromNow(20 * 24), NOW, 'red_cells').band).toBe('ok');
  });

  it('uses a tighter critical window for platelets', () => {
    // 18 hours is critical for red cells but not for platelets, whose own
    // critical window is 12 hours.
    expect(assessExpiry(hoursFromNow(18), NOW, 'platelets').band).toBe('soon');
    expect(assessExpiry(hoursFromNow(10), NOW, 'platelets').band).toBe('critical');
  });

  it('uses a far wider soon window for plasma', () => {
    expect(assessExpiry(hoursFromNow(20 * 24), NOW, 'plasma').band).toBe('soon');
    expect(assessExpiry(hoursFromNow(200 * 24), NOW, 'plasma').band).toBe('ok');
  });

  it('reports an expired unit as expired whatever the component', () => {
    for (const componentClass of COMPONENT_CLASSES) {
      const assessment = assessExpiry(hoursFromNow(-1), NOW, componentClass);
      expect(assessment.band).toBe('expired');
      expect(assessment.expired).toBe(true);
      expect(assessment.daysRemaining).toBe(0);
    }
  });
});

describe('time remaining reads the way a person would say it', () => {
  it('counts hours under a day', () => {
    expect(formatTimeRemaining(assessExpiry(hoursFromNow(18), NOW, 'red_cells'))).toBe('18 h');
  });

  it('counts whole days above a day', () => {
    expect(formatTimeRemaining(assessExpiry(hoursFromNow(5 * 24), NOW, 'red_cells'))).toBe('5 d');
  });

  it('rounds days down, so nothing looks fresher than it is', () => {
    expect(formatTimeRemaining(assessExpiry(hoursFromNow(5 * 24 + 23), NOW, 'red_cells'))).toBe(
      '5 d',
    );
  });

  it('says Expired rather than a negative number', () => {
    expect(formatTimeRemaining(assessExpiry(hoursFromNow(-30), NOW, 'red_cells'))).toBe('Expired');
  });
});

describe('nothing here reads a clock', () => {
  /**
   * The guarantee: every function takes `now`. A workstation with a wrong
   * clock must not be able to make an expired unit look issuable, so the same
   * inputs must always give the same answer.
   */
  it('is a pure function of its arguments', () => {
    const first = assessExpiry(hoursFromNow(30), NOW, 'red_cells');
    const second = assessExpiry(hoursFromNow(30), NOW, 'red_cells');
    expect(first).toEqual(second);
  });

  it('changes its answer only when `now` moves', () => {
    const expiresAt = hoursFromNow(10);
    expect(isExpired(expiresAt, NOW)).toBe(false);
    expect(isExpired(expiresAt, hoursFromNow(11))).toBe(true);
  });
});
