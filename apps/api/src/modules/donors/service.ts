/**
 * Donors: registration, search, consent, deferral, screening (M2).
 *
 * Identity is encrypted at rest and decrypted here only for a caller holding
 * donor:read:identity; everyone else sees the donor number and the
 * operational record. Search never puts a name, a national identifier or a
 * phone number into SQL — only their blind indexes.
 */

import { formatDonorNumber } from '@haemos/contracts';
import {
  ConflictError,
  InvariantViolationError,
  NotFoundError,
  ValidationError,
} from '../../core/errors.js';
import {
  identityFingerprint,
  normaliseNationalId,
  normalisePhone,
  soundex,
  type PhiCrypto,
} from '../../core/phi-crypto.js';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { writeAudit } from '../../db/audit.js';
import { withReadOnlyTransaction, withTransaction } from '../../db/client.js';
import type { Queryable } from '../../db/database.js';
import { allocateSerial } from '../../db/sequences.js';
import {
  decodeCursor,
  findReasonCode,
  isUuid,
  loadFacility,
  localDate,
  nameOf,
  staffNames,
  toPage,
  type Finding,
  type ModuleDeps,
  type Page,
} from '../shared.js';
import {
  assessEligibility,
  deferralEnd,
  deferralInForce,
  donationBlockers,
  nextEligibleDate,
  registrationProblems,
  vitalsFindings,
  type DonationKind,
  type EligibilityAssessment,
  type SexAtBirth,
  type Vitals,
} from './domain.js';
import * as repo from './repository.js';

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface DonorIdentity {
  readonly givenName: string;
  readonly familyName: string;
  readonly nationalId: string | null;
  readonly phone: string | null;
  readonly email: string | null;
}

export interface DonorView {
  readonly id: string;
  readonly donorNumber: string;
  readonly kind: string;
  readonly status: string;
  /** Null unless the caller holds donor:read:identity. */
  readonly identity: DonorIdentity | null;
  readonly dateOfBirth: string;
  readonly sexAtBirth: SexAtBirth;
  readonly occupation: string | null;
  readonly historicalGroup: {
    readonly abo: string;
    readonly rh: string;
    /** Confirmed by a second, independent donation. */
    readonly confirmed: boolean;
  } | null;
  readonly consent: {
    readonly version: string | null;
    readonly givenAt: string | null;
    readonly withdrawnAt: string | null;
    readonly current: boolean;
  };
  readonly firstDonationDate: string | null;
  readonly lastDonationDate: string | null;
  readonly lifetimeDonations: number;
  readonly createdAt: string;
}

export interface DeferralDto {
  readonly id: string;
  readonly kind: 'temporary' | 'permanent';
  readonly reasonCode: string | null;
  readonly reasonLabel: string | null;
  readonly reasonDetail: string | null;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly deferredBy: string | null;
  readonly liftedAt: string | null;
  readonly liftedBy: string | null;
  readonly liftReason: string | null;
  readonly inForce: boolean;
}

export interface ScreeningDto {
  readonly id: string;
  readonly screenedAt: string;
  readonly screenedBy: string | null;
  readonly questionnaireVersion: string;
  readonly vitals: Vitals;
  readonly passed: boolean;
  readonly failureReasonCode: string | null;
  readonly failureReasonLabel: string | null;
  readonly notes: string | null;
}

export interface DonorListItem {
  readonly donor: DonorView;
  readonly eligibility: EligibilityAssessment;
}

export interface DonorDetail extends DonorListItem {
  readonly deferrals: DeferralDto[];
  readonly screenings: ScreeningDto[];
  readonly donations: Array<{
    readonly id: string;
    readonly din: string;
    readonly kind: string;
    readonly status: string;
    readonly collectedAt: string;
    readonly volumeMl: number | null;
    readonly group: { readonly abo: string; readonly rh: string } | null;
  }>;
}

function consentIsCurrent(row: repo.DonorRow): boolean {
  return row.consent_given_at !== null && row.consent_withdrawn_at === null;
}

