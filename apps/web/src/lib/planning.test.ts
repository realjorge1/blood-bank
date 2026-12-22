import { parseDemand } from './demand-import';
import { describe, it, expect } from 'vitest';
import {
  categories,
  DAY,
  evaluate,
  models,
  reconcile,
  sample,
  simulate,
  sum,
  type Snapshot,
} from './planning';

const data: Snapshot = {
  cutoff: '2026-11-01T00:00:00Z',
  since: '2026-10-01T00:00:00Z',
  shelf: [],
  recorded: 11,
  minimums: { 'A+': 1, 'O+': 2, 'A-': 1, 'O-': 2, 'AB+': 1, 'AB-': 2, 'B+': 1, 'B-': 2 },
  losses: [{ component: 'plasma', reason: 'Expired', units: 1 }],
  ledger: {
    opening: 10,
    entered: 5,
    left: 4,
    received: 5,
    issued: 3,
    previousReceived: 0,
    previousIssued: 0,
    previousWaste: 0,
  },
};

describe('Planning', () => {
  it('validates CSV coverage per category without guessing missing demand', () => {
    const end = Date.UTC(2026, 10, 1);
    const lines = Array.from(
      { length: 84 },
      (_, i) => new Date(end - (83 - i) * DAY).toISOString().slice(0, 10) + ',O+,red_cells,0',
    );
    const csv = [
      'date,group,component,units',
      ...lines,
      ...lines.map((l) => l.replace('O+', 'AB-')),
    ].join('\n');
    expect(parseDemand(csv, end)).toHaveLength(2);
    expect(() => parseDemand(csv, end + DAY)).toThrow();
    expect(() => parseDemand(csv + '\n' + String(lines[83]), end)).toThrow();
    expect(() => parseDemand(csv.replace('red_cells,0', 'red_cells,-1'), end)).toThrow();
  });
  it('counts incoming stock once, preserves early deficits and schedules the buffer', () => {
    const plan = simulate([DAY, 5 * DAY], 0, [2, 1, 1], 4, [0, 5, 0], 1);
    expect(plan.daily.map((d) => d.short)).toEqual([1, 0, 0]);
    expect(plan.daily.map((d) => d.earlyGap)).toEqual([1, 0, 0]);
    expect(plan.daily.map((d) => d.remaining)).toEqual([0, 4, 3]);
    expect(plan.topUp).toBe(1);
    expect(plan.order).toBe(2);
  });
  it('keeps empty categories and distinguishes unset minimums', () => {
    const rows = categories(data);
    expect(rows).toHaveLength(32);
    expect(rows.filter((r) => r.minimum === null)).toHaveLength(24);
  });
  it('reconciles status transitions separately from receipt ratios', () => {
    expect(reconcile(data)).toEqual({ expected: 11, variance: 0, waste: 1, rate: 20 });
    expect(reconcile({ ...data, ledger: { ...data.ledger, received: 0 } }).rate).toBeNull();
  });
  it.each(models)('backtests repeated weekly observations with %s', (m) => {
    const week = [5, 6, 4, 5, 6, 4, 5];
    const fit = evaluate(Array.from({ length: 12 }, () => week).flat(), m);
    expect(fit.forecast).toEqual(week);
    expect(sum(fit.forecast)).toBe(35);
    expect(fit.mae).toBe(0);
    expect(fit.radius).toBe(0);
  });
  it('fits linear weekly growth using only earlier weeks', () => {
    const history = Array.from({ length: 84 }, (_, i) => Math.floor(i / 7));
    expect(evaluate(history, models[2]).mae).toBe(0);
    expect(evaluate(history, models[0]).bias).toBe(-1);
  });
  it('rejects missing and invalid observations', () => {
    expect(() => evaluate([], models[0])).toThrow();
    expect(() => evaluate([...sample(1, 0), -1], models[1])).toThrow();
  });
  it('excludes exact expiry and consumes earliest first without carrying unmet demand twice', () => {
    const result = simulate([9 * DAY, 2 * DAY, DAY, 0], 0, [1, 2, 0], 0);
    expect(result.daily.map((d) => d.expired)).toEqual([1, 0, 0]);
    expect(result.daily.map((d) => d.short)).toEqual([0, 1, 0]);
    expect(result.order).toBe(1);
  });
  it('explains every unit above the simple deficit', () => {
    const supply = Array.from({ length: 25 }, () => 8 * DAY);
    const forecast = [7, 7, 7, 7, 7, 7, 7];
    expect(simulate(supply, 0, forecast, 0).order).toBe(24);
    expect(simulate(supply, 0, forecast, 15).order).toBe(39);
  });
});
