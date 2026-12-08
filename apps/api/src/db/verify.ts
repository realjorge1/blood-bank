/**
 * Schema verification harness.
 *
 * Runs the full migration set against a real PostgreSQL engine (PGlite, which
 * is PostgreSQL compiled to WebAssembly) and then attempts to VIOLATE each
 * safety invariant, asserting that the database refuses.
 *
 * This is the test that matters most in this repository. The product's safety
 * claims rest on database-level enforcement (NFR-01), and a constraint that has
 * never been tested against is a comment, not a control. Every probe below is
 * written to fail if the protection is absent — a probe that succeeds is a bug
 * report.
 *
 * Run with: npm run db:verify
 */

import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from './migration-loader.js';
import { isMainModule } from '../core/is-main.js';

type Db = PGlite;

/**
 * The two calls the fixture builder makes. PGlite satisfies it, and so does a
 * thin wrapper over a `pg` Client, which is how the contention test
 * (tests/exposure-contention.test.ts) builds the same facility on a real server.
 */
export interface FixtureDb {
  query<T>(sql: string): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
}

interface ProbeResult {
  readonly id: string;
  readonly description: string;
  readonly passed: boolean;
  readonly detail: string;
}

const results: ProbeResult[] = [];

function record(id: string, description: string, passed: boolean, detail: string): void {
  results.push({ id, description, passed, detail });
}

/** Assert that `fn` is rejected by the database, and that the message is relevant. */
async function expectRejected(
  id: string,
  description: string,
  fn: () => Promise<unknown>,
  expectedFragment?: string,
): Promise<void> {
  try {
    await fn();
    record(id, description, false, 'NOT REJECTED — the operation succeeded');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      expectedFragment !== undefined &&
      !message.toLowerCase().includes(expectedFragment.toLowerCase())
    ) {
      record(
        id,
        description,
        false,
        `rejected, but for the wrong reason: expected mention of "${expectedFragment}", got: ${message}`,
      );
      return;
    }
    record(id, description, true, `rejected: ${message.split('\n')[0] ?? message}`);
  }
}

async function expectAccepted(
  id: string,
  description: string,
  fn: () => Promise<unknown>,
): Promise<void> {
  try {
    await fn();
    record(id, description, true, 'accepted');
  } catch (error) {
    record(
      id,
      description,
      false,
      `UNEXPECTEDLY REJECTED: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Fixture builder
//
// Builds a minimal but REALISTIC facility: products, a quarantine store and a
// fridge, a mandatory test panel, a donor, a donation, and a unit. Realistic
// matters: a fixture that skips the panel would make the release gate pass for
// the wrong reason and the probes would prove nothing.
// ---------------------------------------------------------------------------

export interface Fixture {
  facilityId: string;
  hospitalId: string;
  scientistA: string;
  scientistB: string;
  qualityOfficer: string;
  issuingOfficer: string;
  checker: string;
  productId: string;
  quarantineLocationId: string;
  fridgeLocationId: string;
  hivTestId: string;
  aboTestId: string;
  donorId: string;
  donationId: string;
  unitId: string;
  patientId: string;
  requestId: string;
}

async function one<T extends Record<string, unknown>>(db: FixtureDb, sql: string): Promise<T> {
  const result = await db.query<T>(sql);
  const row = result.rows[0];
  if (row === undefined) throw new Error(`expected one row from: ${sql.slice(0, 120)}`);
  return row;
}

export async function buildFixture(db: FixtureDb): Promise<Fixture> {
  // The 'system' audience bypasses facility scoping; it is what migrations and
  // maintenance jobs use. Seeding runs in that context.
  await db.exec(`SET app.current_audience = 'system';`);

  // Both capabilities on, which is the interesting configuration: a collecting
  // blood bank that also takes stock from a national service. It exercises the
  // in-house and external release gates side by side in one facility.
  const facility = await one<{ id: string }>(
    db,
    `INSERT INTO facilities
       (code, name, din_prefix, timezone, collects_donations, receives_external_units)
     VALUES ('KBB01', 'Central Blood Bank', 'K0001', 'Africa/Nairobi', true, true)
     RETURNING id`,
  );

  const hospital = await one<{ id: string }>(
    db,
    `INSERT INTO hospitals (facility_id, code, name, status)
     VALUES ('${facility.id}', 'HOSP-A', 'St Mary Hospital', 'pending')
     RETURNING id`,
  );

  async function makeUser(email: string, display: string): Promise<string> {
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO users (audience, status, email, display_name, password_hash,
                          given_name_enc, family_name_enc, primary_facility_id)
       VALUES ('internal', 'active', '${email}', '${display}', '$argon2id$dummy',
               '\\x00'::bytea, '\\x00'::bytea, '${facility.id}')
       RETURNING id`,
    );
    return row.id;
  }

  const scientistA = await makeUser('sci.a@example.test', 'A. Mwangi');
  const scientistB = await makeUser('sci.b@example.test', 'B. Otieno');
  const qualityOfficer = await makeUser('qa@example.test', 'C. Wanjiru');
  const issuingOfficer = await makeUser('issue@example.test', 'D. Kamau');
  const checker = await makeUser('check@example.test', 'E. Njoroge');

  const product = await one<{ id: string }>(
    db,
    `INSERT INTO blood_products
       (facility_id, code, name, component, shelf_life_hours, expiry_anchor,
        storage_temp_min_c, storage_temp_max_c, nominal_volume_ml, max_time_out_minutes)
     VALUES ('${facility.id}', 'RBCLR', 'Red cells, leucodepleted', 'red_cells',
             840, 'collection', 2.0, 6.0, 280, 30)
     RETURNING id`,
  );

  const site = await one<{ id: string }>(
    db,
    `INSERT INTO storage_locations (facility_id, kind, code, name)
     VALUES ('${facility.id}', 'site', 'MAIN', 'Main site') RETURNING id`,
  );

  const quarantine = await one<{ id: string }>(
    db,
    `INSERT INTO storage_locations
       (facility_id, parent_id, kind, code, name, device_kind,
        temp_min_c, temp_max_c, is_quarantine_store)
     VALUES ('${facility.id}', '${site.id}', 'device', 'QFRIDGE', 'Quarantine fridge',
             'quarantine_store', 2.0, 6.0, true)
     RETURNING id`,
  );

  const fridge = await one<{ id: string }>(
    db,
    `INSERT INTO storage_locations
       (facility_id, parent_id, kind, code, name, device_kind, temp_min_c, temp_max_c)
     VALUES ('${facility.id}', '${site.id}', 'device', 'FRIDGE1', 'Issue fridge 1',
             'refrigerator', 2.0, 6.0)
     RETURNING id`,
  );

  // Two mandatory assays: an infectious marker and grouping. Both gate release.
  const hivTest = await one<{ id: string }>(
    db,
    `INSERT INTO test_definitions
       (facility_id, code, name, category, is_mandatory_for_release, requires_verification)
     VALUES ('${facility.id}', 'HIV_AG_AB', 'HIV antigen/antibody', 'infectious_marker', true, true)
     RETURNING id`,
  );

  const aboTest = await one<{ id: string }>(
    db,
    `INSERT INTO test_definitions
       (facility_id, code, name, category, is_mandatory_for_release, requires_verification)
     VALUES ('${facility.id}', 'ABO_RH', 'ABO/Rh grouping', 'abo_rh_grouping', true, true)
     RETURNING id`,
  );

  for (const testId of [hivTest.id, aboTest.id]) {
    await db.exec(
      `INSERT INTO test_panel_members
         (facility_id, test_definition_id, donation_kind, effective_from)
       VALUES ('${facility.id}', '${testId}', 'whole_blood', CURRENT_DATE - 365);`,
    );
  }

  const donor = await one<{ id: string }>(
    db,
    `INSERT INTO donors
       (facility_id, donor_number, given_name_enc, family_name_enc,
        date_of_birth, sex_at_birth, historical_abo, historical_rh)
     VALUES ('${facility.id}', 'KBB01-D-000001', '\\x00'::bytea, '\\x00'::bytea,
             DATE '1990-04-12', 'male', 'O', 'negative')
     RETURNING id`,
  );

  const donation = await one<{ id: string }>(
    db,
    `INSERT INTO donations
       (facility_id, din, donor_id, kind, status, collection_started_at,
        collection_ended_at, volume_collected_ml, collected_by,
        determined_abo, determined_rh)
     VALUES ('${facility.id}', 'K0001260000019', '${donor.id}', 'whole_blood', 'collected',
             now() - interval '2 hours', now() - interval '1 hour', 450, '${scientistA}',
             'O', 'negative')
     RETURNING id`,
  );

  const unit = await one<{ id: string }>(
    db,
    `INSERT INTO blood_units
       (facility_id, unit_number, din, donation_id, blood_product_id, status,
        abo_group, rh_factor, volume_ml, collected_at, prepared_at, expires_at,
        location_id, label_printed_at, label_verified_at, quarantined_at)
     VALUES ('${facility.id}', 'K0001260000019-RBCLR', 'K0001260000019',
             '${donation.id}', '${product.id}', 'quarantined',
             'O', 'negative', 280, now() - interval '2 hours', now(),
             now() + interval '35 days', '${quarantine.id}', now(), now(), now())
     RETURNING id`,
  );

  const patient = await one<{ id: string }>(
    db,
    `INSERT INTO patients
       (facility_id, hospital_id, patient_number, given_name_enc, family_name_enc,
        date_of_birth, sex_at_birth, determined_abo, determined_rh,
        group_determined_at, group_determined_by)
     VALUES ('${facility.id}', '${hospital.id}', 'KBB01-P-000001',
             '\\x00'::bytea, '\\x00'::bytea, DATE '1975-02-02', 'female',
             'O', 'negative', now(), '${scientistA}')
     RETURNING id`,
  );

  const request = await one<{ id: string }>(
    db,
    `INSERT INTO blood_requests
       (facility_id, hospital_id, patient_id, request_number, status, urgency,
        requesting_clinician_name, clinical_indication, submitted_at)
     VALUES ('${facility.id}', '${hospital.id}', '${patient.id}', 'REQ-2026-000001',
             'crossmatching', 'routine', 'Dr F. Achieng',
             'Pre-operative anaemia, Hb 7.1', now())
     RETURNING id`,
  );

  return {
    facilityId: facility.id,
    hospitalId: hospital.id,
    scientistA,
    scientistB,
    qualityOfficer,
    issuingOfficer,
    checker,
    productId: product.id,
    quarantineLocationId: quarantine.id,
    fridgeLocationId: fridge.id,
    hivTestId: hivTest.id,
    aboTestId: aboTest.id,
    donorId: donor.id,
    donationId: donation.id,
    unitId: unit.id,
    patientId: patient.id,
    requestId: request.id,
  };
}

/**
 * Supersede the live result for one of the fixture donation's assays with a
 * new, verified result — the only way a recorded finding changes since 0012.
 * The old row is kept as 'amended', which is what the gate and SOD-3 skip.
 */
async function supersedeResult(db: Db, f: Fixture, testId: string, outcome: string): Promise<void> {
  const live = await one<{ id: string }>(
    db,
    `SELECT id FROM test_results
      WHERE donation_id = '${f.donationId}' AND test_definition_id = '${testId}'
        AND verification <> 'amended'`,
  );
  await db.exec(`
    UPDATE test_results SET verification = 'amended' WHERE id = '${live.id}';
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, donation_id, outcome,
       recorded_by, recorded_at, tested_at, verification, verified_by, verified_at,
       supersedes_id, amendment_reason)
    VALUES ('${f.facilityId}', '${testId}', 'donation', '${f.donationId}', '${outcome}',
            '${f.scientistA}', now(), now(), 'verified', '${f.scientistB}', now(),
            '${live.id}', 'Repeat test on the retained sample');
  `);
}

// ---------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------