function toView(row: repo.DonorRow, ctx: RequestContext, crypto: PhiCrypto): DonorView {
  const identity: DonorIdentity | null = ctx.permissions.has('donor:read:identity')
    ? {
        givenName: crypto.decrypt(row.given_name_enc),
        familyName: crypto.decrypt(row.family_name_enc),
        nationalId: row.national_id_enc === null ? null : crypto.decrypt(row.national_id_enc),
        phone: row.phone_enc === null ? null : crypto.decrypt(row.phone_enc),
        email: row.email_enc === null ? null : crypto.decrypt(row.email_enc),
      }
    : null;

  return {
    id: row.id,
    donorNumber: row.donor_number,
    kind: row.kind,
    status: row.status,
    identity,
    dateOfBirth: row.date_of_birth,
    sexAtBirth: row.sex_at_birth,
    occupation: row.occupation,
    historicalGroup:
      row.historical_abo === null || row.historical_rh === null
        ? null
        : {
            abo: row.historical_abo,
            rh: row.historical_rh,
            confirmed: row.historical_group_confirmed_at !== null,
          },
    consent: {
      version: row.consent_version,
      givenAt: row.consent_given_at,
      withdrawnAt: row.consent_withdrawn_at,
      current: consentIsCurrent(row),
    },
    firstDonationDate: row.first_donation_date,
    lastDonationDate: row.last_donation_date,
    lifetimeDonations: row.lifetime_donations,
    createdAt: row.created_at,
  };
}

function eligibilityOf(
  row: repo.DonorRow,
  deferrals: readonly repo.DeferralRow[],
  today: string,
  kind: DonationKind = 'whole_blood',
): EligibilityAssessment {
  return assessEligibility({
    dateOfBirth: row.date_of_birth,
    sex: row.sex_at_birth,
    deferrals: deferrals.map(repo.toDeferralView),
    firstDonationDate: row.first_donation_date,
    lastDonationDate: row.last_donation_date,
    consentGiven: consentIsCurrent(row),
    kind,
    today,
  });
}

async function requireDonor(
  tx: Queryable,
  facilityId: string,
  ref: string,
  lock = false,
): Promise<repo.DonorRow> {
  const row = await repo.findDonor(
    tx,
    facilityId,
    isUuid(ref) ? { id: ref } : { donorNumber: ref },
    lock,
  );
  if (row === undefined) {
    throw new NotFoundError('DONOR_NOT_FOUND', `No donor ${ref} at this facility.`, {
      details: { requiredAction: 'Check the donor number, or search by name.' },
    });
  }
  return row;
}

async function deferralsFor(
  tx: Queryable,
  donorIds: readonly string[],
): Promise<Map<string, repo.DeferralRow[]>> {
  const out = new Map<string, repo.DeferralRow[]>();
  for (const id of donorIds) out.set(id, await repo.listDeferrals(tx, id));
  return out;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listDonors(
  deps: ModuleDeps,
  ctx: RequestContext,
  query: {
    readonly search?: string | undefined;
    readonly cursor?: string | undefined;
    readonly limit: number;
  },
): Promise<Page<DonorListItem>> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const today = localDate(new Date(), facility.timezone);
    const search = query.search?.trim() ?? '';

    let rows: repo.DonorRow[];
    let paged = true;

    if (search === '') {
      rows = await repo.listRecentDonors(tx, facilityId, decodeCursor(query.cursor), query.limit);
    } else {
      paged = false;
      rows = await searchRows(tx, deps.crypto, ctx, facilityId, search, query.limit);
    }

    const deferrals = await deferralsFor(
      tx,
      rows.map((r) => r.id),
    );
    const map = (row: repo.DonorRow): DonorListItem => ({
      donor: toView(row, ctx, deps.crypto),
      eligibility: eligibilityOf(row, deferrals.get(row.id) ?? [], today),
    });

    return paged
      ? toPage(rows, query.limit, (r) => ({ at: r.created_at, id: r.id }), map)
      : {
          data: rows.slice(0, query.limit).map(map),
          page: { nextCursor: null, hasMore: false, limit: query.limit },
        };
  });
}

/**
 * Interpret free text the way a person at a donor clinic types it: a donor
 * number (or the end of one), a national identifier, a phone number, or a
 * name. Exact identifiers go through their blind indexes; a name narrows to
 * same-sounding family names and is then checked against the decrypted
 * names, so it matches "Wanjiku" and "wanjiku k" but never leaks the term.
 */
