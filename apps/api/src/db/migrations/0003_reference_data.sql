-- ============================================================================
-- 0003_reference_data.sql
-- Per-facility catalogues: products, storage, assays, panels, reason codes.
--
-- These are TABLES rather than enums because a facility must be able to add a
-- product or an assay without a code deployment. They are nonetheless
-- safety-relevant, so editing them requires facility:product:manage /
-- facility:testpanel:manage, held only by bb_admin and quality_officer.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- blood_products
-- The component catalogue: what kinds of bag this facility produces, how long
-- each lasts, and how it must be stored. This is where shelf life lives — it is
-- a clinical safety parameter, not a code constant.
-- ---------------------------------------------------------------------------
CREATE TABLE blood_products (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id           uuid NOT NULL REFERENCES facilities (id) ON DELETE CASCADE,

  -- Local product code, e.g. 'RBC-LR'. Where ISBT 128 is in use, the
  -- corresponding 8-character product description code is recorded alongside.
  code                  text NOT NULL,
  isbt128_product_code  text,
  name                  text NOT NULL,
  component             component_class NOT NULL,

  -- Shelf life and the date it is measured from. Red cells run from collection;
  -- several processed components run from the time of processing, and getting
  -- this wrong produces a wrong expiry date, so it is explicit.
  shelf_life_hours      integer NOT NULL,
  expiry_anchor         text NOT NULL DEFAULT 'collection',

  -- Storage envelope, in hundredths of a degree Celsius to avoid floats.
  storage_temp_min_c    numeric(5,2) NOT NULL,
  storage_temp_max_c    numeric(5,2) NOT NULL,

  -- Nominal volume and tolerance, millilitres.
  nominal_volume_ml     integer,
  volume_tolerance_ml   integer,

  requires_irradiation  boolean NOT NULL DEFAULT false,
  requires_leucodepletion boolean NOT NULL DEFAULT false,
  -- Time out of controlled storage after which the unit may not be returned
  -- to stock (the classic "30-minute rule" for red cells).
  max_time_out_minutes  integer,

  is_active             boolean NOT NULL DEFAULT true,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  version               integer NOT NULL DEFAULT 1,

  -- Alphanumeric only, deliberately: the product code is embedded in the unit
  -- identifier, where '-' is the field separator. Permitting a hyphen here
  -- would make 'DIN-RBC-LR' ambiguous between product 'RBC-LR' and product
  -- 'RBC' division 'LR'.
  CONSTRAINT blood_products_code_format   CHECK (code ~ '^[A-Z0-9]{2,24}$'),
  CONSTRAINT blood_products_shelf_life    CHECK (shelf_life_hours BETWEEN 1 AND 87600),
  CONSTRAINT blood_products_anchor        CHECK (expiry_anchor IN ('collection', 'processing', 'irradiation')),
  CONSTRAINT blood_products_temp_ordered  CHECK (storage_temp_max_c >= storage_temp_min_c),
  CONSTRAINT blood_products_temp_range    CHECK (storage_temp_min_c >= -100 AND storage_temp_max_c <= 50),
  CONSTRAINT blood_products_volume        CHECK (nominal_volume_ml IS NULL OR nominal_volume_ml BETWEEN 1 AND 2000),
  CONSTRAINT blood_products_isbt_format   CHECK (isbt128_product_code IS NULL OR isbt128_product_code ~ '^[A-Z0-9]{5,8}$'),
  CONSTRAINT blood_products_time_out      CHECK (max_time_out_minutes IS NULL OR max_time_out_minutes BETWEEN 1 AND 1440)
);

CREATE UNIQUE INDEX blood_products_facility_code_key ON blood_products (facility_id, code);
CREATE INDEX blood_products_component_idx ON blood_products (facility_id, component) WHERE is_active;

COMMENT ON COLUMN blood_products.shelf_life_hours IS
  'Hours from expiry_anchor. Hours rather than days because platelet and '
  'thawed-plasma expiry is specified to the hour.';

