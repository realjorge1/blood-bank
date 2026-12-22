/**
 * The seam between the UI and the API.
 *
 * Every read a page makes goes through here, and every one is a request to
 * the Haemos API — the system of record. Nothing is computed here that the
 * API decides: the release gate's blockers, eligibility findings and every
 * refusal arrive from the server in words. What this file adds is display
 * only: an expiry band against the request's server time, and blood groups
 * written the way the badge draws them.
 *
 * Requests and issue (M6) are not built. There is no data for them and this
 * file invents none.
 */

import type { SafetyBlocker } from '../domain/blockers';
import {
  type BloodGroup,
  type ComponentClass,
  type DonationKind,
  type UnitOrigin,
  type UnitStatus,
} from '../domain/enums';
import { type ExpiryAssessment, assessExpiry } from '../domain/expiry';
import type { Instant } from '../domain/types';
import { ApiError, apiGet } from './api';
import { serverNow } from './clock';

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

export type Finding = SafetyBlocker;

export interface Group {
  readonly abo: string;
  readonly rh: string;
}

/** 'O' + 'negative' -> 'O-'. Null when the group is not (yet) known. */
export function groupOf(group: Group | null): BloodGroup | null {
  if (group === null) return null;
  const sign = group.rh === 'positive' ? '+' : group.rh === 'negative' ? '-' : null;
  return sign === null ? null : (`${group.abo}${sign}` as BloodGroup);
}

export interface LocationRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly path: string;
}

export interface Page<T> {
  readonly data: T[];
  readonly page: {
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
    readonly limit: number;
  };
}

/** For panels that should degrade, not fail, when the role cannot see them. */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Who is acting
// ---------------------------------------------------------------------------

export interface Me {
  readonly userId: string;
  readonly displayName: string;
  readonly roleKeys: readonly string[];
  readonly permissions: readonly string[];
  readonly facility: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly serverTime: Instant;
}

export const me = (): Promise<Me> => apiGet<Me>('/me');