async function searchRows(
  tx: Queryable,
  crypto: PhiCrypto,
  ctx: RequestContext,
  facilityId: string,
  search: string,
  limit: number,
): Promise<repo.DonorRow[]> {
  const upper = search.toUpperCase();
  const hasDigit = /\d/.test(search);
  const words = search
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => /[A-Za-zÀ-ÿ]/.test(w) && !/\d/.test(w));

  const canSeeNames = ctx.permissions.has('donor:read:identity');
  const nameBidxs = canSeeNames
    ? words.map((w) => crypto.blindIndex('identity', `name|${soundex(w)}`))
    : [];

  const candidates = await repo.searchDonors(
    tx,
    facilityId,
    {
      donorNumberFragment: hasDigit && /^[A-Z0-9-]+$/.test(upper) ? upper : null,
      nationalIdBidx: hasDigit
        ? crypto.blindIndex('national_id', normaliseNationalId(search))
        : null,
      phoneBidx:
        normalisePhone(search).length >= 7
          ? crypto.blindIndex('phone', normalisePhone(search))
          : null,
      nameBidxs,
    },
    500,
  );

  if (words.length === 0) return candidates.slice(0, limit + 1);

  const fold = (value: string) =>
    value
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase();
  const needles = words.map(fold);

  return candidates
    .filter((row) => {
      // A row found by number or index already matched exactly.
      if (row.donor_number.includes(upper)) return true;
      const given = fold(crypto.decrypt(row.given_name_enc));
      const family = fold(crypto.decrypt(row.family_name_enc));
      return needles.every((n) => given.includes(n) || family.includes(n));
    })
    .slice(0, limit + 1);
}

export async function getDonor(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);

  return withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const today = localDate(new Date(), facility.timezone);
    const row = await requireDonor(tx, facilityId, ref);
    const deferrals = await repo.listDeferrals(tx, row.id);
    const screenings = await repo.listScreenings(tx, row.id);
    const donations = await repo.listDonorDonations(tx, row.id);
    const names = await staffNames(tx, [
      ...deferrals.flatMap((d) => [d.deferred_by, d.lifted_by]),
      ...screenings.map((s) => s.screened_by),
    ]);
    const views = deferrals.map(repo.toDeferralView);

    return {
      donor: toView(row, ctx, deps.crypto),
      eligibility: eligibilityOf(row, deferrals, today),
      deferrals: deferrals.map((d, i) => ({
        id: d.id,
        kind: d.kind,
        reasonCode: d.reason_code,
        reasonLabel: d.reason_label,
        reasonDetail: d.reason_detail,
        startsOn: d.starts_on,
        endsOn: d.ends_on,
        deferredBy: nameOf(names, d.deferred_by),
        liftedAt: d.lifted_at,
        liftedBy: nameOf(names, d.lifted_by),
        liftReason: d.lift_reason,
        inForce: deferralInForce([views[i] ?? repo.toDeferralView(d)], today) !== undefined,
      })),
      screenings: screenings.map((s) => toScreeningDto(s, names)),
      donations: donations.map((d) => ({
        id: d.id,
        din: d.din,
        kind: d.kind,
        status: d.status,
        collectedAt: d.collection_started_at,
        volumeMl: d.volume_collected_ml,
        group:
          d.determined_abo === null || d.determined_rh === null
            ? null
            : { abo: d.determined_abo, rh: d.determined_rh },
      })),
    };
  });
}

function toScreeningDto(s: repo.ScreeningRow, names: ReadonlyMap<string, string>): ScreeningDto {
  return {
    id: s.id,
    screenedAt: s.screened_at,
    screenedBy: nameOf(names, s.screened_by),
    questionnaireVersion: s.questionnaire_version,
    vitals: {
      haemoglobinGdl: s.haemoglobin_g_dl,
      weightKg: s.weight_kg,
      temperatureC: s.temperature_c,
      pulseBpm: s.pulse_bpm,
      systolicMmHg: s.bp_systolic,
      diastolicMmHg: s.bp_diastolic,
    },
    passed: s.passed,
    failureReasonCode: s.failure_reason_code,
    failureReasonLabel: s.failure_reason_label,
    notes: s.notes,
  };
}

// ---------------------------------------------------------------------------
// Registration (FR-DNR-01, FR-DNR-02)
// ---------------------------------------------------------------------------

