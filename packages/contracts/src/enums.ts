/**
 * Enumerated domain values, mirroring the PostgreSQL types created in
 * migration 0001. `enums.test.ts` is the guard that keeps the two in step: it
 * reads the migration file and asserts each list matches.
 */

import { z } from 'zod';

export const ABO_GROUPS = ['A', 'B', 'AB', 'O'] as const;
export const RH_FACTORS = ['positive', 'negative'] as const;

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

/**
 * How a unit entered this facility's custody.
 *
 * `in_house` units were collected here and carry a donation; `external` units
 * were received from a registered supplier that performed and released the
 * testing. The two take DIFFERENT release gates — see
 * `app.unit_release_blockers` in migration 0011 and ADR-0009 — so this is not
 * a reporting label. Nothing may branch on the absence of a donation link;
 * branch on this.
 */
export const UNIT_ORIGINS = ['in_house', 'external'] as const;

export const DONATION_KINDS = [
  'whole_blood',
  'apheresis_platelet',
  'apheresis_plasma',
  'apheresis_red_cell',
  'autologous',
  'therapeutic',
] as const;

export const DONATION_STATUSES = [
  'in_progress',
  'collected',
  'in_processing',
  'processed',
  'discarded',
] as const;

export const COMPONENT_CLASSES = [
  'whole_blood',
  'red_cells',
  'platelets',
  'plasma',
  'cryoprecipitate',
  'granulocytes',
  'other',
] as const;

export const REQUEST_URGENCIES = ['routine', 'urgent', 'emergency', 'mtp'] as const;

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

export const RESERVATION_STATUSES = ['active', 'consumed', 'expired', 'cancelled'] as const;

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

export const COMPATIBILITY_OUTCOMES = [
  'pending',
  'compatible',
  'incompatible',
  'inconclusive',
] as const;

export const ISSUE_BASES = [
  'crossmatched',
  'electronic_crossmatch',
  'emergency_uncrossmatched',
  'autologous',
] as const;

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

export const LOCATION_KINDS = ['site', 'room', 'device', 'shelf', 'position', 'transport'] as const;

export const USER_AUDIENCES = ['internal', 'hospital'] as const;

// --- Zod schemas -----------------------------------------------------------

export const AboGroupSchema = z.enum(ABO_GROUPS);
export const RhFactorSchema = z.enum(RH_FACTORS);
export const UnitStatusSchema = z.enum(UNIT_STATUSES);
export const UnitOriginSchema = z.enum(UNIT_ORIGINS);
export const DonationKindSchema = z.enum(DONATION_KINDS);
export const DonationStatusSchema = z.enum(DONATION_STATUSES);
export const ComponentClassSchema = z.enum(COMPONENT_CLASSES);
export const RequestUrgencySchema = z.enum(REQUEST_URGENCIES);
export const RequestStatusSchema = z.enum(REQUEST_STATUSES);
export const ReservationStatusSchema = z.enum(RESERVATION_STATUSES);
export const TestOutcomeSchema = z.enum(TEST_OUTCOMES);
export const CompatibilityOutcomeSchema = z.enum(COMPATIBILITY_OUTCOMES);
export const IssueBasisSchema = z.enum(ISSUE_BASES);
export const MovementKindSchema = z.enum(MOVEMENT_KINDS);
export const LocationKindSchema = z.enum(LOCATION_KINDS);
export const UserAudienceSchema = z.enum(USER_AUDIENCES);

export type AboGroup = z.infer<typeof AboGroupSchema>;
export type RhFactor = z.infer<typeof RhFactorSchema>;
export type UnitStatus = z.infer<typeof UnitStatusSchema>;
export type UnitOrigin = z.infer<typeof UnitOriginSchema>;
export type RequestUrgency = z.infer<typeof RequestUrgencySchema>;
export type RequestStatus = z.infer<typeof RequestStatusSchema>;
export type UserAudience = z.infer<typeof UserAudienceSchema>;

/** Human-readable blood group, e.g. "O negative" -> "O-". */
export function formatBloodGroup(abo: AboGroup, rh: RhFactor): string {
  return `${abo}${rh === 'positive' ? '+' : '-'}`;
}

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
