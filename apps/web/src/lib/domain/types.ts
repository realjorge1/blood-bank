/**
 * Entity shapes as the UI consumes them.
 *
 * Optional-looking fields are modelled as `T | null` rather than `T?` on
 * purpose: `exactOptionalPropertyTypes` is on, and "absent" and "known to be
 * empty" are different claims in a clinical record. A reader should never have
 * to guess which one a missing key meant.
 */

import type {
  AboGroup,
  ComponentClass,
  CompatibilityOutcome,
  DeferralKind,
  DonationKind,
  DonationStatus,
  IssueBasis,
  MovementKind,
  RequestStatus,
  RequestUrgency,
  ReservationStatus,
  RhFactor,
  TestOutcome,
  UnitOrigin,
  UnitStatus,
} from './enums';

/** An ISO-8601 instant. Strings, not `Date`, so nothing is timezone-shifted in transit. */
export type Instant = string;

/** An ISO-8601 calendar date, `YYYY-MM-DD`. */
export type CalendarDate = string;

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export interface Deferral {
  readonly id: string;
  readonly donorId: string;
  readonly kind: DeferralKind;
  readonly reason: string;
  readonly startsOn: CalendarDate;
  /** `null` for a permanent deferral. */
  readonly endsOn: CalendarDate | null;
  readonly recordedBy: string;
}

export interface Donor {
  readonly id: string;
  readonly donorNumber: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly dateOfBirth: CalendarDate;
  readonly sex: 'female' | 'male' | 'other';
  readonly phone: string;
  /**
   * The donor's recorded group. Advisory for stock planning only — a unit's
   * group comes from the unit's own grouping result, never from here.
   */
  readonly abo: AboGroup | null;
  readonly rh: RhFactor | null;
  readonly groupConfirmed: boolean;
  readonly firstDonationOn: CalendarDate | null;
  readonly lastDonationOn: CalendarDate | null;
  readonly lifetimeDonations: number;
  readonly deferrals: readonly Deferral[];
}

/**
 * The patient a request is for. Held because a crossmatch and an issue need an
 * identity to check against. Never present in an availability-scoped response
 * (SI-12), and never written to a log.
 */
export interface Patient {
  readonly id: string;
  readonly patientNumber: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly dateOfBirth: CalendarDate;
  /** Determined at the blood bank. A hospital-stated group is never authoritative. */
  readonly abo: AboGroup | null;
  readonly rh: RhFactor | null;
  readonly groupDeterminedAt: Instant | null;
}

export interface StaffMember {
  readonly id: string;
  readonly fullName: string;
  readonly role: string;
}

// ---------------------------------------------------------------------------
// Donation and units
// ---------------------------------------------------------------------------

export interface DonationVitals {
  readonly weightKg: number;
  readonly haemoglobinGdl: number;
  readonly systolicMmHg: number;
  readonly diastolicMmHg: number;
  readonly pulseBpm: number;
  readonly temperatureC: number;
}

export interface Donation {
  readonly id: string;
  /** Donation Identification Number. Immutable, never reused. */
  readonly din: string;
  readonly donorId: string;
  readonly kind: DonationKind;
  readonly status: DonationStatus;
  readonly collectedAt: Instant;
  readonly volumeMl: number;
  readonly collectedBy: string;
  readonly site: string;
  readonly adverseReaction: string | null;
  readonly vitals: DonationVitals;
}

export interface Supplier {
  readonly id: string;
  readonly name: string;
  readonly registrationNumber: string;
  readonly active: boolean;
}

export interface Consignment {
  readonly id: string;
  readonly reference: string;
  readonly supplierId: string;
  readonly receivedAt: Instant;
  readonly receivedBy: string;
  /**
   * The supplier's own release certificate for this consignment. An external
   * unit cannot be released without it: the supplier performed the testing,
   * and this is the evidence that it released the unit.
   */
  readonly releaseCertificateReference: string | null;
  /** Receipt cold-chain inspection. `null` while the inspection is outstanding. */
  readonly coldChainIntactOnArrival: boolean | null;
  readonly inspectionNote: string | null;
}

export interface TestResult {
  readonly id: string;
  readonly testCode: string;
  readonly outcome: TestOutcome;
  readonly recordedBy: string;
  readonly recordedAt: Instant;
  /** SI-6: a result is verified by a user other than the one who recorded it. */
  readonly verifiedBy: string | null;
  readonly verifiedAt: Instant | null;
  readonly note: string | null;
}