export function can(who: Me, permission: string): boolean {
  return who.permissions.includes(permission);
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

export interface UnitView {
  readonly id: string;
  readonly unitNumber: string;
  readonly din: string;
  readonly origin: UnitOrigin;
  readonly status: UnitStatus;
  readonly productCode: string;
  readonly productName: string;
  readonly componentClass: ComponentClass;
  readonly group: Group | null;
  readonly volumeMl: number | null;
  readonly collectedAt: Instant;
  readonly expiresAt: Instant;
  readonly releasedAt: Instant | null;
  readonly attributes: readonly string[];
  readonly location: LocationRef | null;
  readonly releaseBlockerCount: number | null;
  readonly heldByExcursion: boolean;
}

export interface UnitRow {
  readonly unit: UnitView;
  readonly group: BloodGroup | null;
  readonly expiry: ExpiryAssessment;
  readonly location: LocationRef | null;
  readonly releaseBlockerCount: number | null;
}

function toRow(unit: UnitView, now: Instant): UnitRow {
  return {
    unit,
    group: groupOf(unit.group),
    expiry: assessExpiry(unit.expiresAt, now, unit.componentClass),
    location: unit.location,
    releaseBlockerCount: unit.releaseBlockerCount,
  };
}

export interface UnitFilters {
  readonly status?: UnitStatus | 'all';
  readonly componentClass?: ComponentClass | 'all';
  readonly group?: BloodGroup | 'all';
  readonly origin?: UnitOrigin | 'all';
  readonly search?: string;
  readonly locationId?: string;
}

/** Soonest expiry first, as the API orders them: first-expiry, first-out. */
export async function listUnits(filters: UnitFilters = {}): Promise<readonly UnitRow[]> {
  const params = new URLSearchParams({ limit: '200' });
  if (filters.status !== undefined && filters.status !== 'all')
    params.set('status', filters.status);
  if (filters.componentClass !== undefined && filters.componentClass !== 'all') {
    params.set('component', filters.componentClass);
  }
  if (filters.group !== undefined && filters.group !== 'all') {
    params.set('abo', filters.group.replace(/[+-]$/, ''));
    params.set('rh', filters.group.endsWith('+') ? 'positive' : 'negative');
  }
  if (filters.origin !== undefined && filters.origin !== 'all')
    params.set('origin', filters.origin);
  if (filters.search !== undefined && filters.search.trim() !== '')
    params.set('search', filters.search.trim());
  if (filters.locationId !== undefined) params.set('locationId', filters.locationId);

  const now = serverNow();
  const rows = new Map<string, UnitRow>();
  const seen = new Set<string>();
  for (;;) {
    const page = await apiGet<Page<UnitView>>(`/units?${params.toString()}`);
    for (const unit of page.data) {
      const row = toRow(unit, now);
      rows.set(row.unit.id, row);
    }
    if (!page.page.hasMore) break;
    const next = page.page.nextCursor;
    if (!next || seen.has(next))
      throw new Error('Inventory cursor did not advance. Refresh the list.');
    seen.add(next);
    params.set('cursor', next);
  }
  return [...rows.values()];
}

export interface ReleaseStatus {
  /** What stands between the record and stock, from the database gate. */
  readonly blockers: readonly Finding[];
  /** What stands between THIS person and pressing release (SOD-3, permission). */
  readonly actBlockers: readonly Finding[];
  readonly releasable: boolean;
}

export interface ResultView {
  readonly id: string;
  readonly testCode: string;
  readonly testName: string;
  readonly category: string;
  readonly subject: { readonly kind: 'donation' | 'unit'; readonly id: string };
  readonly outcome: string;
  readonly blocking: boolean;
  readonly group: Group | null;
  readonly reading: Record<string, unknown>;
  readonly assayLot: string | null;
  readonly testedAt: Instant | null;
  readonly recordedBy: string | null;
  readonly recordedById: string | null;
  readonly recordedAt: Instant | null;
  readonly verification: 'unverified' | 'verified' | 'rejected' | 'amended';
  readonly verifiedBy: string | null;
  readonly verifiedAt: Instant | null;
  readonly supersedesId: string | null;
  readonly amendmentReason: string | null;
}

export interface MovementView {
  readonly id: string;
  readonly kind: string;
  readonly statusBefore: string | null;
  readonly statusAfter: string;
  readonly locationBefore: string | null;
  readonly locationAfter: string | null;
  readonly at: Instant;
  readonly by: string | null;
  readonly system: boolean;
  readonly reason: string | null;
}

export interface DonorSummary {
  readonly id: string;
  readonly donorNumber: string;
  readonly identity: { readonly givenName: string; readonly familyName: string } | null;
  readonly historicalGroup: {
    readonly abo: string;
    readonly rh: string;
    readonly confirmed: boolean;
  } | null;
}

export interface ConsignmentView {
  readonly id: string;
  readonly supplier: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly status: string;
  };
  readonly receivedAt: Instant;
  readonly receivedBy: string | null;
  readonly supplierReference: string;
  readonly documentationReference: string;
  readonly declaredUnitCount: number | null;
  readonly enteredUnitCount: number;
  readonly transportTemperatureC: string | null;
  readonly coldChainAcceptable: boolean;
  readonly coldChainAssessment: string | null;
  readonly notes: string | null;
  readonly units: ReadonlyArray<{
    readonly id: string;
    readonly unitNumber: string;
    readonly productCode: string;
    readonly status: string;
    readonly group: Group | null;
    readonly expiresAt: Instant;
  }>;
}

export interface UnitDetail {
  readonly unit: UnitView & {
    readonly labelPrintedAt: Instant | null;
    readonly labelVerifiedAt: Instant | null;
    readonly releasedBy: string | null;
    readonly quarantineReason: string | null;
    readonly recallReason: string | null;
    readonly supplierProductCode: string | null;
  };
  readonly provenance:
    | {
        readonly origin: 'in_house';
        readonly donation: {
          readonly id: string;
          readonly din: string;
          readonly kind: DonationKind;
          readonly status: string;
          readonly collectedAt: Instant;
          readonly collectedBy: string | null;
          readonly donor: DonorSummary | null;
        } | null;
      }
    | { readonly origin: 'external'; readonly consignment: ConsignmentView | null };
  readonly release: ReleaseStatus;
  readonly results: readonly ResultView[];
  readonly movements: readonly MovementView[];
  readonly openDiscard: {
    readonly id: string;
    readonly reasonCode: string;
    readonly reasonLabel: string;
    readonly detail: string | null;
    readonly requestedBy: string | null;
    readonly requestedById: string;
    readonly requestedAt: Instant;
  } | null;
  readonly excursionHold: {
    readonly excursionId: string;
    readonly reference: string;
    readonly startedAt: Instant;
    readonly maxTemperatureC: string | null;
  } | null;
}

