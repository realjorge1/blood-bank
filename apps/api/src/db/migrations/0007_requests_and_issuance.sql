-- ============================================================================
-- 0007_requests_and_issuance.sql
-- Patients, blood requests, patient samples, compatibility testing,
-- reservations, issue, return, transfusion outcome and reactions.
--
-- This is the safety-critical core of the product. Three invariants are
-- enforced structurally here rather than only in application code:
--
--   SI-3  a unit holds at most one ACTIVE reservation
--         -> partial unique index reservations_one_active_per_unit
--   SI-4  a unit is issued only to the patient it is reserved for
--         -> CHECK + trigger in 0010
--   SI-7  the issuing officer and the independent checker are different people
--         -> CHECK constraint issuances_distinct_checker
-- ============================================================================

-- ---------------------------------------------------------------------------
-- patients
-- A TRANSFUSION-SCOPED record, not a clinical record. We hold the minimum
-- required to identify the right human at the issue window and to maintain a
-- transfusion history. Diagnosis, medication and notes belong in the
-- hospital's own system (PRD §8.2).
-- ---------------------------------------------------------------------------
CREATE TABLE patients (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id           uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  -- The hospital that owns this record. Row-level security keys portal access
  -- off this column, so a hospital can never reach another's patients.
  hospital_id           uuid NOT NULL REFERENCES hospitals (id) ON DELETE RESTRICT,

  patient_number        text NOT NULL,
  -- The identifier the hospital uses on the ward. Not unique globally: two
  -- hospitals may legitimately use the same number for different people.
  hospital_patient_ref  text,

  -- Identifying attributes, column-encrypted like donors.
  given_name_enc        bytea NOT NULL,
  family_name_enc       bytea NOT NULL,
  national_id_enc       bytea,
  identity_bidx         bytea,

  date_of_birth         date,
  -- Used when a date of birth is unavailable (unconscious admission).
  approximate_age_years integer,
  sex_at_birth          sex_at_birth,

  -- Group determined BY THE BLOOD BANK. A hospital-stated group is recorded
  -- separately below and is never authoritative (FR-REQ-07).
  determined_abo        abo_group,
  determined_rh         rh_factor,
  group_determined_at   timestamptz,
  group_determined_by   uuid REFERENCES users (id) ON DELETE RESTRICT,

  -- What the hospital told us. Advisory only; used to flag discrepancies.
  stated_abo            abo_group,
  stated_rh             rh_factor,

  -- Clinically significant antibodies and special requirements, carried
  -- forward between admissions.
  antibodies            jsonb NOT NULL DEFAULT '[]'::jsonb,
  special_requirements  jsonb NOT NULL DEFAULT '{}'::jsonb,

  transfusion_count     integer NOT NULL DEFAULT 0,
  last_transfusion_at   timestamptz,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  version               integer NOT NULL DEFAULT 1,

  CONSTRAINT patients_number_format
    CHECK (patient_number ~ '^[A-Z0-9]{3,12}-P-[0-9]{6,10}$'),
  CONSTRAINT patients_age_or_dob
    CHECK (date_of_birth IS NOT NULL OR approximate_age_years IS NOT NULL),
  -- Fixed bounds only; see the note on donors_dob_sane in migration 0004.
  CONSTRAINT patients_dob_sane
    CHECK (date_of_birth IS NULL
           OR (date_of_birth > DATE '1900-01-01' AND date_of_birth < DATE '2100-01-01')),
  CONSTRAINT patients_age_sane
    CHECK (approximate_age_years IS NULL OR approximate_age_years BETWEEN 0 AND 130),
  CONSTRAINT patients_determined_group_paired
    CHECK ((determined_abo IS NULL) = (determined_rh IS NULL)),
  CONSTRAINT patients_stated_group_paired
    CHECK ((stated_abo IS NULL) = (stated_rh IS NULL)),
  -- A determined group must name the person and moment it was determined.
  CONSTRAINT patients_determination_attributed
    CHECK (determined_abo IS NULL
           OR (group_determined_at IS NOT NULL AND group_determined_by IS NOT NULL)),
  CONSTRAINT patients_antibodies_array CHECK (jsonb_typeof(antibodies) = 'array'),
  CONSTRAINT patients_requirements_object CHECK (jsonb_typeof(special_requirements) = 'object'),
  CONSTRAINT patients_transfusion_count_nonneg CHECK (transfusion_count >= 0)
);

CREATE UNIQUE INDEX patients_number_key ON patients (patient_number);
CREATE INDEX patients_hospital_idx ON patients (hospital_id, created_at DESC);
CREATE INDEX patients_facility_idx ON patients (facility_id, created_at DESC);
CREATE INDEX patients_identity_bidx_idx ON patients (facility_id, identity_bidx)
  WHERE identity_bidx IS NOT NULL;
