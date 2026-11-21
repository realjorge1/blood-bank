-- ============================================================================
-- 0005_testing_and_units.sql
-- Test results, blood units (physical bags), lineage, modifications, releases.
--
-- Terminology, fixed here and used throughout:
--   donation      the collection event (one donor, one DIN)
--   blood_product the CATALOGUE entry describing a component type (0003)
--   blood_unit    a PHYSICAL BAG derived from a donation, of one product type
--
-- The PRD's "blood component" maps to blood_products (the type) plus
-- blood_units (the instances). One donation yields 1..n units; each unit keeps
-- an immutable link to its parent donation (SI-9).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- test_results
-- One row per assay per subject. Covers donation screening and grouping,
-- patient grouping, and unit confirmatory testing, discriminated by
-- subject_kind with an exclusive-arc constraint.
--
-- Separation of duties (SOD-1): recorded_by <> verified_by, in a CHECK
-- constraint, so it holds even against direct SQL.
-- ---------------------------------------------------------------------------
CREATE TABLE test_results (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  test_definition_id  uuid NOT NULL REFERENCES test_definitions (id) ON DELETE RESTRICT,

  subject_kind        test_subject_kind NOT NULL,
  donation_id         uuid REFERENCES donations (id) ON DELETE RESTRICT,
  patient_id          uuid,   -- FK added in 0007 once patients exists
  blood_unit_id       uuid,   -- FK added later in this file

  -- Result. `outcome` is the interpretable value the release gate reads;
  -- `result_detail` carries assay-specific raw data (forward/reverse grouping
  -- reactions, optical density, titres) without forcing a column per assay.
  outcome             test_outcome NOT NULL DEFAULT 'pending',
  result_detail       jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Grouping results additionally populate these, so the release gate and the
  -- compatibility logic can read a typed value rather than parse JSON.
  abo_result          abo_group,
  rh_result           rh_factor,

  -- Assay traceability: a recalled reagent lot must be findable.
  assay_name          text,
  assay_lot           text,
  analyser_id         text,
  sample_received_at  timestamptz,
  tested_at           timestamptz,

  recorded_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  recorded_at         timestamptz,

  verification        verification_state NOT NULL DEFAULT 'unverified',
  verified_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  verified_at         timestamptz,

  -- Amendment of a verified result keeps the original visible: a new row
  -- supersedes the old, which is marked 'amended' and retained.
  supersedes_id       uuid REFERENCES test_results (id) ON DELETE RESTRICT,
  amendment_reason    text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT test_results_detail_object
    CHECK (jsonb_typeof(result_detail) = 'object'),

  -- Exactly one subject, matching subject_kind.
  CONSTRAINT test_results_subject_arc CHECK (
    (subject_kind = 'donation' AND donation_id IS NOT NULL AND patient_id IS NULL AND blood_unit_id IS NULL)
 OR (subject_kind = 'patient'  AND patient_id  IS NOT NULL AND donation_id IS NULL AND blood_unit_id IS NULL)
 OR (subject_kind = 'unit'     AND blood_unit_id IS NOT NULL AND donation_id IS NULL AND patient_id IS NULL)
  ),

  -- A result that is not pending must say who recorded it and when.
  CONSTRAINT test_results_recorded_complete
    CHECK (outcome = 'pending'
           OR (recorded_by IS NOT NULL AND recorded_at IS NOT NULL AND tested_at IS NOT NULL)),

  -- SOD-1: the verifier must be a different person from the recorder.
  CONSTRAINT test_results_distinct_verifier
    CHECK (verified_by IS NULL OR recorded_by IS NULL OR verified_by <> recorded_by),

  CONSTRAINT test_results_verification_complete
    CHECK (verification <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),

  CONSTRAINT test_results_verified_after_recorded
    CHECK (verified_at IS NULL OR recorded_at IS NULL OR verified_at >= recorded_at),

  CONSTRAINT test_results_amendment_reasoned
    CHECK (supersedes_id IS NULL
           OR (amendment_reason IS NOT NULL AND length(btrim(amendment_reason)) >= 10)),

  -- Grouping outcomes carry a typed ABO/Rh pair; other categories do not.
  CONSTRAINT test_results_group_paired
    CHECK ((abo_result IS NULL) = (rh_result IS NULL))
);