export interface RegisterDonorInput {
  readonly givenName: string;
  readonly familyName: string;
  readonly dateOfBirth: string;
  readonly sexAtBirth: SexAtBirth;
  readonly kind: string;
  readonly nationalId?: string | undefined;
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
  readonly address?: string | undefined;
  readonly occupation?: string | undefined;
  readonly consentVersion?: string | undefined;
  /**
   * The operator looked at the possible duplicates and is sure this is a
   * different person. Records are never merged by the system.
   */
  readonly confirmNotDuplicate: boolean;
}

export async function registerDonor(
  deps: ModuleDeps,
  ctx: RequestContext,
  input: RegisterDonorInput,
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);
  const { crypto } = deps;

  const givenName = input.givenName.trim();
  const familyName = input.familyName.trim();
  const nationalId = input.nationalId === undefined ? null : normaliseNationalId(input.nationalId);
  const phone = input.phone === undefined ? null : input.phone.trim();

  const identityBidx = crypto.blindIndex(
    'identity',
    identityFingerprint(familyName, givenName, input.dateOfBirth),
  );
  const nationalIdBidx =
    nationalId === null || nationalId === '' ? null : crypto.blindIndex('national_id', nationalId);

  // Duplicate checks first, in a read, so a warning does not burn a donor
  // number. The unique index on the national id re-checks at insert.
  const duplicates = await withReadOnlyTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const problems = registrationProblems({
      dateOfBirth: input.dateOfBirth,
      today: localDate(new Date(), facility.timezone),
    });
    if (Object.keys(problems).length > 0) {
      throw new ValidationError('The registration did not pass validation.', {
        fieldErrors: problems,
      });
    }

    if (nationalIdBidx !== null) {
      const existing = await repo.findByNationalId(tx, facilityId, nationalIdBidx);
      if (existing !== undefined) {
        throw new ConflictError(
          'DUPLICATE_IDENTIFIER',
          `A donor with this national identifier is already registered: ${existing.donor_number}.`,
          {
            details: {
              existingDonorNumber: existing.donor_number,
              requiredAction: 'Open the existing record. A donor is registered once.',
            },
          },
        );
      }
    }

    return repo.findPossibleDuplicates(tx, facilityId, identityBidx);
  });

  if (duplicates.length > 0 && !input.confirmNotDuplicate) {
    throw new ConflictError(
      'POSSIBLE_DUPLICATE_DONOR',
      `${String(duplicates.length)} registered donor(s) share this family name sound, initial and birth year.`,
      {
        details: {
          possibleDuplicates: duplicates.map((d) => {
            const view = toView(d, ctx, crypto);
            return {
              id: view.id,
              donorNumber: view.donorNumber,
              dateOfBirth: view.dateOfBirth,
              ...(view.identity === null
                ? {}
                : { givenName: view.identity.givenName, familyName: view.identity.familyName }),
            };
          }),
          requiredAction:
            'Check each record with the donor. If this person is one of them, use that record; if not, confirm this is a different person and register again.',
        },
      },
    );
  }

  const serial = await allocateSerial(deps.db, ctx, facilityId, 'donor', 'ALL');

  const row = await withTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const donorNumber = formatDonorNumber(facility.code, serial);
    const phoneDigits = phone === null ? '' : normalisePhone(phone);

    const inserted = await repo.insertDonor(tx, {
      facilityId,
      donorNumber,
      kind: input.kind,
      givenNameEnc: crypto.encrypt(givenName),
      familyNameEnc: crypto.encrypt(familyName),
      nationalIdEnc: nationalId === null || nationalId === '' ? null : crypto.encrypt(nationalId),
      phoneEnc: phone === null ? null : crypto.encrypt(phone),
      emailEnc: input.email === undefined ? null : crypto.encrypt(input.email.trim()),
      addressEnc: input.address === undefined ? null : crypto.encrypt(input.address.trim()),
      nationalIdBidx,
      phoneBidx: phoneDigits.length >= 7 ? crypto.blindIndex('phone', phoneDigits) : null,
      identityBidx,
      nameSearchBidx: crypto.blindIndex('identity', `name|${soundex(familyName)}`),
      dateOfBirth: input.dateOfBirth,
      sexAtBirth: input.sexAtBirth,
      occupation: input.occupation ?? null,
      consentVersion: input.consentVersion ?? null,
      createdBy: ctx.userId,
    });

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'donor.register',
      entityType: 'donor',
      entityId: inserted.id,
      entityLabel: inserted.donor_number,
      changes: {
        // The audit records THAT identity was captured, not what it is.
        givenName: true,
        familyName: true,
        nationalId: nationalId !== null,
        phone: phone !== null,
        dateOfBirth: true,
        sexAtBirth: input.sexAtBirth,
        kind: input.kind,
        consentVersion: input.consentVersion ?? null,
        possibleDuplicatesAcknowledged: duplicates.map((d) => d.donor_number),
      },
      stateAfter: inserted.status,
    });

    return inserted;
  });

  return getDonor(deps, ctx, row.id);
}

