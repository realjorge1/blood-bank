/**
 * Pieces every operational module uses: the dependencies a module is built
 * with, the shared field schemas, cursor pagination, and the lookups that
 * several modules make against reference data.
 *
 * Nothing here reads or writes another module's tables. Reference data
 * (reason codes, storage locations, users' display names) is facility
 * configuration rather than any one module's records, which is why it lives
 * here and not behind a module's service.
 */

import { z } from 'zod';
import type { PhiCrypto } from '../core/phi-crypto.js';
import { InvariantViolationError, NotFoundError, ValidationError } from '../core/errors.js';
import type { Database, Queryable } from '../db/database.js';

export interface ModuleDeps {
  readonly db: Database;
  readonly crypto: PhiCrypto;
}

/** What is wrong and what to do about it. The shape every refusal takes. */
export interface Finding {
  readonly code: string;
  readonly reason: string;
  readonly requiredAction: string;
}

// ---------------------------------------------------------------------------
// Field schemas
// ---------------------------------------------------------------------------

export const Uuid = z.string().uuid();

/** `YYYY-MM-DD`, and a real date. */
export const CalendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date in the form YYYY-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'is not a real date');

/** RFC 3339 with an offset (API conventions §9). */
export const Instant = z.string().datetime({ offset: true });

/**
 * A measurement. Decimal strings on the wire (conventions §9) so nothing is
 * rounded through a float; a bare number is accepted and normalised.
 */
export const Decimal = z
  .union([z.number().finite(), z.string().regex(/^-?\d{1,4}(\.\d{1,2})?$/, 'must be a decimal')])
  .transform((value) => String(value));

/** A reason a person will read later: long enough to mean something. */
export const ReasonText = z
  .string()
  .trim()
  .min(10, 'give a reason of at least 10 characters')
  .max(2000);

export const OptionalText = (max = 500) => z.string().trim().max(max).optional();

export const IdParams = z.object({ id: z.string().min(1).max(64) });

export const PageQuery = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------
// Cursor pagination (conventions §6)
// ---------------------------------------------------------------------------

export interface Cursor {
  readonly at: string;
  readonly id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (raw === undefined || raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    const result = z.object({ at: z.string(), id: z.string() }).safeParse(parsed);
    if (result.success) return result.data;
  } catch {
    // fall through
  }
  throw new ValidationError('The page cursor is not valid.', {
    fieldErrors: { cursor: ['start again from the first page'] },
  });
}

export interface Page<T> {
  readonly data: T[];
  readonly page: {
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
    readonly limit: number;
  };
}

/** Rows fetched with limit + 1; the extra one only says whether there is more. */
export function toPage<R, T>(
  rows: readonly R[],
  limit: number,
  cursorOf: (row: R) => Cursor,
  map: (row: R) => T,
): Page<T> {
  const hasMore = rows.length > limit;
  const visible = rows.slice(0, limit);
  const last = visible[visible.length - 1];
  return {
    data: visible.map(map),
    page: {
      nextCursor: hasMore && last !== undefined ? encodeCursor(cursorOf(last)) : null,
      hasMore,
      limit,
    },
  };
}

/** A row reference may be its UUID or its human identifier. */
export function isUuid(value: string): boolean {
  return Uuid.safeParse(value).success;
}

// ---------------------------------------------------------------------------
// Reference lookups
// ---------------------------------------------------------------------------

export type ReasonDomain =
  | 'donor_deferral'
  | 'donation_discard'
  | 'unit_discard'
  | 'override'
  | 'return_discard'
  | 'count_variance'
  | 'recall';

export interface ReasonCode {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly deferralKind: 'temporary' | 'permanent' | null;
  readonly deferralDays: number | null;
  readonly requiresDetail: boolean;
}

export async function findReasonCode(
  tx: Queryable,
  facilityId: string,
  domain: ReasonDomain,
  code: string,
): Promise<ReasonCode> {
  const result = await tx.query<{
    id: string;
    code: string;
    label: string;
    deferral_kind: 'temporary' | 'permanent' | null;
    deferral_days: number | null;
    requires_detail: boolean;
  }>(
    `SELECT id, code, label, deferral_kind::text AS deferral_kind, deferral_days, requires_detail
       FROM reason_codes
      WHERE domain = $1 AND code = $2 AND is_active
        AND (facility_id IS NULL OR facility_id = $3)
      ORDER BY facility_id NULLS LAST
      LIMIT 1`,
    [domain, code, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new ValidationError(`"${code}" is not a ${domain.replace(/_/g, ' ')} reason.`, {
      fieldErrors: { reasonCode: ['choose a reason from the list'] },
    });
  }
  return {
    id: row.id,
    code: row.code,
    label: row.label,
    deferralKind: row.deferral_kind,
    deferralDays: row.deferral_days,
    requiresDetail: row.requires_detail,
  };
}

export interface StorageLocationRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly path: string;
  readonly isActive: boolean;
  /** True when this location or any ancestor is a quarantine store. */
  readonly inQuarantineStore: boolean;
  /** The temperature envelope of the device this location is, or sits in. */
  readonly device: { readonly name: string; readonly minC: string; readonly maxC: string } | null;
  /**
   * The excursion still running on a device on this location's path — open,
   * and not yet read back in range. A bag put here now would be exposed to it.
   */
  readonly runningExcursion: string | null;
}