-- One live (non-superseded) result per assay per subject. An amendment inserts
-- a new row and points `supersedes_id` at the old one, which drops out of this
-- index because it has been superseded.
CREATE UNIQUE INDEX test_results_live_donation_key
  ON test_results (donation_id, test_definition_id)
  WHERE subject_kind = 'donation' AND verification <> 'amended';
CREATE UNIQUE INDEX test_results_live_patient_key
  ON test_results (patient_id, test_definition_id, COALESCE(sample_received_at, created_at))
  WHERE subject_kind = 'patient' AND verification <> 'amended';

CREATE INDEX test_results_donation_idx ON test_results (donation_id) WHERE donation_id IS NOT NULL;
CREATE INDEX test_results_patient_idx  ON test_results (patient_id)  WHERE patient_id IS NOT NULL;
CREATE INDEX test_results_unit_idx     ON test_results (blood_unit_id) WHERE blood_unit_id IS NOT NULL;
CREATE INDEX test_results_facility_idx ON test_results (facility_id, created_at DESC);
-- Work queue: results awaiting a second person's verification.
CREATE INDEX test_results_awaiting_verification_idx
  ON test_results (facility_id, recorded_at)
  WHERE verification = 'unverified' AND outcome <> 'pending';
-- Reagent lot recall lookup.
CREATE INDEX test_results_assay_lot_idx ON test_results (assay_lot) WHERE assay_lot IS NOT NULL;

COMMENT ON TABLE test_results IS
  'Laboratory results for donations, patients and units. recorded_by <> '
  'verified_by is a CHECK constraint, not merely application logic (SOD-1).';