export interface UnitDetailView extends UnitDetail {
  readonly group: BloodGroup | null;
  readonly expiry: ExpiryAssessment;
  readonly now: Instant;
}

export async function getUnit(ref: string): Promise<UnitDetailView | null> {
  const detail = await orNull(apiGet<UnitDetail>(`/units/${encodeURIComponent(ref)}`));
  if (detail === null) return null;
  const now = serverNow();
  return {
    ...detail,
    group: groupOf(detail.unit.group),
    expiry: assessExpiry(detail.unit.expiresAt, now, detail.unit.componentClass),
    now,
  };
}

// ---------------------------------------------------------------------------
// Laboratory
// ---------------------------------------------------------------------------

export interface WorklistRow extends UnitRow {
  readonly blockers: readonly Finding[];
}

/** Units in quarantine, worst first — the bench's queue, from the gate itself. */
export async function labWorklist(): Promise<readonly WorklistRow[]> {
  const rows = await listUnits({ status: 'quarantined' });
  const now = serverNow();
  const withBlockers = await Promise.all(
    rows.map(async (row) => {
      const status = await apiGet<{ release: ReleaseStatus }>(
        `/units/${row.unit.id}/release-status`,
      );
      return { ...toRow(row.unit, now), blockers: status.release.blockers };
    }),
  );
  return withBlockers.sort((a, b) => b.blockers.length - a.blockers.length);
}

/** Units whose record is clear and which wait only for a release decision. */
export async function awaitingRelease(): Promise<readonly WorklistRow[]> {
  return (await labWorklist()).filter((row) => row.blockers.length === 0);
}

export interface VerificationItem {
  readonly result: ResultView;
  /** DIN or unit number: what is written on the tube or bag. */
  readonly subjectLabel: string;
  /** False when the person asking recorded it, and so may not verify it (SOD-1). */
  readonly youMayVerify: boolean;
}

export const verificationQueue = (): Promise<readonly VerificationItem[]> =>
  apiGet<VerificationItem[]>('/testing/worklist');

export interface PanelLine {
  readonly testCode: string;
  readonly testName: string;
  readonly category: string;
  readonly mandatory: boolean;
  readonly current: ResultView | null;
  readonly history: readonly ResultView[];
}

export interface DonationTesting {
  readonly donationId: string;
  readonly din: string;
  readonly kind: string;
  readonly group: Group | null;
  readonly groupDiscrepancy: boolean;
  readonly panel: readonly PanelLine[];
  readonly completion: { readonly complete: boolean; readonly passed: boolean };
}

export const donationTesting = (ref: string): Promise<DonationTesting | null> =>
  orNull(apiGet<DonationTesting>(`/donations/${encodeURIComponent(ref)}/testing`));

export const unitTesting = (ref: string): Promise<readonly ResultView[]> =>
  apiGet<ResultView[]>(`/units/${encodeURIComponent(ref)}/testing`);

export interface Assay {
  readonly code: string;
  readonly name: string;
  readonly category: string;
  readonly subjectKind: string;
  readonly mandatoryForRelease: boolean;
  readonly requiresVerification: boolean;
}

export const assays = (): Promise<readonly Assay[]> => apiGet<Assay[]>('/testing/assays');

// ---------------------------------------------------------------------------
// Donors
// ---------------------------------------------------------------------------

export interface Eligibility {
  /** Always true: findings for an assessor, not a decision. */
  readonly advisory: true;
  readonly findings: readonly Finding[];
  readonly nextEligibleOn: string | null;
}

export interface DonorView {
  readonly id: string;
  readonly donorNumber: string;
  readonly kind: string;
  readonly status: string;
  /** Null unless the acting role may see donor identity. */
  readonly identity: {
    readonly givenName: string;
    readonly familyName: string;
    readonly nationalId: string | null;
    readonly phone: string | null;
    readonly email: string | null;
  } | null;
  readonly dateOfBirth: string;
  readonly sexAtBirth: string;
  readonly occupation: string | null;
  readonly historicalGroup: {
    readonly abo: string;
    readonly rh: string;
    readonly confirmed: boolean;
  } | null;
  readonly consent: {
    readonly version: string | null;
    readonly givenAt: Instant | null;
    readonly withdrawnAt: Instant | null;
    readonly current: boolean;
  };
  readonly firstDonationDate: string | null;
  readonly lastDonationDate: string | null;
  readonly lifetimeDonations: number;
  readonly createdAt: Instant;
}