async function runProbes(db: Db, f: Fixture): Promise<void> {
  // -- SI-1: release gate -------------------------------------------------
  await expectRejected(
    'SI-1a',
    'A unit with no test results cannot become available',
    () => db.exec(`UPDATE blood_units SET status = 'available' WHERE id = '${f.unitId}';`),
    'mandatory_tests_missing',
  );

  // Record both mandatory results, but leave them unverified. The grouping
  // result states the group it found: since 0012 the gate requires the
  // donation's determined group to be backed by a verified result that says
  // so, rather than by a grouping row that merely exists.
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, donation_id, outcome,
       abo_result, rh_result, recorded_by, recorded_at, tested_at)
    VALUES
      ('${f.facilityId}', '${f.hivTestId}', 'donation', '${f.donationId}', 'non_reactive',
       NULL, NULL, '${f.scientistA}', now(), now()),
      ('${f.facilityId}', '${f.aboTestId}', 'donation', '${f.donationId}', 'negative',
       'O', 'negative', '${f.scientistA}', now(), now());
  `);

  await expectRejected(
    'SI-1b',
    'A unit whose results are unverified cannot become available',
    () => db.exec(`UPDATE blood_units SET status = 'available' WHERE id = '${f.unitId}';`),
    'tests_awaiting_verification',
  );

  // -- SOD-1: a verifier must differ from the recorder --------------------
  await expectRejected(
    'SOD-1',
    'A test result cannot be verified by the person who recorded it',
    () =>
      db.exec(`
        UPDATE test_results
           SET verification = 'verified', verified_by = '${f.scientistA}', verified_at = now()
         WHERE donation_id = '${f.donationId}' AND test_definition_id = '${f.hivTestId}';
      `),
    'test_results_distinct_verifier',
  );

  // Verify properly, as a second scientist.
  await expectAccepted('SOD-1b', 'A different scientist can verify the results', () =>
    db.exec(`
      UPDATE test_results
         SET verification = 'verified', verified_by = '${f.scientistB}', verified_at = now()
       WHERE donation_id = '${f.donationId}';
    `),
  );

  // -- SI-1: a reactive marker is a hard block ----------------------------
  // Through an amendment, not an UPDATE of the finding: since 0012 a recorded
  // result is immutable and a correction supersedes it (probe MOD-3).
  await supersedeResult(db, f, f.hivTestId, 'reactive');

  await expectRejected(
    'SI-1c',
    'A reactive mandatory marker blocks release',
    () => db.exec(`UPDATE blood_units SET status = 'available' WHERE id = '${f.unitId}';`),
    'blocking_test_results',
  );

  await supersedeResult(db, f, f.hivTestId, 'non_reactive');

  // -- SI-1: a group discrepancy is a hard block --------------------------
  await db.exec(`
    UPDATE donations
       SET group_discrepancy = true, group_discrepancy_note = 'Reverse group does not match forward'
     WHERE id = '${f.donationId}';
  `);

  await expectRejected(
    'SI-1d',
    'An unresolved ABO/Rh discrepancy blocks release',
    () => db.exec(`UPDATE blood_units SET status = 'available' WHERE id = '${f.unitId}';`),
    'group_discrepancy_unresolved',
  );

  // SI-1d above asserts only that the database refused. That is not enough:
  // until migration 0011, an untyped literal on the right of `||` made
  // PostgreSQL read `blockers || 'GROUP_DISCREPANCY_UNRESOLVED'` as array ||
  // array and raise `malformed array literal: "GROUP_DISCREPANCY_UNRESOLVED"`.
  // The probe still passed, because that message happens to contain the
  // blocker's name — a false pass over a gate that refused without explaining
  // itself, and a release panel that threw instead of listing the reason.
  //
  // So assert the list itself, from the view the panel actually reads.
  const releaseStatus = await one<{ blockers: string[] | null; releasable: boolean }>(
    db,
    `SELECT blockers, is_releasable AS releasable
       FROM unit_release_status WHERE blood_unit_id = '${f.unitId}'`,
  );
  const siBlockers = releaseStatus.blockers ?? [];
  record(
    'SI-1g',
    'The release panel lists the actual blocker names instead of raising an error',
    siBlockers.includes('GROUP_DISCREPANCY_UNRESOLVED') && !releaseStatus.releasable,
    `blockers: [${siBlockers.join(', ')}], is_releasable: ${String(releaseStatus.releasable)}`,
  );

  await db.exec(
    `UPDATE donations SET group_discrepancy = false, group_discrepancy_note = NULL
      WHERE id = '${f.donationId}';`,
  );

  // -- SOD-3: a releaser must not have recorded a gating result -----------
  await expectRejected(
    'SOD-3',
    'A unit cannot be released by the person who recorded its gating results',
    () =>
      db.exec(`
        INSERT INTO unit_releases (facility_id, blood_unit_id, released_by, checks)
        VALUES ('${f.facilityId}', '${f.unitId}', '${f.scientistA}', '{}'::jsonb);
      `),
    'separation of duties',
  );

  await expectAccepted('SOD-3b', 'The quality officer can release the unit', () =>
    db.exec(`
      INSERT INTO unit_releases (facility_id, blood_unit_id, released_by, checks)
      VALUES ('${f.facilityId}', '${f.unitId}', '${f.qualityOfficer}',
              '{"hiv":"non_reactive","abo":"confirmed"}'::jsonb);
    `),
  );

  // -- Structural half of SI-1: available requires a release record -------
  await expectRejected(
    'SI-1e',
    'Status cannot be set to available without release columns populated',
    () =>
      db.exec(
        `UPDATE blood_units SET status = 'available', location_id = '${f.fridgeLocationId}'
          WHERE id = '${f.unitId}';`,
      ),
    'blood_units_issuable_requires_release',
  );

  // The legitimate path: record the release on the unit, then transition.
  await expectAccepted('SI-1f', 'A properly released unit becomes available', () =>
    db.exec(`
      UPDATE blood_units
         SET released_at = now(), released_by = '${f.qualityOfficer}',
             status = 'available', location_id = '${f.fridgeLocationId}'
       WHERE id = '${f.unitId}';
    `),
  );

  // -- FR-INV-03: the state machine rejects undefined transitions ---------
  await expectRejected(
    'SM-1',
    'An undefined status transition is rejected (available -> transfused)',
    () => db.exec(`UPDATE blood_units SET status = 'transfused' WHERE id = '${f.unitId}';`),
    'illegal unit status transition',
  );

  // -- Initial state ------------------------------------------------------
  await expectRejected(
    'SM-2',
    'A new unit cannot be created directly in available status',
    () =>
      db.exec(`
        INSERT INTO blood_units
          (facility_id, unit_number, din, donation_id, blood_product_id, status,
           abo_group, rh_factor, collected_at, expires_at, label_verified_at,
           released_at, released_by, location_id)
        VALUES ('${f.facilityId}', 'K0001260000019-RBCLR-B', 'K0001260000019',
                '${f.donationId}', '${f.productId}', 'available', 'O', 'negative',
                now(), now() + interval '30 days', now(), now(), '${f.qualityOfficer}',
                '${f.fridgeLocationId}');
      `),
    'must start in in_preparation or quarantined',
  );

  // -- Quarantine must sit in quarantine storage --------------------------
  await expectRejected(
    'QS-1',
    'A quarantined unit cannot be stored in a non-quarantine location',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'quarantined', location_id = '${f.fridgeLocationId}'
         WHERE id = '${f.unitId}';
      `),
    'quarantine storage',
  );

  // -- SI-3: one active reservation per unit ------------------------------
  const xm = await one<{ id: string }>(
    db,
    `INSERT INTO compatibility_tests
       (facility_id, patient_id, blood_unit_id, request_id, method, outcome,
        performed_at, performed_by, verification, verified_at, verified_by,
        patient_abo, patient_rh, unit_abo, unit_rh)
     VALUES ('${f.facilityId}', '${f.patientId}', '${f.unitId}', '${f.requestId}',
             'iat_gel', 'compatible', now(), '${f.scientistA}',
             'verified', now(), '${f.scientistB}', 'O', 'negative', 'O', 'negative')
     RETURNING id`,
  );

  await expectAccepted('SI-3a', 'A unit can be reserved once', () =>
    db.exec(`
      INSERT INTO reservations
        (facility_id, blood_unit_id, request_id, patient_id, compatibility_test_id,
         status, reserved_by, expires_at)
      VALUES ('${f.facilityId}', '${f.unitId}', '${f.requestId}', '${f.patientId}',
              '${xm.id}', 'active', '${f.scientistA}', now() + interval '24 hours');
    `),
  );

  await expectRejected(
    'SI-3b',
    'A second ACTIVE reservation on the same unit is impossible',
    () =>
      db.exec(`
        INSERT INTO reservations
          (facility_id, blood_unit_id, request_id, patient_id, compatibility_test_id,
           status, reserved_by, expires_at)
        VALUES ('${f.facilityId}', '${f.unitId}', '${f.requestId}', '${f.patientId}',
                '${xm.id}', 'active', '${f.scientistB}', now() + interval '24 hours');
      `),
    'reservations_one_active_per_unit',
  );

  // -- A reservation must rest on a crossmatch or be flagged emergency ----
  await expectRejected(
    'RSV-1',
    'A reservation with neither a crossmatch nor an emergency flag is rejected',
    () =>
      db.exec(`
        INSERT INTO reservations
          (facility_id, blood_unit_id, request_id, patient_id, status, reserved_by, expires_at)
        VALUES ('${f.facilityId}', '${f.unitId}', '${f.requestId}', '${f.patientId}',
                'cancelled', '${f.scientistA}', now() + interval '1 hour');
      `),
    'reservations_basis_present',
  );

  await db.exec(`UPDATE blood_units SET status = 'reserved' WHERE id = '${f.unitId}';`);

  // -- SI-7: issuer and checker must differ -------------------------------
  await expectRejected(
    'SI-7',
    'The issuing officer cannot also be the independent checker',
    () =>
      db.exec(`
        INSERT INTO issuances
          (facility_id, request_id, patient_id, hospital_id, reference, basis,
           authorised_at, authorised_by, issued_by, checked_by,
           collected_by_name, destination)
        VALUES ('${f.facilityId}', '${f.requestId}', '${f.patientId}', '${f.hospitalId}',
                'ISS-2026-000001', 'crossmatched', now(), '${f.qualityOfficer}',
                '${f.issuingOfficer}', '${f.issuingOfficer}', 'Porter G. Mutua', 'Theatre 2');
      `),
    'issuances_distinct_checker',
  );

  const issuance = await one<{ id: string }>(
    db,
    `INSERT INTO issuances
       (facility_id, request_id, patient_id, hospital_id, reference, basis,
        authorised_at, authorised_by, issued_by, checked_by,
        collected_by_name, destination)
     VALUES ('${f.facilityId}', '${f.requestId}', '${f.patientId}', '${f.hospitalId}',
             'ISS-2026-000001', 'crossmatched', now(), '${f.qualityOfficer}',
             '${f.issuingOfficer}', '${f.checker}', 'Porter G. Mutua', 'Theatre 2')
     RETURNING id`,
  );

  // -- Emergency issue must be reasoned and authorised --------------------
  await expectRejected(
    'EMG-1',
    'An emergency uncrossmatched issue without a reason is rejected',
    () =>
      db.exec(`
        INSERT INTO issuances
          (facility_id, request_id, patient_id, hospital_id, reference, basis,
           authorised_at, authorised_by, issued_by, checked_by,
           collected_by_name, destination)
        VALUES ('${f.facilityId}', '${f.requestId}', '${f.patientId}', '${f.hospitalId}',
                'ISS-2026-000002', 'emergency_uncrossmatched', now(), '${f.qualityOfficer}',
                '${f.issuingOfficer}', '${f.checker}', 'Porter', 'Resus');
      `),
    'issuances_emergency_complete',
  );

  // -- SI-4: issue requires the reservation to match this patient ---------
  const otherPatient = await one<{ id: string }>(
    db,
    `INSERT INTO patients
       (facility_id, hospital_id, patient_number, given_name_enc, family_name_enc,
        approximate_age_years, sex_at_birth)
     VALUES ('${f.facilityId}', '${f.hospitalId}', 'KBB01-P-000002',
             '\\x00'::bytea, '\\x00'::bytea, 44, 'male')
     RETURNING id`,
  );

  const otherRequest = await one<{ id: string }>(
    db,
    `INSERT INTO blood_requests
       (facility_id, hospital_id, patient_id, request_number, status, urgency,
        requesting_clinician_name, clinical_indication, submitted_at)
     VALUES ('${f.facilityId}', '${f.hospitalId}', '${otherPatient.id}', 'REQ-2026-000002',
             'crossmatching', 'routine', 'Dr H. Barasa', 'Trauma, ongoing bleeding', now())
     RETURNING id`,
  );

  const otherIssuance = await one<{ id: string }>(
    db,
    `INSERT INTO issuances
       (facility_id, request_id, patient_id, hospital_id, reference, basis,
        authorised_at, authorised_by, issued_by, checked_by,
        collected_by_name, destination)
     VALUES ('${f.facilityId}', '${otherRequest.id}', '${otherPatient.id}', '${f.hospitalId}',
             'ISS-2026-000003', 'crossmatched', now(), '${f.qualityOfficer}',
             '${f.issuingOfficer}', '${f.checker}', 'Porter', 'Resus')
     RETURNING id`,
  );

  const reservation = await one<{ id: string }>(
    db,
    `SELECT id FROM reservations WHERE blood_unit_id = '${f.unitId}' AND status = 'active'`,
  );

  await expectRejected(
    'SI-4',
    'A unit reserved for one patient cannot be issued to another',
    () =>
      db.exec(`
        INSERT INTO issuance_units
          (issuance_id, blood_unit_id, reservation_id, unit_status_at_issue,
           expires_at_at_issue, gate_checks, scanned_identifier)
        VALUES ('${otherIssuance.id}', '${f.unitId}', '${reservation.id}', 'reserved',
                now() + interval '30 days', '{}'::jsonb, 'K0001260000019-RBCLR');
      `),
    'reserved for a different patient',
  );

  await expectRejected(
    'ISS-1',
    'A non-emergency issue with no reservation is rejected',
    () =>
      db.exec(`
        INSERT INTO issuance_units
          (issuance_id, blood_unit_id, unit_status_at_issue,
           expires_at_at_issue, gate_checks, scanned_identifier)
        VALUES ('${otherIssuance.id}', '${f.unitId}', 'reserved',
                now() + interval '30 days', '{}'::jsonb, 'K0001260000019-RBCLR');
      `),
    'no reservation for this issue',
  );

  // Legitimate issue.
  await expectAccepted('ISS-2', 'The correctly reserved unit can be issued', () =>
    db.exec(`
      INSERT INTO issuance_units
        (issuance_id, blood_unit_id, reservation_id, unit_status_at_issue,
         expires_at_at_issue, gate_checks, scanned_identifier)
      VALUES ('${issuance.id}', '${f.unitId}', '${reservation.id}', 'reserved',
              now() + interval '30 days',
              '{"expiry":"ok","release":"ok","crossmatch":"compatible+verified"}'::jsonb,
              'K0001260000019-RBCLR');
    `),
  );

  await db.exec(`
    UPDATE reservations SET status = 'consumed', consumed_at = now(), issuance_id = '${issuance.id}'
     WHERE id = '${reservation.id}';
    UPDATE blood_units
       SET status = 'issued', location_id = NULL, issue_count = 1, last_issued_at = now()
     WHERE id = '${f.unitId}';
  `);

  // -- SI-5: no double issue ---------------------------------------------
  await expectRejected(
    'SI-5',
    'An already-issued unit cannot be issued again',
    () =>
      db.exec(`
        INSERT INTO issuance_units
          (issuance_id, blood_unit_id, unit_status_at_issue,
           expires_at_at_issue, gate_checks, scanned_identifier)
        VALUES ('${otherIssuance.id}', '${f.unitId}', 'issued',
                now() + interval '30 days', '{}'::jsonb, 'K0001260000019-RBCLR');
      `),
    'already issued',
  );

  // -- SI-2: expired units -----------------------------------------------
  const expiredUnit = await one<{ id: string }>(
    db,
    `INSERT INTO blood_units
       (facility_id, unit_number, din, donation_id, blood_product_id, status,
        abo_group, rh_factor, collected_at, expires_at, location_id,
        label_printed_at, label_verified_at, quarantined_at)
     VALUES ('${f.facilityId}', 'K0001260000019-RBCLR-C', 'K0001260000019',
             '${f.donationId}', '${f.productId}', 'quarantined', 'O', 'negative',
             now() - interval '60 days', now() - interval '1 day',
             '${f.quarantineLocationId}', now(), now(), now())
     RETURNING id`,
  );

  await expectRejected(
    'SI-2',
    'An expired unit cannot become available',
    () =>
      db.exec(`
        UPDATE blood_units
           SET released_at = now(), released_by = '${f.qualityOfficer}', status = 'available'
         WHERE id = '${expiredUnit.id}';
      `),
    'expired',
  );

  // -- SI-8 / SI-9: the traceability spine is immutable -------------------
  const secondDonor = await one<{ id: string }>(
    db,
    `INSERT INTO donors
       (facility_id, donor_number, given_name_enc, family_name_enc, date_of_birth, sex_at_birth)
     VALUES ('${f.facilityId}', 'KBB01-D-000002', '\\x00'::bytea, '\\x00'::bytea,
             DATE '1988-01-01', 'female')
     RETURNING id`,
  );

  await expectRejected(
    'SI-8',
    'A donation cannot be repointed to a different donor',
    () =>
      db.exec(`UPDATE donations SET donor_id = '${secondDonor.id}' WHERE id = '${f.donationId}';`),
    'immutable',
  );

  await expectRejected(
    'SI-9',
    'A unit cannot be repointed to a different donation',
    () =>
      db.exec(`UPDATE blood_units SET donation_id = gen_random_uuid() WHERE id = '${f.unitId}';`),
    'immutable',
  );

  // -- SI-10 / FR-AUD-04: append-only ledgers ----------------------------
  await db.exec(`
    INSERT INTO inventory_movements
      (facility_id, blood_unit_id, kind, status_before, status_after, performed_by)
    VALUES ('${f.facilityId}', '${f.unitId}', 'release', 'quarantined', 'available',
            '${f.qualityOfficer}');
  `);

  await expectRejected(
    'LEDGER-1',
    'An inventory movement cannot be updated',
    () =>
      db.exec(
        `UPDATE inventory_movements SET status_after = 'discarded'
          WHERE blood_unit_id = '${f.unitId}';`,
      ),
    'append-only',
  );

  await expectRejected(
    'LEDGER-2',
    'An inventory movement cannot be deleted',
    () => db.exec(`DELETE FROM inventory_movements WHERE blood_unit_id = '${f.unitId}';`),
    'append-only',
  );

  await db.exec(`
    INSERT INTO audit_logs
      (facility_id, chain_position, actor_user_id, actor_display_name, action,
       action_name, entity_type, entity_id, entry_hash)
    VALUES ('${f.facilityId}', 1, '${f.qualityOfficer}', 'C. Wanjiru', 'state_change',
            'unit.release', 'blood_unit', '${f.unitId}',
            decode('${'ab'.repeat(32)}', 'hex'));
  `);

  await expectRejected(
    'AUDIT-1',
    'An audit entry cannot be updated',
    () => db.exec(`UPDATE audit_logs SET reason = 'edited' WHERE chain_position = 1;`),
    'append-only',
  );

  await expectRejected(
    'AUDIT-2',
    'An audit entry cannot be deleted',
    () => db.exec(`DELETE FROM audit_logs WHERE chain_position = 1;`),
    'append-only',
  );

  await expectRejected(
    'AUDIT-3',
    'An override audit entry without a reason is rejected',
    () =>
      db.exec(`
        INSERT INTO audit_logs
          (facility_id, chain_position, actor_user_id, action, action_name,
           entity_type, entity_id, entry_hash)
        VALUES ('${f.facilityId}', 2, '${f.qualityOfficer}', 'override',
                'unit.release.override', 'blood_unit', '${f.unitId}',
                decode('${'cd'.repeat(32)}', 'hex'));
      `),
    'requires a reason',
  );

  // -- FR-NTF-05: no PHI on external channels ----------------------------
  await expectRejected(
    'PHI-1',
    'A patient name cannot be placed in an SMS payload',
    () =>
      db.exec(`
        INSERT INTO notification_outbox
          (facility_id, event_type, channel, template_key, payload, recipient_address)
        VALUES ('${f.facilityId}', 'request.fulfilled', 'sms', 'request_fulfilled',
                '{"patientName":"Jane Doe","requestNumber":"REQ-2026-000001"}'::jsonb,
                '+254700000000');
      `),
    'not permitted on the sms channel',
  );

  await expectAccepted('PHI-2', 'A reference-only SMS payload is accepted', () =>
    db.exec(`
      INSERT INTO notification_outbox
        (facility_id, event_type, channel, template_key, payload, recipient_address)
      VALUES ('${f.facilityId}', 'request.fulfilled', 'sms', 'request_fulfilled',
              '{"requestNumber":"REQ-2026-000001","status":"fulfilled"}'::jsonb,
              '+254700000000');
    `),
  );

  await expectAccepted('PHI-3', 'The in-app channel may carry identifying detail', () =>
    db.exec(`
      INSERT INTO notification_outbox
        (facility_id, event_type, channel, template_key, payload, recipient_user_id)
      VALUES ('${f.facilityId}', 'request.fulfilled', 'in_app', 'request_fulfilled',
              '{"patientName":"Jane Doe","requestNumber":"REQ-2026-000001"}'::jsonb,
              '${f.qualityOfficer}');
    `),
  );

  // -- Quality review cannot be self-closed ------------------------------
  await expectRejected(
    'QR-1',
    'A quality review cannot be closed by the person who triggered it',
    () =>
      db.exec(`
        INSERT INTO quality_reviews
          (facility_id, reference, trigger_type, status, entity_type, entity_id,
           triggered_by, trigger_detail, reviewed_at, reviewed_by,
           review_outcome, review_notes)
        VALUES ('${f.facilityId}', 'QR-2026-0001', 'emergency_issue', 'closed',
                'issuance', '${issuance.id}', '${f.qualityOfficer}',
                'Emergency uncrossmatched issue for trauma case', now(),
                '${f.qualityOfficer}', 'acceptable', 'Reviewed, appropriate');
      `),
    'quality_reviews_distinct_reviewer',
  );

  // -- Returned unit cannot rejoin stock on an incomplete assessment -----
  await expectRejected(
    'RET-1',
    'A returned unit cannot go back to stock without passing every physical check',
    () =>
      db.exec(`
        INSERT INTO unit_returns
          (facility_id, blood_unit_id, issuance_id, received_by,
           container_intact, segment_intact, visual_inspection_pass,
           disposition, disposition_at, disposition_by, disposition_reason)
        VALUES ('${f.facilityId}', '${f.unitId}', '${issuance.id}', '${f.issuingOfficer}',
                true, NULL, true, 'back_to_stock', now(), '${f.qualityOfficer}',
                'Returned within 20 minutes');
      `),
    'unit_returns_back_to_stock_requires_checks',
  );

  // -- Processing cannot extend shelf life -------------------------------
  await expectRejected(
    'MOD-1',
    'A unit modification cannot extend expiry',
    () =>
      db.exec(`
        INSERT INTO unit_modifications
          (facility_id, blood_unit_id, kind, performed_by,
           expires_at_before, expires_at_after)
        VALUES ('${f.facilityId}', '${f.unitId}', 'irradiation', '${f.scientistA}',
                now() + interval '10 days', now() + interval '20 days');
      `),
    'unit_modifications_no_expiry_extension',
  );

  // -- Hospital approval must be attributed ------------------------------
  await expectRejected(
    'HOSP-1',
    'A hospital cannot be marked approved without an approver and timestamp',
    () => db.exec(`UPDATE hospitals SET status = 'approved' WHERE id = '${f.hospitalId}';`),
    'hospitals_approval_complete',
  );

  // -- Service principals cannot hold clinical permissions ---------------
  await db.exec(`
    INSERT INTO permissions (key, resource, action, description, is_clinical)
    VALUES ('unit:release', 'unit', 'release', 'Release a unit to available stock', true)
    ON CONFLICT (key) DO NOTHING;
  `);

  const clinicalRole = await one<{ id: string }>(
    db,
    `INSERT INTO roles (key, name, description, audience, is_system)
     VALUES ('quality_officer', 'Quality officer', 'Guards the release gate', 'internal', true)
     RETURNING id`,
  );

  await db.exec(`
    INSERT INTO role_permissions (role_id, permission_key)
    VALUES ('${clinicalRole.id}', 'unit:release');
  `);

  const serviceAccount = await one<{ id: string }>(
    db,
    `INSERT INTO users (principal_kind, audience, status, email, display_name)
     VALUES ('service', 'internal', 'active', 'analyser-bridge@example.test', 'Analyser bridge')
     RETURNING id`,
  );

  await expectRejected(
    'AI-1',
    'A service principal cannot be granted a clinical permission',
    () =>
      db.exec(`
        INSERT INTO user_role_assignments (user_id, role_id, facility_id)
        VALUES ('${serviceAccount.id}', '${clinicalRole.id}', '${f.facilityId}');
      `),
    'service principals may not hold clinical permission',
  );

  await expectRejected(
    'AI-2',
    'A clinical permission cannot be granted by break-glass elevation',
    () =>
      db.exec(`
        INSERT INTO permission_elevations
          (user_id, facility_id, permission_key, reason_code, reason_detail, expires_at)
        VALUES ('${f.issuingOfficer}', '${f.facilityId}', 'unit:release', 'STAFF_UNAVAILABLE',
                'Quality officer unavailable on night shift', now() + interval '15 minutes');
      `),
    'cannot be granted by elevation',
  );

  // -- A facility-scoped role needs a facility ---------------------------
  await expectRejected(
    'ROLE-1',
    'A facility-scoped role assignment requires a facility',
    () =>
      db.exec(`
        INSERT INTO user_role_assignments (user_id, role_id)
        VALUES ('${f.scientistA}', '${clinicalRole.id}');
      `),
    'facility-scoped roles require a facility_id',
  );
}

