/**
 * Donor SQL. Every query names its facility explicitly as well as running
 * under row-level security: the predicate is the application's half of
 * facility isolation, RLS is the database's, and either alone would do.
 */

import type { Queryable } from '../../db/database.js';
import type { DeferralView, SexAtBirth } from './domain.js';

export interface DonorRow {
  readonly id: string;
  readonly facility_id: string;
  readonly donor_number: string;
  readonly kind: string;
  readonly status: string;
  readonly given_name_enc: Buffer;
  readonly family_name_enc: Buffer;
  readonly national_id_enc: Buffer | null;
  readonly phone_enc: Buffer | null;
  readonly email_enc: Buffer | null;
  readonly date_of_birth: string;
  readonly sex_at_birth: SexAtBirth;
  readonly occupation: string | null;
  readonly historical_abo: string | null;
  readonly historical_rh: string | null;
  readonly historical_group_confirmed_at: string | null;
  readonly consent_version: string | null;
  readonly consent_given_at: string | null;
  readonly consent_withdrawn_at: string | null;
  readonly first_donation_date: string | null;
  readonly last_donation_date: string | null;
  readonly lifetime_donations: number;
  readonly eligible_from: string | null;
  readonly created_at: string;
}

const DONOR_COLUMNS = `
  id, facility_id, donor_number, kind::text AS kind, status::text AS status,
  given_name_enc, family_name_enc, national_id_enc, phone_enc, email_enc,
  date_of_birth, sex_at_birth::text AS sex_at_birth, occupation,
  historical_abo::text AS historical_abo, historical_rh::text AS historical_rh,
  historical_group_confirmed_at, consent_version, consent_given_at, consent_withdrawn_at,
  first_donation_date, last_donation_date, lifetime_donations, eligible_from, created_at`;

export interface NewDonor {
  readonly facilityId: string;
  readonly donorNumber: string;
  readonly kind: string;
  readonly givenNameEnc: Buffer;
  readonly familyNameEnc: Buffer;
  readonly nationalIdEnc: Buffer | null;
  readonly phoneEnc: Buffer | null;
  readonly emailEnc: Buffer | null;
  readonly addressEnc: Buffer | null;
  readonly nationalIdBidx: Buffer | null;
  readonly phoneBidx: Buffer | null;
  readonly identityBidx: Buffer;
  readonly nameSearchBidx: Buffer;
  readonly dateOfBirth: string;
  readonly sexAtBirth: SexAtBirth;
  readonly occupation: string | null;
  readonly consentVersion: string | null;
  readonly createdBy: string;
}

