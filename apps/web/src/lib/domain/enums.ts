/**
 * Enumerated domain values and their human labels.
 *
 * These mirror the PostgreSQL enum types in `apps/api/src/db/migrations/0001`
 * and `packages/contracts/src/enums.ts`. They are restated here rather than
 * imported so the web app builds and runs with nothing else in the repository
 * present. When the API modules land, this file becomes a re-export of
 * `@haemos/contracts` and nothing above it changes.
 *
 * Use the domain's vocabulary: `donation` not collection, `blood_unit` not bag,
 * `release` not approve. `unit:release` and `issuance:authorise` are different
 * acts and are never conflated.
 */

export const ABO_GROUPS = ['A', 'B', 'AB', 'O'] as const;
export type AboGroup = (typeof ABO_GROUPS)[number];

export const RH_FACTORS = ['positive', 'negative'] as const;
export type RhFactor = (typeof RH_FACTORS)[number];

export const UNIT_STATUSES = [
  'in_preparation',
  'quarantined',
  'available',
  'reserved',
  'issued',
  'transfused',
  'returned',
  'in_transit',
  'expired',
  'discarded',
  'recalled',
] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];

/**
 * How a unit entered this facility's custody.
 *
 * `in_house` units were collected here and carry a donation; `external` units
 * were received from a registered supplier that performed and released the
 * testing. The two take DIFFERENT release gates. Nothing may branch on the
 * absence of a donation link — branch on this. See ADR-0009.
 */
export const UNIT_ORIGINS = ['in_house', 'external'] as const;
export type UnitOrigin = (typeof UNIT_ORIGINS)[number];

export const DONATION_KINDS = [
  'whole_blood',
  'apheresis_platelet',
  'apheresis_plasma',
  'apheresis_red_cell',
  'autologous',
  'therapeutic',
] as const;
export type DonationKind = (typeof DONATION_KINDS)[number];

export const DONATION_STATUSES = [
  'in_progress',
  'collected',
  'in_processing',
  'processed',
  'discarded',
] as const;
export type DonationStatus = (typeof DONATION_STATUSES)[number];

export const COMPONENT_CLASSES = [
  'whole_blood',
  'red_cells',
  'platelets',
  'plasma',
  'cryoprecipitate',
  'granulocytes',
  'other',
] as const;
export type ComponentClass = (typeof COMPONENT_CLASSES)[number];

export const REQUEST_URGENCIES = ['routine', 'urgent', 'emergency', 'mtp'] as const;
export type RequestUrgency = (typeof REQUEST_URGENCIES)[number];