// ---------------------------------------------------------------------------
// Unit provenance probes (ADR-0009, migration 0011)
//
// The hazard these are written against: making blood_units.donation_id
// nullable put a unit on the in-house release path that has no donation, and
// the in-house path proves "no mandatory test outstanding" by counting panel
// members with no result. With no donation, no panel member matches, the count
// is zero, and an untested unit would have been releasable with an EMPTY
// blocker list — the gate would have been satisfied by absence of data.
//
// PROV-5 is therefore the probe that matters most here: it asserts a fresh
// external unit is NOT releasable, and names the blocker. A passing PROV-5 is
// the evidence that the provenance branch is load-bearing.
// ---------------------------------------------------------------------------

async function runProvenanceProbes(db: Db, f: Fixture): Promise<void> {
  await db.exec(`SET app.current_audience = 'system';`);

  async function makeUser(email: string, display: string, facilityId: string): Promise<string> {
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO users (audience, status, email, display_name, password_hash,
                          given_name_enc, family_name_enc, primary_facility_id)
       VALUES ('internal', 'active', '${email}', '${display}', '$argon2id$dummy',
               '\\x00'::bytea, '\\x00'::bytea, '${facilityId}')
       RETURNING id`,
    );
    return row.id;
  }

  // The officer who books consignments in. Deliberately not the releaser.
  const receivingOfficer = await makeUser('recv@example.test', 'F. Barasa', f.facilityId);

  // A hospital transfusion laboratory: holds stock, collects nothing.
  const lab = await one<{ id: string }>(
    db,
    `INSERT INTO facilities
       (code, name, din_prefix, collects_donations, receives_external_units)
     VALUES ('HTL01', 'St Mary Transfusion Laboratory', 'H0001', false, true)
     RETURNING id`,
  );

  // A collection centre: collects, never receives.
  const collectionOnly = await one<{ id: string }>(
    db,
    `INSERT INTO facilities
       (code, name, din_prefix, kind, collects_donations, receives_external_units)
     VALUES ('CC001', 'Western Collection Centre', 'C0001', 'collection_centre', true, false)
     RETURNING id`,
  );

  const supplier = await one<{ id: string }>(
    db,
    `INSERT INTO external_suppliers
       (facility_id, code, name, isbt128_facility_code, status)
     VALUES ('${f.facilityId}', 'NBTS', 'National Blood Transfusion Service', 'W1234', 'active')
     RETURNING id`,
  );

  const suspendedSupplier = await one<{ id: string }>(
    db,
    `INSERT INTO external_suppliers (facility_id, code, name, status)
     VALUES ('${f.facilityId}', 'OLDSUP', 'Lapsed Regional Centre', 'suspended')
     RETURNING id`,
  );

  // A good consignment, and one that arrived out of temperature.
  const goodReceipt = await one<{ id: string }>(
    db,
    `INSERT INTO unit_receipts
       (facility_id, supplier_id, received_by, supplier_reference,
        documentation_reference, declared_unit_count,
        transport_temperature_c, cold_chain_acceptable)
     VALUES ('${f.facilityId}', '${supplier.id}', '${receivingOfficer}', 'DN-2026-00417',
             'REL-CERT-2026-00417', 4, 4.2, true)
     RETURNING id`,
  );

  const coldReceipt = await one<{ id: string }>(
    db,
    `INSERT INTO unit_receipts
       (facility_id, supplier_id, received_by, supplier_reference,
        documentation_reference, transport_temperature_c, cold_chain_acceptable,
        cold_chain_assessment)
     VALUES ('${f.facilityId}', '${supplier.id}', '${receivingOfficer}', 'DN-2026-00418',
             'REL-CERT-2026-00418', 14.8, false,
             'Transport box arrived at 14.8C, well above the 2-6C envelope; '
             'coolant packs were liquid on arrival.')
     RETURNING id`,
  );

  const suspendedReceipt = await one<{ id: string }>(
    db,
    `INSERT INTO unit_receipts
       (facility_id, supplier_id, received_by, supplier_reference,
        documentation_reference, cold_chain_acceptable)
     VALUES ('${f.facilityId}', '${suspendedSupplier.id}', '${receivingOfficer}',
             'DN-2026-00419', 'REL-CERT-2026-00419', true)
     RETURNING id`,
  );

  // The confirmatory grouping assay, performed on the unit rather than on a
  // donation. is_mandatory_for_release is deliberately left false: the
  // external gate keys on the assay's category and subject, not on the
  // donation-panel flags, and this proves it.
  const aboConfirm = await one<{ id: string }>(
    db,
    `INSERT INTO test_definitions
       (facility_id, code, name, category, subject_kind,
        is_mandatory_for_release, requires_verification)
     VALUES ('${f.facilityId}', 'ABO_RH_CONFIRM', 'ABO/Rh confirmatory group on unit',
             'abo_rh_grouping', 'unit', false, true)
     RETURNING id`,
  );

  async function makeExternalUnit(unitNumber: string, receiptId: string): Promise<string> {
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO blood_units
         (facility_id, unit_number, din, origin, unit_receipt_id, supplier_product_code,
          blood_product_id, status, abo_group, rh_factor, volume_ml,
          collected_at, expires_at, location_id,
          label_printed_at, label_verified_at, quarantined_at)
       VALUES ('${f.facilityId}', '${unitNumber}', '${unitNumber}', 'external',
               '${receiptId}', 'E0336V00', '${f.productId}', 'quarantined',
               'A', 'positive', 280,
               now() - interval '3 days', now() + interval '32 days',
               '${f.quarantineLocationId}', now(), now(), now())
       RETURNING id`,
    );
    return row.id;
  }

  const extPlain = await makeExternalUnit('W123426000011', goodReceipt.id);
  const extDiscrepant = await makeExternalUnit('W123426000012', goodReceipt.id);
  const extCold = await makeExternalUnit('W123426000013', coldReceipt.id);
  const extReleasable = await makeExternalUnit('W123426000014', goodReceipt.id);
  const extSuspended = await makeExternalUnit('W123426000015', suspendedReceipt.id);

  // --- The provenance arc ------------------------------------------------
  await expectRejected(
    'PROV-1',
    'An in-house unit cannot be created without a donation link',
    () =>
      db.exec(`
        INSERT INTO blood_units
          (facility_id, unit_number, din, origin, blood_product_id, status,
           collected_at, expires_at, location_id, quarantined_at)
        VALUES ('${f.facilityId}', 'K0001260000099-RBCLR', 'K0001260000099', 'in_house',
                '${f.productId}', 'quarantined', now(), now() + interval '30 days',
                '${f.quarantineLocationId}', now());
      `),
    'provenance',
  );

  await expectRejected(
    'PROV-2',
    'An external unit cannot be created without a consignment',
    () =>
      db.exec(`
        INSERT INTO blood_units
          (facility_id, unit_number, din, origin, blood_product_id, status,
           collected_at, expires_at, location_id, quarantined_at)
        VALUES ('${f.facilityId}', 'W123426000099', 'W123426000099', 'external',
                '${f.productId}', 'quarantined', now(), now() + interval '30 days',
                '${f.quarantineLocationId}', now());
      `),
    'provenance',
  );

  await expectRejected(
    'PROV-3',
    'A unit cannot claim both a donation and an external consignment',
    () =>
      db.exec(`
        INSERT INTO blood_units
          (facility_id, unit_number, din, origin, donation_id, unit_receipt_id,
           blood_product_id, status, collected_at, expires_at, location_id, quarantined_at)
        VALUES ('${f.facilityId}', 'W123426000098', 'W123426000098', 'external',
                '${f.donationId}', '${goodReceipt.id}', '${f.productId}', 'quarantined',
                now(), now() + interval '30 days', '${f.quarantineLocationId}', now());
      `),
    'provenance',
  );

  await expectRejected(
    'PROV-4',
    "A unit's provenance cannot be changed after insert",
    () => db.exec(`UPDATE blood_units SET origin = 'in_house' WHERE id = '${extPlain}';`),
    'immutable',
  );

  await expectRejected(
    'PROV-5a',
    'A unit cannot be repointed to a different consignment',
    () =>
      db.exec(
        `UPDATE blood_units SET unit_receipt_id = '${coldReceipt.id}' WHERE id = '${extPlain}';`,
      ),
    'immutable',
  );

  // --- The probe that proves the gate did not silently open --------------
  const blockerRow = await one<{ blockers: string[] | null }>(
    db,
    `SELECT app.unit_release_blockers('${extPlain}') AS blockers`,
  );
  const blockers = blockerRow.blockers ?? [];
  record(
    'PROV-5',
    'A fresh external unit is NOT releasable: the gate names a blocker rather than passing by default',
    blockers.includes('GROUP_CONFIRMATION_MISSING'),
    blockers.length === 0
      ? 'EMPTY blocker list — the external unit fell through the in-house test checks, ' +
          'which is the exact failure this branch exists to prevent'
      : `blockers: ${blockers.join(', ')}`,
  );

  await expectRejected(
    'PROV-6',
    'An external unit cannot be released without a verified confirmatory group',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extPlain}';
      `),
    'GROUP_CONFIRMATION_MISSING',
  );

  // An unverified confirmatory group is not a confirmatory group.
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, blood_unit_id, outcome,
       abo_result, rh_result, recorded_by, recorded_at, tested_at)
    VALUES ('${f.facilityId}', '${aboConfirm.id}', 'unit', '${extPlain}', 'negative',
            'A', 'positive', '${f.scientistA}', now(), now());
  `);

  await expectRejected(
    'PROV-7',
    'A confirmatory group awaiting verification does not open the gate',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extPlain}';
      `),
    'GROUP_CONFIRMATION_AWAITING_VERIFICATION',
  );

  // A confirmatory group that contradicts the label: the unit is labelled
  // A positive, the bench determined O negative. Two statements of a unit's
  // ABO group disagreeing is a wrong-blood-in-patient event in waiting.
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, blood_unit_id, outcome,
       abo_result, rh_result, recorded_by, recorded_at, tested_at,
       verification, verified_by, verified_at)
    VALUES ('${f.facilityId}', '${aboConfirm.id}', 'unit', '${extDiscrepant}', 'negative',
            'O', 'negative', '${f.scientistA}', now(), now(),
            'verified', '${f.scientistB}', now());
  `);

  await expectRejected(
    'PROV-8',
    'An external unit whose confirmatory group contradicts its label cannot be released',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extDiscrepant}';
      `),
    'GROUP_CONFIRMATION_DISCREPANT',
  );

  // --- Cold chain and supplier standing ----------------------------------
  // Both of these get a clean, verified confirmatory group, so the only thing
  // left to block them is the consignment itself — the cold chain for one, the
  // supplier's standing for the other.
  for (const unitId of [extCold, extSuspended]) {
    await db.exec(`
      INSERT INTO test_results
        (facility_id, test_definition_id, subject_kind, blood_unit_id, outcome,
         abo_result, rh_result, recorded_by, recorded_at, tested_at,
         verification, verified_by, verified_at)
      VALUES ('${f.facilityId}', '${aboConfirm.id}', 'unit', '${unitId}', 'negative',
              'A', 'positive', '${f.scientistA}', now(), now(),
              'verified', '${f.scientistB}', now());
    `);
  }

  await expectRejected(
    'PROV-9',
    'A unit from a consignment that arrived out of temperature cannot be released',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extCold}';
      `),
    'RECEIPT_COLD_CHAIN_UNACCEPTABLE',
  );

  await expectRejected(
    'PROV-10',
    'A unit from a suspended supplier cannot be released',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extSuspended}';
      `),
    'SUPPLIER_NOT_ACTIVE',
  );

  // --- Separation of duties on the external path -------------------------
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, blood_unit_id, outcome,
       abo_result, rh_result, recorded_by, recorded_at, tested_at,
       verification, verified_by, verified_at)
    VALUES ('${f.facilityId}', '${aboConfirm.id}', 'unit', '${extReleasable}', 'negative',
            'A', 'positive', '${f.scientistA}', now(), now(),
            'verified', '${f.scientistB}', now());
  `);

  await expectRejected(
    'PROV-11',
    'Whoever booked the consignment in cannot also release its units (SOD-3)',
    () =>
      db.exec(`
        INSERT INTO unit_releases
          (facility_id, blood_unit_id, released_by, checks)
        VALUES ('${f.facilityId}', '${extReleasable}', '${receivingOfficer}', '{}'::jsonb);
      `),
    'received this consignment',
  );

  await expectRejected(
    'PROV-12',
    'Whoever determined the confirmatory group cannot also release the unit (SOD-3)',
    () =>
      db.exec(`
        INSERT INTO unit_releases
          (facility_id, blood_unit_id, released_by, checks)
        VALUES ('${f.facilityId}', '${extReleasable}', '${f.scientistA}', '{}'::jsonb);
      `),
    'confirmatory group',
  );

  // --- Facility capability ------------------------------------------------
  await expectRejected(
    'PROV-13',
    'A facility that does not receive external units cannot book a consignment in',
    () =>
      db.exec(`
        INSERT INTO unit_receipts
          (facility_id, supplier_id, received_by, supplier_reference,
           documentation_reference, cold_chain_acceptable)
        VALUES ('${collectionOnly.id}', '${supplier.id}', '${receivingOfficer}',
                'DN-X', 'REL-X', true);
      `),
    'not configured to receive external units',
  );

  const labDonor = await one<{ id: string }>(
    db,
    `INSERT INTO donors
       (facility_id, donor_number, given_name_enc, family_name_enc, date_of_birth, sex_at_birth)
     VALUES ('${lab.id}', 'HTL01-D-000001', '\\x00'::bytea, '\\x00'::bytea,
             DATE '1991-03-03', 'female')
     RETURNING id`,
  );

  await expectRejected(
    'PROV-14',
    'A transfusion laboratory that collects nothing cannot record a donation',
    () =>
      db.exec(`
        INSERT INTO donations
          (facility_id, din, donor_id, kind, status, collection_started_at, collected_by)
        VALUES ('${lab.id}', 'H0001260000018', '${labDonor.id}', 'whole_blood',
                'in_progress', now(), '${receivingOfficer}');
      `),
    'not configured to collect donations',
  );

  await expectRejected(
    'PROV-15',
    'A facility must be able to obtain stock somehow',
    () =>
      db.exec(`
        INSERT INTO facilities
          (code, name, din_prefix, collects_donations, receives_external_units)
        VALUES ('NULL01', 'Neither One Nor The Other', 'N0001', false, false);
      `),
    'facilities_has_a_source_of_stock',
  );

  // --- Receipts are contemporaneous records ------------------------------
  await expectRejected(
    'PROV-16',
    'A consignment receipt cannot be edited after the fact',
    () =>
      db.exec(
        `UPDATE unit_receipts SET cold_chain_acceptable = true WHERE id = '${coldReceipt.id}';`,
      ),
    'append-only',
  );

  // --- Derived units inherit provenance ----------------------------------
  await expectRejected(
    'PROV-17',
    'A unit split from an external unit cannot be recorded as in-house',
    () =>
      db.exec(`
        INSERT INTO blood_units
          (facility_id, unit_number, din, origin, donation_id, parent_unit_id,
           division_suffix, blood_product_id, status, collected_at, expires_at,
           location_id, quarantined_at)
        VALUES ('${f.facilityId}', 'K0001260000019-RBCLR-A1', 'K0001260000019', 'in_house',
                '${f.donationId}', '${extPlain}', 'A1', '${f.productId}', 'quarantined',
                now(), now() + interval '20 days', '${f.quarantineLocationId}', now());
      `),
    'provenance',
  );

  // --- The traceability defect this migration fixed ----------------------
  const trace = await one<{
    units: number;
    traced: number;
    external: number;
    resolved: number;
  }>(
    db,
    `SELECT (SELECT count(*)::int FROM blood_units) AS units,
            (SELECT count(DISTINCT blood_unit_id)::int FROM unit_traceability) AS traced,
            (SELECT count(*)::int FROM blood_units WHERE origin = 'external') AS external,
            (SELECT count(DISTINCT blood_unit_id)::int FROM unit_traceability
              WHERE origin = 'external' AND supplier_name IS NOT NULL) AS resolved`,
  );
  record(
    'PROV-18',
    'Every unit appears in unit_traceability regardless of provenance',
    trace.units === trace.traced,
    `${String(trace.traced)} of ${String(trace.units)} unit(s) traceable`,
  );
  record(
    'PROV-19',
    'An external unit traces back to its supplier and consignment',
    trace.external > 0 && trace.resolved === trace.external,
    `${String(trace.resolved)} of ${String(trace.external)} external unit(s) ` +
      'resolved to a named supplier',
  );

  // --- The gate's own configuration must fail safe -----------------------
  //
  // `facilities` carries FORCE ROW LEVEL SECURITY, so a context that cannot
  // see the facility row reads NULL for
  // external_group_confirmation_required. Treating NULL as "not required"
  // would let an unreadable configuration silently open the gate, so NULL is
  // treated as required AND reported. Probed by flipping the flag off and
  // confirming the blocker disappears, then asserting the unreadable case is
  // itself a blocker.
  await db.exec(
    `UPDATE facilities SET external_group_confirmation_required = false
      WHERE id = '${f.facilityId}';`,
  );

  const relaxed = await one<{ blockers: string[] | null }>(
    db,
    `SELECT app.unit_release_blockers('${extPlain}') AS blockers`,
  );
  const relaxedBlockers = relaxed.blockers ?? [];
  record(
    'PROV-21',
    'Turning the confirmatory-group requirement off removes exactly that blocker',
    !relaxedBlockers.includes('GROUP_CONFIRMATION_MISSING') &&
      !relaxedBlockers.includes('GROUP_CONFIRMATION_AWAITING_VERIFICATION'),
    `blockers with confirmation not required: [${relaxedBlockers.join(', ')}]`,
  );

  await db.exec(
    `UPDATE facilities SET external_group_confirmation_required = true
      WHERE id = '${f.facilityId}';`,
  );

  // --- The happy path, last, because it mutates state --------------------
  await expectAccepted(
    'PROV-20',
    'A documented external unit with a verified, matching group CAN be released',
    () =>
      db.exec(`
        UPDATE blood_units
           SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
               location_id = '${f.fridgeLocationId}'
         WHERE id = '${extReleasable}';
      `),
  );
}