export async function findLocation(
  tx: Queryable,
  facilityId: string,
  locationId: string,
): Promise<StorageLocationRow> {
  const result = await tx.query<{
    id: string;
    code: string;
    name: string;
    kind: string;
    path: string;
    is_active: boolean;
    in_quarantine: boolean;
    device_name: string | null;
    device_min: string | null;
    device_max: string | null;
    running_excursion: string | null;
  }>(
    `SELECT sl.id, sl.code, sl.name, sl.kind::text AS kind, sl.path, sl.is_active,
            EXISTS (
              SELECT 1 FROM storage_locations anc
               WHERE anc.facility_id = sl.facility_id AND anc.is_quarantine_store
                 AND (sl.path = anc.path OR sl.path LIKE anc.path || '/%')
            ) AS in_quarantine,
            dev.name AS device_name, dev.temp_min_c::text AS device_min,
            dev.temp_max_c::text AS device_max,
            (SELECT te.reference
               FROM storage_locations d
               JOIN temperature_excursions te ON te.location_id = d.id
              WHERE d.facility_id = sl.facility_id AND d.kind = 'device'
                AND (sl.path = d.path OR starts_with(sl.path, d.path || '/'))
                AND te.status IN ('open', 'under_review') AND te.ended_at IS NULL
              ORDER BY te.started_at DESC
              LIMIT 1) AS running_excursion
       FROM storage_locations sl
       LEFT JOIN LATERAL (
         SELECT d.name, d.temp_min_c, d.temp_max_c
           FROM storage_locations d
          WHERE d.facility_id = sl.facility_id AND d.kind = 'device'
            AND (sl.path = d.path OR sl.path LIKE d.path || '/%')
          ORDER BY d.depth DESC
          LIMIT 1
       ) dev ON true
      WHERE sl.id = $1 AND sl.facility_id = $2`,
    [locationId, facilityId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'That storage location does not exist here.');
  }
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    path: row.path,
    isActive: row.is_active,
    inQuarantineStore: row.in_quarantine,
    device:
      row.device_name === null || row.device_min === null || row.device_max === null
        ? null
        : { name: row.device_name, minC: row.device_min, maxC: row.device_max },
    runningExcursion: row.running_excursion,
  };
}

/**
 * Can a unit of this product be stored here? A platelet bag in a 2-6 °C
 * fridge is a ruined platelet bag, and a red-cell bag on a 22 °C agitator is
 * a bacterial culture. The check is that the device's range sits inside the
 * product's storage envelope.
 */
export function assertStorageSuits(
  location: StorageLocationRow,
  product: { readonly name: string; readonly minC: string; readonly maxC: string },
  purpose: 'quarantine' | 'stock',
): void {
  if (!location.isActive) {
    throw new InvariantViolationError(
      'STORAGE_LOCATION_UNSUITABLE',
      `${location.name} is marked out of use.`,
      {
        blockingReasons: ['LOCATION_INACTIVE'],
        requiredAction: 'Choose a location that is in use.',
      },
    );
  }

  if (purpose === 'quarantine' && !location.inQuarantineStore) {
    throw new InvariantViolationError(
      'QUARANTINE_LOCATION_REQUIRED',
      `${location.name} is not quarantine storage. A quarantined unit must physically sit in a quarantine store.`,
      {
        blockingReasons: ['LOCATION_NOT_QUARANTINE_STORE'],
        requiredAction: 'Choose the quarantine fridge, freezer or shelf.',
      },
    );
  }

  if (purpose === 'stock' && location.inQuarantineStore) {
    throw new InvariantViolationError(
      'STORAGE_LOCATION_UNSUITABLE',
      `${location.name} is quarantine storage. Issuable stock is kept apart from quarantined units, so neither is picked by mistake.`,
      {
        blockingReasons: ['LOCATION_IS_QUARANTINE_STORE'],
        requiredAction: 'Choose an issue fridge, freezer or agitator.',
      },
    );
  }

  if (location.device === null) {
    throw new InvariantViolationError(
      'STORAGE_LOCATION_UNSUITABLE',
      `${location.name} is not inside a temperature-controlled device, so its temperature is unknown.`,
      {
        blockingReasons: ['LOCATION_NOT_IN_DEVICE'],
        requiredAction: 'Choose a fridge, freezer or agitator, or a shelf inside one.',
      },
    );
  }

  // A bag put into a device that is out of range now would be exposed to an
  // excursion nobody has recorded it in. The database refuses this too
  // (migration 0014, blood_units_not_into_running_excursion).
  if (location.runningExcursion !== null) {
    throw new InvariantViolationError(
      'STORAGE_LOCATION_UNSUITABLE',
      `${location.device.name} is out of range: excursion ${location.runningExcursion} is running and the device has not been read back in range.`,
      {
        blockingReasons: ['DEVICE_EXCURSION_RUNNING'],
        requiredAction: 'Choose another store. Use this one only after a reading inside its range.',
      },
    );
  }

  const deviceMin = Number(location.device.minC);
  const deviceMax = Number(location.device.maxC);
  // '2.00' reads as a database column; '2' reads as a temperature.
  const c = (value: string): string => String(Number(value));
  if (deviceMin < Number(product.minC) || deviceMax > Number(product.maxC)) {
    throw new InvariantViolationError(
      'STORAGE_LOCATION_UNSUITABLE',
      `${product.name} must be kept at ${c(product.minC)} to ${c(product.maxC)} °C; ${location.device.name} holds ${c(location.device.minC)} to ${c(location.device.maxC)} °C.`,
      {
        blockingReasons: ['DEVICE_RANGE_OUTSIDE_PRODUCT_ENVELOPE'],
        requiredAction: `Choose a device kept at ${c(product.minC)} to ${c(product.maxC)} °C.`,
      },
    );
  }
}