CREATE INDEX patients_hospital_ref_idx ON patients (hospital_id, hospital_patient_ref)
  WHERE hospital_patient_ref IS NOT NULL;

COMMENT ON TABLE patients IS
  'Transfusion-scoped patient record. Deliberately minimal: identity for the '
  'issue-window check, group, antibodies, requirements and transfusion history.';
COMMENT ON COLUMN patients.stated_abo IS
  'The group as reported by the hospital. Advisory only. The blood bank always '
  'determines the group itself (FR-REQ-07); a mismatch raises a discrepancy.';

-- Deferred FK from test_results (0005) now that patients exists.
ALTER TABLE test_results
  ADD CONSTRAINT test_results_patient_fkey
    FOREIGN KEY (patient_id) REFERENCES patients (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- blood_requests
-- ---------------------------------------------------------------------------
CREATE TABLE blood_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id           uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  hospital_id           uuid NOT NULL REFERENCES hospitals (id) ON DELETE RESTRICT,
  patient_id            uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,

  request_number        text NOT NULL,
  status                request_status NOT NULL DEFAULT 'draft',
  urgency               request_urgency NOT NULL DEFAULT 'routine',

  -- The requesting clinician, as a free-text name and registration number:
  -- they are a person at the hospital, not a user of this system.
  requesting_clinician_name  text NOT NULL,
  requesting_clinician_reg   text,
  -- The portal user who submitted it, when submitted through the portal.
  submitted_by_user_id  uuid REFERENCES users (id) ON DELETE RESTRICT,

  clinical_indication   text NOT NULL,
  -- Pre-transfusion haemoglobin / platelet count, where supplied. Context for
  -- the blood bank, never used by the system to make a decision.
  clinical_details      jsonb NOT NULL DEFAULT '{}'::jsonb,

  required_by           timestamptz,
  -- Computed from urgency and facility policy at submission.
  response_due_at       timestamptz,

  submitted_at          timestamptz,

  accepted_at           timestamptz,
  accepted_by           uuid REFERENCES users (id) ON DELETE RESTRICT,

  rejected_at           timestamptz,
  rejected_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  rejection_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  rejection_detail      text,

  cancelled_at          timestamptz,
  cancelled_by          uuid REFERENCES users (id) ON DELETE RESTRICT,
  cancellation_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  cancellation_detail   text,

  -- Urgency changes are a blood bank decision and must be reasoned (FR-REQ-03,
  -- and the hospital deliberately holds no request:prioritise permission).
  urgency_changed_at    timestamptz,
  urgency_changed_by    uuid REFERENCES users (id) ON DELETE RESTRICT,
  urgency_change_reason text,
  original_urgency      request_urgency,

  fulfilled_at          timestamptz,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  version               integer NOT NULL DEFAULT 1,

  CONSTRAINT blood_requests_number_format
    CHECK (request_number ~ '^REQ-[0-9]{4}-[0-9]{6,10}$'),
  CONSTRAINT blood_requests_indication_substantive
    CHECK (length(btrim(clinical_indication)) >= 5),
  CONSTRAINT blood_requests_clinician_named
    CHECK (length(btrim(requesting_clinician_name)) >= 3),
  CONSTRAINT blood_requests_details_object
    CHECK (jsonb_typeof(clinical_details) = 'object'),

  -- A submitted request must record when it was submitted.
  CONSTRAINT blood_requests_submitted_timestamped
    CHECK (status = 'draft' OR submitted_at IS NOT NULL),
  CONSTRAINT blood_requests_acceptance_paired
    CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
  -- A rejection must be attributed and reasoned (FR-REQ, request:reject).
  CONSTRAINT blood_requests_rejection_complete
    CHECK (status <> 'rejected'
           OR (rejected_at IS NOT NULL AND rejected_by IS NOT NULL
               AND rejection_reason_code_id IS NOT NULL)),
  CONSTRAINT blood_requests_cancellation_complete
    CHECK (status <> 'cancelled'
           OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
               AND cancellation_reason_code_id IS NOT NULL)),
  CONSTRAINT blood_requests_urgency_change_complete
    CHECK (urgency_changed_at IS NULL
           OR (urgency_changed_by IS NOT NULL AND original_urgency IS NOT NULL
               AND urgency_change_reason IS NOT NULL
               AND length(btrim(urgency_change_reason)) >= 10)),
  CONSTRAINT blood_requests_timestamps_ordered
    CHECK (accepted_at IS NULL OR submitted_at IS NULL OR accepted_at >= submitted_at)
);