-- ---------------------------------------------------------------------------
-- blood_units
-- A physical bag. This is the central inventory entity and the object every
-- safety invariant protects.
-- ---------------------------------------------------------------------------
CREATE TABLE blood_units (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  -- The scannable bag identifier: DIN + product code + division suffix.
  -- Globally unique, never reused. This is what is on the label and what the
  -- issuing officer scans.
  unit_number         text NOT NULL,

  -- Denormalised copy of the parent DIN. Present so that a look-back from a
  -- unit to its donation needs no join, and so the label can be reprinted from
  -- the unit row alone. Immutable, like the FK it mirrors.
  din                 text NOT NULL,

  -- IMMUTABLE after insert (SI-9): the traceability link to the collection.
  donation_id         uuid NOT NULL REFERENCES donations (id) ON DELETE RESTRICT,
  blood_product_id    uuid NOT NULL REFERENCES blood_products (id) ON DELETE RESTRICT,

  -- Split lineage: a paediatric aliquot or a divided unit points at the bag it
  -- came from. Pooled units use unit_parents (below) instead.
  parent_unit_id      uuid REFERENCES blood_units (id) ON DELETE RESTRICT,
  division_suffix     text,

  status              unit_status NOT NULL DEFAULT 'in_preparation',

  abo_group           abo_group,
  rh_factor           rh_factor,

  volume_ml           integer,
  -- Haematocrit / platelet yield etc., product-specific.
  quality_attributes  jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Special attributes a request may require (FR-REQ-02).
  is_irradiated       boolean NOT NULL DEFAULT false,
  is_leucodepleted    boolean NOT NULL DEFAULT false,
  is_washed           boolean NOT NULL DEFAULT false,
  is_cmv_negative     boolean,
  phenotype           jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Dates. collected_at is copied from the donation; expires_at is computed
  -- from the product's shelf life and anchor at preparation time and is the
  -- single value every expiry check reads.
  collected_at        timestamptz NOT NULL,
  prepared_at         timestamptz,
  expires_at          timestamptz NOT NULL,

  -- Current physical location. NULL while in preparation or in transit.
  location_id         uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,

  -- --- The release gate (SI-1) -------------------------------------------
  released_at         timestamptz,
  released_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  -- Snapshot of what was true at release, for the inspection record.
  release_checks      jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- --- Terminal / blocking states ----------------------------------------
  quarantined_at      timestamptz,
  quarantine_reason   text,

  recalled_at         timestamptz,
  recall_reason       text,

  discarded_at        timestamptz,
  discarded_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  discard_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,

  -- Issue counter. A unit may be issued more than once only if it was returned
  -- to stock in between (SI-5); the counter makes the history explicit and
  -- lets reporting distinguish a re-issue from a first issue.
  issue_count         integer NOT NULL DEFAULT 0,
  last_issued_at      timestamptz,

  -- Cumulative minutes outside controlled storage, accrued across issues and
  -- returns. Compared against blood_products.max_time_out_minutes when
  -- assessing a returned unit (FR-REQ-17).
  minutes_out_of_storage integer NOT NULL DEFAULT 0,

  label_printed_at    timestamptz,
  label_verified_at   timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  version             integer NOT NULL DEFAULT 1,

  -- DIN (14 chars incl. check character) + '-' + product code
  -- + optional '-' + division suffix. Kept in step with
  -- IDENTIFIER_PATTERNS.unit in packages/contracts/src/identifiers.ts.
  CONSTRAINT blood_units_number_format
    CHECK (unit_number ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$'),
  CONSTRAINT blood_units_volume_range
    CHECK (volume_ml IS NULL OR volume_ml BETWEEN 1 AND 1200),
  CONSTRAINT blood_units_expiry_after_collection
    CHECK (expires_at > collected_at),
  CONSTRAINT blood_units_group_paired
    CHECK ((abo_group IS NULL) = (rh_factor IS NULL)),
  CONSTRAINT blood_units_attrs_objects
    CHECK (jsonb_typeof(quality_attributes) = 'object'
           AND jsonb_typeof(phenotype) = 'object'
           AND jsonb_typeof(release_checks) = 'object'),
  CONSTRAINT blood_units_no_self_parent
    CHECK (parent_unit_id IS DISTINCT FROM id),
  CONSTRAINT blood_units_counters_nonneg
    CHECK (issue_count >= 0 AND minutes_out_of_storage >= 0),

  -- SI-1, structural half: a unit can never be in an issuable state without a
  -- recorded release. The fuller gate (every mandatory test verified and
  -- non-blocking) is enforced by trigger in 0010, because it requires a query.
  CONSTRAINT blood_units_issuable_requires_release
    CHECK (status NOT IN ('available', 'reserved', 'issued', 'transfused')
           OR (released_at IS NOT NULL AND released_by IS NOT NULL)),

  -- A released unit must have a confirmed group: an ungrouped bag is not
  -- issuable to anyone.
  CONSTRAINT blood_units_released_has_group
    CHECK (released_at IS NULL OR (abo_group IS NOT NULL AND rh_factor IS NOT NULL)),

  -- A released unit must have a verified label (FR-BAR-05 depends on it).
  CONSTRAINT blood_units_released_has_label
    CHECK (released_at IS NULL OR label_verified_at IS NOT NULL),

  -- Terminal states must carry their evidence.
  CONSTRAINT blood_units_discard_complete
    CHECK (status <> 'discarded'
           OR (discarded_at IS NOT NULL AND discarded_by IS NOT NULL
               AND discard_reason_code_id IS NOT NULL)),
  CONSTRAINT blood_units_quarantine_reasoned
    CHECK (status <> 'quarantined' OR quarantined_at IS NOT NULL),
  CONSTRAINT blood_units_recall_reasoned
    CHECK (status <> 'recalled'
           OR (recalled_at IS NOT NULL AND recall_reason IS NOT NULL
               AND length(btrim(recall_reason)) >= 10)),

  -- An issued unit must have been issued at least once; a never-issued unit
  -- cannot claim an issue timestamp.
  CONSTRAINT blood_units_issue_counter_agrees
    CHECK ((status IN ('issued', 'transfused') AND issue_count >= 1)
           OR status NOT IN ('issued', 'transfused')),
  CONSTRAINT blood_units_last_issued_paired
    CHECK ((issue_count = 0) = (last_issued_at IS NULL)),

  -- A unit in storage must be somewhere; one in transit or in preparation must
  -- not claim a shelf.
  CONSTRAINT blood_units_location_presence
    CHECK ((status IN ('in_transit', 'in_preparation', 'issued', 'transfused', 'discarded')
            OR location_id IS NOT NULL)
           AND (status NOT IN ('in_transit', 'issued', 'transfused') OR location_id IS NULL)),

  -- A division suffix only makes sense on a derived bag, and vice versa.
  CONSTRAINT blood_units_division_paired
    CHECK ((parent_unit_id IS NULL) = (division_suffix IS NULL))
);

CREATE UNIQUE INDEX blood_units_number_key ON blood_units (unit_number);
CREATE INDEX blood_units_donation_idx  ON blood_units (donation_id);
CREATE INDEX blood_units_din_idx       ON blood_units (din);
CREATE INDEX blood_units_parent_idx    ON blood_units (parent_unit_id) WHERE parent_unit_id IS NOT NULL;
CREATE INDEX blood_units_location_idx  ON blood_units (location_id) WHERE location_id IS NOT NULL;
CREATE INDEX blood_units_product_idx   ON blood_units (facility_id, blood_product_id, status);

-- The hot path. Availability and FEFO selection read exactly this index:
-- "available units of this product and group, soonest expiry first".
CREATE INDEX blood_units_available_idx
  ON blood_units (facility_id, blood_product_id, abo_group, rh_factor, expires_at)
  WHERE status = 'available';

-- Expiry sweep and expiry-horizon reporting.
CREATE INDEX blood_units_expiry_idx
  ON blood_units (facility_id, expires_at)
  WHERE status IN ('available', 'reserved', 'quarantined');

-- Work queue: units awaiting the release decision.
CREATE INDEX blood_units_pending_release_idx
  ON blood_units (facility_id, created_at)
  WHERE status = 'quarantined' AND released_at IS NULL;

COMMENT ON TABLE blood_units IS
  'Physical blood bags. The central inventory entity. Every safety invariant '
  'in the product is ultimately a statement about a row in this table.';
COMMENT ON COLUMN blood_units.expires_at IS
  'Computed at preparation from the product shelf life and anchor date. The '
  'single authoritative expiry value; all gates compare against it using '
  'server time, never client time (NFR-06).';
COMMENT ON COLUMN blood_units.release_checks IS
  'Immutable snapshot of the gate evaluation at release: which tests were '
  'verified, by whom, and the group comparison. Reproduces the release decision '
  'at inspection without re-deriving it from current data.';

-- The donation link and the identifiers are the traceability spine (SI-9).
CREATE TRIGGER blood_units_lineage_immutable
  BEFORE UPDATE ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change(
    'donation_id', 'unit_number', 'din', 'parent_unit_id', 'collected_at');

-- Deferred FK from test_results now that blood_units exists.
ALTER TABLE test_results
  ADD CONSTRAINT test_results_blood_unit_fkey
    FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- unit_parents
-- Many-to-many lineage for POOLED components (FR-CMP-08). A pool of five
-- platelet concentrates has five contributing donations, and a look-back on any
-- one of them must reach the pool and therefore its recipient.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_parents (
  child_unit_id   uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  parent_unit_id  uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,
  donation_id     uuid NOT NULL REFERENCES donations (id) ON DELETE RESTRICT,
  contributed_volume_ml integer,
  created_at      timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (child_unit_id, parent_unit_id),
  CONSTRAINT unit_parents_distinct CHECK (child_unit_id <> parent_unit_id),
  CONSTRAINT unit_parents_volume CHECK (contributed_volume_ml IS NULL OR contributed_volume_ml > 0)
);

CREATE INDEX unit_parents_parent_idx   ON unit_parents (parent_unit_id);
CREATE INDEX unit_parents_donation_idx ON unit_parents (donation_id);

CREATE TRIGGER unit_parents_append_only
  BEFORE UPDATE OR DELETE ON unit_parents
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON TABLE unit_parents IS
  'Pooled-component lineage. Append-only: a pool''s composition is a historical '
  'fact and must never be edited.';

-- ---------------------------------------------------------------------------
-- unit_modifications
-- Irradiation, leucodepletion, washing, volume reduction, splitting, relabel
-- (FR-CMP-06). A modification may shorten expiry, so the before/after expiry is
-- recorded explicitly.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_modifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  kind                unit_modification_kind NOT NULL,
  performed_at        timestamptz NOT NULL DEFAULT now(),
  performed_by        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  equipment_id        text,
  method              text,
  parameters          jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- The product code and expiry may both change; both sides are recorded.
  product_before_id   uuid REFERENCES blood_products (id) ON DELETE RESTRICT,
  product_after_id    uuid REFERENCES blood_products (id) ON DELETE RESTRICT,
  expires_at_before   timestamptz,
  expires_at_after    timestamptz,

  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT unit_modifications_params_object
    CHECK (jsonb_typeof(parameters) = 'object'),
  -- A modification must never extend shelf life.
  CONSTRAINT unit_modifications_no_expiry_extension
    CHECK (expires_at_before IS NULL OR expires_at_after IS NULL
           OR expires_at_after <= expires_at_before)
);