// ---------------------------------------------------------------------------
// Identifier format probes (migration 0013)
//
// ISO/IEC 7064 MOD 37-2 has a 37-symbol alphabet — 0-9, A-Z and '*' — so about
// one DIN in 37 has '*' as its check character. The formats once allowed only
// [0-9A-Z] there, and the database would have refused to store a donation that
// `formatDin` had generated correctly. ID-1 to ID-3 store such identifiers;
// ID-4 to ID-6 prove the widening admitted '*' in the check position and
// nowhere else.
//
// Every probe here runs in a transaction that is rolled back, so it leaves no
// rows behind to change what the RLS probes that follow can see.
// ---------------------------------------------------------------------------

/** K0001 + 26 + serial 389: its MOD 37-2 check character is '*'. */
const STARRED_DIN = 'K000126000389*';

async function withinRolledBackTransaction(db: Db, sql: string): Promise<void> {
  await db.exec('BEGIN');
  try {
    await db.exec(sql);
  } finally {
    await db.exec('ROLLBACK');
  }
}

async function runIdentifierProbes(db: Db, f: Fixture): Promise<void> {
  const donationSql = (din: string): string => `
    INSERT INTO donations
      (facility_id, din, donor_id, kind, status, collection_started_at,
       collection_ended_at, volume_collected_ml, collected_by,
       determined_abo, determined_rh)
    VALUES ('${f.facilityId}', '${din}', '${f.donorId}', 'whole_blood', 'collected',
            now() - interval '2 hours', now() - interval '1 hour', 450, '${f.scientistA}',
            'O', 'negative')`;

  const inHouseUnitSql = (unitNumber: string, din: string, donationRef: string): string => `
    INSERT INTO blood_units
      (facility_id, unit_number, din, donation_id, blood_product_id, status,
       abo_group, rh_factor, volume_ml, collected_at, prepared_at, expires_at,
       location_id, label_printed_at, label_verified_at, quarantined_at)
    SELECT '${f.facilityId}', '${unitNumber}', '${din}', ${donationRef}, '${f.productId}',
           'quarantined', 'O', 'negative', 280, now() - interval '2 hours', now(),
           now() + interval '35 days', '${f.quarantineLocationId}', now(), now(), now()`;

  const receipt = await one<{ id: string }>(
    db,
    `SELECT id FROM unit_receipts WHERE facility_id = '${f.facilityId}'
      ORDER BY created_at LIMIT 1`,
  );

  const externalUnitSql = (unitNumber: string): string => `
    INSERT INTO blood_units
      (facility_id, unit_number, din, origin, unit_receipt_id, supplier_product_code,
       blood_product_id, status, abo_group, rh_factor, volume_ml,
       collected_at, expires_at, location_id,
       label_printed_at, label_verified_at, quarantined_at)
    VALUES ('${f.facilityId}', '${unitNumber}', '${unitNumber}', 'external',
            '${receipt.id}', 'E0336V00', '${f.productId}', 'quarantined',
            'A', 'positive', 280,
            now() - interval '3 days', now() + interval '32 days',
            '${f.quarantineLocationId}', now(), now(), now())`;

  await expectAccepted('ID-1', "A donation whose DIN check character is '*' can be recorded", () =>
    withinRolledBackTransaction(db, donationSql(STARRED_DIN)),
  );

  await expectAccepted(
    'ID-2',
    "A unit prepared from a donation whose DIN check character is '*' can exist",
    () =>
      withinRolledBackTransaction(
        db,
        `WITH d AS (${donationSql(STARRED_DIN)} RETURNING id)
         ${inHouseUnitSql(`${STARRED_DIN}-RBCLR`, STARRED_DIN, 'd.id')} FROM d`,
      ),
  );

  await expectAccepted(
    'ID-3',
    "A received unit with an ISBT-shaped number whose check character is '*' can be booked in",
    () => withinRolledBackTransaction(db, externalUnitSql('W123426000389*-E0336V00')),
  );

  await expectRejected(
    'ID-4',
    "A DIN with '*' anywhere but the check position is refused",
    () => withinRolledBackTransaction(db, donationSql('K00012600*389*')),
    'donations_din_format',
  );

  await expectRejected(
    'ID-5',
    "An in-house unit number with '*' in its product code is refused",
    () =>
      withinRolledBackTransaction(
        db,
        inHouseUnitSql('K0001260000019-RBC*R', 'K0001260000019', `'${f.donationId}'`),
      ),
    'blood_units_number_format',
  );

  await expectRejected(
    'ID-6',
    "A received unit number with '*' outside an ISBT check position is refused",
    () => withinRolledBackTransaction(db, externalUnitSql('W1234*6000389')),
    'blood_units_number_format',
  );
}