// ---------------------------------------------------------------------------
// Consent (FR-DNR-03)
// ---------------------------------------------------------------------------

export async function recordConsent(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly version: string },
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await requireDonor(tx, facilityId, ref, true);
    // A fresh consent replaces a withdrawal; the withdrawal itself stays in
    // the audit trail, which is where its history belongs.
    await tx.query(
      `UPDATE donors
          SET consent_version = $2, consent_given_at = now(), consent_withdrawn_at = NULL,
              updated_by = $3
        WHERE id = $1`,
      [row.id, input.version, ctx.userId],
    );
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'donor.consent.record',
      entityType: 'donor',
      entityId: row.id,
      entityLabel: row.donor_number,
      changes: { consentVersion: input.version, previousVersion: row.consent_version },
    });
    return row.id;
  });

  return getDonor(deps, ctx, id);
}

export async function withdrawConsent(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: { readonly reason: string },
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await requireDonor(tx, facilityId, ref, true);
    if (!consentIsCurrent(row)) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        'There is no current consent to withdraw.',
        {
          blockingReasons: ['CONSENT_NOT_CURRENT'],
          requiredAction: 'Nothing to do.',
          entity: { type: 'donor', id: row.id, label: row.donor_number },
        },
      );
    }
    await tx.query(
      `UPDATE donors SET consent_withdrawn_at = now(), updated_by = $2 WHERE id = $1`,
      [row.id, ctx.userId],
    );
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'donor.consent.withdraw',
      entityType: 'donor',
      entityId: row.id,
      entityLabel: row.donor_number,
      reason: input.reason,
    });
    return row.id;
  });

  return getDonor(deps, ctx, id);
}

// ---------------------------------------------------------------------------
// Deferral (FR-DNR-06)
// ---------------------------------------------------------------------------

export interface DeferInput {
  readonly reasonCode: string;
  readonly detail?: string | undefined;
  readonly startsOn?: string | undefined;
  readonly endsOn?: string | undefined;
}

export async function deferDonor(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: DeferInput,
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const row = await requireDonor(tx, facilityId, ref, true);
    const reason = await findReasonCode(tx, facilityId, 'donor_deferral', input.reasonCode);

    if (reason.deferralKind === null) {
      throw new ValidationError(
        `${reason.label} does not say whether it is temporary or permanent.`,
        {
          fieldErrors: { reasonCode: ['this reason cannot be used for a deferral'] },
        },
      );
    }
    if (reason.requiresDetail && (input.detail ?? '').trim().length < 3) {
      throw new ValidationError(`${reason.label} needs a detail.`, {
        fieldErrors: { detail: ['describe the reason'] },
      });
    }

    const startsOn = input.startsOn ?? localDate(new Date(), facility.timezone);
    const end = deferralEnd({
      kind: reason.deferralKind,
      startsOn,
      days: reason.deferralDays,
      requestedEnd: input.endsOn ?? null,
    });
    if (!end.ok) {
      throw new ValidationError(end.problem, { fieldErrors: { endsOn: [end.problem] } });
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO donor_deferrals
         (facility_id, donor_id, kind, reason_code_id, reason_detail, starts_on, ends_on, deferred_by)
       VALUES ($1, $2, $3::deferral_kind, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        facilityId,
        row.id,
        reason.deferralKind,
        reason.id,
        input.detail ?? null,
        startsOn,
        end.endsOn,
        ctx.userId,
      ],
    );

    // A permanent deferral changes who the donor is to this service; a
    // temporary one is read from the deferral rows when it matters, so it
    // cannot go stale on the donor record.
    if (reason.deferralKind === 'permanent') {
      await tx.query(
        `UPDATE donors SET status = 'deferred_permanent', updated_by = $2 WHERE id = $1`,
        [row.id, ctx.userId],
      );
    }

    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'donor.defer',
      entityType: 'donor',
      entityId: row.id,
      entityLabel: row.donor_number,
      changes: {
        deferralId: inserted.rows[0]?.id ?? null,
        kind: reason.deferralKind,
        reasonCode: reason.code,
        startsOn,
        endsOn: end.endsOn,
      },
      reasonCode: reason.code,
    });
    return row.id;
  });

  return getDonor(deps, ctx, id);
}