-- ---------------------------------------------------------------------------
-- storage_locations
-- Self-referencing hierarchy: site -> room -> device -> shelf -> position.
-- Every unit sits at a leaf. `path` is the materialised ancestry, maintained
-- by trigger, so "everything inside fridge 3" is one indexed prefix query.
-- ---------------------------------------------------------------------------
CREATE TABLE storage_locations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id   uuid NOT NULL REFERENCES facilities (id) ON DELETE CASCADE,
  parent_id     uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,

  kind          location_kind NOT NULL,
  code          text NOT NULL,
  name          text NOT NULL,

  -- Materialised ancestry, '/'-delimited codes. Maintained by trigger (0010).
  path          text NOT NULL DEFAULT '',
  depth         integer NOT NULL DEFAULT 0,

  -- Device-specific attributes, present when kind = 'device'.
  device_kind          device_kind,
  temp_min_c           numeric(5,2),
  temp_max_c           numeric(5,2),
  -- Minutes without a reading before the device is flagged (FR-INV-06).
  monitoring_interval_minutes integer,
  asset_tag            text,
  capacity_units       integer,

  -- Quarantine stores are segregated: a unit in quarantine must physically sit
  -- in a location flagged as such, so the digital and physical states agree.
  is_quarantine_store  boolean NOT NULL DEFAULT false,
  is_active            boolean NOT NULL DEFAULT true,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1,

  CONSTRAINT storage_locations_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,31}$'),
  CONSTRAINT storage_locations_no_self_parent CHECK (parent_id IS DISTINCT FROM id),
  CONSTRAINT storage_locations_depth CHECK (depth BETWEEN 0 AND 5),
  -- Temperature envelope and monitoring interval belong to devices only.
  CONSTRAINT storage_locations_device_attrs
    CHECK (kind = 'device'
           OR (device_kind IS NULL AND temp_min_c IS NULL AND temp_max_c IS NULL
               AND monitoring_interval_minutes IS NULL)),
  -- A device must declare its acceptable range; cold-chain monitoring is
  -- impossible without one.
  CONSTRAINT storage_locations_device_has_range
    CHECK (kind <> 'device'
           OR (device_kind IS NOT NULL AND temp_min_c IS NOT NULL AND temp_max_c IS NOT NULL
               AND temp_max_c > temp_min_c)),
  CONSTRAINT storage_locations_capacity CHECK (capacity_units IS NULL OR capacity_units > 0)
);

CREATE UNIQUE INDEX storage_locations_facility_code_key ON storage_locations (facility_id, code);
CREATE INDEX storage_locations_parent_idx ON storage_locations (parent_id);
CREATE INDEX storage_locations_path_idx   ON storage_locations (facility_id, path text_pattern_ops);
CREATE INDEX storage_locations_device_idx ON storage_locations (facility_id, kind) WHERE kind = 'device' AND is_active;

-- ---------------------------------------------------------------------------
-- test_definitions
-- The assay catalogue. `is_mandatory_for_release` is the switch that makes a
-- test a release gate; `blocking_outcomes` lists the results that block.
-- ---------------------------------------------------------------------------
CREATE TABLE test_definitions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id              uuid NOT NULL REFERENCES facilities (id) ON DELETE CASCADE,

  code                     text NOT NULL,          -- 'HIV_AG_AB', 'ABO_RH', 'HBSAG'
  name                     text NOT NULL,
  category                 test_category NOT NULL,

  -- Applies to donations, patients or units.
  subject_kind             test_subject_kind NOT NULL DEFAULT 'donation',

  -- Gate flags. A test with is_mandatory_for_release = true must have a
  -- verified, non-blocking result before any unit from the donation is
  -- released (SI-1, FR-TST-07).
  is_mandatory_for_release boolean NOT NULL DEFAULT false,
  requires_verification    boolean NOT NULL DEFAULT true,
  blocking_outcomes        test_outcome[] NOT NULL
                             DEFAULT ARRAY['reactive','indeterminate','invalid','pending']::test_outcome[],

  -- Turnaround target, informational.
  target_turnaround_hours  integer,
  is_active                boolean NOT NULL DEFAULT true,

  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by               uuid REFERENCES users (id) ON DELETE SET NULL,
  version                  integer NOT NULL DEFAULT 1,

  CONSTRAINT test_definitions_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9_]{1,31}$'),
  CONSTRAINT test_definitions_blocking_nonempty
    CHECK (array_length(blocking_outcomes, 1) >= 1),
  CONSTRAINT test_definitions_turnaround
    CHECK (target_turnaround_hours IS NULL OR target_turnaround_hours BETWEEN 1 AND 720)
);

