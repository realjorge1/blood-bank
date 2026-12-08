/**
 * Unit rules, as pure functions. No I/O, no clock: `now` is an argument.
 *
 * Shared by components (M3: preparation, labels, processing, release) and
 * inventory (M4: custody, quarantine, discard, expiry), because both act on
 * the same bag and must agree about what it is.
 */

import type { Finding } from '../shared.js';

export type UnitStatus =
  | 'in_preparation'
  | 'quarantined'
  | 'available'
  | 'reserved'
  | 'issued'
  | 'transfused'
  | 'returned'
  | 'in_transit'
  | 'expired'
  | 'discarded'
  | 'recalled';

export type ComponentClass =
  | 'whole_blood'
  | 'red_cells'
  | 'platelets'
  | 'plasma'
  | 'cryoprecipitate'
  | 'granulocytes'
  | 'other';

export const UNIT_STATUS_LABELS: Readonly<Record<UnitStatus, string>> = {
  in_preparation: 'in preparation',
  quarantined: 'quarantined',
  available: 'available',
  reserved: 'reserved',
  issued: 'issued',
  transfused: 'transfused',
  returned: 'returned',
  in_transit: 'in transit',
  expired: 'expired',
  discarded: 'discarded',
  recalled: 'recalled',
};

const HOUR_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Expiry at preparation
// ---------------------------------------------------------------------------

export type ExpiryAnchor = 'collection' | 'processing' | 'irradiation';

export type ExpiryResult =
  | { readonly ok: true; readonly expiresAt: string }
  | { readonly ok: false; readonly finding: Finding };

/**
 * A unit's expiry, from its product's shelf life and the event it is measured
 * from. Red cells run from collection; thawed plasma from thawing. Getting the
 * anchor wrong gives a wrong date on a label, so it is never defaulted.
 */
export function expiryAtPreparation(args: {
  readonly anchor: ExpiryAnchor;
  readonly shelfLifeHours: number;
  readonly collectedAt: string;
  readonly preparedAt: string;
  readonly productName: string;
}): ExpiryResult {
  switch (args.anchor) {
    case 'collection':
      return {
        ok: true,
        expiresAt: new Date(
          Date.parse(args.collectedAt) + args.shelfLifeHours * HOUR_MS,
        ).toISOString(),
      };
    case 'processing':
      return {
        ok: true,
        expiresAt: new Date(
          Date.parse(args.preparedAt) + args.shelfLifeHours * HOUR_MS,
        ).toISOString(),
      };
    case 'irradiation':
      return {
        ok: false,
        finding: {
          code: 'PRODUCT_ANCHORED_TO_IRRADIATION',
          reason: `${args.productName} takes its expiry from irradiation, which has not happened yet.`,
          requiredAction:
            'Prepare the base product, then record irradiation as a processing step on that unit.',
        },
      };
  }
}

// ---------------------------------------------------------------------------
// Processing (FR-CMP-06)
// ---------------------------------------------------------------------------

export type ModificationKind = 'irradiation' | 'leucodepletion' | 'washing' | 'volume_reduction';

/**
 * Which components each process applies to, and the shelf life it leaves from
 * the moment it is performed (null: shelf life unchanged).
 *
 * These are conventional values — 14 days for irradiated red cells, 24 hours
 * for washed or volume-reduced red cells in an open system, 4 hours for washed
 * or volume-reduced platelets. They are CLINICAL SAFETY PARAMETERS and must be
 * confirmed against the facility's validated SOPs before go-live (OD-05),
 * exactly like the shelf lives in the product catalogue.
 */
export const MODIFICATION_RULES: Readonly<
  Record<ModificationKind, Partial<Record<ComponentClass, number | null>>>
> = {
  irradiation: { red_cells: 14 * 24, whole_blood: 14 * 24, platelets: null, granulocytes: null },
  leucodepletion: { red_cells: null, whole_blood: null, platelets: null },
  washing: { red_cells: 24, platelets: 4 },
  volume_reduction: { red_cells: 24, platelets: 4 },
};

export const MODIFICATION_LABELS: Readonly<Record<ModificationKind, string>> = {
  irradiation: 'Irradiation',
  leucodepletion: 'Leucodepletion',
  washing: 'Washing',
  volume_reduction: 'Volume reduction',
};

export type ModificationOutcome =
  | { readonly ok: true; readonly expiresAt: string; readonly shortened: boolean }
  | { readonly ok: false; readonly finding: Finding };