CREATE UNIQUE INDEX blood_requests_number_key ON blood_requests (request_number);
CREATE INDEX blood_requests_hospital_idx ON blood_requests (hospital_id, created_at DESC);
CREATE INDEX blood_requests_patient_idx  ON blood_requests (patient_id, created_at DESC);
CREATE INDEX blood_requests_facility_status_idx ON blood_requests (facility_id, status);

-- The staff work queue: open requests, most urgent and most overdue first.
CREATE INDEX blood_requests_queue_idx
  ON blood_requests (facility_id, urgency DESC, response_due_at)
  WHERE status IN ('submitted', 'accepted', 'awaiting_sample', 'sample_received',
                   'in_testing', 'crossmatching', 'ready_for_issue');

-- Turnaround reporting (FR-RPT-05).
CREATE INDEX blood_requests_turnaround_idx
  ON blood_requests (facility_id, submitted_at) WHERE submitted_at IS NOT NULL;

COMMENT ON COLUMN blood_requests.clinical_details IS
  'Context supplied by the hospital (pre-transfusion Hb, platelet count). Read '
  'by humans. The system never derives a decision from it.';

-- ---------------------------------------------------------------------------
-- blood_request_items
-- What was asked for. Deliberately expressed as a product TYPE, group and
-- quantity — there is no column anywhere in which a hospital could name a
-- specific unit (FR-REQ-05).
-- ---------------------------------------------------------------------------
CREATE TABLE blood_request_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id          uuid NOT NULL REFERENCES blood_requests (id) ON DELETE CASCADE,
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  blood_product_id    uuid NOT NULL REFERENCES blood_products (id) ON DELETE RESTRICT,
  requested_abo       abo_group,
  requested_rh        rh_factor,
  quantity_requested  integer NOT NULL,

  -- Special attributes (FR-REQ-02).
  require_irradiated    boolean NOT NULL DEFAULT false,
  require_leucodepleted boolean NOT NULL DEFAULT false,
  require_cmv_negative  boolean NOT NULL DEFAULT false,
  required_phenotype    jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes                 text,

  quantity_reserved   integer NOT NULL DEFAULT 0,
  quantity_issued     integer NOT NULL DEFAULT 0,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT request_items_quantity_positive CHECK (quantity_requested BETWEEN 1 AND 100),
  CONSTRAINT request_items_group_paired CHECK ((requested_abo IS NULL) = (requested_rh IS NULL)),
  CONSTRAINT request_items_phenotype_object CHECK (jsonb_typeof(required_phenotype) = 'object'),
  CONSTRAINT request_items_counters_nonneg
    CHECK (quantity_reserved >= 0 AND quantity_issued >= 0),
  -- Cannot issue more than was reserved, nor reserve more than requested.
  CONSTRAINT request_items_counters_bounded
    CHECK (quantity_issued <= quantity_reserved AND quantity_reserved <= quantity_requested)
);

CREATE INDEX request_items_request_idx ON blood_request_items (request_id);
CREATE INDEX request_items_product_idx ON blood_request_items (facility_id, blood_product_id);

COMMENT ON TABLE blood_request_items IS
  'Requested component TYPE, group and quantity. There is deliberately no '
  'column by which a requester could nominate a specific blood unit (FR-REQ-05).';

-- ---------------------------------------------------------------------------
-- request_status_history
-- Append-only timeline, shown to the hospital (FR-HSP-10).
-- ---------------------------------------------------------------------------
CREATE TABLE request_status_history (
  id              bigserial PRIMARY KEY,
  request_id      uuid NOT NULL REFERENCES blood_requests (id) ON DELETE CASCADE,
  facility_id     uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  status_before   request_status,
  status_after    request_status NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  changed_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  is_system_generated boolean NOT NULL DEFAULT false,

  reason_detail   text,
  -- Text safe to show the hospital, free of internal detail and other
  -- patients' or units' information.
  portal_message  text,

  CONSTRAINT request_status_history_actor
    CHECK (is_system_generated OR changed_by IS NOT NULL)
);

CREATE INDEX request_status_history_request_idx
  ON request_status_history (request_id, occurred_at DESC);