/** Display names for staff, for responses that name who did what. */
export async function staffNames(
  tx: Queryable,
  ids: ReadonlyArray<string | null>,
): Promise<ReadonlyMap<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const placeholders = wanted.map((_, i) => `$${String(i + 1)}`).join(', ');
  const result = await tx.query<{ id: string; display_name: string }>(
    `SELECT id, display_name FROM users WHERE id IN (${placeholders})`,
    wanted,
  );
  return new Map(result.rows.map((row) => [row.id, row.display_name]));
}

export function nameOf(names: ReadonlyMap<string, string>, id: string | null): string | null {
  if (id === null) return null;
  return names.get(id) ?? 'Unknown user';
}

/** Facility attributes several modules need. */
export interface FacilityRow {
  readonly id: string;
  readonly code: string;
  readonly dinPrefix: string;
  readonly collectsDonations: boolean;
  readonly receivesExternalUnits: boolean;
  /** IANA zone. Deferral and interval dates are on this facility's calendar. */
  readonly timezone: string;
}

export async function loadFacility(tx: Queryable, facilityId: string): Promise<FacilityRow> {
  const result = await tx.query<{
    id: string;
    code: string;
    din_prefix: string;
    collects_donations: boolean;
    receives_external_units: boolean;
    timezone: string;
  }>(
    `SELECT id, code, din_prefix, collects_donations, receives_external_units, timezone
       FROM facilities WHERE id = $1`,
    [facilityId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new NotFoundError('RESOURCE_NOT_FOUND', 'Your active facility could not be read.');
  }
  return {
    id: row.id,
    code: row.code,
    dinPrefix: row.din_prefix,
    collectsDonations: row.collects_donations,
    receivesExternalUnits: row.receives_external_units,
    timezone: row.timezone,
  };
}

/**
 * The calendar date of an instant on a facility's calendar, as YYYY-MM-DD.
 * The server's own zone is irrelevant: a donor deferred until the 14th in
 * Nairobi is deferred until the 14th in Nairobi.
 */
export function localDate(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

export type QualityReviewTrigger =
  'deferral_override' | 'release_override' | 'manual_identifier_entry' | 'stock_variance' | 'other';

/**
 * Open a retrospective review: every bypass of a normal control lands in the
 * quality queue, and the person who triggered it cannot close it
 * (quality_reviews_distinct_reviewer). The reference is allocated by the
 * caller, before its transaction, like every human-readable number.
 */
export async function raiseQualityReview(
  tx: Queryable,
  args: {
    readonly facilityId: string;
    readonly reference: string;
    readonly triggerType: QualityReviewTrigger;
    readonly severity: 'low' | 'medium' | 'high';
    readonly entityType: string;
    readonly entityId: string;
    readonly triggeredBy: string;
    readonly detail: string;
  },
): Promise<string> {
  const result = await tx.query<{ id: string }>(
    `INSERT INTO quality_reviews
       (facility_id, reference, trigger_type, severity, entity_type, entity_id,
        triggered_by, trigger_detail, due_at)
     VALUES ($1, $2, $3, $4::severity_level, $5, $6, $7, $8, now() + interval '7 days')
     RETURNING id`,
    [
      args.facilityId,
      args.reference,
      args.triggerType,
      args.severity,
      args.entityType,
      args.entityId,
      args.triggeredBy,
      args.detail,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('quality review insert returned no row');
  return row.id;
}