export interface DonorRow {
  readonly donor: DonorView;
  readonly group: BloodGroup | null;
  readonly eligibility: Eligibility;
}

export async function listDonors(search = ''): Promise<readonly DonorRow[]> {
  const params = new URLSearchParams({ limit: '200' });
  if (search.trim() !== '') params.set('search', search.trim());
  const page = await apiGet<Page<{ donor: DonorView; eligibility: Eligibility }>>(
    `/donors?${params.toString()}`,
  );
  return page.data.map((row) => ({ ...row, group: groupOf(row.donor.historicalGroup) }));
}

export interface DonorDetail extends DonorRow {
  readonly deferrals: ReadonlyArray<{
    readonly id: string;
    readonly kind: 'temporary' | 'permanent';
    readonly reasonCode: string | null;
    readonly reasonLabel: string | null;
    readonly reasonDetail: string | null;
    readonly startsOn: string;
    readonly endsOn: string | null;
    readonly deferredBy: string | null;
    readonly liftedAt: Instant | null;
    readonly liftedBy: string | null;
    readonly liftReason: string | null;
    readonly inForce: boolean;
  }>;
  readonly screenings: ReadonlyArray<{
    readonly id: string;
    readonly screenedAt: Instant;
    readonly screenedBy: string | null;
    readonly questionnaireVersion: string;
    readonly vitals: {
      readonly haemoglobinGdl: string | null;
      readonly weightKg: string | null;
      readonly temperatureC: string | null;
      readonly pulseBpm: number | null;
      readonly systolicMmHg: number | null;
      readonly diastolicMmHg: number | null;
    };
    readonly passed: boolean;
    readonly failureReasonCode: string | null;
    readonly failureReasonLabel: string | null;
    readonly notes: string | null;
  }>;
  readonly donations: ReadonlyArray<{
    readonly id: string;
    readonly din: string;
    readonly kind: DonationKind;
    readonly status: string;
    readonly collectedAt: Instant;
    readonly volumeMl: number | null;
    readonly group: Group | null;
  }>;
}

export async function getDonor(ref: string): Promise<DonorDetail | null> {
  const detail = await orNull(
    apiGet<Omit<DonorDetail, 'group'>>(`/donors/${encodeURIComponent(ref)}`),
  );
  return detail === null ? null : { ...detail, group: groupOf(detail.donor.historicalGroup) };
}

// ---------------------------------------------------------------------------
// Donations
// ---------------------------------------------------------------------------

export interface DonationView {
  readonly id: string;
  readonly din: string;
  readonly donor: DonorSummary | null;
  readonly kind: DonationKind;
  readonly status: string;
  readonly collectionStartedAt: Instant;
  readonly collectionEndedAt: Instant | null;
  readonly volumeMl: number | null;
  readonly bagLotNumber: string | null;
  readonly anticoagulant: string | null;
  readonly collectedBy: string | null;
  readonly venepunctureSite: string | null;
  readonly group: Group | null;
  readonly groupDiscrepancy: { readonly note: string } | null;
  readonly testing: { readonly completeAt: Instant; readonly passed: boolean } | null;
  readonly deferralOverride: { readonly by: string | null; readonly reason: string } | null;
  readonly discard: {
    readonly reasonCode: string | null;
    readonly reasonLabel: string | null;
    readonly detail: string | null;
    readonly at: Instant | null;
    readonly by: string | null;
  } | null;
  readonly units: ReadonlyArray<{
    readonly id: string;
    readonly unitNumber: string;
    readonly productCode: string;
    readonly productName: string;
    readonly componentClass: ComponentClass;
    readonly status: UnitStatus;
    readonly aboGroup: string | null;
    readonly rhFactor: string | null;
    readonly expiresAt: Instant;
    readonly releasedAt: Instant | null;
    readonly location: { readonly code: string; readonly name: string } | null;
    readonly attributes: readonly string[];
  }>;
}