/**
 * The expiry after a process: the EARLIER of the existing expiry and the
 * process's own limit. A process never extends shelf life — the database
 * refuses that too (blood_units_expiry_never_extended) — so a 14-day rule
 * applied to a unit with 3 days left leaves it with 3 days.
 */
export function expiryAfterModification(args: {
  readonly kind: ModificationKind;
  readonly componentClass: ComponentClass;
  readonly currentExpiry: string;
  readonly performedAt: string;
  readonly alreadyApplied: boolean;
}): ModificationOutcome {
  const label = MODIFICATION_LABELS[args.kind];
  const rules = MODIFICATION_RULES[args.kind];

  if (!(args.componentClass in rules)) {
    return {
      ok: false,
      finding: {
        code: 'MODIFICATION_NOT_APPLICABLE',
        reason: `${label} is not a process recorded for ${args.componentClass.replace(/_/g, ' ')}.`,
        requiredAction: 'Check the unit and the process selected.',
      },
    };
  }

  if (args.alreadyApplied) {
    return {
      ok: false,
      finding: {
        code: 'MODIFICATION_ALREADY_RECORDED',
        reason: `${label} is already recorded on this unit.`,
        requiredAction: 'Nothing to do. A process is recorded once.',
      },
    };
  }

  const hours = rules[args.componentClass] ?? null;
  if (hours === null) return { ok: true, expiresAt: args.currentExpiry, shortened: false };

  const limit = Date.parse(args.performedAt) + hours * HOUR_MS;
  const current = Date.parse(args.currentExpiry);
  return limit < current
    ? { ok: true, expiresAt: new Date(limit).toISOString(), shortened: true }
    : { ok: true, expiresAt: args.currentExpiry, shortened: false };
}

// ---------------------------------------------------------------------------
// Label verification (FR-BAR-05)
// ---------------------------------------------------------------------------

/**
 * Does the label in someone's hand say what the record says? Compared after
 * trimming and upper-casing only: a scanner adds nothing else, and anything
 * looser — stripping hyphens, ignoring a suffix — would let a label for a
 * different division of the same donation pass.
 */
export function labelMatches(scanned: string, unitNumber: string): boolean {
  return scanned.trim().toUpperCase() === unitNumber.trim().toUpperCase();
}

// ---------------------------------------------------------------------------
// The release gate, explained
// ---------------------------------------------------------------------------

/** Detail the service looked up to put names to the gate's counts. */
export interface GateDetail {
  readonly missingTests: readonly string[];
  readonly blockingResults: readonly string[];
  readonly unverifiedTests: readonly string[];
}

const NO_DETAIL: GateDetail = { missingTests: [], blockingResults: [], unverifiedTests: [] };

function listOr(names: readonly string[], fallback: string): string {
  return names.length > 0 ? names.join(', ') : fallback;
}

/**
 * Turn one code from `app.unit_release_blockers` into words for the person at
 * the bench. The function in the database is the gate; this is its voice. An
 * unrecognised code is still a refusal — it is explained as one rather than
 * dropped, because a gate that hides a reason it does not understand would be
 * a gate that looks open.
 */