CREATE UNIQUE INDEX test_definitions_facility_code_key ON test_definitions (facility_id, code);
CREATE INDEX test_definitions_mandatory_idx
  ON test_definitions (facility_id) WHERE is_mandatory_for_release AND is_active;

COMMENT ON COLUMN test_definitions.blocking_outcomes IS
  'Outcomes that block release. Defaults deliberately include pending: an '
  'absent result blocks exactly as a reactive one does (FR-TST-07).';

-- ---------------------------------------------------------------------------
-- test_panel_members
-- Which assays are required for which donation type. This is the definition of
-- "mandatory panel" that the release gate reads.
-- ---------------------------------------------------------------------------
CREATE TABLE test_panel_members (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE CASCADE,
  test_definition_id  uuid NOT NULL REFERENCES test_definitions (id) ON DELETE CASCADE,
  donation_kind       donation_kind NOT NULL,
  is_required         boolean NOT NULL DEFAULT true,
  effective_from      date NOT NULL DEFAULT CURRENT_DATE,
  effective_to        date,

  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users (id) ON DELETE SET NULL,

  CONSTRAINT test_panel_members_period CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE UNIQUE INDEX test_panel_members_live_key
  ON test_panel_members (facility_id, test_definition_id, donation_kind)
  WHERE effective_to IS NULL;

COMMENT ON TABLE test_panel_members IS
  'Effective-dated panel composition. Historical donations are evaluated '
  'against the panel in force when they were collected, not today''s panel.';

-- ---------------------------------------------------------------------------
-- reason_codes
-- One catalogue for every structured reason in the system (deferral, discard,
-- rejection, override, sample rejection). Keeps reporting consistent: "why do
-- we waste units?" is answerable because the answer is a foreign key.
-- ---------------------------------------------------------------------------
CREATE TABLE reason_codes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id   uuid REFERENCES facilities (id) ON DELETE CASCADE,

  domain        text NOT NULL,
  code          text NOT NULL,
  label         text NOT NULL,
  description   text,

  -- For deferral reasons: how long, and whether permanent.
  deferral_kind     deferral_kind,
  deferral_days     integer,

  -- Discard reasons roll up to a wastage category for reporting (FR-RPT-04).
  wastage_category  text,

  requires_detail   boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        integer NOT NULL DEFAULT 100,

  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT reason_codes_domain CHECK (domain IN (
    'donor_deferral', 'donation_discard', 'unit_discard', 'request_rejection',
    'request_cancellation', 'sample_rejection', 'override', 'return_discard',
    'count_variance', 'recall'
  )),
  CONSTRAINT reason_codes_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9_]{1,39}$'),
  CONSTRAINT reason_codes_deferral_attrs
    CHECK (domain = 'donor_deferral' OR (deferral_kind IS NULL AND deferral_days IS NULL)),
  -- A temporary deferral needs a duration; a permanent one must not have one.
  CONSTRAINT reason_codes_deferral_duration
    CHECK (deferral_kind IS DISTINCT FROM 'temporary' OR deferral_days IS NOT NULL),
  CONSTRAINT reason_codes_permanent_no_duration
    CHECK (deferral_kind IS DISTINCT FROM 'permanent' OR deferral_days IS NULL),
  CONSTRAINT reason_codes_deferral_days_sane
    CHECK (deferral_days IS NULL OR deferral_days BETWEEN 1 AND 36500),
  CONSTRAINT reason_codes_wastage_attrs
    CHECK (wastage_category IS NULL OR domain IN ('unit_discard', 'donation_discard', 'return_discard'))
);

-- facility_id IS NULL means a system-wide reason shared by all facilities.
CREATE UNIQUE INDEX reason_codes_scoped_key
  ON reason_codes (COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::uuid), domain, code);
CREATE INDEX reason_codes_domain_idx ON reason_codes (domain) WHERE is_active;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER blood_products_version BEFORE UPDATE ON blood_products
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER storage_locations_version BEFORE UPDATE ON storage_locations
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER test_definitions_version BEFORE UPDATE ON test_definitions
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