export async function liftDeferral(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  deferralId: string,
  input: { readonly reason: string },
): Promise<DonorDetail> {
  const facilityId = requireFacility(ctx);

  const id = await withTransaction(deps.db, ctx, async (tx) => {
    const row = await requireDonor(tx, facilityId, ref, true);
    const found = await tx.query<{ id: string; kind: string; lifted_at: string | null }>(
      `SELECT id, kind::text AS kind, lifted_at FROM donor_deferrals
        WHERE id = $1 AND donor_id = $2 FOR UPDATE`,
      [deferralId, row.id],
    );
    const deferral = found.rows[0];
    if (deferral === undefined) {
      throw new NotFoundError('RESOURCE_NOT_FOUND', 'That deferral is not on this donor’s record.');
    }
    if (deferral.lifted_at !== null) {
      throw new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        'This deferral has already been lifted.',
        {
          blockingReasons: ['DEFERRAL_ALREADY_LIFTED'],
          requiredAction: 'Nothing to do.',
        },
      );
    }

    await tx.query(
      `UPDATE donor_deferrals SET lifted_at = now(), lifted_by = $2, lift_reason = $3 WHERE id = $1`,
      [deferral.id, ctx.userId, input.reason],
    );

    if (deferral.kind === 'permanent') {
      const remaining = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM donor_deferrals
          WHERE donor_id = $1 AND kind = 'permanent' AND lifted_at IS NULL`,
        [row.id],
      );
      if ((remaining.rows[0]?.n ?? 0) === 0) {
        await tx.query(`UPDATE donors SET status = 'active', updated_by = $2 WHERE id = $1`, [
          row.id,
          ctx.userId,
        ]);
      }
    }

    await writeAudit(tx, ctx, {
      action: 'state_change',
      actionName: 'donor.deferral.lift',
      entityType: 'donor',
      entityId: row.id,
      entityLabel: row.donor_number,
      changes: { deferralId: deferral.id, kind: deferral.kind },
      reason: input.reason,
    });
    return row.id;
  });

  return getDonor(deps, ctx, id);
}

// ---------------------------------------------------------------------------
// Screening (FR-DNR-05)
// ---------------------------------------------------------------------------

export interface ScreeningInput {
  readonly questionnaireVersion: string;
  readonly answers: Record<string, string | number | boolean>;
  readonly vitals: Vitals;
  /** The screener's decision. The system records it; it does not make it. */
  readonly passed: boolean;
  readonly failureReasonCode?: string | undefined;
  readonly notes?: string | undefined;
}

export interface ScreeningResult {
  readonly screening: ScreeningDto;
  /** Advisory findings for the screener, from the vitals and the record. */
  readonly findings: Finding[];
}

export async function recordScreening(
  deps: ModuleDeps,
  ctx: RequestContext,
  ref: string,
  input: ScreeningInput,
): Promise<ScreeningResult> {
  const facilityId = requireFacility(ctx);

  return withTransaction(deps.db, ctx, async (tx) => {
    const facility = await loadFacility(tx, facilityId);
    const row = await requireDonor(tx, facilityId, ref, true);

    let failureReasonId: string | null = null;
    if (!input.passed) {
      if (input.failureReasonCode === undefined) {
        throw new ValidationError('A failed screening must say why.', {
          fieldErrors: { failureReasonCode: ['choose the reason the donor did not pass'] },
        });
      }
      failureReasonId = (
        await findReasonCode(tx, facilityId, 'donor_deferral', input.failureReasonCode)
      ).id;
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO donor_screenings
         (facility_id, donor_id, screened_by, questionnaire_version, questionnaire_answers,
          haemoglobin_g_dl, weight_kg, temperature_c, pulse_bpm, bp_systolic, bp_diastolic,
          passed, failure_reason_code_id, notes)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::numeric, $7::numeric, $8::numeric, $9, $10, $11,
               $12, $13, $14)
       RETURNING id`,
      [
        facilityId,
        row.id,
        ctx.userId,
        input.questionnaireVersion,
        JSON.stringify(input.answers),
        input.vitals.haemoglobinGdl,
        input.vitals.weightKg,
        input.vitals.temperatureC,
        input.vitals.pulseBpm,
        input.vitals.systolicMmHg,
        input.vitals.diastolicMmHg,
        input.passed,
        failureReasonId,
        input.notes ?? null,
      ],
    );
    const screeningId = inserted.rows[0]?.id;
    if (screeningId === undefined) throw new Error('screening insert returned no row');

    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'donor.screen',
      entityType: 'donor',
      entityId: row.id,
      entityLabel: row.donor_number,
      changes: {
        screeningId,
        passed: input.passed,
        failureReasonCode: input.failureReasonCode ?? null,
        questionnaireVersion: input.questionnaireVersion,
      },
    });

    const saved = await repo.findScreening(tx, facilityId, screeningId);
    if (saved === undefined) throw new Error('screening not found after insert');
    const names = await staffNames(tx, [saved.screened_by]);
    const deferrals = await repo.listDeferrals(tx, row.id);
    const today = localDate(new Date(), facility.timezone);

    return {
      screening: toScreeningDto(saved, names),
      findings: [
        ...vitalsFindings(input.vitals, row.sex_at_birth),
        ...eligibilityOf(row, deferrals, today).findings,
      ],
    };
  });
}