CREATE TRIGGER request_status_history_append_only
  BEFORE UPDATE OR DELETE ON request_status_history
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- patient_samples
-- The specimen the crossmatch is performed on (FR-REQ-06). Rejecting a badly
-- labelled sample is a first-class outcome, not an error: wrong-sample errors
-- are a leading cause of transfusion incidents.
-- ---------------------------------------------------------------------------
CREATE TABLE patient_samples (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,
  request_id          uuid REFERENCES blood_requests (id) ON DELETE RESTRICT,

  sample_number       text NOT NULL,

  collected_at        timestamptz,
  collected_by_name   text,
  received_at         timestamptz NOT NULL DEFAULT now(),
  received_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  sample_type         text NOT NULL DEFAULT 'edta_whole_blood',
  volume_ml           numeric(5,1),

  accepted            boolean NOT NULL,
  rejection_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  rejection_detail    text,

  -- Samples have a validity window for crossmatch purposes (commonly 72 h).
  expires_at          timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT patient_samples_number_format
    CHECK (sample_number ~ '^[A-Z0-9]{3,12}-S-[0-9]{6,10}$'),
  CONSTRAINT patient_samples_volume CHECK (volume_ml IS NULL OR volume_ml BETWEEN 0.1 AND 100),
  -- A rejected sample must say why (FR-REQ-06).
  CONSTRAINT patient_samples_rejection_reasoned
    CHECK (accepted OR rejection_reason_code_id IS NOT NULL),
  CONSTRAINT patient_samples_collection_before_receipt
    CHECK (collected_at IS NULL OR collected_at <= received_at),
  CONSTRAINT patient_samples_expiry_after_receipt
    CHECK (expires_at IS NULL OR expires_at > received_at)
);