// ---------------------------------------------------------------------------
// Row-level security probes
//
// Run as haemos_app, because a superuser bypasses RLS entirely and would make
// these probes pass for the wrong reason.
// ---------------------------------------------------------------------------

async function runRlsProbes(db: Db, f: Fixture): Promise<void> {
  // A second facility with its own donor, to prove isolation rather than
  // merely the absence of data.
  await db.exec(`SET app.current_audience = 'system';`);
  const other = await one<{ id: string }>(
    db,
    `INSERT INTO facilities (code, name, din_prefix)
     VALUES ('KBB02', 'Coast Blood Bank', 'K0002') RETURNING id`,
  );
  await db.exec(`
    INSERT INTO donors
      (facility_id, donor_number, given_name_enc, family_name_enc, date_of_birth, sex_at_birth)
    VALUES ('${other.id}', 'KBB02-D-000001', '\\x00'::bytea, '\\x00'::bytea,
            DATE '1992-06-06', 'male');
  `);

  const otherHospital = await one<{ id: string }>(
    db,
    `INSERT INTO hospitals (facility_id, code, name, status)
     VALUES ('${f.facilityId}', 'HOSP-B', 'Nairobi General', 'pending') RETURNING id`,
  );
  const otherHospitalPatient = await one<{ id: string }>(
    db,
    `INSERT INTO patients
       (facility_id, hospital_id, patient_number, given_name_enc, family_name_enc,
        approximate_age_years, sex_at_birth)
     VALUES ('${f.facilityId}', '${otherHospital.id}', 'KBB01-P-000003',
             '\\x00'::bytea, '\\x00'::bytea, 30, 'female')
     RETURNING id`,
  );

  await db.exec(`SET ROLE haemos_app;`);

  // --- Facility isolation ------------------------------------------------
  await db.exec(`
    SET app.current_audience = 'internal';
    SET app.current_facility_id = '${f.facilityId}';
    SET app.current_user_id = '${f.scientistA}';
  `);

  const donorsVisible = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM donors');
  const donorCount = donorsVisible.rows[0]?.n ?? -1;
  record(
    'RLS-1',
    'A user at facility A sees only facility A donors',
    donorCount === 2,
    `saw ${String(donorCount)} donor(s); expected 2 (both at facility A)`,
  );

  const unitsVisible = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM blood_units');
  record(
    'RLS-2',
    'Facility A sees its own units',
    (unitsVisible.rows[0]?.n ?? 0) > 0,
    `saw ${String(unitsVisible.rows[0]?.n ?? 0)} unit(s)`,
  );

  // Counterpart to RLS-14 below. RLS-14 asserts a hospital principal reads
  // nothing from external_stock_position, which would also be true of a view
  // that is empty for everyone — so prove it is not, in an internal context,
  // first.
  const internalExternalStock = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM external_stock_position',
  );
  record(
    'RLS-2b',
    'An internal principal DOES see received stock by supplier',
    (internalExternalStock.rows[0]?.n ?? 0) > 0,
    `saw ${String(internalExternalStock.rows[0]?.n ?? 0)} supplier/product row(s); ` +
      'expected more than 0, otherwise RLS-14 proves nothing',
  );

  // Switch facility: the same session must now see nothing of facility A.
  await db.exec(`SET app.current_facility_id = '${other.id}';`);
  const crossFacility = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM donors WHERE donor_number = 'KBB01-D-000001'`,
  );
  record(
    'RLS-3',
    'Facility B cannot see a facility A donor, even by exact identifier',
    (crossFacility.rows[0]?.n ?? -1) === 0,
    `saw ${String(crossFacility.rows[0]?.n ?? -1)} row(s); expected 0`,
  );

  const crossUnits = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM blood_units');
  record(
    'RLS-4',
    'Facility B sees no facility A units',
    (crossUnits.rows[0]?.n ?? -1) === 0,
    `saw ${String(crossUnits.rows[0]?.n ?? -1)} unit(s); expected 0`,
  );

  // Writing into another facility must fail.
  await expectRejected(
    'RLS-5',
    'A user cannot insert a row into a facility outside their scope',
    () =>
      db.exec(`
        INSERT INTO donors
          (facility_id, donor_number, given_name_enc, family_name_enc, date_of_birth, sex_at_birth)
        VALUES ('${f.facilityId}', 'KBB01-D-999999', '\\x00'::bytea, '\\x00'::bytea,
                DATE '1990-01-01', 'male');
      `),
    'row-level security',
  );

  // --- Hospital isolation and the portal denial list ---------------------
  await db.exec(`
    SET app.current_audience = 'hospital';
    SET app.current_facility_id = '${f.facilityId}';
    SET app.current_hospital_id = '${f.hospitalId}';
  `);

  const hospitalUnits = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM blood_units');
  record(
    'RLS-6',
    'A hospital principal can read NO blood units at all (FR-HSP-05)',
    (hospitalUnits.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalUnits.rows[0]?.n ?? -1)} unit(s); expected 0`,
  );

  const hospitalDonors = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM donors');
  record(
    'RLS-7',
    'A hospital principal can read NO donors at all',
    (hospitalDonors.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalDonors.rows[0]?.n ?? -1)} donor(s); expected 0`,
  );

  const hospitalTests = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM test_results',
  );
  record(
    'RLS-8',
    'A hospital principal can read NO test results',
    (hospitalTests.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalTests.rows[0]?.n ?? -1)} result(s); expected 0`,
  );

  // The two tables migration 0011 added are internal: a consignment reference
  // is one join from a unit identifier, and a supplier relationship is not the
  // portal's business (FR-HSP-05).
  const hospitalReceipts = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM unit_receipts',
  );
  record(
    'RLS-12',
    'A hospital principal can read NO consignment receipts',
    (hospitalReceipts.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalReceipts.rows[0]?.n ?? -1)} receipt(s); expected 0`,
  );

  const hospitalSuppliers = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM external_suppliers',
  );
  record(
    'RLS-13',
    'A hospital principal can read NO external suppliers',
    (hospitalSuppliers.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalSuppliers.rows[0]?.n ?? -1)} supplier(s); expected 0`,
  );

  // external_stock_position is a view, so it is not on the table denial list.
  // It is declared security_invoker so the denial policies on its base tables
  // apply through it; without that it would run as the schema owner and leak
  // supplier names and stock counts into a hospital context.
  const hospitalExternalStock = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM external_stock_position',
  );
  record(
    'RLS-14',
    'A hospital principal reads NO rows from the external stock view',
    (hospitalExternalStock.rows[0]?.n ?? -1) === 0,
    `saw ${String(hospitalExternalStock.rows[0]?.n ?? -1)} row(s); expected 0`,
  );

  const ownPatients = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM patients');
  record(
    'RLS-9',
    'A hospital sees only its own patients',
    (ownPatients.rows[0]?.n ?? -1) === 2,
    `saw ${String(ownPatients.rows[0]?.n ?? -1)} patient(s); expected 2 (hospital A's own)`,
  );

  const otherHospitalVisible = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM patients WHERE id = '${otherHospitalPatient.id}'`,
  );
  record(
    'RLS-10',
    "A hospital cannot read another hospital's patient by direct id",
    (otherHospitalVisible.rows[0]?.n ?? -1) === 0,
    `saw ${String(otherHospitalVisible.rows[0]?.n ?? -1)} row(s); expected 0`,
  );

  const ownRequests = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM blood_requests',
  );
  record(
    'RLS-11',
    'A hospital sees only its own requests',
    (ownRequests.rows[0]?.n ?? -1) === 2,
    `saw ${String(ownRequests.rows[0]?.n ?? -1)} request(s); expected 2`,
  );

  // --- The aggregate availability view ----------------------------------
  const aggregate = await db.query<{ product_code: string; available_count: number }>(
    'SELECT product_code, available_count::int FROM availability_aggregate',
  );
  const aggregateColumns = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'availability_aggregate'`,
  );
  const columnNames = aggregateColumns.rows.map((r) => r.column_name);
  const leaky = columnNames.filter((name) =>
    ['unit_number', 'din', 'donor_id', 'patient_id', 'donation_id', 'id'].includes(name),
  );
  record(
    'PRIV-1',
    'availability_aggregate exposes no identifier column',
    leaky.length === 0,
    leaky.length === 0
      ? `columns: ${columnNames.join(', ')}`
      : `LEAKY COLUMNS: ${leaky.join(', ')}`,
  );
  record(
    'PRIV-2',
    'availability_aggregate is readable by a hospital principal',
    Array.isArray(aggregate.rows),
    `returned ${String(aggregate.rows.length)} group(s)`,
  );

  await db.exec('RESET ROLE;');
}