export interface DonationDetail extends DonationView {
  readonly adverseReactions: ReadonlyArray<{
    readonly id: string;
    readonly reactionType: string;
    readonly severity: string;
    readonly onsetAt: Instant;
    readonly description: string;
    readonly management: string | null;
    readonly outcome: string | null;
    readonly recordedBy: string | null;
  }>;
}

export async function listDonations(): Promise<readonly DonationView[]> {
  return (await apiGet<Page<DonationView>>('/donations?limit=200')).data;
}

export const getDonation = (ref: string): Promise<DonationDetail | null> =>
  orNull(apiGet<DonationDetail>(`/donations/${encodeURIComponent(ref)}`));

// ---------------------------------------------------------------------------
// Stock and the overview
// ---------------------------------------------------------------------------

export interface StockLevelRow {
  readonly group: BloodGroup;
  readonly available: number;
  readonly minimum: number;
}

export interface ComponentTotals {
  readonly componentClass: ComponentClass;
  readonly available: number;
  readonly quarantined: number;
  readonly reserved: number;
}

interface StockSummary {
  readonly asOf: Instant;
  readonly redCells: StockLevelRow[];
  readonly byComponent: ComponentTotals[];
  readonly expiringWithin48h: number;
  readonly expiredOnShelf: number;
  readonly awaitingReleaseDecision: number;
  readonly blockedInQuarantine: number;
  readonly heldByExcursion: number;
  readonly pendingDiscards: number;
  readonly openExcursions: number;
}

const stockSummary = (): Promise<StockSummary> => apiGet<StockSummary>('/inventory/summary');

/** Red cells per group against the facility's minimum holding. */
export async function stockLevels(): Promise<readonly StockLevelRow[]> {
  return (await stockSummary()).redCells;
}

export async function componentTotals(): Promise<readonly ComponentTotals[]> {
  return (await stockSummary()).byComponent;
}

export interface Overview {
  readonly now: Instant;
  readonly unitsAvailable: number;
  readonly unitsQuarantined: number;
  readonly unitsReserved: number;
  readonly expiringWithin48h: number;
  readonly expiredOnShelf: number;
  readonly groupsBelowMinimum: number;
  readonly awaitingReleaseDecision: number;
  readonly blockedInLab: number;
  readonly heldByExcursion: number;
  readonly pendingDiscards: number;
  readonly openExcursions: number;
  /** Null when the acting role cannot read test results. */
  readonly resultsAwaitingVerification: number | null;
}

export async function overview(): Promise<Overview> {
  const [summary, queue] = await Promise.all([stockSummary(), orNull(verificationQueue())]);
  const totals = summary.byComponent.reduce(
    (acc, c) => ({
      available: acc.available + c.available,
      quarantined: acc.quarantined + c.quarantined,
      reserved: acc.reserved + c.reserved,
    }),
    { available: 0, quarantined: 0, reserved: 0 },
  );
  return {
    now: serverNow(),
    unitsAvailable: totals.available,
    unitsQuarantined: totals.quarantined,
    unitsReserved: totals.reserved,
    expiringWithin48h: summary.expiringWithin48h,
    expiredOnShelf: summary.expiredOnShelf,
    groupsBelowMinimum: summary.redCells.filter((g) => g.available < g.minimum).length,
    awaitingReleaseDecision: summary.awaitingReleaseDecision,
    blockedInLab: summary.blockedInQuarantine,
    heldByExcursion: summary.heldByExcursion,
    pendingDiscards: summary.pendingDiscards,
    openExcursions: summary.openExcursions,
    resultsAwaitingVerification: queue === null ? null : queue.length,
  };
}

export interface WastageView {
  readonly since: Instant;
  readonly until: Instant;
  readonly days: number;
  readonly categories: ReadonlyArray<{
    readonly category: string;
    readonly units: number;
    readonly donations: number;
    readonly reasons: ReadonlyArray<{
      readonly code: string;
      readonly label: string;
      readonly subject: 'donation' | 'unit';
      readonly count: number;
    }>;
  }>;
  readonly unitsDiscarded: number;
  readonly donationsDiscarded: number;
  readonly expiredAwaitingDiscard: number;
}

/** What was thrown away in the trailing window, by cause. Counts only. */
export const wastage = (days = 30): Promise<WastageView> =>
  apiGet<WastageView>(`/inventory/wastage?days=${String(days)}`);