CREATE INDEX unit_modifications_unit_idx ON unit_modifications (blood_unit_id, performed_at DESC);
CREATE INDEX unit_modifications_facility_idx ON unit_modifications (facility_id, performed_at DESC);

CREATE TRIGGER unit_modifications_append_only
  BEFORE UPDATE OR DELETE ON unit_modifications
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON CONSTRAINT unit_modifications_no_expiry_extension ON unit_modifications IS
  'Processing can only shorten shelf life. A modification that appears to '
  'extend expiry is a data-entry error or a misconfigured product, and is '
  'rejected rather than stored.';

-- ---------------------------------------------------------------------------
-- unit_releases
-- The release decision, recorded as its own event rather than only as columns
-- on blood_units, so that a release, a quarantine and a re-release form a
-- readable history (FR-INV-09).
-- ---------------------------------------------------------------------------
CREATE TABLE unit_releases (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  released_at         timestamptz NOT NULL DEFAULT now(),
  released_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- The gate evaluation, as it stood. Enumerates every mandatory test, its
  -- outcome, its verifier, and the donor-group comparison.
  checks              jsonb NOT NULL,

  -- Populated when the release followed a quality decision on an otherwise
  -- blocking result (FR-TST-04). Its presence raises a quality review.
  override_reason     text,
  override_authorised_by uuid REFERENCES users (id) ON DELETE RESTRICT,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT unit_releases_checks_object CHECK (jsonb_typeof(checks) = 'object'),
  CONSTRAINT unit_releases_override_paired
    CHECK ((override_reason IS NULL) = (override_authorised_by IS NULL)),
  CONSTRAINT unit_releases_override_reasoned
    CHECK (override_reason IS NULL OR length(btrim(override_reason)) >= 20),
  -- An override must be authorised by someone other than the releaser.
  CONSTRAINT unit_releases_override_distinct_actor
    CHECK (override_authorised_by IS NULL OR override_authorised_by <> released_by)
);