// ---------------------------------------------------------------------------
// Module invariants (migration 0012)
//
// The rules modules M2-M4 rest on. Each probe builds its own donation and
// unit so that nothing above is disturbed, and each one would PASS the
// operation on a database without 0012 — which is what makes it a probe.
// ---------------------------------------------------------------------------

async function runModuleProbes(db: Db, f: Fixture): Promise<void> {
  await db.exec(`SET app.current_audience = 'system';`);

  let serial = 500;
  const nextDin = (): string => {
    serial += 1;
    // 5-char prefix + 2-digit year + 6-digit serial + check character. The
    // database checks the shape, not the check character.
    return `K000126${String(serial).padStart(6, '0')}X`;
  };

  const unitDiscardReason = await one<{ id: string }>(
    db,
    `INSERT INTO reason_codes (facility_id, domain, code, label, wastage_category)
     VALUES (NULL, 'unit_discard', 'PROBE_LEAK', 'Leaking bag (probe)', 'handling')
     RETURNING id`,
  );
  const donationDiscardReason = await one<{ id: string }>(
    db,
    `INSERT INTO reason_codes (facility_id, domain, code, label, wastage_category)
     VALUES (NULL, 'donation_discard', 'PROBE_SHORT', 'Short draw (probe)', 'collection')
     RETURNING id`,
  );

  async function collectedDonation(donorId: string, group: [string, string] | null) {
    const din = nextDin();
    const groupCols = group === null ? 'NULL, NULL' : `'${group[0]}', '${group[1]}'`;
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO donations
         (facility_id, din, donor_id, kind, status, collection_started_at,
          collection_ended_at, volume_collected_ml, collected_by, determined_abo, determined_rh)
       VALUES ('${f.facilityId}', '${din}', '${donorId}', 'whole_blood', 'collected',
               now() - interval '3 hours', now() - interval '2 hours', 450,
               '${f.scientistA}', ${groupCols})
       RETURNING id`,
    );
    return { id: row.id, din };
  }

  /** Both mandatory assays recorded by A and verified by B. */
  async function verifiedPanel(donationId: string, grouping: [string, string] | null) {
    const groupCols = grouping === null ? 'NULL, NULL' : `'${grouping[0]}', '${grouping[1]}'`;
    await db.exec(`
      INSERT INTO test_results
        (facility_id, test_definition_id, subject_kind, donation_id, outcome,
         abo_result, rh_result, recorded_by, recorded_at, tested_at,
         verification, verified_by, verified_at)
      VALUES
        ('${f.facilityId}', '${f.hivTestId}', 'donation', '${donationId}', 'non_reactive',
         NULL, NULL, '${f.scientistA}', now(), now(), 'verified', '${f.scientistB}', now()),
        ('${f.facilityId}', '${f.aboTestId}', 'donation', '${donationId}', 'negative',
         ${groupCols}, '${f.scientistA}', now(), now(), 'verified', '${f.scientistB}', now());
    `);
  }

  async function quarantinedUnit(
    donation: { id: string; din: string },
    group: [string, string],
    expiresIn = "interval '30 days'",
  ) {
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO blood_units
         (facility_id, unit_number, din, donation_id, blood_product_id, status,
          abo_group, rh_factor, volume_ml, collected_at, prepared_at, expires_at,
          location_id, label_printed_at, label_verified_at, quarantined_at)
       VALUES ('${f.facilityId}', '${donation.din}-RBCLR', '${donation.din}', '${donation.id}',
               '${f.productId}', 'quarantined', '${group[0]}', '${group[1]}', 280,
               now() - interval '3 hours', now(), now() + ${expiresIn},
               '${f.quarantineLocationId}', now(), now(), now())
       RETURNING id`,
    );
    return row.id;
  }

  const releaseSql = (unitId: string): string => `
    UPDATE blood_units
       SET status = 'available', released_at = now(), released_by = '${f.qualityOfficer}',
           location_id = '${f.fridgeLocationId}'
     WHERE id = '${unitId}';`;

  // --- Donations: initial state and deferral (FR-DNR-07) -----------------
  const deferredDonor = await one<{ id: string }>(
    db,
    `INSERT INTO donors
       (facility_id, donor_number, given_name_enc, family_name_enc, date_of_birth, sex_at_birth)
     VALUES ('${f.facilityId}', 'KBB01-D-000501', '\\x00'::bytea, '\\x00'::bytea,
             DATE '1988-06-01', 'female')
     RETURNING id`,
  );
  const deferral = await one<{ id: string }>(
    db,
    `INSERT INTO donor_deferrals
       (facility_id, donor_id, kind, reason_detail, starts_on, ends_on, deferred_by)
     VALUES ('${f.facilityId}', '${deferredDonor.id}', 'temporary', 'Haemoglobin 11.2 g/dL',
             CURRENT_DATE - 3, CURRENT_DATE + 87, '${f.scientistA}')
     RETURNING id`,
  );

  await expectRejected(
    'MOD-1',
    'A donation cannot be taken from an actively deferred donor without an override',
    () =>
      db.exec(`
        INSERT INTO donations
          (facility_id, din, donor_id, kind, status, collection_started_at, collected_by)
        VALUES ('${f.facilityId}', '${nextDin()}', '${deferredDonor.id}', 'whole_blood',
                'in_progress', now(), '${f.scientistA}');
      `),
    'active deferral',
  );

  await expectAccepted('MOD-1b', 'With a named, reasoned override the donation is recorded', () =>
    db.exec(`
        INSERT INTO donations
          (facility_id, din, donor_id, kind, status, collection_started_at, collected_by,
           deferral_override_by, deferral_override_reason)
        VALUES ('${f.facilityId}', '${nextDin()}', '${deferredDonor.id}', 'whole_blood',
                'in_progress', now(), '${f.scientistA}', '${f.qualityOfficer}',
                'Venous haemoglobin re-checked at 12.9 g/dL by the medical officer');
      `),
  );

  await db.exec(`
    UPDATE donor_deferrals
       SET lifted_at = now(), lifted_by = '${f.qualityOfficer}',
           lift_reason = 'Capillary reading was erroneous; venous sample normal'
     WHERE id = '${deferral.id}';
  `);

  await expectAccepted('MOD-1c', 'A lifted deferral no longer blocks a donation', () =>
    db.exec(`
      INSERT INTO donations
        (facility_id, din, donor_id, kind, status, collection_started_at, collected_by)
      VALUES ('${f.facilityId}', '${nextDin()}', '${deferredDonor.id}', 'whole_blood',
              'in_progress', now(), '${f.scientistA}');
    `),
  );

  await expectRejected(
    'MOD-2',
    'A donation cannot be created already processed',
    () =>
      db.exec(`
        INSERT INTO donations
          (facility_id, din, donor_id, kind, status, collection_started_at,
           collection_ended_at, volume_collected_ml, collected_by)
        VALUES ('${f.facilityId}', '${nextDin()}', '${f.donorId}', 'whole_blood', 'processed',
                now() - interval '1 hour', now(), 450, '${f.scientistA}');
      `),
    'must start in_progress or collected',
  );

  // --- Test results: supersede and retain --------------------------------
  const resultDonation = await collectedDonation(f.donorId, ['O', 'negative']);
  await verifiedPanel(resultDonation.id, ['O', 'negative']);

  await expectRejected(
    'MOD-3',
    'A verified result cannot be edited in place',
    () =>
      db.exec(`
        UPDATE test_results SET outcome = 'reactive'
         WHERE donation_id = '${resultDonation.id}' AND test_definition_id = '${f.hivTestId}';
      `),
    'cannot be edited',
  );

  await expectRejected(
    'MOD-3b',
    'A verified result cannot be returned to unverified',
    () =>
      db.exec(`
        UPDATE test_results SET verification = 'unverified', verified_by = NULL, verified_at = NULL
         WHERE donation_id = '${resultDonation.id}' AND test_definition_id = '${f.hivTestId}';
      `),
    'cannot move from verified',
  );

  await expectRejected(
    'MOD-3c',
    'A result cannot be moved to a different donation',
    () =>
      db.exec(`
        UPDATE test_results SET donation_id = '${f.donationId}'
         WHERE donation_id = '${resultDonation.id}' AND test_definition_id = '${f.hivTestId}';
      `),
    'another subject',
  );

  await expectAccepted('MOD-3d', 'A result is corrected by superseding it', async () => {
    const live = await one<{ id: string }>(
      db,
      `SELECT id FROM test_results
        WHERE donation_id = '${resultDonation.id}' AND test_definition_id = '${f.hivTestId}'
          AND verification <> 'amended'`,
    );
    await db.exec(`
      UPDATE test_results SET verification = 'amended' WHERE id = '${live.id}';
      INSERT INTO test_results
        (facility_id, test_definition_id, subject_kind, donation_id, outcome,
         recorded_by, recorded_at, tested_at, supersedes_id, amendment_reason)
      VALUES ('${f.facilityId}', '${f.hivTestId}', 'donation', '${resultDonation.id}',
              'non_reactive', '${f.scientistA}', now(), now(), '${live.id}',
              'Wrong assay lot keyed; re-entered from the analyser printout');
    `);
  });

  // --- Units: source donation --------------------------------------------
  const reactiveDonation = await collectedDonation(f.donorId, null);
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, donation_id, outcome,
       recorded_by, recorded_at, tested_at)
    VALUES ('${f.facilityId}', '${f.hivTestId}', 'donation', '${reactiveDonation.id}',
            'reactive', '${f.scientistA}', now(), now());
  `);

  await expectRejected(
    'MOD-4',
    'A unit cannot be prepared from a donation with a reactive mandatory marker',
    () => quarantinedUnit(reactiveDonation, ['O', 'negative']),
    'reactive mandatory marker',
  );

  const discardedDonation = await collectedDonation(f.donorId, null);
  await db.exec(`
    UPDATE donations
       SET status = 'discarded', discarded_at = now(), discarded_by = '${f.scientistA}',
           discard_reason_code_id = '${donationDiscardReason.id}'
     WHERE id = '${discardedDonation.id}';
  `);

  await expectRejected(
    'MOD-4b',
    'A unit cannot be prepared from a donation discarded at collection',
    () => quarantinedUnit(discardedDonation, ['O', 'negative']),
    'was discarded',
  );

  // --- Units: expiry only ever shortens (FR-CMP-06) ----------------------
  const expiryDonation = await collectedDonation(f.donorId, null);
  const expiryUnit = await quarantinedUnit(expiryDonation, ['O', 'negative'], "interval '10 days'");

  await expectRejected(
    'MOD-5',
    "A unit's expiry cannot be moved later",
    () =>
      db.exec(
        `UPDATE blood_units SET expires_at = expires_at + interval '1 day' WHERE id = '${expiryUnit}';`,
      ),
    'cannot be moved later',
  );

  await expectAccepted('MOD-5b', "A unit's expiry can be shortened", () =>
    db.exec(
      `UPDATE blood_units SET expires_at = expires_at - interval '2 days' WHERE id = '${expiryUnit}';`,
    ),
  );

  // --- Units: a released group is fixed ----------------------------------
  await expectRejected(
    'MOD-6',
    "A released unit's ABO/Rh group cannot be changed in place",
    () =>
      db.exec(
        `UPDATE blood_units SET abo_group = 'A', rh_factor = 'positive' WHERE id = '${f.unitId}';`,
      ),
    'cannot be changed',
  );

  // --- Units: discard needs an approved request (SOD-6) ------------------
  const discardSql = `
    UPDATE blood_units
       SET status = 'discarded', discarded_at = now(), discarded_by = '${f.qualityOfficer}',
           discard_reason_code_id = '${unitDiscardReason.id}'
     WHERE id = '${expiryUnit}';`;

  await expectRejected(
    'MOD-7',
    'A unit cannot be discarded without an approved discard request',
    () => db.exec(discardSql),
    'approved discard',
  );

  await db.exec(`
    INSERT INTO unit_discards
      (facility_id, blood_unit_id, reason_code_id, reason_detail, requested_by,
       approved_at, approved_by)
    VALUES ('${f.facilityId}', '${expiryUnit}', '${unitDiscardReason.id}', 'Seam leaking at port',
            '${f.scientistA}', now(), '${f.qualityOfficer}');
  `);

  await expectAccepted(
    'MOD-7b',
    'With a request approved by a second person, it is discarded',
    () => db.exec(discardSql),
  );

  // --- Excursions hold units (FR-INV-07) ---------------------------------
  const heldDonation = await collectedDonation(f.donorId, ['O', 'negative']);
  await verifiedPanel(heldDonation.id, ['O', 'negative']);
  const heldUnit = await quarantinedUnit(heldDonation, ['O', 'negative']);

  const excursion = await one<{ id: string }>(
    db,
    `INSERT INTO temperature_excursions
       (facility_id, location_id, reference, started_at, max_temperature_c)
     VALUES ('${f.facilityId}', '${f.quarantineLocationId}', 'EXC-PROBE-1',
             now() - interval '1 hour', 9.5)
     RETURNING id`,
  );
  await db.exec(`
    INSERT INTO excursion_affected_units (excursion_id, blood_unit_id, status_at_exposure)
    VALUES ('${excursion.id}', '${heldUnit}', 'quarantined');
  `);

  await expectRejected(
    'MOD-8',
    'A unit held by an undecided temperature excursion cannot be released',
    () => db.exec(releaseSql(heldUnit)),
    'temperature_excursion_unresolved',
  );

  const closeSql = `
    UPDATE temperature_excursions
       SET status = 'closed_acceptable', reviewed_at = now(), reviewed_by = '${f.qualityOfficer}',
           root_cause = 'Door left ajar during restocking', corrective_action = 'Door alarm fitted'
     WHERE id = '${excursion.id}';`;

  await expectRejected(
    'MOD-9',
    'An excursion cannot be closed while any affected unit has no disposition',
    () => db.exec(closeSql),
    'no disposition',
  );

  await db.exec(`
    UPDATE excursion_affected_units
       SET disposition = 'retained', disposition_at = now(), disposition_by = '${f.qualityOfficer}',
           disposition_reason = 'Peak 9.5 C for 40 min, within the validated 60-min tolerance'
     WHERE excursion_id = '${excursion.id}';
  `);

  await expectAccepted('MOD-9b', 'Once every unit is dispositioned, the excursion closes', () =>
    db.exec(closeSql),
  );

  // The positive control for section F: a unit with every check satisfied,
  // including the new ones, IS released. A gate that refused everything would
  // pass every probe above.
  await expectAccepted(
    'MOD-8b',
    'After disposition, a fully tested and grouped unit is released',
    () => db.exec(releaseSql(heldUnit)),
  );

  // --- The release gate, revised (0012 section F) ------------------------
  const mislabelled = await collectedDonation(f.donorId, ['O', 'negative']);
  await verifiedPanel(mislabelled.id, ['O', 'negative']);
  const mislabelledUnit = await quarantinedUnit(mislabelled, ['A', 'positive']);

  await expectRejected(
    'MOD-10',
    "A unit whose group differs from its donation's group cannot be released",
    () => db.exec(releaseSql(mislabelledUnit)),
    'unit_group_differs_from_donation',
  );

  const contradicted = await collectedDonation(f.donorId, ['B', 'positive']);
  await verifiedPanel(contradicted.id, ['O', 'negative']);
  const contradictedUnit = await quarantinedUnit(contradicted, ['B', 'positive']);

  await expectRejected(
    'MOD-11',
    'A donation group that its own verified grouping contradicts cannot release a unit',
    () => db.exec(releaseSql(contradictedUnit)),
    'donation_group_contradicted',
  );

  const unstated = await collectedDonation(f.donorId, ['O', 'negative']);
  await verifiedPanel(unstated.id, null);
  const unstatedUnit = await quarantinedUnit(unstated, ['O', 'negative']);

  await expectRejected(
    'MOD-11b',
    'A donation group that no verified grouping result states cannot release a unit',
    () => db.exec(releaseSql(unstatedUnit)),
    'donation_group_unsupported',
  );

  // The 0011 hole: a VERIFIED confirmatory row that states no group.
  const supplier = await one<{ id: string }>(
    db,
    `INSERT INTO external_suppliers (facility_id, code, name)
     VALUES ('${f.facilityId}', 'PROBESUP', 'Probe Regional Blood Service') RETURNING id`,
  );
  const receipt = await one<{ id: string }>(
    db,
    `INSERT INTO unit_receipts
       (facility_id, supplier_id, received_by, supplier_reference,
        documentation_reference, cold_chain_acceptable)
     VALUES ('${f.facilityId}', '${supplier.id}', '${f.scientistA}', 'DN-PROBE-1',
             'REL-PROBE-1', true)
     RETURNING id`,
  );
  const external = await one<{ id: string }>(
    db,
    `INSERT INTO blood_units
       (facility_id, unit_number, din, origin, unit_receipt_id, supplier_product_code,
        blood_product_id, status, abo_group, rh_factor, volume_ml,
        collected_at, expires_at, location_id,
        label_printed_at, label_verified_at, quarantined_at)
     VALUES ('${f.facilityId}', 'W123426000599', 'W123426000599', 'external',
             '${receipt.id}', 'E0336V00', '${f.productId}', 'quarantined',
             'A', 'positive', 280, now() - interval '3 days', now() + interval '30 days',
             '${f.quarantineLocationId}', now(), now(), now())
     RETURNING id`,
  );
  const confirmTest = await one<{ id: string }>(
    db,
    `SELECT id FROM test_definitions
      WHERE facility_id = '${f.facilityId}' AND code = 'ABO_RH_CONFIRM'`,
  );
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, blood_unit_id, outcome,
       recorded_by, recorded_at, tested_at, verification, verified_by, verified_at)
    VALUES ('${f.facilityId}', '${confirmTest.id}', 'unit', '${external.id}', 'indeterminate',
            '${f.scientistB}', now(), now(), 'verified', '${f.scientistA}', now());
  `);

  await expectRejected(
    'MOD-12',
    'A verified confirmatory grouping that states no group does not confirm a received unit',
    () => db.exec(releaseSql(external.id)),
    'group_confirmation_inconclusive',
  );

  // --- An undecided excursion also holds a unit out of a reservation -----
  const reservationExcursion = await one<{ id: string }>(
    db,
    // Back in range (ended) but undecided: the hold outlasts the excursion.
    // Ended, too, so the quarantine fridge accepts the units later probes
    // place in it (0014 refuses placement only while an excursion runs).
    `INSERT INTO temperature_excursions
       (facility_id, location_id, reference, started_at, ended_at, max_temperature_c)
     VALUES ('${f.facilityId}', '${f.quarantineLocationId}', 'EXC-PROBE-2',
             now() - interval '30 minutes', now() - interval '10 minutes', 8.4)
     RETURNING id`,
  );
  await db.exec(`
    INSERT INTO excursion_affected_units (excursion_id, blood_unit_id, status_at_exposure)
    VALUES ('${reservationExcursion.id}', '${mislabelledUnit}', 'quarantined');
  `);

  await expectRejected(
    'MOD-13',
    'A unit held by an undecided temperature excursion cannot be reserved',
    () =>
      db.exec(`
        INSERT INTO reservations
          (facility_id, blood_unit_id, request_id, patient_id, is_emergency_uncrossmatched,
           reserved_by, expires_at)
        VALUES ('${f.facilityId}', '${mislabelledUnit}', '${f.requestId}', '${f.patientId}',
                true, '${f.scientistA}', now() + interval '1 day');
      `),
    'temperature excursion',
  );

  // --- An empty panel is not a pass (0012 section F, item 5) -------------
  // The fixture's panel covers whole blood only. An apheresis donation that is
  // grouped and verified, with a matching, labelled unit, has NO mandatory
  // marker in force: before 0012 nothing was missing, nothing blocked and
  // nothing was unverified, so the gate opened with no HIV test at all.
  const apheresisDin = nextDin();
  const apheresis = await one<{ id: string }>(
    db,
    `INSERT INTO donations
       (facility_id, din, donor_id, kind, status, collection_started_at,
        collection_ended_at, volume_collected_ml, collected_by, determined_abo, determined_rh)
     VALUES ('${f.facilityId}', '${apheresisDin}', '${f.donorId}', 'apheresis_platelet',
             'collected', now() - interval '3 hours', now() - interval '2 hours', 250,
             '${f.scientistA}', 'O', 'negative')
     RETURNING id`,
  );
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, donation_id, outcome,
       abo_result, rh_result, recorded_by, recorded_at, tested_at,
       verification, verified_by, verified_at)
    VALUES ('${f.facilityId}', '${f.aboTestId}', 'donation', '${apheresis.id}', 'negative',
            'O', 'negative', '${f.scientistA}', now(), now(), 'verified', '${f.scientistB}', now());
  `);
  const apheresisUnit = await quarantinedUnit({ id: apheresis.id, din: apheresisDin }, [
    'O',
    'negative',
  ]);

  await expectRejected(
    'MOD-14',
    'A unit whose donation has no mandatory panel in force cannot be released',
    () => db.exec(releaseSql(apheresisUnit)),
    'mandatory_panel_undefined',
  );

  // --- No unit sits in an out-of-range device unrecorded (0014) ----------
  // Last, because a running excursion on the quarantine fridge refuses every
  // placement there, and the probes above place units in it.
  const exposureDonation = await collectedDonation(f.donorId, ['A', 'positive']);
  const running = await one<{ id: string }>(
    db,
    `INSERT INTO temperature_excursions
       (facility_id, location_id, reference, started_at, max_temperature_c)
     VALUES ('${f.facilityId}', '${f.quarantineLocationId}', 'EXC-PROBE-3',
             now() - interval '10 minutes', 9.2)
     RETURNING id`,
  );

  await expectRejected(
    'MOD-15',
    'A unit cannot be placed in a device whose excursion is still running',
    () => quarantinedUnit(exposureDonation, ['A', 'positive']),
    'is running and the device has not been read back in range',
  );

  // Rule B: a reading linked to the excursion records every bag present —
  // whoever writes the reading, so a future datalogger feed is covered too.
  await db.exec(`
    INSERT INTO temperature_readings
      (facility_id, location_id, temperature_c, recorded_at, source, is_out_of_range,
       range_min_c, range_max_c, excursion_id)
    VALUES ('${f.facilityId}', '${f.quarantineLocationId}', 9.2, now(), 'datalogger', true,
            2.0, 6.0, '${running.id}');
  `);
  const present = await one<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM blood_units
      WHERE location_id = '${f.quarantineLocationId}'
        AND status IN ('in_preparation', 'quarantined', 'available', 'reserved',
                       'returned', 'recalled')`,
  );
  const exposed = await one<{ n: number; counted: number }>(
    db,
    `SELECT (SELECT count(*)::int FROM excursion_affected_units
              WHERE excursion_id = '${running.id}') AS n,
            (SELECT units_affected FROM temperature_excursions
              WHERE id = '${running.id}') AS counted`,
  );
  record(
    'MOD-16',
    'An out-of-range reading records every unit in the device as exposed',
    present.n > 0 && exposed.n === present.n && exposed.counted === present.n,
    `${String(exposed.n)} of ${String(present.n)} units in the device recorded as exposed; ` +
      `the excursion counts ${String(exposed.counted)}`,
  );

  // The positive control for MOD-15: once read back in range, the device
  // takes units again. A trigger refusing every placement would pass MOD-15.
  await db.exec(`UPDATE temperature_excursions SET ended_at = now() WHERE id = '${running.id}';`);
  await expectAccepted(
    'MOD-17',
    'A device read back in range accepts units again, its excursion still under review',
    () => quarantinedUnit(exposureDonation, ['A', 'positive']),
  );

  // --- ...and only at an isolation level where the lock means something (0015)
  // Under REPEATABLE READ the re-check after the device lock reads a snapshot
  // from before it, so a concurrent exposure is missed silently. Each attempt
  // runs in its own transaction at the stated level and is rolled back.
  const atIsolation = async (level: string, fn: () => Promise<unknown>): Promise<void> => {
    await db.exec(`BEGIN ISOLATION LEVEL ${level}`);
    try {
      await fn();
    } finally {
      await db.exec('ROLLBACK');
    }
  };
  const isolationDonation = await collectedDonation(f.donorId, ['A', 'positive']);

  await expectRejected(
    'MOD-18',
    'A unit cannot be placed in a device under REPEATABLE READ, where the lock cannot see a concurrent excursion',
    () =>
      atIsolation('REPEATABLE READ', () => quarantinedUnit(isolationDonation, ['A', 'positive'])),
    'under REPEATABLE READ',
  );

  await expectRejected(
    'MOD-19',
    'An out-of-range reading cannot be recorded under REPEATABLE READ',
    () =>
      atIsolation('REPEATABLE READ', () =>
        db.exec(`
          INSERT INTO temperature_readings
            (facility_id, location_id, temperature_c, recorded_at, source, is_out_of_range,
             range_min_c, range_max_c)
          VALUES ('${f.facilityId}', '${f.fridgeLocationId}', 9.0, now(), 'datalogger', true,
                  2.0, 6.0);
        `),
      ),
    'under REPEATABLE READ',
  );

  // Positive control: the guard refuses one level, not every non-default one.
  await expectAccepted(
    'MOD-19b',
    'The same placement is accepted at SERIALIZABLE, where a conflict aborts one side',
    () => atIsolation('SERIALIZABLE', () => quarantinedUnit(isolationDonation, ['A', 'positive'])),
  );
}