export interface DiscardRequest {
  readonly id: string;
  readonly unit: {
    readonly id: string;
    readonly unitNumber: string;
    readonly status: string;
    readonly productName: string;
  };
  readonly reasonCode: string;
  readonly reasonLabel: string;
  readonly detail: string | null;
  readonly requestedBy: string | null;
  readonly requestedById: string;
  readonly requestedAt: Instant;
  readonly youMayDecide: boolean;
}

export const pendingDiscards = (): Promise<readonly DiscardRequest[]> =>
  apiGet<DiscardRequest[]>('/discard-requests');

// ---------------------------------------------------------------------------
// Storage and cold chain
// ---------------------------------------------------------------------------

export interface LocationView extends LocationRef {
  readonly kind: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly deviceKind: string | null;
  readonly tempMinC: string | null;
  readonly tempMaxC: string | null;
  readonly monitoringIntervalMinutes: number | null;
  readonly isQuarantineStore: boolean;
  readonly isActive: boolean;
  readonly unitsHeld: number;
  readonly lastReading: {
    readonly temperatureC: string;
    readonly at: Instant;
    readonly outOfRange: boolean;
  } | null;
  readonly openExcursion: { readonly id: string; readonly reference: string } | null;
}

export const locations = (): Promise<readonly LocationView[]> =>
  apiGet<LocationView[]>('/locations');

export interface DeviceRow {
  readonly location: LocationView;
  /** Null when no reading has been taken. */
  readonly inRange: boolean | null;
  /** True when the last reading is older than the device's monitoring interval. */
  readonly readingOverdue: boolean;
  readonly minC: number | null;
  readonly maxC: number | null;
  readonly lastReadingC: number | null;
}

export async function coldChainDevices(): Promise<readonly DeviceRow[]> {
  const now = Date.parse(serverNow());
  return (await locations())
    .filter((l) => l.kind === 'device' && l.isActive)
    .map((location) => ({
      location,
      inRange: location.lastReading === null ? null : !location.lastReading.outOfRange,
      readingOverdue:
        location.monitoringIntervalMinutes !== null &&
        (location.lastReading === null ||
          now - Date.parse(location.lastReading.at) > location.monitoringIntervalMinutes * 60_000),
      minC: location.tempMinC === null ? null : Number(location.tempMinC),
      maxC: location.tempMaxC === null ? null : Number(location.tempMaxC),
      lastReadingC:
        location.lastReading === null ? null : Number(location.lastReading.temperatureC),
    }));
}

export interface ExcursionView {
  readonly id: string;
  readonly reference: string;
  readonly location: { readonly id: string; readonly code: string; readonly name: string };
  readonly status: string;
  readonly severity: string;
  readonly startedAt: Instant;
  readonly endedAt: Instant | null;
  readonly minTemperatureC: string | null;
  readonly maxTemperatureC: string | null;
  readonly durationMinutes: number | null;
  readonly unitsAffected: number;
  readonly unitsPending: number;
  readonly unitsDiscarded: number;
  readonly detectedBy: string | null;
  readonly reviewedBy: string | null;
  readonly rootCause: string | null;
  readonly correctiveAction: string | null;
}

export interface ExcursionDetail extends ExcursionView {
  readonly units: ReadonlyArray<{
    readonly unitId: string;
    readonly unitNumber: string;
    readonly productName: string;
    readonly statusAtExposure: string;
    readonly currentStatus: string;
    readonly disposition: string;
    readonly dispositionBy: string | null;
    readonly dispositionAt: Instant | null;
    readonly dispositionReason: string | null;
  }>;
}

export const listExcursions = (): Promise<readonly ExcursionView[]> =>
  apiGet<ExcursionView[]>('/excursions');

export const getExcursion = (id: string): Promise<ExcursionDetail | null> =>
  orNull(apiGet<ExcursionDetail>(`/excursions/${encodeURIComponent(id)}`));

export interface ReadingView {
  readonly id: string;
  readonly temperatureC: string;
  readonly recordedAt: Instant;
  readonly outOfRange: boolean;
  readonly recordedBy: string | null;
}

export const deviceReadings = (locationId: string): Promise<readonly ReadingView[]> =>
  apiGet<ReadingView[]>(`/locations/${encodeURIComponent(locationId)}/temperature-readings`);