CREATE INDEX unit_releases_unit_idx ON unit_releases (blood_unit_id, released_at DESC);
CREATE INDEX unit_releases_facility_idx ON unit_releases (facility_id, released_at DESC);
CREATE INDEX unit_releases_override_idx ON unit_releases (facility_id, released_at DESC)
  WHERE override_reason IS NOT NULL;

CREATE TRIGGER unit_releases_append_only
  BEFORE UPDATE OR DELETE ON unit_releases
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- unit_discards
-- Request/approve pair, so SOD-6 (requester <> approver above threshold) is
-- expressible and auditable.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_discards (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  reason_code_id      uuid NOT NULL REFERENCES reason_codes (id) ON DELETE RESTRICT,
  reason_detail       text,

  requested_at        timestamptz NOT NULL DEFAULT now(),
  requested_by        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  approved_at         timestamptz,
  approved_by         uuid REFERENCES users (id) ON DELETE RESTRICT,

  rejected_at         timestamptz,
  rejected_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  rejection_reason    text,

  -- Physical disposal record.
  disposed_at         timestamptz,
  disposal_method     text,
  disposal_witnessed_by uuid REFERENCES users (id) ON DELETE RESTRICT,

  created_at          timestamptz NOT NULL DEFAULT now(),

  -- SOD-6: an approver must differ from the requester.
  CONSTRAINT unit_discards_distinct_approver
    CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT unit_discards_approval_paired
    CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CONSTRAINT unit_discards_rejection_complete
    CHECK (rejected_at IS NULL OR (rejected_by IS NOT NULL AND rejection_reason IS NOT NULL)),
  -- Not both approved and rejected.
  CONSTRAINT unit_discards_single_outcome
    CHECK (approved_at IS NULL OR rejected_at IS NULL),
  -- Disposal only after approval.
  CONSTRAINT unit_discards_disposal_after_approval
    CHECK (disposed_at IS NULL OR approved_at IS NOT NULL)
);

CREATE UNIQUE INDEX unit_discards_open_per_unit
  ON unit_discards (blood_unit_id)
  WHERE approved_at IS NULL AND rejected_at IS NULL;
CREATE INDEX unit_discards_unit_idx ON unit_discards (blood_unit_id);
CREATE INDEX unit_discards_facility_idx ON unit_discards (facility_id, requested_at DESC);
CREATE INDEX unit_discards_pending_idx ON unit_discards (facility_id, requested_at)
  WHERE approved_at IS NULL AND rejected_at IS NULL;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER test_results_version BEFORE UPDATE ON test_results
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER blood_units_version BEFORE UPDATE ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