CREATE UNIQUE INDEX patient_samples_number_key ON patient_samples (sample_number);
CREATE INDEX patient_samples_patient_idx ON patient_samples (patient_id, received_at DESC);
CREATE INDEX patient_samples_request_idx ON patient_samples (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX patient_samples_valid_idx ON patient_samples (facility_id, expires_at)
  WHERE accepted AND expires_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- compatibility_tests
-- One row per (patient, candidate unit) crossmatch (FR-REQ-08).
-- SOD-2: performed_by <> verified_by, as a CHECK constraint.
-- ---------------------------------------------------------------------------
CREATE TABLE compatibility_tests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  request_id          uuid NOT NULL REFERENCES blood_requests (id) ON DELETE RESTRICT,
  sample_id           uuid REFERENCES patient_samples (id) ON DELETE RESTRICT,

  method              crossmatch_method NOT NULL,
  outcome             compatibility_outcome NOT NULL DEFAULT 'pending',

  -- Per-phase reactions and the antiglobulin result; assay-specific shape.
  phase_results       jsonb NOT NULL DEFAULT '{}'::jsonb,
  interpretation      text,

  -- Groups as they stood at the time of the test. Snapshotted so that the
  -- record remains interpretable if either record is later corrected.
  patient_abo         abo_group,
  patient_rh          rh_factor,
  unit_abo            abo_group,
  unit_rh             rh_factor,

  performed_at        timestamptz,
  performed_by        uuid REFERENCES users (id) ON DELETE RESTRICT,

  verification        verification_state NOT NULL DEFAULT 'unverified',
  verified_at         timestamptz,
  verified_by         uuid REFERENCES users (id) ON DELETE RESTRICT,

  -- Set for a crossmatch performed AFTER an emergency uncrossmatched issue
  -- (FR-REQ-15). An incompatible retrospective result is an immediate incident.
  is_retrospective    boolean NOT NULL DEFAULT false,

  reagent_lot         text,
  notes               text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT compatibility_phase_results_object
    CHECK (jsonb_typeof(phase_results) = 'object'),
  CONSTRAINT compatibility_completed_attributed
    CHECK (outcome = 'pending'
           OR (performed_at IS NOT NULL AND performed_by IS NOT NULL)),
  -- SOD-2.
  CONSTRAINT compatibility_distinct_verifier
    CHECK (verified_by IS NULL OR performed_by IS NULL OR verified_by <> performed_by),
  CONSTRAINT compatibility_verification_complete
    CHECK (verification <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CONSTRAINT compatibility_verified_after_performed
    CHECK (verified_at IS NULL OR performed_at IS NULL OR verified_at >= performed_at),
  -- An incompatible or inconclusive result must be interpreted in words.
  CONSTRAINT compatibility_adverse_interpreted
    CHECK (outcome NOT IN ('incompatible', 'inconclusive')
           OR (interpretation IS NOT NULL AND length(btrim(interpretation)) >= 10)),
  CONSTRAINT compatibility_groups_paired
    CHECK ((patient_abo IS NULL) = (patient_rh IS NULL)
           AND (unit_abo IS NULL) = (unit_rh IS NULL))
);

-- One live crossmatch per (unit, patient, request). A repeat test supersedes
-- via amendment rather than inserting a second live row.
CREATE UNIQUE INDEX compatibility_live_key
  ON compatibility_tests (blood_unit_id, patient_id, request_id)
  WHERE verification <> 'amended';

CREATE INDEX compatibility_patient_idx ON compatibility_tests (patient_id, created_at DESC);
CREATE INDEX compatibility_unit_idx    ON compatibility_tests (blood_unit_id);
CREATE INDEX compatibility_request_idx ON compatibility_tests (request_id);
CREATE INDEX compatibility_awaiting_verification_idx
  ON compatibility_tests (facility_id, performed_at)
  WHERE verification = 'unverified' AND outcome <> 'pending';
CREATE INDEX compatibility_retrospective_idx
  ON compatibility_tests (facility_id, created_at DESC) WHERE is_retrospective;

COMMENT ON TABLE compatibility_tests IS
  'Crossmatch records. A result may support a reservation only once it is '
  'verified by a second person (FR-REQ-09, SOD-2).';

-- ---------------------------------------------------------------------------
-- reservations
-- SI-3 lives here: the partial unique index below makes a double active
-- reservation impossible at the storage layer, independent of application code.
-- ---------------------------------------------------------------------------
CREATE TABLE reservations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  request_id          uuid NOT NULL REFERENCES blood_requests (id) ON DELETE RESTRICT,
  request_item_id     uuid REFERENCES blood_request_items (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,

  -- The crossmatch that justifies this reservation. NULL only for an emergency
  -- uncrossmatched reservation, which must then be flagged below.
  compatibility_test_id uuid REFERENCES compatibility_tests (id) ON DELETE RESTRICT,
  is_emergency_uncrossmatched boolean NOT NULL DEFAULT false,

  status              reservation_status NOT NULL DEFAULT 'active',

  reserved_at         timestamptz NOT NULL DEFAULT now(),
  reserved_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  expires_at          timestamptz NOT NULL,

  extended_count      integer NOT NULL DEFAULT 0,
  last_extended_at    timestamptz,
  last_extended_by    uuid REFERENCES users (id) ON DELETE RESTRICT,
  extension_reason    text,

  released_at         timestamptz,
  released_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  release_reason      text,
  -- True when the reservation lapsed on its own (FR-REQ-11) rather than being
  -- cancelled by a person.
  released_by_system  boolean NOT NULL DEFAULT false,

  consumed_at         timestamptz,
  issuance_id         uuid,   -- FK added later in this file

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT reservations_expiry_after_reserved
    CHECK (expires_at > reserved_at),
  CONSTRAINT reservations_extended_count_nonneg
    CHECK (extended_count >= 0),
  CONSTRAINT reservations_extension_reasoned
    CHECK (extended_count = 0
           OR (last_extended_at IS NOT NULL AND last_extended_by IS NOT NULL
               AND extension_reason IS NOT NULL)),
  -- A reservation must rest on a crossmatch, unless explicitly flagged as an
  -- emergency uncrossmatched hold (FR-REQ-15). It can never be neither.
  CONSTRAINT reservations_basis_present
    CHECK (compatibility_test_id IS NOT NULL OR is_emergency_uncrossmatched),
  CONSTRAINT reservations_consumed_has_issuance
    CHECK ((status = 'consumed') = (consumed_at IS NOT NULL)),
  CONSTRAINT reservations_terminal_states
    CHECK (status = 'active' OR released_at IS NOT NULL OR consumed_at IS NOT NULL)
);

-- ===> SI-3. The single most important index in the schema. <===
-- At most one active reservation per unit, enforced by PostgreSQL. Holds even
-- if a future code path forgets to take the row lock first.
CREATE UNIQUE INDEX reservations_one_active_per_unit
  ON reservations (blood_unit_id) WHERE status = 'active';

CREATE INDEX reservations_request_idx ON reservations (request_id);
CREATE INDEX reservations_patient_idx ON reservations (patient_id);
CREATE INDEX reservations_unit_idx    ON reservations (blood_unit_id);
-- The expiry sweep reads exactly this index (FR-REQ-11).
CREATE INDEX reservations_expiry_sweep_idx
  ON reservations (expires_at) WHERE status = 'active';
CREATE INDEX reservations_emergency_idx
  ON reservations (facility_id, reserved_at DESC) WHERE is_emergency_uncrossmatched;

COMMENT ON INDEX reservations_one_active_per_unit IS
  'Enforces SI-3 (at most one active reservation per unit) at the storage '
  'layer. A concurrent double reservation fails here with a unique violation, '
  'which the API maps to RESERVATION_CONFLICT.';

-- ---------------------------------------------------------------------------
-- issuances
-- The handover event. SI-7 (issuer <> checker) is a CHECK constraint.
-- ---------------------------------------------------------------------------
CREATE TABLE issuances (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  request_id          uuid NOT NULL REFERENCES blood_requests (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,
  hospital_id         uuid NOT NULL REFERENCES hospitals (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  status              issuance_status NOT NULL DEFAULT 'issued',
  basis               issue_basis NOT NULL DEFAULT 'crossmatched',

  -- --- Authorisation (FR-REQ-12) ------------------------------------------
  authorised_at       timestamptz NOT NULL,
  authorised_by       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- --- The two-person check (FR-REQ-14, SI-7) -----------------------------
  issued_at           timestamptz NOT NULL DEFAULT now(),
  issued_by           uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  checked_by          uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- --- Emergency pathway (FR-REQ-15) --------------------------------------
  emergency_authorised_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  emergency_reason    text,
  quality_review_id   uuid,

  -- --- Transport ----------------------------------------------------------
  collected_by_name   text NOT NULL,
  collected_by_id_ref text,
  destination         text NOT NULL,
  transport_container text,
  departed_at         timestamptz,
  expected_transfusion_at timestamptz,

  -- --- Receipt (FR-HSP-11) ------------------------------------------------
  receipt_confirmed_at timestamptz,
  receipt_confirmed_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  receipt_note        text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT issuances_reference_format
    CHECK (reference ~ '^ISS-[0-9]{4}-[0-9]{6,10}$'),

  -- ===> SI-7. The independent checker must be a different person. <===
  CONSTRAINT issuances_distinct_checker
    CHECK (checked_by <> issued_by),

  CONSTRAINT issuances_authorised_before_issued
    CHECK (authorised_at <= issued_at),
  CONSTRAINT issuances_collector_named
    CHECK (length(btrim(collected_by_name)) >= 3),
  CONSTRAINT issuances_destination_named
    CHECK (length(btrim(destination)) >= 2),

  -- An emergency uncrossmatched issue must name its authoriser and give a
  -- substantive reason. Both, or neither.
  CONSTRAINT issuances_emergency_complete
    CHECK (basis <> 'emergency_uncrossmatched'
           OR (emergency_authorised_by IS NOT NULL
               AND emergency_reason IS NOT NULL
               AND length(btrim(emergency_reason)) >= 20)),
  CONSTRAINT issuances_emergency_fields_paired
    CHECK ((emergency_authorised_by IS NULL) = (emergency_reason IS NULL)),
  CONSTRAINT issuances_emergency_only_when_emergency
    CHECK (emergency_authorised_by IS NULL OR basis = 'emergency_uncrossmatched'),

  CONSTRAINT issuances_receipt_paired
    CHECK ((receipt_confirmed_at IS NULL) = (receipt_confirmed_by IS NULL)),
  CONSTRAINT issuances_receipt_after_issue
    CHECK (receipt_confirmed_at IS NULL OR receipt_confirmed_at >= issued_at)
);

CREATE UNIQUE INDEX issuances_reference_key ON issuances (reference);
CREATE INDEX issuances_request_idx  ON issuances (request_id);
CREATE INDEX issuances_patient_idx  ON issuances (patient_id, issued_at DESC);
CREATE INDEX issuances_hospital_idx ON issuances (hospital_id, issued_at DESC);
CREATE INDEX issuances_facility_idx ON issuances (facility_id, issued_at DESC);
-- Emergency issues awaiting retrospective review.
CREATE INDEX issuances_emergency_review_idx
  ON issuances (facility_id, issued_at DESC)
  WHERE basis = 'emergency_uncrossmatched';
CREATE INDEX issuances_awaiting_receipt_idx
  ON issuances (facility_id, issued_at) WHERE receipt_confirmed_at IS NULL;

COMMENT ON CONSTRAINT issuances_distinct_checker ON issuances IS
  'SI-7. The independent check is the last barrier before a bag leaves the '
  'building; one person cannot perform both halves of it.';

ALTER TABLE reservations
  ADD CONSTRAINT reservations_issuance_fkey
    FOREIGN KEY (issuance_id) REFERENCES issuances (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- issuance_units
-- The bags in one issue. Each line records the gate re-validation performed at
-- the moment of issue, and the scan that confirmed the bag's identity.
-- ---------------------------------------------------------------------------
CREATE TABLE issuance_units (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuance_id         uuid NOT NULL REFERENCES issuances (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  reservation_id      uuid REFERENCES reservations (id) ON DELETE RESTRICT,
  request_item_id     uuid REFERENCES blood_request_items (id) ON DELETE RESTRICT,

  -- Snapshot at the instant of issue. Lets an investigation answer "what did
  -- the system believe when this bag went out?" without re-deriving it.
  unit_status_at_issue unit_status NOT NULL,
  expires_at_at_issue  timestamptz NOT NULL,
  gate_checks          jsonb NOT NULL,

  -- Barcode evidence (FR-BAR-05). A manual entry must be reasoned.
  scanned_identifier  text,
  scan_method         text NOT NULL DEFAULT 'barcode',
  manual_entry_reason text,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT issuance_units_gate_checks_object CHECK (jsonb_typeof(gate_checks) = 'object'),
  CONSTRAINT issuance_units_scan_method
    CHECK (scan_method IN ('barcode', 'manual')),
  CONSTRAINT issuance_units_manual_reasoned
    CHECK (scan_method <> 'manual'
           OR (manual_entry_reason IS NOT NULL AND length(btrim(manual_entry_reason)) >= 10)),
  CONSTRAINT issuance_units_barcode_present
    CHECK (scan_method <> 'barcode' OR scanned_identifier IS NOT NULL),
  UNIQUE (issuance_id, blood_unit_id)
);

CREATE INDEX issuance_units_unit_idx ON issuance_units (blood_unit_id, created_at DESC);
CREATE INDEX issuance_units_issuance_idx ON issuance_units (issuance_id);

CREATE TRIGGER issuance_units_append_only
  BEFORE UPDATE OR DELETE ON issuance_units
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON COLUMN issuance_units.gate_checks IS
  'The full gate evaluation at the moment of issue: expiry, release state, '
  'reservation match, crossmatch verification, patient identity confirmation.';

-- ---------------------------------------------------------------------------
-- unit_returns
-- An unused issued unit coming back (FR-REQ-17). Whether it may rejoin stock
-- depends on documented cold-chain assessment, never on convenience.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_returns (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  issuance_id         uuid NOT NULL REFERENCES issuances (id) ON DELETE RESTRICT,

  returned_at         timestamptz NOT NULL DEFAULT now(),
  received_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  returned_by_name    text,

  -- Cold-chain assessment.
  minutes_out_of_storage integer,
  arrival_temperature_c  numeric(5,2),
  container_intact       boolean,
  segment_intact         boolean,
  visual_inspection_pass boolean,

  disposition         return_disposition NOT NULL DEFAULT 'pending_assessment',
  disposition_at      timestamptz,
  disposition_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  disposition_reason  text,
  discard_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT unit_returns_minutes_nonneg
    CHECK (minutes_out_of_storage IS NULL OR minutes_out_of_storage >= 0),
  CONSTRAINT unit_returns_disposition_complete
    CHECK (disposition = 'pending_assessment'
           OR (disposition_at IS NOT NULL AND disposition_by IS NOT NULL
               AND disposition_reason IS NOT NULL)),
  -- Returning a unit to stock requires every physical check to have passed.
  -- The system will not let a bag back into inventory on an incomplete
  -- assessment.
  CONSTRAINT unit_returns_back_to_stock_requires_checks
    CHECK (disposition <> 'back_to_stock'
           OR (container_intact IS TRUE AND segment_intact IS TRUE
               AND visual_inspection_pass IS TRUE)),
  CONSTRAINT unit_returns_discard_reasoned
    CHECK (disposition <> 'discard' OR discard_reason_code_id IS NOT NULL)
);

CREATE INDEX unit_returns_unit_idx ON unit_returns (blood_unit_id, returned_at DESC);
CREATE INDEX unit_returns_issuance_idx ON unit_returns (issuance_id);
CREATE INDEX unit_returns_pending_idx ON unit_returns (facility_id, returned_at)
  WHERE disposition = 'pending_assessment';

COMMENT ON CONSTRAINT unit_returns_back_to_stock_requires_checks ON unit_returns IS
  'A returned bag rejoins stock only on a complete, passing physical '
  'assessment. An unchecked return is discarded, not re-shelved.';

-- ---------------------------------------------------------------------------
-- transfusion_outcomes
-- What happened at the bedside, as reported (FR-REQ-18).
-- ---------------------------------------------------------------------------
CREATE TABLE transfusion_outcomes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  issuance_id         uuid NOT NULL REFERENCES issuances (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,

  result              transfusion_result NOT NULL,
  started_at          timestamptz,
  completed_at        timestamptz,
  volume_transfused_ml integer,

  -- Reported by the hospital through the portal, or recorded by blood bank
  -- staff from a telephoned report.
  reported_at         timestamptz NOT NULL DEFAULT now(),
  reported_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  administered_by_name text,
  notes               text,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT transfusion_outcomes_period
    CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at),
  CONSTRAINT transfusion_outcomes_volume
    CHECK (volume_transfused_ml IS NULL OR volume_transfused_ml BETWEEN 0 AND 1200),
  CONSTRAINT transfusion_outcomes_completed_has_times
    CHECK (result <> 'completed' OR (started_at IS NOT NULL AND completed_at IS NOT NULL)),
  UNIQUE (blood_unit_id, issuance_id)
);

CREATE INDEX transfusion_outcomes_patient_idx ON transfusion_outcomes (patient_id, reported_at DESC);
CREATE INDEX transfusion_outcomes_unit_idx ON transfusion_outcomes (blood_unit_id);
CREATE INDEX transfusion_outcomes_facility_idx ON transfusion_outcomes (facility_id, reported_at DESC);

-- ---------------------------------------------------------------------------
-- transfusion_reactions
-- Haemovigilance record. Investigation is mandatory before closure.
-- ---------------------------------------------------------------------------
CREATE TABLE transfusion_reactions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES patients (id) ON DELETE RESTRICT,
  issuance_id         uuid REFERENCES issuances (id) ON DELETE RESTRICT,
  blood_unit_id       uuid REFERENCES blood_units (id) ON DELETE RESTRICT,
  outcome_id          uuid REFERENCES transfusion_outcomes (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  reaction_type       text NOT NULL,
  severity            reaction_severity NOT NULL,
  onset_at            timestamptz NOT NULL,
  signs_and_symptoms  text NOT NULL,

  reported_at         timestamptz NOT NULL DEFAULT now(),
  reported_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  investigation_started_at timestamptz,
  investigated_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  investigation_findings text,
  imputability        text,
  corrective_action   text,
  closed_at           timestamptz,
  closed_by           uuid REFERENCES users (id) ON DELETE RESTRICT,

  -- Whether this triggered a donor look-back (FR-TST-08).
  triggered_lookback  boolean NOT NULL DEFAULT false,
  reportable_externally boolean NOT NULL DEFAULT false,
  reported_externally_at timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT transfusion_reactions_symptoms_described
    CHECK (length(btrim(signs_and_symptoms)) >= 10),
  CONSTRAINT transfusion_reactions_imputability
    CHECK (imputability IS NULL OR imputability IN
           ('definite', 'probable', 'possible', 'unlikely', 'excluded', 'not_assessable')),
  -- Closure requires findings, an imputability assessment and an action.
  CONSTRAINT transfusion_reactions_closure_complete
    CHECK (closed_at IS NULL
           OR (closed_by IS NOT NULL AND investigation_findings IS NOT NULL
               AND imputability IS NOT NULL AND corrective_action IS NOT NULL))
);

CREATE UNIQUE INDEX transfusion_reactions_reference_key
  ON transfusion_reactions (facility_id, reference);
CREATE INDEX transfusion_reactions_patient_idx ON transfusion_reactions (patient_id, onset_at DESC);
CREATE INDEX transfusion_reactions_unit_idx ON transfusion_reactions (blood_unit_id)
  WHERE blood_unit_id IS NOT NULL;
CREATE INDEX transfusion_reactions_open_idx
  ON transfusion_reactions (facility_id, onset_at DESC) WHERE closed_at IS NULL;
CREATE INDEX transfusion_reactions_severity_idx
  ON transfusion_reactions (facility_id, severity, onset_at DESC);

-- ---------------------------------------------------------------------------
-- Deferred FKs from inventory_movements (0006).
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_request_fkey
    FOREIGN KEY (request_id) REFERENCES blood_requests (id) ON DELETE SET NULL,
  ADD CONSTRAINT inventory_movements_reservation_fkey
    FOREIGN KEY (reservation_id) REFERENCES reservations (id) ON DELETE SET NULL,
  ADD CONSTRAINT inventory_movements_issuance_fkey
    FOREIGN KEY (issuance_id) REFERENCES issuances (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER patients_version BEFORE UPDATE ON patients
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER blood_requests_version BEFORE UPDATE ON blood_requests
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER blood_request_items_version BEFORE UPDATE ON blood_request_items
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER compatibility_tests_version BEFORE UPDATE ON compatibility_tests
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER reservations_version BEFORE UPDATE ON reservations
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER issuances_version BEFORE UPDATE ON issuances
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER transfusion_reactions_version BEFORE UPDATE ON transfusion_reactions
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();

-- Patient-to-hospital ownership is the basis of portal isolation; repointing it
-- would move a patient between hospitals' views.
CREATE TRIGGER patients_hospital_immutable
  BEFORE UPDATE ON patients
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change('hospital_id', 'patient_number');