export function describeReleaseBlocker(raw: string, detail: GateDetail = NO_DETAIL): Finding {
  const [code = raw, argument] = raw.split(':');

  switch (code) {
    case 'UNIT_GROUP_NOT_SET':
      return {
        code,
        reason: 'The unit has no ABO/Rh group on record.',
        requiredAction: 'Record and verify the grouping result; the unit takes its group from it.',
      };
    case 'LABEL_NOT_VERIFIED':
      return {
        code,
        reason: 'The label on the bag has not been scanned back against this record.',
        requiredAction: 'Print the label if needed, fix it to the bag, and scan it to verify.',
      };
    case 'UNIT_EXPIRED':
      return {
        code,
        reason: 'The unit has passed its expiry.',
        requiredAction: 'Do not release it. Request a discard.',
      };
    case 'TEMPERATURE_EXCURSION_UNRESOLVED':
      return {
        code,
        reason:
          'The unit was in a device during a temperature excursion that has not been reviewed.',
        requiredAction: 'A reviewer must record a disposition for this unit on the excursion.',
      };
    case 'RECEIPT_RECORD_MISSING':
      return {
        code,
        reason: 'There is no consignment record for this received unit.',
        requiredAction: 'Quarantine the unit and raise a deviation: its provenance is unknown.',
      };
    case 'SUPPLIER_NOT_ACTIVE':
      return {
        code,
        reason: `The supplier of this unit is ${argument ?? 'not active'}.`,
        requiredAction:
          'Do not release it. Contact quality about units from a supplier that is not active.',
      };
    case 'SUPPLIER_DOCUMENTATION_MISSING':
      return {
        code,
        reason: "The consignment has no reference to the supplier's release documentation.",
        requiredAction:
          'Find the release note that came with the delivery and record its reference.',
      };
    case 'RECEIPT_COLD_CHAIN_UNACCEPTABLE':
      return {
        code,
        reason: 'The consignment arrived outside its temperature range.',
        requiredAction: 'Do not release it. Disposition the unit with the supplier and quality.',
      };
    case 'FACILITY_CONFIGURATION_UNREADABLE':
      return {
        code,
        reason: "The gate could not read this facility's confirmation policy, so it refuses.",
        requiredAction: 'Report this to the system administrator with the correlation id.',
      };
    case 'GROUP_CONFIRMATION_MISSING':
      return {
        code,
        reason: 'No confirmatory ABO/Rh group has been recorded on a sample from this unit.',
        requiredAction: 'Group a segment from the bag and record the result.',
      };
    case 'GROUP_CONFIRMATION_AWAITING_VERIFICATION':
      return {
        code,
        reason: 'The confirmatory group has been recorded but not independently verified.',
        requiredAction: 'Ask a second scientist to verify it.',
      };
    case 'GROUP_CONFIRMATION_INCONCLUSIVE':
      return {
        code,
        reason: 'The confirmatory grouping did not determine a group.',
        requiredAction: 'Repeat the grouping on a fresh segment and amend the result.',
      };
    case 'GROUP_CONFIRMATION_DISCREPANT':
      return {
        code,
        reason: 'The group found here does not match the group on the supplier label.',
        requiredAction:
          'Quarantine the unit, contact the supplier and raise a deviation. Do not relabel it.',
      };
    case 'DONATION_RECORD_MISSING':
      return {
        code,
        reason: 'The donation this unit came from cannot be found.',
        requiredAction: 'Quarantine the unit and raise a deviation: its provenance is unknown.',
      };
    case 'DONATION_DISCARDED':
      return {
        code,
        reason: 'The donation this unit came from was discarded.',
        requiredAction: 'Do not release it. Request a discard of the unit.',
      };
    case 'DONATION_GROUP_NOT_DETERMINED':
      return {
        code,
        reason: "The donation's ABO/Rh group has not been determined.",
        requiredAction: 'Record the grouping result and have it verified.',
      };
    case 'DONATION_GROUP_UNSUPPORTED':
      return {
        code,
        reason: "No verified grouping result states the donation's group.",
        requiredAction: 'Record the grouping with the group found, and have it verified.',
      };
    case 'DONATION_GROUP_CONTRADICTED':
      return {
        code,
        reason: 'A grouping result for the donation contradicts the group on record.',
        requiredAction: 'Repeat the grouping and amend the result that is wrong.',
      };
    case 'UNIT_GROUP_DIFFERS_FROM_DONATION':
      return {
        code,
        reason: "The unit's group does not match its donation's group.",
        requiredAction: 'Quarantine the unit and raise a deviation. Do not relabel it.',
      };
    case 'GROUP_DISCREPANCY_UNRESOLVED':
      return {
        code,
        reason: "The donation's group does not match the donor's history.",
        requiredAction:
          'Investigate: repeat the grouping, or resolve the discrepancy if the history was wrong.',
      };
    case 'MANDATORY_TESTS_MISSING':
      return {
        code,
        reason: `Mandatory tests have no result: ${listOr(detail.missingTests, `${argument ?? 'some'} test(s)`)}.`,
        requiredAction: 'Record the missing results.',
      };
    case 'BLOCKING_TEST_RESULTS':
      return {
        code,
        reason: `A mandatory test is not clear: ${listOr(detail.blockingResults, `${argument ?? 'some'} result(s)`)}.`,
        requiredAction:
          'Do not release it. A reactive marker is discarded; an indeterminate one is repeated.',
      };
    case 'TESTS_AWAITING_VERIFICATION':
      return {
        code,
        reason: `Results await a second person's verification: ${listOr(detail.unverifiedTests, `${argument ?? 'some'} result(s)`)}.`,
        requiredAction: 'Ask another scientist to verify them.',
      };
    case 'UNIT_NOT_FOUND':
      return {
        code,
        reason: 'The unit could not be found.',
        requiredAction: 'Scan the bag again.',
      };
    default:
      return {
        code,
        reason: `The release gate refused for a reason this screen does not recognise (${raw}).`,
        requiredAction:
          'Do not release the unit. Report the code to support with the correlation id.',
      };
  }
}