// ---------------------------------------------------------------------------
// For the donations module, inside ITS transaction.
//
// Cross-module calls go through services, never repositories (development
// standards §3): the donations service asks this one whether a donor may give,
// rather than reading donor_deferrals itself.
// ---------------------------------------------------------------------------

export interface DonorForCollection {
  readonly id: string;
  readonly donorNumber: string;
  readonly status: string;
  readonly identity: { readonly givenName: string; readonly familyName: string } | null;
  readonly blockers: ReturnType<typeof donationBlockers>;
}

/**
 * What stands between the donor and giving today. With `lock`, the donor row
 * is held for the rest of the caller's transaction, so nothing changes
 * between the check and the write; without it, a read-only pre-check.
 */
export async function assessDonorForCollection(
  tx: Queryable,
  ctx: RequestContext,
  crypto: PhiCrypto,
  facilityId: string,
  donorId: string,
  kind: DonationKind,
  today: string,
  lock: boolean,
): Promise<DonorForCollection> {
  const row = await requireDonor(tx, facilityId, donorId, lock);
  const deferrals = await repo.listDeferrals(tx, row.id);
  const blockers = donationBlockers({
    dateOfBirth: row.date_of_birth,
    sex: row.sex_at_birth,
    deferrals: deferrals.map(repo.toDeferralView),
    firstDonationDate: row.first_donation_date,
    lastDonationDate: row.last_donation_date,
    consentGiven: consentIsCurrent(row),
    kind,
    today,
  });

  if (row.status === 'deceased' || row.status === 'inactive') {
    blockers.hard.push({
      code: 'DONOR_NOT_ACTIVE',
      reason: `This donor record is ${row.status}.`,
      requiredAction: 'Check you have the right donor. An inactive record cannot give.',
    });
  }

  return {
    id: row.id,
    donorNumber: row.donor_number,
    status: row.status,
    identity: ctx.permissions.has('donor:read:identity')
      ? {
          givenName: crypto.decrypt(row.given_name_enc),
          familyName: crypto.decrypt(row.family_name_enc),
        }
      : null,
    blockers: { ...blockers, all: [...blockers.hard, ...blockers.overridable] },
  };
}

/** A completed donation moves the donor's history and next eligible date. */
export async function recordCompletedDonation(
  tx: Queryable,
  ctx: RequestContext,
  donorId: string,
  donationDate: string,
  kind: DonationKind,
): Promise<void> {
  await tx.query(
    `UPDATE donors
        SET first_donation_date = COALESCE(first_donation_date, $2::date),
            last_donation_date = GREATEST(COALESCE(last_donation_date, $2::date), $2::date),
            lifetime_donations = lifetime_donations + 1,
            eligible_from = $3::date,
            updated_by = $4
      WHERE id = $1`,
    [donorId, donationDate, nextEligibleDate(donationDate, kind), ctx.userId],
  );
}