// ---------------------------------------------------------------------------
// Stock counts (0016)
//
// A count is evidence. These probes try to make it lie — a line rewritten
// after the fact, a variance with no explanation, a count signed off by the
// person who took it — and to make a lost bag look like stock.
// ---------------------------------------------------------------------------
async function runStockCountProbes(db: Db, f: Fixture): Promise<void> {
  await db.exec(`SET app.current_audience = 'system';`);

  const openCount = async (reference: string, scope: string | null): Promise<string> =>
    (
      await one<{ id: string }>(
        db,
        `INSERT INTO stock_counts (facility_id, reference, scope_location_id, started_by)
         VALUES ('${f.facilityId}', '${reference}', ${scope === null ? 'NULL' : `'${scope}'`},
                 '${f.scientistB}')
         RETURNING id`,
      )
    ).id;

  const line = (countId: string, sql: string): Promise<unknown> =>
    db.exec(`
      INSERT INTO stock_count_lines
        (stock_count_id, blood_unit_id, scanned_identifier, expected_location_id,
         found_location_id, expected_status, outcome, variance_detail, counted_by)
      VALUES ('${countId}', ${sql});`);

  // A scoped count on the issue fridge, counted by scientist A.
  const count = await openCount('SC-2026-900001', f.fridgeLocationId);

  await expectRejected(
    'SC-1',
    'A second count cannot open while one is in progress at the facility',
    () => openCount('SC-2026-900002', null),
    'stock_counts_one_open_per_facility',
  );

  await expectRejected(
    'SC-2',
    'A count cannot be born reconciled',
    () =>
      db.exec(`
        INSERT INTO stock_counts (facility_id, reference, status, started_by, reconciled_at,
                                  reconciled_by, reconciliation_note)
        VALUES ('${f.facilityId}', 'SC-2026-900003', 'reconciled', '${f.scientistB}', now(),
                '${f.qualityOfficer}', 'Born signed off, which is not a count');`),
    'starts in progress',
  );

  await expectRejected(
    'SC-3',
    'A variance line cannot be recorded without a substantive explanation',
    () =>
      line(
        count,
        `'${f.unitId}', 'X', '${f.quarantineLocationId}', '${f.fridgeLocationId}',
         'quarantined', 'misplaced', 'moved', '${f.scientistA}'`,
      ),
    'stock_count_lines_variance_substantive',
  );

  await expectRejected(
    'SC-4',
    'A "missing" line cannot claim the bag was found somewhere',
    () =>
      line(
        count,
        `'${f.unitId}', NULL, '${f.quarantineLocationId}', '${f.fridgeLocationId}',
         'quarantined', 'missing', 'Not found during the probe count', '${f.scientistA}'`,
      ),
    'stock_count_lines_outcome_shape',
  );

  await expectRejected(
    'SC-5',
    'A line cannot record a bag found outside the count’s area',
    () =>
      line(
        count,
        `'${f.unitId}', 'X', '${f.quarantineLocationId}', '${f.quarantineLocationId}',
         'quarantined', 'matched', NULL, '${f.scientistA}'`,
      ),
    'outside the area',
  );

  await expectAccepted('SC-6a', 'A scanned, explained misplaced line is accepted', () =>
    line(
      count,
      `'${f.unitId}', 'PROBE-LABEL', '${f.quarantineLocationId}', '${f.fridgeLocationId}',
       'quarantined', 'misplaced', 'Found in the issue fridge during the probe', '${f.scientistA}'`,
    ),
  );

  await expectRejected(
    'SC-6',
    'The same bag cannot be counted twice in one count',
    () =>
      line(
        count,
        `'${f.unitId}', 'PROBE-LABEL', '${f.quarantineLocationId}', '${f.fridgeLocationId}',
         'quarantined', 'misplaced', 'Counted a second time in the probe', '${f.scientistA}'`,
      ),
    'stock_count_lines_unit_once',
  );

  await expectRejected(
    'SC-7',
    'A counted line cannot be rewritten after the fact',
    () =>
      db.exec(`UPDATE stock_count_lines SET outcome = 'matched', variance_detail = NULL
                WHERE stock_count_id = '${count}';`),
    'cannot be changed or removed',
  );

  await expectRejected(
    'SC-7b',
    'A counted line cannot be deleted',
    () => db.exec(`DELETE FROM stock_count_lines WHERE stock_count_id = '${count}';`),
    'cannot be changed or removed',
  );

  await expectRejected(
    'SC-8',
    'A count cannot skip review straight to reconciled',
    () =>
      db.exec(`UPDATE stock_counts
                  SET status = 'reconciled', reconciled_at = now(),
                      reconciled_by = '${f.qualityOfficer}',
                      reconciliation_note = 'Skipping the variance report'
                WHERE id = '${count}';`),
    'cannot go from in_progress to reconciled',
  );

  await expectRejected(
    'SC-9',
    'A count cannot go to review without its totals',
    () =>
      db.exec(`UPDATE stock_counts SET status = 'pending_reconciliation', completed_at = now(),
                      completed_by = '${f.scientistB}'
                WHERE id = '${count}';`),
    'stock_counts_completion_recorded',
  );

  await expectAccepted('SC-9a', 'A count goes to review with its totals', () =>
    db.exec(`UPDATE stock_counts
                SET status = 'pending_reconciliation', completed_at = now(),
                    completed_by = '${f.scientistB}',
                    expected_count = 1, counted_count = 1, variance_count = 1
              WHERE id = '${count}';`),
  );

  await expectRejected(
    'SC-10',
    'A line cannot be added once the count has closed for review',
    () =>
      line(
        count,
        `NULL, 'K000126999999X-RBCLR', NULL, '${f.fridgeLocationId}', NULL,
         'unknown_identifier', 'A late label, after completion', '${f.scientistA}'`,
      ),
    'not taking lines',
  );

  const reconcileAs = (userId: string): Promise<unknown> =>
    db.exec(`UPDATE stock_counts
                SET status = 'reconciled', reconciled_at = now(), reconciled_by = '${userId}',
                    reconciliation_note = 'Variance reviewed in the probe'
              WHERE id = '${count}';`);

  await expectRejected(
    'SC-11',
    'SOD-10: whoever scanned a line cannot reconcile the count',
    () => reconcileAs(f.scientistA),
    'someone who took part',
  );

  await expectRejected(
    'SC-11b',
    'SOD-10: whoever started and completed the count cannot reconcile it',
    () => reconcileAs(f.scientistB),
    'someone who took part',
  );

  await expectAccepted('SC-11c', 'Someone who took no part reconciles the count', () =>
    reconcileAs(f.qualityOfficer),
  );

  await expectRejected(
    'SC-12',
    'A reconciled count is a closed record and cannot change',
    () =>
      db.exec(`UPDATE stock_counts SET reconciliation_note = 'Rewritten after sign-off'
                WHERE id = '${count}';`),
    'is closed and cannot change',
  );

  await expectRejected(
    'SC-12b',
    'A count cannot be deleted, taking its evidence with it',
    () => db.exec(`DELETE FROM stock_counts WHERE id = '${count}';`),
    'cannot be deleted',
  );

  const second = await openCount('SC-2026-900004', null);
  await expectRejected(
    'SC-13',
    'A count cannot be abandoned without a reason',
    () =>
      db.exec(`UPDATE stock_counts SET status = 'abandoned', abandoned_at = now(),
                      abandoned_by = '${f.scientistB}', abandon_reason = 'stop'
                WHERE id = '${second}';`),
    'stock_counts_abandon_reasoned',
  );

  // --- A bag nobody found ----------------------------------------------------
  const lostDonation = await one<{ id: string }>(
    db,
    `INSERT INTO donations
       (facility_id, din, donor_id, kind, status, collection_started_at, collection_ended_at,
        volume_collected_ml, collected_by, determined_abo, determined_rh)
     VALUES ('${f.facilityId}', 'K000126900001X', '${f.donorId}', 'whole_blood', 'collected',
             now() - interval '3 hours', now() - interval '2 hours', 450, '${f.scientistA}',
             'O', 'negative')
     RETURNING id`,
  );
  const lost = await one<{ id: string }>(
    db,
    `INSERT INTO blood_units
       (facility_id, unit_number, din, donation_id, blood_product_id, status, abo_group,
        rh_factor, volume_ml, collected_at, prepared_at, expires_at, location_id,
        label_printed_at, label_verified_at, quarantined_at)
     VALUES ('${f.facilityId}', 'K000126900001X-RBCLR', 'K000126900001X', '${lostDonation.id}',
             '${f.productId}', 'quarantined', 'O', 'negative', 280, now() - interval '3 hours',
             now(), now() + interval '30 days', '${f.quarantineLocationId}', now(), now(), now())
     RETURNING id`,
  );

  await expectRejected(
    'SC-14',
    'A bag in storage still needs a location unless a count marked it lost',
    () => db.exec(`UPDATE blood_units SET location_id = NULL WHERE id = '${lost.id}';`),
    'blood_units_location_presence',
  );

  await expectAccepted('SC-14a', 'A bag a count could not find may have no location', () =>
    db.exec(`UPDATE blood_units
                SET location_id = NULL, location_unknown_since = now(),
                    location_unknown_count_id = '${second}'
              WHERE id = '${lost.id}';`),
  );

  await expectAccepted('SC-14b', 'Placing the bag again clears "location unknown"', async () => {
    await db.exec(
      `UPDATE blood_units SET location_id = '${f.quarantineLocationId}' WHERE id = '${lost.id}';`,
    );
    const row = await one<{ since: string | null }>(
      db,
      `SELECT location_unknown_since AS since FROM blood_units WHERE id = '${lost.id}'`,
    );
    if (row.since !== null) throw new Error('the marker survived a placement');
  });

  const issuable = await db.query<{ id: string }>(
    `SELECT id FROM blood_units WHERE status = 'available' LIMIT 1`,
  );
  const issuableId = issuable.rows[0]?.id;
  if (issuableId === undefined) {
    record(
      'SC-15',
      'An issuable bag can never be marked "location unknown"',
      false,
      'fixture has no available unit to probe with',
    );
  } else {
    await expectRejected(
      'SC-15',
      'An issuable bag can never be marked "location unknown": a bag nobody can find is not stock',
      () =>
        db.exec(`UPDATE blood_units
                    SET location_id = NULL, location_unknown_since = now(),
                        location_unknown_count_id = '${second}'
                  WHERE id = '${issuableId}';`),
      'blood_units_location_unknown_shape',
    );
  }

  // Tidy: close the open count so nothing after this inherits it.
  await db.exec(`UPDATE stock_counts SET status = 'abandoned', abandoned_at = now(),
                        abandoned_by = '${f.scientistB}',
                        abandon_reason = 'Probe finished with this count'
                  WHERE id = '${second}';`);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export interface VerifyOutcome {
  readonly passed: number;
  readonly failed: number;
  readonly results: readonly ProbeResult[];
  readonly tableCount: number;
  readonly constraintCount: number;
  readonly policyCount: number;
  readonly indexCount: number;
  readonly triggerCount: number;
}

export async function verifySchema(): Promise<VerifyOutcome> {
  // Results accumulate in a module-level array, so clear it: a second call in
  // the same process would otherwise report the first run's probes again.
  results.length = 0;

  const db = await PGlite.create();
  const migrations = await loadMigrations();

  process.stdout.write('Applying migrations\n');
  for (const migration of migrations) {
    const started = Date.now();
    try {
      await db.exec(migration.sql);
      process.stdout.write(`  ok   ${migration.name} (${String(Date.now() - started)} ms)\n`);
    } catch (error) {
      process.stdout.write(`  FAIL ${migration.name}\n`);
      throw new Error(
        `migration ${migration.name} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
  }

  const stats = await one<{
    tables: number;
    constraints: number;
    policies: number;
    indexes: number;
    triggers: number;
  }>(
    db,
    `SELECT
       (SELECT count(*)::int FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
       (SELECT count(*)::int FROM pg_constraint c
          JOIN pg_namespace n ON n.oid = c.connamespace
         WHERE n.nspname = 'public') AS constraints,
       (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public') AS policies,
       (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public') AS indexes,
       (SELECT count(*)::int FROM pg_trigger WHERE NOT tgisinternal) AS triggers`,
  );

  process.stdout.write('\nRunning safety-invariant probes\n');
  const fixture = await buildFixture(db);
  await runProbes(db, fixture);
  await runProvenanceProbes(db, fixture);
  await runIdentifierProbes(db, fixture);
  await runRlsProbes(db, fixture);
  await runModuleProbes(db, fixture);
  await runStockCountProbes(db, fixture);

  for (const result of results) {
    const mark = result.passed ? 'PASS' : 'FAIL';
    process.stdout.write(`  ${mark} ${result.id.padEnd(9)} ${result.description}\n`);
    if (!result.passed) process.stdout.write(`       -> ${result.detail}\n`);
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;

  process.stdout.write(
    `\nSchema: ${String(stats.tables)} tables, ${String(stats.constraints)} constraints, ` +
      `${String(stats.indexes)} indexes, ${String(stats.triggers)} triggers, ` +
      `${String(stats.policies)} RLS policies\n`,
  );
  process.stdout.write(`Probes: ${String(passed)} passed, ${String(failed)} failed\n`);

  await db.close();

  return {
    passed,
    failed,
    results,
    tableCount: stats.tables,
    constraintCount: stats.constraints,
    policyCount: stats.policies,
    indexCount: stats.indexes,
    triggerCount: stats.triggers,
  };
}

if (isMainModule(import.meta.url)) {
  try {
    const outcome = await verifySchema();
    process.exit(outcome.failed === 0 ? 0 : 1);
  } catch (error) {
    process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
