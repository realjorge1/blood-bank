/**
 * The stock count's pure rules: what one scan shows, and what is wrong with
 * where a bag was found. No database: each case is a shelf and a record.
 */

import { describe, expect, it } from 'vitest';
import {
  classifyScan,
  countTotals,
  storageProblemAt,
  withinScope,
} from '../src/modules/stock-counts/domain.js';

const FRIDGE = 'MAIN/LAB/FRIDGE1';

describe('classifyScan', () => {
  it('matches a bag recorded at the location counted, or inside it, or around it', () => {
    expect(classifyScan({ status: 'available', recordedPath: FRIDGE }, FRIDGE)).toBe('matched');
    expect(classifyScan({ status: 'available', recordedPath: `${FRIDGE}/SHELF-B` }, FRIDGE)).toBe(
      'matched',
    );
    // The record was less precise than the scan, not wrong.
    expect(classifyScan({ status: 'available', recordedPath: FRIDGE }, `${FRIDGE}/SHELF-B`)).toBe(
      'matched',
    );
  });

  it('a bag on the wrong shelf of the right fridge is misplaced: the next person looks on its shelf', () => {
    expect(
      classifyScan({ status: 'available', recordedPath: `${FRIDGE}/SHELF-B` }, `${FRIDGE}/SHELF-A`),
    ).toBe('misplaced');
  });

  it('a prefix of a code is not a parent: FRIDGE1 does not contain FRIDGE10', () => {
    expect(classifyScan({ status: 'available', recordedPath: `${FRIDGE}0` }, FRIDGE)).toBe(
      'misplaced',
    );
  });

  it('a bag the record does not hold in custody is unexpected, wherever it is found', () => {
    for (const status of ['discarded', 'issued', 'transfused', 'in_transit'] as const) {
      expect(classifyScan({ status, recordedPath: null }, FRIDGE), status).toBe('unexpected');
    }
  });

  it('a bag already lost at an earlier count, found, is misplaced — never a quiet match', () => {
    expect(classifyScan({ status: 'quarantined', recordedPath: null }, FRIDGE)).toBe('misplaced');
  });

  it('a label that resolves to no unit is an unknown identifier', () => {
    expect(classifyScan(null, FRIDGE)).toBe('unknown_identifier');
  });
});

describe('withinScope', () => {
  it('a whole-facility count covers everywhere', () => {
    expect(withinScope('ANYWHERE', null)).toBe(true);
  });
  it('a scoped count covers its location and below, not its siblings', () => {
    expect(withinScope(`${FRIDGE}/SHELF-A`, FRIDGE)).toBe(true);
    expect(withinScope('MAIN/LAB/FRIDGE2', FRIDGE)).toBe(false);
  });
});

describe('storageProblemAt', () => {
  const fridge = {
    name: 'Issue fridge 1',
    inQuarantineStore: false,
    device: { name: 'Issue fridge 1', minC: '2.00', maxC: '6.00' },
  };
  const platelets = {
    status: 'available' as const,
    productName: 'Platelets',
    productMinC: '20.00',
    productMaxC: '24.00',
  };
  const redCells = {
    status: 'available' as const,
    productName: 'Red cells',
    productMinC: '2.00',
    productMaxC: '6.00',
  };

  it('a platelet bag in a fridge has been at the wrong temperature: quarantine it', () => {
    const problem = storageProblemAt(fridge, platelets);
    expect(problem?.text).toMatch(/2 to 6 °C.*20 to 24 °C/);
    expect(problem?.action).toMatch(/quarantine the unit/i);
  });

  it('a quarantined bag among issuable stock is one pick from a patient: move it now', () => {
    expect(storageProblemAt(fridge, { ...redCells, status: 'quarantined' })?.action).toMatch(
      /quarantine store now/,
    );
  });

  it('a bag outside any device has an unknown temperature', () => {
    expect(
      storageProblemAt({ name: 'Bench', inQuarantineStore: false, device: null }, redCells)?.text,
    ).toMatch(/not inside a temperature-controlled device/);
  });

  it('a red cell bag in a red cell fridge is fine', () => {
    expect(storageProblemAt(fridge, redCells)).toBeNull();
  });
});

describe('countTotals', () => {
  it('counts what was scanned, and every line that was not a clean match', () => {
    expect(countTotals(3, ['matched', 'misplaced', 'missing', 'unknown_identifier'])).toEqual({
      expected: 3,
      counted: 3,
      variance: 3,
    });
  });
});