export async function insertDonor(tx: Queryable, donor: NewDonor): Promise<DonorRow> {
  const result = await tx.query<DonorRow>(
    `INSERT INTO donors
       (facility_id, donor_number, kind, given_name_enc, family_name_enc, national_id_enc,
        phone_enc, email_enc, address_enc, national_id_bidx, phone_bidx, identity_bidx,
        name_search_bidx, date_of_birth, sex_at_birth, occupation,
        consent_version, consent_given_at, created_by, updated_by)
     VALUES ($1, $2, $3::donor_kind, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
             $15::sex_at_birth, $16, $17, CASE WHEN $17::text IS NULL THEN NULL ELSE now() END,
             $18, $18)
     RETURNING ${DONOR_COLUMNS}`,
    [
      donor.facilityId,
      donor.donorNumber,
      donor.kind,
      donor.givenNameEnc,
      donor.familyNameEnc,
      donor.nationalIdEnc,
      donor.phoneEnc,
      donor.emailEnc,
      donor.addressEnc,
      donor.nationalIdBidx,
      donor.phoneBidx,
      donor.identityBidx,
      donor.nameSearchBidx,
      donor.dateOfBirth,
      donor.sexAtBirth,
      donor.occupation,
      donor.consentVersion,
      donor.createdBy,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('donor insert returned no row');
  return row;
}

export async function findDonor(
  tx: Queryable,
  facilityId: string,
  ref: { readonly id: string } | { readonly donorNumber: string },
  lock = false,
): Promise<DonorRow | undefined> {
  const byId = 'id' in ref;
  const result = await tx.query<DonorRow>(
    `SELECT ${DONOR_COLUMNS} FROM donors
      WHERE facility_id = $1 AND ${byId ? 'id = $2' : 'donor_number = $2'}
      ${lock ? 'FOR UPDATE' : ''}`,
    [facilityId, byId ? ref.id : ref.donorNumber.trim().toUpperCase()],
  );
  return result.rows[0];
}

export async function listRecentDonors(
  tx: Queryable,
  facilityId: string,
  cursor: { readonly at: string; readonly id: string } | null,
  limit: number,
): Promise<DonorRow[]> {
  const result = await tx.query<DonorRow>(
    `SELECT ${DONOR_COLUMNS} FROM donors
      WHERE facility_id = $1
        ${cursor === null ? '' : 'AND (created_at, id) < ($3::timestamptz, $4::uuid)'}
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    cursor === null ? [facilityId, limit + 1] : [facilityId, limit + 1, cursor.at, cursor.id],
  );
  return result.rows;
}

/**
 * Exact matches on a number or a blind index, and coarse candidates for a
 * name. The name candidates are decrypted and filtered by the service; the
 * database never sees the name being searched for.
 */
export async function searchDonors(
  tx: Queryable,
  facilityId: string,
  terms: {
    readonly donorNumberFragment: string | null;
    readonly nationalIdBidx: Buffer | null;
    readonly phoneBidx: Buffer | null;
    readonly nameBidxs: readonly Buffer[];
  },
  limit: number,
): Promise<DonorRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [facilityId];

  if (terms.donorNumberFragment !== null) {
    params.push(`%${terms.donorNumberFragment}%`);
    clauses.push(`donor_number LIKE $${String(params.length)}`);
  }
  if (terms.nationalIdBidx !== null) {
    params.push(terms.nationalIdBidx);
    clauses.push(`national_id_bidx = $${String(params.length)}`);
  }
  if (terms.phoneBidx !== null) {
    params.push(terms.phoneBidx);
    clauses.push(`phone_bidx = $${String(params.length)}`);
  }
  for (const bidx of terms.nameBidxs) {
    params.push(bidx);
    clauses.push(`name_search_bidx = $${String(params.length)}`);
  }

  if (clauses.length === 0) return [];
  params.push(limit);

  const result = await tx.query<DonorRow>(
    `SELECT ${DONOR_COLUMNS} FROM donors
      WHERE facility_id = $1 AND (${clauses.join(' OR ')})
      ORDER BY created_at DESC
      LIMIT $${String(params.length)}`,
    params,
  );
  return result.rows;
}

export async function findPossibleDuplicates(
  tx: Queryable,
  facilityId: string,
  identityBidx: Buffer,
): Promise<DonorRow[]> {
  const result = await tx.query<DonorRow>(
    `SELECT ${DONOR_COLUMNS} FROM donors
      WHERE facility_id = $1 AND identity_bidx = $2
      ORDER BY created_at
      LIMIT 20`,
    [facilityId, identityBidx],
  );
  return result.rows;
}

export async function findByNationalId(
  tx: Queryable,
  facilityId: string,
  nationalIdBidx: Buffer,
): Promise<DonorRow | undefined> {
  const result = await tx.query<DonorRow>(
    `SELECT ${DONOR_COLUMNS} FROM donors WHERE facility_id = $1 AND national_id_bidx = $2`,
    [facilityId, nationalIdBidx],
  );
  return result.rows[0];
}

// ---------------------------------------------------------------------------
// Deferrals
// ---------------------------------------------------------------------------

export interface DeferralRow {
  readonly id: string;
  readonly kind: 'temporary' | 'permanent';
  readonly reason_code: string | null;
  readonly reason_label: string | null;
  readonly reason_detail: string | null;
  readonly starts_on: string;
  readonly ends_on: string | null;
  readonly deferred_by: string;
  readonly lifted_at: string | null;
  readonly lifted_by: string | null;
  readonly lift_reason: string | null;
  readonly created_at: string;
}

export async function listDeferrals(tx: Queryable, donorId: string): Promise<DeferralRow[]> {
  const result = await tx.query<DeferralRow>(
    `SELECT dd.id, dd.kind::text AS kind, rc.code AS reason_code, rc.label AS reason_label,
            dd.reason_detail, dd.starts_on, dd.ends_on, dd.deferred_by, dd.lifted_at,
            dd.lifted_by, dd.lift_reason, dd.created_at
       FROM donor_deferrals dd
       LEFT JOIN reason_codes rc ON rc.id = dd.reason_code_id
      WHERE dd.donor_id = $1
      ORDER BY dd.starts_on DESC, dd.created_at DESC`,
    [donorId],
  );
  return result.rows;
}

export function toDeferralView(row: DeferralRow): DeferralView {
  return {
    id: row.id,
    kind: row.kind,
    reason:
      [row.reason_label, row.reason_detail].filter((p) => p !== null && p !== '').join(' — ') ||
      'no reason recorded',
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    liftedAt: row.lifted_at,
  };
}

// ---------------------------------------------------------------------------
// Screenings
// ---------------------------------------------------------------------------

export interface ScreeningRow {
  readonly id: string;
  readonly donor_id: string;
  readonly screened_at: string;
  readonly screened_by: string;
  readonly questionnaire_version: string;
  readonly questionnaire_answers: Record<string, unknown>;
  readonly haemoglobin_g_dl: string | null;
  readonly weight_kg: string | null;
  readonly temperature_c: string | null;
  readonly pulse_bpm: number | null;
  readonly bp_systolic: number | null;
  readonly bp_diastolic: number | null;
  readonly passed: boolean;
  readonly failure_reason_code: string | null;
  readonly failure_reason_label: string | null;
  readonly notes: string | null;
}

const SCREENING_COLUMNS = `
  s.id, s.donor_id, s.screened_at, s.screened_by, s.questionnaire_version,
  s.questionnaire_answers, s.haemoglobin_g_dl::text AS haemoglobin_g_dl,
  s.weight_kg::text AS weight_kg, s.temperature_c::text AS temperature_c, s.pulse_bpm,
  s.bp_systolic, s.bp_diastolic, s.passed, rc.code AS failure_reason_code,
  rc.label AS failure_reason_label, s.notes`;

export async function listScreenings(
  tx: Queryable,
  donorId: string,
  limit = 10,
): Promise<ScreeningRow[]> {
  const result = await tx.query<ScreeningRow>(
    `SELECT ${SCREENING_COLUMNS}
       FROM donor_screenings s
       LEFT JOIN reason_codes rc ON rc.id = s.failure_reason_code_id
      WHERE s.donor_id = $1
      ORDER BY s.screened_at DESC
      LIMIT $2`,
    [donorId, limit],
  );
  return result.rows;
}

export async function findScreening(
  tx: Queryable,
  facilityId: string,
  screeningId: string,
): Promise<ScreeningRow | undefined> {
  const result = await tx.query<ScreeningRow>(
    `SELECT ${SCREENING_COLUMNS}
       FROM donor_screenings s
       LEFT JOIN reason_codes rc ON rc.id = s.failure_reason_code_id
      WHERE s.id = $1 AND s.facility_id = $2`,
    [screeningId, facilityId],
  );
  return result.rows[0];
}

export interface DonationSummaryRow {
  readonly id: string;
  readonly din: string;
  readonly kind: string;
  readonly status: string;
  readonly collection_started_at: string;
  readonly volume_collected_ml: number | null;
  readonly determined_abo: string | null;
  readonly determined_rh: string | null;
}

export async function listDonorDonations(
  tx: Queryable,
  donorId: string,
): Promise<DonationSummaryRow[]> {
  const result = await tx.query<DonationSummaryRow>(
    `SELECT id, din, kind::text AS kind, status::text AS status, collection_started_at,
            volume_collected_ml, determined_abo::text AS determined_abo,
            determined_rh::text AS determined_rh
       FROM donations WHERE donor_id = $1
      ORDER BY collection_started_at DESC`,
    [donorId],
  );
  return result.rows;
}