export interface BloodUnit {
  readonly id: string;
  /** DIN plus product code, e.g. `HAEM12512000001K-E0336`. */
  readonly unitNumber: string;
  /**
   * Provenance. Branch on this, never on whether `donationId` is null —
   * `donationId` is nullable, and code that reasons from its absence is one
   * NULL away from applying the wrong release gate. See ADR-0009.
   */
  readonly origin: UnitOrigin;
  /** Set for `in_house`; null for `external`. Never used to infer origin. */
  readonly donationId: string | null;
  /** Set for `external`; null for `in_house`. Never used to infer origin. */
  readonly consignmentId: string | null;
  readonly componentCode: string;
  readonly componentClass: ComponentClass;
  readonly abo: AboGroup;
  readonly rh: RhFactor;
  readonly volumeMl: number;
  readonly collectedAt: Instant;
  readonly expiresAt: Instant;
  readonly status: UnitStatus;
  readonly locationId: string;
  readonly labelVerified: boolean;
  readonly releasedAt: Instant | null;
  readonly releasedBy: string | null;
  readonly results: readonly TestResult[];
  readonly specialAttributes: readonly string[];
}

export interface Movement {
  readonly id: string;
  readonly unitId: string;
  readonly kind: MovementKind;
  readonly at: Instant;
  readonly by: string;
  readonly fromStatus: UnitStatus | null;
  readonly toStatus: UnitStatus | null;
  readonly note: string | null;
}

// ---------------------------------------------------------------------------
// Storage and cold chain
// ---------------------------------------------------------------------------

export interface StorageLocation {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: 'site' | 'room' | 'device' | 'shelf' | 'position' | 'transport';
  readonly parentId: string | null;
  readonly minC: number | null;
  readonly maxC: number | null;
  readonly lastReadingC: number | null;
  readonly lastReadingAt: Instant | null;
}

export interface Excursion {
  readonly id: string;
  readonly locationId: string;
  readonly startedAt: Instant;
  readonly endedAt: Instant | null;
  readonly observedC: number;
  readonly affectedUnitIds: readonly string[];
  readonly status: 'open' | 'under_review' | 'closed';
  readonly rootCause: string | null;
}

// ---------------------------------------------------------------------------
// Requests, crossmatch, reservation, issue
// ---------------------------------------------------------------------------

export interface HospitalFacility {
  readonly id: string;
  readonly name: string;
  readonly code: string;
}

export interface BloodRequest {
  readonly id: string;
  readonly requestNumber: string;
  readonly hospitalId: string;
  readonly patientId: string;
  readonly componentClass: ComponentClass;
  readonly abo: AboGroup | null;
  readonly rh: RhFactor | null;
  readonly unitsRequested: number;
  readonly urgency: RequestUrgency;
  readonly indication: string;
  readonly requiredBy: Instant;
  readonly status: RequestStatus;
  readonly submittedAt: Instant;
  readonly submittedBy: string;
  readonly ward: string;
  readonly decisionNote: string | null;
}

export interface Crossmatch {
  readonly id: string;
  readonly requestId: string;
  readonly unitId: string;
  readonly outcome: CompatibilityOutcome;
  readonly method: 'iat_tube' | 'column_agglutination' | 'electronic';
  readonly recordedBy: string;
  readonly recordedAt: Instant;
  /** SI-6 again: the verifier must differ from the recorder. */
  readonly verifiedBy: string | null;
  readonly verifiedAt: Instant | null;
}

export interface Reservation {
  readonly id: string;
  readonly unitId: string;
  readonly requestId: string;
  readonly status: ReservationStatus;
  readonly reservedAt: Instant;
  readonly expiresAt: Instant;
  readonly reservedBy: string;
}

export interface Issuance {
  readonly id: string;
  readonly issuanceNumber: string;
  readonly requestId: string;
  readonly unitIds: readonly string[];
  readonly basis: IssueBasis;
  /** SI-7: issuing officer and independent checker must be distinct users. */
  readonly issuedBy: string;
  readonly checkedBy: string;
  readonly issuedAt: Instant;
  readonly authorisedBy: string;
  readonly transportNote: string | null;
  readonly emergencyReason: string | null;
}
