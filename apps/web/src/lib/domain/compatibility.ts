/**
 * ABO/Rh compatibility — ADVISORY ONLY.
 *
 * Read this before using anything in this file.
 *
 * These functions narrow a shelf of stock to the groups worth considering.
 * They do not select a unit, they do not approve a transfusion, and they are
 * never the basis on which blood is issued. The determination of compatibility
 * is the **crossmatch**, performed and verified by named people; electronic
 * issue is permitted only under a separately recorded policy. Every result here
 * carries `advisory: true` to keep that distinction visible at the call site,
 * matching the API convention for suggestion endpoints: advisory, no side
 * effects, no clinical decision by machine.
 *
 * The rules themselves:
 *
 *  - **Red cells** carry ABO antigens. The donor's antigens must be absent
 *    from the recipient's antibodies. An Rh-negative recipient takes
 *    Rh-negative cells, to avoid immunising them against D.
 *
 *  - **Plasma** carries ABO antibodies, so the logic inverts: the donor's
 *    antibodies must be absent from the recipient's antigens. AB plasma suits
 *    everyone; an O recipient can take plasma of any group.
 *
 *  - **Whole blood** carries both, so it must be ABO-identical.
 *
 *  - **Platelets** carry both in a small plasma volume. ABO-identical is
 *    preferred; where stock does not allow it the plasma rule applies, with a
 *    high-titre caution.
 */

import {
  type AboGroup,
  BLOOD_GROUPS,
  type BloodGroup,
  type ComponentClass,
  parseBloodGroup,
} from './enums';

type AboAntigen = 'A' | 'B';

/** ABO antigens present on the red cells of each group. */
const ANTIGENS: Readonly<Record<AboGroup, readonly AboAntigen[]>> = {
  A: ['A'],
  B: ['B'],
  AB: ['A', 'B'],
  O: [],
};

/** Naturally occurring ABO antibodies present in the plasma of each group. */
const ANTIBODIES: Readonly<Record<AboGroup, readonly AboAntigen[]>> = {
  A: ['B'],
  B: ['A'],
  AB: [],
  O: ['A', 'B'],
};

/**
 * The red cell group given when there is no time to determine the patient's
 * own. Group O carries neither A nor B antigen, and Rh-negative avoids
 * immunising a recipient who may be Rh-negative.
 */
export const EMERGENCY_RED_CELL_GROUP: BloodGroup = 'O-';

/** The plasma group given when the recipient's group is not yet known. */
export const EMERGENCY_PLASMA_GROUP: BloodGroup = 'AB+';

export interface AdvisoryCompatibility {
  /** Always true. This is a suggestion; the crossmatch is the determination. */
  readonly advisory: true;
  /** The recipient's own group, always the first preference where stock allows. */
  readonly identical: readonly BloodGroup[];
  /** Every group worth considering, identical first. */
  readonly acceptable: readonly BloodGroup[];
  readonly rationale: string;
  readonly cautions: readonly string[];
}

function disjoint(a: readonly AboAntigen[], b: readonly AboAntigen[]): boolean {
  return !a.some((item) => b.includes(item));
}

/**
 * Whether donor red cells would survive in the recipient's circulation on ABO
 * grounds: the donor's antigens must not meet the recipient's antibodies.
 */
function redCellAboCompatible(donor: AboGroup, recipient: AboGroup): boolean {
  return disjoint(ANTIGENS[donor], ANTIBODIES[recipient]);
}

/**
 * Whether donor plasma is safe for the recipient: the donor's antibodies must
 * not meet the recipient's antigens. This is the inverse of the red cell rule,
 * and getting the two the wrong way round is the single easiest mistake to
 * make in this domain.
 */
function plasmaAboCompatible(donor: AboGroup, recipient: AboGroup): boolean {
  return disjoint(ANTIBODIES[donor], ANTIGENS[recipient]);
}

/**
 * An Rh-negative recipient must not receive Rh-positive red cells. An
 * Rh-positive recipient may receive either, though Rh-negative stock is scarce
 * and should be conserved.
 */
function redCellRhCompatible(donor: BloodGroup, recipient: BloodGroup): boolean {
  const d = parseBloodGroup(donor);
  const r = parseBloodGroup(recipient);
  return r.rh === 'positive' || d.rh === 'negative';
}

/**
 * Groups worth considering for `recipient`, for the given component.
 *
 * Advisory. Returns an ordering, not a decision: identical group first, then
 * the wider acceptable set, so that scarce universal stock is not consumed
 * when the patient's own group is on the shelf.
 */
