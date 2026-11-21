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

interface Fixture {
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

async function one<T extends Record<string, unknown>>(db: Db, sql: string): Promise<T> {
  const result = await db.query<T>(sql);
  const row = result.rows[0];
  if (row === undefined) throw new Error(`expected one row from: ${sql.slice(0, 120)}`);
  return row;
}

async function buildFixture(db: Db): Promise<Fixture> {
  // The 'system' audience bypasses facility scoping; it is what migrations and
  // maintenance jobs use. Seeding runs in that context.
  await db.exec(`SET app.current_audience = 'system';`);

  const facility = await one<{ id: string }>(
    db,
    `INSERT INTO facilities (code, name, din_prefix, timezone)
     VALUES ('KBB01', 'Central Blood Bank', 'K0001', 'Africa/Nairobi')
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

  // Record both mandatory results, but leave them unverified.
  await db.exec(`
    INSERT INTO test_results
      (facility_id, test_definition_id, subject_kind, donation_id, outcome,
       recorded_by, recorded_at, tested_at)
    VALUES
      ('${f.facilityId}', '${f.hivTestId}', 'donation', '${f.donationId}', 'non_reactive',
       '${f.scientistA}', now(), now()),
      ('${f.facilityId}', '${f.aboTestId}', 'donation', '${f.donationId}', 'negative',
       '${f.scientistA}', now(), now());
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
  await db.exec(`
    UPDATE test_results SET outcome = 'reactive'
     WHERE donation_id = '${f.donationId}' AND test_definition_id = '${f.hivTestId}';
  `);

  await expectRejected(
    'SI-1c',
    'A reactive mandatory marker blocks release',
    () => db.exec(`UPDATE blood_units SET status = 'available' WHERE id = '${f.unitId}';`),
    'blocking_test_results',
  );

  await db.exec(`
    UPDATE test_results SET outcome = 'non_reactive'
     WHERE donation_id = '${f.donationId}' AND test_definition_id = '${f.hivTestId}';
  `);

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
  await runRlsProbes(db, fixture);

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