// ---------------------------------------------------------------------------
// Stock counts (FR-INV-08)
// ---------------------------------------------------------------------------

export type CountOutcome =
  'matched' | 'misplaced' | 'unexpected' | 'unknown_identifier' | 'missing';
export type CountStatus = 'in_progress' | 'pending_reconciliation' | 'reconciled' | 'abandoned';

interface LocationBrief {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface StockCountView {
  readonly id: string;
  readonly reference: string;
  readonly status: CountStatus;
  /** Null for a whole-facility count. */
  readonly scope: (LocationBrief & { readonly path: string }) | null;
  readonly startedAt: Instant;
  readonly startedBy: string | null;
  readonly completedAt: Instant | null;
  readonly completedBy: string | null;
  readonly reconciledAt: Instant | null;
  readonly reconciledBy: string | null;
  readonly reconciliationNote: string | null;
  readonly abandonedAt: Instant | null;
  readonly abandonedBy: string | null;
  readonly abandonReason: string | null;
  readonly expectedCount: number | null;
  readonly countedCount: number | null;
  readonly varianceCount: number | null;
  readonly tally: Readonly<Record<CountOutcome, number>>;
  /** False when the asker took part (SOD-10) or lacks the authority. Courtesy: the API decides. */
  readonly youMayReconcile: boolean;
}

export interface StockCountLine {
  readonly id: string;
  readonly outcome: CountOutcome;
  readonly unit: {
    readonly id: string;
    readonly unitNumber: string;
    readonly productName: string;
    readonly status: UnitStatus;
  } | null;
  readonly scannedIdentifier: string | null;
  readonly expectedLocation: LocationBrief | null;
  readonly foundLocation: LocationBrief | null;
  readonly expectedStatus: UnitStatus | null;
  readonly note: string | null;
  readonly countedAt: Instant;
  readonly countedBy: string | null;
}

export interface StockCountDetail extends StockCountView {
  /** Newest first. */
  readonly lines: readonly StockCountLine[];
  /** While open: bags the record places in the area that nobody has scanned yet. */
  readonly outstanding: ReadonlyArray<{
    readonly id: string;
    readonly unitNumber: string;
    readonly productName: string;
    readonly status: UnitStatus;
    readonly location: LocationBrief | null;
  }> | null;
  readonly outstandingTotal: number | null;
}

export const listStockCounts = (): Promise<readonly StockCountView[]> =>
  apiGet<StockCountView[]>('/stock-counts');
export const getStockCount = (ref: string): Promise<StockCountDetail | null> =>
  orNull(apiGet<StockCountDetail>(`/stock-counts/${encodeURIComponent(ref)}`));

// ---------------------------------------------------------------------------
// External receipt
// ---------------------------------------------------------------------------

export interface SupplierView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isbt128FacilityCode: string | null;
  readonly status: 'active' | 'suspended' | 'closed';
  readonly licenceNumber: string | null;
  readonly licenceExpiresOn: string | null;
}

export const suppliers = (): Promise<readonly SupplierView[]> =>
  apiGet<SupplierView[]>('/suppliers');
export const consignments = (): Promise<readonly ConsignmentView[]> =>
  apiGet<ConsignmentView[]>('/consignments');
export const getConsignment = (id: string): Promise<ConsignmentView | null> =>
  orNull(apiGet<ConsignmentView>(`/consignments/${encodeURIComponent(id)}`));

// ---------------------------------------------------------------------------
// Reference lists for forms
// ---------------------------------------------------------------------------

export interface ProductView {
  readonly code: string;
  readonly name: string;
  readonly componentClass: ComponentClass;
  readonly shelfLifeHours: number;
  readonly storage: { readonly minC: string; readonly maxC: string };
}

export interface ReasonCodeView {
  readonly code: string;
  readonly label: string;
  readonly deferralKind: string | null;
  readonly deferralDays: number | null;
}

export type ReasonDomain = 'donor_deferral' | 'donation_discard' | 'unit_discard' | 'recall';

export const products = (): Promise<readonly ProductView[]> =>
  apiGet<ProductView[]>('/reference/products');
export const reasonCodes = (domain: ReasonDomain): Promise<readonly ReasonCodeView[]> =>
  apiGet<ReasonCodeView[]>(`/reference/reason-codes?domain=${domain}`);
