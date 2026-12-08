/**
 * Compatibility tests.
 *
 * The expected sets below are written out in full rather than computed, so a
 * reviewer with a transfusion textbook can check them line by line. A test
 * that re-derived the answer from the same rule it is testing would agree with
 * any mistake the rule makes.
 */

import { describe, expect, it } from 'vitest';

import { BLOOD_GROUPS, type BloodGroup } from './enums';
import {
  EMERGENCY_PLASMA_GROUP,
  EMERGENCY_RED_CELL_GROUP,
  advisoryDonorGroups,
  isAdvisoryCompatible,
} from './compatibility';

function acceptableFor(
  recipient: BloodGroup,
  componentClass: 'red_cells' | 'plasma' | 'whole_blood' | 'platelets',
) {
  return new Set(advisoryDonorGroups(recipient, componentClass).acceptable);
}

describe('red cells: donor antigens must not meet recipient antibodies', () => {
  const expected: Readonly<Record<BloodGroup, readonly BloodGroup[]>> = {
    'O-': ['O-'],
    'O+': ['O-', 'O+'],
    'A-': ['O-', 'A-'],
    'A+': ['O-', 'O+', 'A-', 'A+'],
    'B-': ['O-', 'B-'],
    'B+': ['O-', 'O+', 'B-', 'B+'],
    'AB-': ['O-', 'A-', 'B-', 'AB-'],
    'AB+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  };

  it.each(BLOOD_GROUPS)('gives the textbook set for an %s recipient', (recipient) => {
    expect(acceptableFor(recipient, 'red_cells')).toEqual(new Set(expected[recipient]));
  });

  it('makes O negative acceptable to every recipient', () => {
    for (const recipient of BLOOD_GROUPS) {
      expect(isAdvisoryCompatible('O-', recipient, 'red_cells')).toBe(true);
    }
    expect(EMERGENCY_RED_CELL_GROUP).toBe('O-');
  });

  it('never offers Rh-positive cells to an Rh-negative recipient', () => {
    for (const recipient of ['O-', 'A-', 'B-', 'AB-'] as const) {
      for (const donor of ['O+', 'A+', 'B+', 'AB+'] as const) {
        expect(isAdvisoryCompatible(donor, recipient, 'red_cells')).toBe(false);
      }
    }
  });

  it('offers AB cells only to an AB recipient', () => {
    for (const recipient of ['O-', 'O+', 'A-', 'A+', 'B-', 'B+'] as const) {
      expect(isAdvisoryCompatible('AB+', recipient, 'red_cells')).toBe(false);
      expect(isAdvisoryCompatible('AB-', recipient, 'red_cells')).toBe(false);
    }
  });
});

describe('plasma: the rule inverts, because plasma carries the antibodies', () => {
  const expected: Readonly<Record<BloodGroup, readonly BloodGroup[]>> = {
    // An O recipient has neither A nor B antigen, so no donor antibody can
    // find a target. Any group of plasma will do.
    'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
    'O+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
    'A-': ['A-', 'A+', 'AB-', 'AB+'],
    'A+': ['A-', 'A+', 'AB-', 'AB+'],
    'B-': ['B-', 'B+', 'AB-', 'AB+'],
    'B+': ['B-', 'B+', 'AB-', 'AB+'],
    'AB-': ['AB-', 'AB+'],
    'AB+': ['AB-', 'AB+'],
  };

  it.each(BLOOD_GROUPS)('gives the textbook set for an %s recipient', (recipient) => {
    expect(acceptableFor(recipient, 'plasma')).toEqual(new Set(expected[recipient]));
  });

  it('makes AB plasma acceptable to every recipient', () => {
    for (const recipient of BLOOD_GROUPS) {
      expect(isAdvisoryCompatible('AB+', recipient, 'plasma')).toBe(true);
    }
    expect(EMERGENCY_PLASMA_GROUP).toBe('AB+');
  });

  it('offers O plasma only to an O recipient', () => {
    for (const recipient of ['A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'] as const) {
      expect(isAdvisoryCompatible('O-', recipient, 'plasma')).toBe(false);
    }
  });

  /**
   * The easiest mistake in this domain is applying the red cell rule to plasma
   * or the reverse. The two are exact inverses on ABO: donor cells suit a
   * recipient precisely when that recipient's plasma would suit the donor.
   * If someone ever copies one branch into the other, this fails.
   */
  it('is the exact inverse of the red cell rule on ABO', () => {
    for (const a of BLOOD_GROUPS) {
      for (const b of BLOOD_GROUPS) {
        // Compare Rh-positive forms so the Rh rule never masks the ABO result.
        const cells = isAdvisoryCompatible(rhPositive(a), rhPositive(b), 'red_cells');
        const plasma = isAdvisoryCompatible(rhPositive(b), rhPositive(a), 'plasma');
        expect(cells).toBe(plasma);
      }
    }
  });

  it('treats cryoprecipitate on the plasma rule', () => {
    expect(new Set(advisoryDonorGroups('A+', 'cryoprecipitate').acceptable)).toEqual(
      acceptableFor('A+', 'plasma'),
    );
  });

  it('notes that Rh is not a plasma compatibility consideration', () => {
    const advice = advisoryDonorGroups('A-', 'plasma');
    expect(advice.cautions.join(' ')).toContain('Rh type is not a compatibility consideration');
  });
});

describe('whole blood must be ABO-identical', () => {
  it('offers only the identical ABO group, Rh-negative included', () => {
    expect(acceptableFor('A+', 'whole_blood')).toEqual(new Set(['A+', 'A-']));
    expect(acceptableFor('A-', 'whole_blood')).toEqual(new Set(['A-']));
    expect(acceptableFor('O-', 'whole_blood')).toEqual(new Set(['O-']));
    expect(acceptableFor('AB+', 'whole_blood')).toEqual(new Set(['AB+', 'AB-']));
  });

  it('does not offer O whole blood as a universal substitute', () => {
    expect(isAdvisoryCompatible('O-', 'A+', 'whole_blood')).toBe(false);
  });
});

describe('platelets follow the plasma rule but prefer identical', () => {
  it('accepts the plasma set', () => {
    expect(acceptableFor('A+', 'platelets')).toEqual(acceptableFor('A+', 'plasma'));
  });

  it('warns about the count increment and high-titre plasma', () => {
    const joined = advisoryDonorGroups('A+', 'platelets').cautions.join(' ');
    expect(joined).toContain('ABO-identical');
    expect(joined).toContain('high-titre');
  });

  it('raises the Rh immunoglobulin decision for an Rh-negative recipient', () => {
    expect(advisoryDonorGroups('O-', 'platelets').cautions.join(' ')).toContain(
      'Rh immunoglobulin',
    );
    expect(advisoryDonorGroups('O+', 'platelets').cautions.join(' ')).not.toContain(
      'Rh immunoglobulin',
    );
  });
});

describe('the advice is advice, and says so', () => {
  it('marks every result advisory', () => {
    for (const recipient of BLOOD_GROUPS) {
      expect(advisoryDonorGroups(recipient, 'red_cells').advisory).toBe(true);
      expect(advisoryDonorGroups(recipient, 'plasma').advisory).toBe(true);
    }
  });

  it('names the crossmatch as the determination, not the list', () => {
    expect(advisoryDonorGroups('A+', 'red_cells').cautions.join(' ')).toContain('crossmatch');
  });

  it('puts the identical group first so scarce universal stock is conserved', () => {
    for (const recipient of BLOOD_GROUPS) {
      for (const componentClass of ['red_cells', 'plasma', 'platelets'] as const) {
        const advice = advisoryDonorGroups(recipient, componentClass);
        if (advice.acceptable.includes(recipient)) {
          expect(advice.acceptable[0]).toBe(recipient);
        }
      }
    }
  });

  it('suggests nothing beyond the identical group for an unmodelled component', () => {
    const advice = advisoryDonorGroups('A+', 'other');
    expect(advice.acceptable).toEqual(['A+']);
    expect(advice.cautions.join(' ')).toContain('not modelled');
  });

  it('always includes the recipient group itself where the rule allows it', () => {
    for (const recipient of BLOOD_GROUPS) {
      expect(isAdvisoryCompatible(recipient, recipient, 'red_cells')).toBe(true);
      expect(isAdvisoryCompatible(recipient, recipient, 'plasma')).toBe(true);
    }
  });
});

function rhPositive(group: BloodGroup): BloodGroup {
  return `${group.slice(0, -1)}+` as BloodGroup;
}