export function advisoryDonorGroups(
  recipient: BloodGroup,
  componentClass: ComponentClass,
): AdvisoryCompatibility {
  const { abo: recipientAbo } = parseBloodGroup(recipient);
  const identical: readonly BloodGroup[] = [recipient];

  switch (componentClass) {
    case 'red_cells': {
      const acceptable = BLOOD_GROUPS.filter(
        (donor) =>
          redCellAboCompatible(parseBloodGroup(donor).abo, recipientAbo) &&
          redCellRhCompatible(donor, recipient),
      );
      return {
        advisory: true,
        identical,
        acceptable: order(acceptable, recipient),
        rationale:
          'Donor red cells must carry no ABO antigen against which the recipient has an antibody. An Rh-negative recipient takes Rh-negative cells.',
        cautions: cautionsForRedCells(recipient),
      };
    }

    case 'whole_blood': {
      // Whole blood carries donor cells AND donor plasma, so neither ABO rule
      // can be relaxed: only the identical ABO group satisfies both at once.
      // Rh still follows the red cell rule, so Rh-negative whole blood remains
      // acceptable for an Rh-positive recipient.
      const acceptable = BLOOD_GROUPS.filter((donor) => {
        const d = parseBloodGroup(donor);
        return (
          redCellAboCompatible(d.abo, recipientAbo) &&
          plasmaAboCompatible(d.abo, recipientAbo) &&
          redCellRhCompatible(donor, recipient)
        );
      });
      return {
        advisory: true,
        identical,
        acceptable: order(acceptable, recipient),
        rationale:
          'Whole blood carries both donor cells and donor plasma, so both rules apply at once and the ABO group must match.',
        cautions: [
          'Whole blood must be ABO-identical. Only the Rh type may differ, and only Rh-negative into an Rh-positive recipient.',
        ],
      };
    }

    case 'plasma':
    case 'cryoprecipitate': {
      // Plasma carries no clinically significant red cells, so Rh is not a
      // compatibility consideration for it.
      const acceptable = BLOOD_GROUPS.filter((donor) =>
        plasmaAboCompatible(parseBloodGroup(donor).abo, recipientAbo),
      );
      return {
        advisory: true,
        identical,
        acceptable: order(acceptable, recipient),
        rationale:
          'Donor plasma carries ABO antibodies, so the rule inverts: the donor must have no antibody against a recipient antigen. AB plasma suits any recipient.',
        cautions: [
          'Rh type is not a compatibility consideration for plasma; it is shown for traceability only.',
        ],
      };
    }

    case 'platelets': {
      const acceptable = BLOOD_GROUPS.filter((donor) =>
        plasmaAboCompatible(parseBloodGroup(donor).abo, recipientAbo),
      );
      return {
        advisory: true,
        identical,
        acceptable: order(acceptable, recipient),
        rationale:
          'ABO-identical platelets are preferred. Where stock does not allow it, the plasma rule governs, because the suspending plasma carries the donor antibodies.',
        cautions: [
          'Prefer ABO-identical platelets: non-identical platelets give a lower count increment.',
          'Non-identical plasma may carry high-titre anti-A or anti-B. Check the donor record before issuing.',
          ...(parseBloodGroup(recipient).rh === 'negative'
            ? [
                'Rh-negative recipient: prefer Rh-negative platelets, or record a decision on Rh immunoglobulin.',
              ]
            : []),
        ],
      };
    }

    case 'granulocytes': {
      // Granulocyte concentrates carry a significant red cell load, so the red
      // cell rule applies and a crossmatch is required.
      const acceptable = BLOOD_GROUPS.filter(
        (donor) =>
          redCellAboCompatible(parseBloodGroup(donor).abo, recipientAbo) &&
          redCellRhCompatible(donor, recipient),
      );
      return {
        advisory: true,
        identical,
        acceptable: order(acceptable, recipient),
        rationale:
          'Granulocyte concentrates carry a significant red cell load, so the red cell rule applies and they must be crossmatched.',
        cautions: ['Granulocytes must be crossmatched and are usually irradiated.'],
      };
    }

    case 'other': {
      return {
        advisory: true,
        identical,
        acceptable: identical,
        rationale:
          'No compatibility rule is defined for this component class, so only the identical group is suggested.',
        cautions: [
          'Compatibility for this component is not modelled. Determine it from the product definition.',
        ],
      };
    }
  }
}

/** Identical group first, then the rest in standard reporting order. */
function order(groups: readonly BloodGroup[], recipient: BloodGroup): readonly BloodGroup[] {
  return [...groups].sort((a, b) => {
    if (a === recipient) return -1;
    if (b === recipient) return 1;
    return BLOOD_GROUPS.indexOf(a) - BLOOD_GROUPS.indexOf(b);
  });
}

function cautionsForRedCells(recipient: BloodGroup): readonly string[] {
  const { rh } = parseBloodGroup(recipient);
  const cautions = [
    'Advisory only. A unit becomes compatible when a crossmatch says so, not when this list does.',
  ];
  if (rh === 'negative') {
    cautions.push('Rh-negative stock is scarce. Use the identical group where it is available.');
  }
  return cautions;
}

/**
 * Whether `donor` appears in the advisory set for `recipient`.
 *
 * Advisory. A `true` here is permission to crossmatch, never permission to
 * issue.
 */
export function isAdvisoryCompatible(
  donor: BloodGroup,
  recipient: BloodGroup,
  componentClass: ComponentClass,
): boolean {
  return advisoryDonorGroups(recipient, componentClass).acceptable.includes(donor);
}