export const REQUEST_STATUSES = [
  'draft',
  'submitted',
  'accepted',
  'rejected',
  'awaiting_sample',
  'sample_received',
  'sample_rejected',
  'in_testing',
  'crossmatching',
  'ready_for_issue',
  'partially_fulfilled',
  'fulfilled',
  'cancelled',
  'expired',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const RESERVATION_STATUSES = ['active', 'consumed', 'expired', 'cancelled'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const TEST_OUTCOMES = [
  'pending',
  'non_reactive',
  'reactive',
  'indeterminate',
  'invalid',
  'positive',
  'negative',
  'not_done',
] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];

export const COMPATIBILITY_OUTCOMES = [
  'pending',
  'compatible',
  'incompatible',
  'inconclusive',
] as const;
export type CompatibilityOutcome = (typeof COMPATIBILITY_OUTCOMES)[number];

export const ISSUE_BASES = [
  'crossmatched',
  'electronic_crossmatch',
  'emergency_uncrossmatched',
  'autologous',
] as const;
export type IssueBasis = (typeof ISSUE_BASES)[number];

export const MOVEMENT_KINDS = [
  'create',
  'label',
  'relocate',
  'quarantine',
  'unquarantine',
  'release',
  'reserve',
  'unreserve',
  'issue',
  'return',
  'transfer_out',
  'transfer_in',
  'discard',
  'expire',
  'recall',
  'count_adjust',
  'modify',
] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export const DEFERRAL_KINDS = ['temporary', 'permanent'] as const;
export type DeferralKind = (typeof DEFERRAL_KINDS)[number];

// ---------------------------------------------------------------------------
// Derived sets
// ---------------------------------------------------------------------------

/**
 * Statuses in which a unit counts as physically held by the facility.
 * Deliberately excludes `in_transit`: a unit in transit belongs to neither the
 * sending nor the receiving facility (SI-11).
 */
export const IN_CUSTODY_STATUSES: readonly UnitStatus[] = [
  'in_preparation',
  'quarantined',
  'available',
  'reserved',
  'returned',
  'expired',
  'recalled',
];

/** Statuses from which no further movement is possible. */
export const TERMINAL_UNIT_STATUSES: readonly UnitStatus[] = ['discarded', 'transfused'];

/** Statuses that count towards issuable stock. Only `available` does. */
export const ISSUABLE_STATUSES: readonly UnitStatus[] = ['available'];

/**
 * Response-time targets per urgency, in minutes. Facility settings may tighten
 * these but never loosen them.
 */
export const URGENCY_RESPONSE_TARGET_MINUTES: Readonly<Record<RequestUrgency, number>> = {
  routine: 240,
  urgent: 60,
  emergency: 15,
  mtp: 5,
};

// ---------------------------------------------------------------------------
// Labels — presentation only. Never branch on a label.
// ---------------------------------------------------------------------------

export const UNIT_STATUS_LABELS: Readonly<Record<UnitStatus, string>> = {
  in_preparation: 'In preparation',
  quarantined: 'Quarantined',
  available: 'Available',
  reserved: 'Reserved',
  issued: 'Issued',
  transfused: 'Transfused',
  returned: 'Returned',
  in_transit: 'In transit',
  expired: 'Expired',
  discarded: 'Discarded',
  recalled: 'Recalled',
};

export const COMPONENT_CLASS_LABELS: Readonly<Record<ComponentClass, string>> = {
  whole_blood: 'Whole blood',
  red_cells: 'Red cells',
  platelets: 'Platelets',
  plasma: 'Plasma',
  cryoprecipitate: 'Cryoprecipitate',
  granulocytes: 'Granulocytes',
  other: 'Other',
};

export const DONATION_KIND_LABELS: Readonly<Record<DonationKind, string>> = {
  whole_blood: 'Whole blood',
  apheresis_platelet: 'Apheresis platelet',
  apheresis_plasma: 'Apheresis plasma',
  apheresis_red_cell: 'Apheresis red cell',
  autologous: 'Autologous',
  therapeutic: 'Therapeutic venesection',
};

export const DONATION_STATUS_LABELS: Readonly<Record<DonationStatus, string>> = {
  in_progress: 'In progress',
  collected: 'Collected',
  in_processing: 'In processing',
  processed: 'Processed',
  discarded: 'Discarded',
};

export const REQUEST_STATUS_LABELS: Readonly<Record<RequestStatus, string>> = {
  draft: 'Draft',
  submitted: 'Submitted',
  accepted: 'Accepted',
  rejected: 'Rejected',
  awaiting_sample: 'Awaiting sample',
  sample_received: 'Sample received',
  sample_rejected: 'Sample rejected',
  in_testing: 'In testing',
  crossmatching: 'Crossmatching',
  ready_for_issue: 'Ready for issue',
  partially_fulfilled: 'Partially fulfilled',
  fulfilled: 'Fulfilled',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

export const URGENCY_LABELS: Readonly<Record<RequestUrgency, string>> = {
  routine: 'Routine',
  urgent: 'Urgent',
  emergency: 'Emergency',
  mtp: 'Massive transfusion',
};

export const TEST_OUTCOME_LABELS: Readonly<Record<TestOutcome, string>> = {
  pending: 'Pending',
  non_reactive: 'Non-reactive',
  reactive: 'Reactive',
  indeterminate: 'Indeterminate',
  invalid: 'Invalid',
  positive: 'Positive',
  negative: 'Negative',
  not_done: 'Not done',
};

export const UNIT_ORIGIN_LABELS: Readonly<Record<UnitOrigin, string>> = {
  in_house: 'Collected here',
  external: 'Received from supplier',
};

export const MOVEMENT_KIND_LABELS: Readonly<Record<MovementKind, string>> = {
  create: 'Created',
  label: 'Labelled',
  relocate: 'Relocated',
  quarantine: 'Quarantined',
  unquarantine: 'Released from quarantine',
  release: 'Released',
  reserve: 'Reserved',
  unreserve: 'Reservation lifted',
  issue: 'Issued',
  return: 'Returned',
  transfer_out: 'Transferred out',
  transfer_in: 'Transferred in',
  discard: 'Discarded',
  expire: 'Expired',
  recall: 'Recalled',
  count_adjust: 'Count adjusted',
  modify: 'Modified',
};

// ---------------------------------------------------------------------------
// Blood group
// ---------------------------------------------------------------------------

/** All eight ABO/Rh groups, in the order stock is conventionally reported. */
export const BLOOD_GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/**
 * Human-readable blood group, e.g. ("O", "negative") -> "O-".
 *
 * No cast: the template literal's type is exactly `BloodGroup`, so the
 * compiler proves the result is one of the eight rather than being told so.
 * If a ninth ABO value were ever added, this stops compiling — which is the
 * behaviour we want from a function that names a blood group.
 */
export function formatBloodGroup(abo: AboGroup, rh: RhFactor): BloodGroup {
  return `${abo}${rh === 'positive' ? '+' : '-'}`;
}

/** Split a formatted group back into its ABO and Rh components. */
export function parseBloodGroup(group: BloodGroup): { abo: AboGroup; rh: RhFactor } {
  const rh: RhFactor = group.endsWith('+') ? 'positive' : 'negative';
  return { abo: group.slice(0, -1) as AboGroup, rh };
}