/** Screening that justifies a collection: this donor's, passed, recent. */
export async function findScreeningForCollection(
  tx: Queryable,
  facilityId: string,
  screeningId: string,
): Promise<repo.ScreeningRow | undefined> {
  return repo.findScreening(tx, facilityId, screeningId);
}

export interface DonorSummary {
  readonly id: string;
  readonly donorNumber: string;
  /** Null unless the caller holds donor:read:identity. */
  readonly identity: { readonly givenName: string; readonly familyName: string } | null;
  readonly historicalGroup: {
    readonly abo: string;
    readonly rh: string;
    readonly confirmed: boolean;
  } | null;
}

/** Number, name (if permitted) and recorded group, for other modules' views. */
export async function donorSummaries(
  tx: Queryable,
  ctx: RequestContext,
  crypto: PhiCrypto,
  facilityId: string,
  donorIds: readonly string[],
): Promise<Map<string, DonorSummary>> {
  const out = new Map<string, DonorSummary>();
  for (const id of new Set(donorIds)) {
    const row = await repo.findDonor(tx, facilityId, { id });
    if (row === undefined) continue;
    const view = toView(row, ctx, crypto);
    out.set(id, {
      id,
      donorNumber: view.donorNumber,
      identity:
        view.identity === null
          ? null
          : { givenName: view.identity.givenName, familyName: view.identity.familyName },
      historicalGroup: view.historicalGroup,
    });
  }
  return out;
}

/**
 * A donation's group has just been determined by a verified result. Compare it
 * with the donor's history and say whether they disagree. A first-time donor's
 * history is set from it, unconfirmed; it is confirmed when a SECOND donation
 * is grouped the same, because one grouping on one sample proves nothing
 * about the person (FR-DNR-04).
 */
export async function applyDeterminedGroup(
  tx: Queryable,
  ctx: RequestContext,
  facilityId: string,
  donorId: string,
  donationId: string,
  group: { readonly abo: string; readonly rh: string },
): Promise<{ readonly history: { readonly abo: string; readonly rh: string } | null }> {
  const row = await requireDonor(tx, facilityId, donorId, true);
  const history =
    row.historical_abo === null || row.historical_rh === null
      ? null
      : { abo: row.historical_abo, rh: row.historical_rh };

  if (history === null) {
    await tx.query(
      `UPDATE donors SET historical_abo = $2::abo_group, historical_rh = $3::rh_factor,
              historical_group_confirmed_at = NULL, updated_by = $4
        WHERE id = $1`,
      [row.id, group.abo, group.rh, ctx.userId],
    );
    return { history: null };
  }

  if (
    history.abo === group.abo &&
    history.rh === group.rh &&
    row.historical_group_confirmed_at === null
  ) {
    const others = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM donations
        WHERE donor_id = $1 AND id <> $2
          AND determined_abo = $3::abo_group AND determined_rh = $4::rh_factor`,
      [row.id, donationId, group.abo, group.rh],
    );
    if ((others.rows[0]?.n ?? 0) > 0) {
      await tx.query(
        `UPDATE donors SET historical_group_confirmed_at = now(), updated_by = $2 WHERE id = $1`,
        [row.id, ctx.userId],
      );
    }
  }

  return { history };
}

/**
 * A group discrepancy resolved by finding the HISTORY wrong: the donor's
 * recorded group becomes the one this donation was determined as, and is
 * unconfirmed until another donation agrees.
 */
export async function correctDonorGroupHistory(
  tx: Queryable,
  ctx: RequestContext,
  facilityId: string,
  donorId: string,
  group: { readonly abo: string; readonly rh: string },
): Promise<{
  readonly donorNumber: string;
  readonly previous: { abo: string | null; rh: string | null };
}> {
  const row = await requireDonor(tx, facilityId, donorId, true);
  await tx.query(
    `UPDATE donors SET historical_abo = $2::abo_group, historical_rh = $3::rh_factor,
            historical_group_confirmed_at = NULL, updated_by = $4
      WHERE id = $1`,
    [row.id, group.abo, group.rh, ctx.userId],
  );
  return {
    donorNumber: row.donor_number,
    previous: { abo: row.historical_abo, rh: row.historical_rh },
  };
}
