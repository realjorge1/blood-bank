-- ============================================================================
-- 0004_donors_and_donations.sql
-- Donors, deferrals, pre-donation screening, collection sessions, donations.
--
-- Traceability requirement SI-8: a donation has exactly one donor and the link
-- is immutable. Enforced by NOT NULL + FK + an immutability trigger, so no
-- future code path or manual correction can repoint a donation to a different
-- donor and silently break a look-back chain.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- donors
-- Identifying attributes are held as application-encrypted bytea. The columns
-- used for searching are deterministic blind indexes (HMAC of the normalised
-- value), which permit exact-match lookup without storing or exposing the
-- plaintext to SQL, log output or a database backup reader.
-- ---------------------------------------------------------------------------
CREATE TABLE donors (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id           uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  -- Permanent, never reused, human-readable: '<FACILITY>-D-000123' (FR-DNR-01).
  donor_number          text NOT NULL,

  kind                  donor_kind NOT NULL DEFAULT 'voluntary',
  status                donor_status NOT NULL DEFAULT 'active',

  -- --- Identifying attributes (PII, column-encrypted) --------------------
  given_name_enc        bytea NOT NULL,
  family_name_enc       bytea NOT NULL,
  national_id_enc       bytea,
  phone_enc             bytea,
  email_enc             bytea,
  address_enc           bytea,

  -- --- Blind indexes for exact-match search ------------------------------
  national_id_bidx      bytea,
  phone_bidx            bytea,
  -- Coarse name index for duplicate detection (FR-DNR-02): HMAC of
  -- (soundex(family) || first initial || birth year). Collides deliberately,
  -- which is what makes it useful for "possible duplicate" warnings.
  identity_bidx         bytea,

  -- --- Non-identifying demographics --------------------------------------
  date_of_birth         date NOT NULL,
  sex_at_birth          sex_at_birth NOT NULL,
  occupation            text,

  -- Historical group, from previous donations. Distinct from the group
  -- determined for any individual donation (FR-DNR-04); a mismatch between the
  -- two is a blocking discrepancy, not an update to this field.
  historical_abo        abo_group,
  historical_rh         rh_factor,
  historical_group_confirmed_at timestamptz,

  -- --- Consent (FR-DNR-03) ------------------------------------------------
  consent_version       text,
  consent_given_at      timestamptz,
  consent_withdrawn_at  timestamptz,

  first_donation_date   date,
  last_donation_date    date,
  lifetime_donations    integer NOT NULL DEFAULT 0,

  -- Derived from the last donation plus the interval rule for its type, and
  -- from any active deferral. Maintained by the application; indexed for
  -- recruitment queries (FR-DNR-09).
  eligible_from         date,

  notes                 text,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  version               integer NOT NULL DEFAULT 1,

  CONSTRAINT donors_number_format
    CHECK (donor_number ~ '^[A-Z0-9]{3,12}-D-[0-9]{6,10}$'),
  -- A fixed lower bound only. "Not in the future" and the minimum donor age
  -- are validated by the application, deliberately: a CHECK containing
  -- CURRENT_DATE is not IMMUTABLE, so an existing valid row could fail
  -- validation on a later pg_restore and block the recovery.
  CONSTRAINT donors_dob_sane
    CHECK (date_of_birth > DATE '1900-01-01' AND date_of_birth < DATE '2100-01-01'),
  CONSTRAINT donors_lifetime_nonneg
    CHECK (lifetime_donations >= 0),
  CONSTRAINT donors_donation_dates_ordered
    CHECK (first_donation_date IS NULL OR last_donation_date IS NULL
           OR last_donation_date >= first_donation_date),
  -- A full ABO/Rh pair, or neither.
  CONSTRAINT donors_historical_group_paired
    CHECK ((historical_abo IS NULL) = (historical_rh IS NULL)),
  CONSTRAINT donors_consent_order
    CHECK (consent_withdrawn_at IS NULL OR consent_given_at IS NULL
           OR consent_withdrawn_at >= consent_given_at)
);

CREATE UNIQUE INDEX donors_number_key ON donors (donor_number);
CREATE UNIQUE INDEX donors_national_id_key
  ON donors (facility_id, national_id_bidx) WHERE national_id_bidx IS NOT NULL;
CREATE INDEX donors_identity_bidx_idx ON donors (facility_id, identity_bidx)
  WHERE identity_bidx IS NOT NULL;
CREATE INDEX donors_phone_bidx_idx ON donors (facility_id, phone_bidx)
  WHERE phone_bidx IS NOT NULL;
CREATE INDEX donors_eligible_idx ON donors (facility_id, eligible_from)
  WHERE status = 'active';
CREATE INDEX donors_group_idx ON donors (facility_id, historical_abo, historical_rh)
  WHERE status = 'active';

COMMENT ON TABLE donors IS
  'Donor master record. Identifying attributes are encrypted at the column '
  'level; search uses deterministic blind indexes so plaintext never reaches SQL.';
COMMENT ON COLUMN donors.identity_bidx IS
  'Deliberately lossy identity fingerprint for duplicate detection (FR-DNR-02). '
  'Candidates are surfaced to an operator; records are never auto-merged.';

-- ---------------------------------------------------------------------------
-- donor_deferrals
-- Overlapping deferrals are legitimate (two independent reasons), so no
-- exclusion constraint. "Is this donor currently deferred?" is a query over
-- the active partial index.
-- ---------------------------------------------------------------------------
CREATE TABLE donor_deferrals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  donor_id        uuid NOT NULL REFERENCES donors (id) ON DELETE RESTRICT,

  kind            deferral_kind NOT NULL,
  reason_code_id  uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  reason_detail   text,

  starts_on       date NOT NULL DEFAULT CURRENT_DATE,
  -- NULL for a permanent deferral.
  ends_on         date,

  deferred_by     uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- A deferral may be lifted early by an authorised user, with a reason.
  lifted_at       timestamptz,
  lifted_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  lift_reason     text,

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT donor_deferrals_period
    CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT donor_deferrals_permanent_open_ended
    CHECK (kind <> 'permanent' OR ends_on IS NULL),
  CONSTRAINT donor_deferrals_temporary_bounded
    CHECK (kind <> 'temporary' OR ends_on IS NOT NULL),
  CONSTRAINT donor_deferrals_lift_reasoned
    CHECK (lifted_at IS NULL
           OR (lifted_by IS NOT NULL AND lift_reason IS NOT NULL
               AND length(btrim(lift_reason)) >= 10))
);

CREATE INDEX donor_deferrals_active_idx
  ON donor_deferrals (donor_id, starts_on, ends_on) WHERE lifted_at IS NULL;
CREATE INDEX donor_deferrals_facility_idx ON donor_deferrals (facility_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- donor_screenings
-- Pre-donation assessment (FR-DNR-05). One row per attendance, whether or not
-- a donation followed — a screening that ends in deferral is a record we must
-- keep.
-- ---------------------------------------------------------------------------
CREATE TABLE donor_screenings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  donor_id            uuid NOT NULL REFERENCES donors (id) ON DELETE RESTRICT,

  screened_at         timestamptz NOT NULL DEFAULT now(),
  screened_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- Questionnaire version and answers. JSONB because the questionnaire changes
  -- over time and historical answers must remain exactly as given.
  questionnaire_version text NOT NULL,
  questionnaire_answers jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Vitals. Integers / fixed-point; no floats in clinical measurements.
  haemoglobin_g_dl    numeric(4,1),
  weight_kg           numeric(5,1),
  temperature_c       numeric(4,1),
  pulse_bpm           integer,
  bp_systolic         integer,
  bp_diastolic        integer,

  -- Outcome of the screening itself.
  passed              boolean NOT NULL,
  failure_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  notes               text,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT donor_screenings_answers_object
    CHECK (jsonb_typeof(questionnaire_answers) = 'object'),
  CONSTRAINT donor_screenings_hb_range
    CHECK (haemoglobin_g_dl IS NULL OR haemoglobin_g_dl BETWEEN 3.0 AND 25.0),
  CONSTRAINT donor_screenings_weight_range
    CHECK (weight_kg IS NULL OR weight_kg BETWEEN 20.0 AND 400.0),
  CONSTRAINT donor_screenings_temp_range
    CHECK (temperature_c IS NULL OR temperature_c BETWEEN 30.0 AND 45.0),
  CONSTRAINT donor_screenings_pulse_range
    CHECK (pulse_bpm IS NULL OR pulse_bpm BETWEEN 20 AND 250),
  CONSTRAINT donor_screenings_bp_range
    CHECK ((bp_systolic IS NULL OR bp_systolic BETWEEN 50 AND 300)
           AND (bp_diastolic IS NULL OR bp_diastolic BETWEEN 20 AND 200)),
  CONSTRAINT donor_screenings_bp_ordered
    CHECK (bp_systolic IS NULL OR bp_diastolic IS NULL OR bp_systolic > bp_diastolic),
  -- A failed screening must say why.
  CONSTRAINT donor_screenings_failure_reasoned
    CHECK (passed OR failure_reason_code_id IS NOT NULL)
);

CREATE INDEX donor_screenings_donor_idx ON donor_screenings (donor_id, screened_at DESC);
CREATE INDEX donor_screenings_facility_idx ON donor_screenings (facility_id, screened_at DESC);

-- ---------------------------------------------------------------------------
-- collection_sessions
-- Groups donations collected together: a fixed-site clinic day or a mobile
-- drive (FR-DON-07).
-- ---------------------------------------------------------------------------
CREATE TABLE collection_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  code            text NOT NULL,
  name            text NOT NULL,
  is_mobile       boolean NOT NULL DEFAULT false,
  venue           text,

  started_at      timestamptz NOT NULL,
  ended_at        timestamptz,

  supervised_by   uuid REFERENCES users (id) ON DELETE RESTRICT,
  target_donations integer,
  notes           text,

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  version         integer NOT NULL DEFAULT 1,

  CONSTRAINT collection_sessions_period CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT collection_sessions_target CHECK (target_donations IS NULL OR target_donations > 0),
  CONSTRAINT collection_sessions_mobile_venue CHECK (NOT is_mobile OR venue IS NOT NULL)
);

CREATE UNIQUE INDEX collection_sessions_facility_code_key ON collection_sessions (facility_id, code);
CREATE INDEX collection_sessions_date_idx ON collection_sessions (facility_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- donations
-- The collection event. Carries the Donation Identification Number (DIN) that
-- every component derived from it inherits as its traceability anchor.
-- ---------------------------------------------------------------------------
CREATE TABLE donations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  -- The traceability anchor. ISBT 128 format where registered:
  --   5-char facility code + 2-digit year + 6-digit serial + check character.
  -- Globally unique, never reused (FR-DON-01).
  din                 text NOT NULL,

  -- IMMUTABLE after insert (SI-8). Enforced by trigger below.
  donor_id            uuid NOT NULL REFERENCES donors (id) ON DELETE RESTRICT,
  session_id          uuid REFERENCES collection_sessions (id) ON DELETE RESTRICT,
  screening_id        uuid REFERENCES donor_screenings (id) ON DELETE RESTRICT,

  kind                donation_kind NOT NULL DEFAULT 'whole_blood',
  status              donation_status NOT NULL DEFAULT 'in_progress',

  collection_started_at  timestamptz NOT NULL,
  collection_ended_at    timestamptz,
  volume_collected_ml    integer,

  -- Collection set traceability: a recalled bag lot must be findable.
  bag_lot_number      text,
  bag_expiry_date     date,
  anticoagulant       text,

  collected_by        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  venepuncture_site   text,
  attempts            integer NOT NULL DEFAULT 1,

  -- Group determined for THIS donation, by testing. Distinct from the donor's
  -- historical group; a mismatch blocks release (FR-TST-02).
  determined_abo      abo_group,
  determined_rh       rh_factor,
  group_discrepancy   boolean NOT NULL DEFAULT false,
  group_discrepancy_note text,

  -- Set once every mandatory panel member has a verified, non-blocking result.
  -- Maintained by the application; read by the unit release gate.
  screening_complete_at  timestamptz,
  screening_passed       boolean,

  -- Deferral override, if this donation proceeded despite an active deferral
  -- (FR-DNR-07). Presence of a value here is itself a quality review trigger.
  deferral_override_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  deferral_override_reason  text,

  discard_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  discard_detail         text,
  discarded_at           timestamptz,
  discarded_by           uuid REFERENCES users (id) ON DELETE RESTRICT,

  notes               text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  version             integer NOT NULL DEFAULT 1,

  -- 5-char facility prefix + 2-digit year + 6-digit serial + 1 MOD 37-2 check
  -- character = 14 characters. Kept in step with IDENTIFIER_PATTERNS.donation.
  CONSTRAINT donations_din_format
    CHECK (din ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z]$'),
  CONSTRAINT donations_collection_period
    CHECK (collection_ended_at IS NULL OR collection_ended_at >= collection_started_at),
  CONSTRAINT donations_volume_range
    CHECK (volume_collected_ml IS NULL OR volume_collected_ml BETWEEN 1 AND 1200),
  CONSTRAINT donations_attempts_range
    CHECK (attempts BETWEEN 1 AND 5),
  CONSTRAINT donations_group_paired
    CHECK ((determined_abo IS NULL) = (determined_rh IS NULL)),
  -- A recorded discrepancy must be explained.
  CONSTRAINT donations_discrepancy_explained
    CHECK (NOT group_discrepancy OR group_discrepancy_note IS NOT NULL),
  -- A completed donation must record its volume and end time.
  CONSTRAINT donations_completed_has_details
    CHECK (status = 'in_progress' OR status = 'discarded'
           OR (collection_ended_at IS NOT NULL AND volume_collected_ml IS NOT NULL)),
  -- A discard must be reasoned and attributed (FR-DON-06).
  CONSTRAINT donations_discard_complete
    CHECK (status <> 'discarded'
           OR (discarded_at IS NOT NULL AND discarded_by IS NOT NULL
               AND discard_reason_code_id IS NOT NULL)),
  -- A deferral override requires both the authoriser and a substantive reason.
  CONSTRAINT donations_override_reasoned
    CHECK ((deferral_override_by IS NULL) = (deferral_override_reason IS NULL)),
  CONSTRAINT donations_override_detail
    CHECK (deferral_override_reason IS NULL OR length(btrim(deferral_override_reason)) >= 10),
  -- screening_passed is set exactly when screening is complete.
  CONSTRAINT donations_screening_paired
    CHECK ((screening_complete_at IS NULL) = (screening_passed IS NULL))
);

CREATE UNIQUE INDEX donations_din_key ON donations (din);
CREATE INDEX donations_donor_idx     ON donations (donor_id, collection_started_at DESC);
CREATE INDEX donations_facility_idx  ON donations (facility_id, collection_started_at DESC);
CREATE INDEX donations_session_idx   ON donations (session_id);
CREATE INDEX donations_status_idx    ON donations (facility_id, status);
CREATE INDEX donations_group_idx     ON donations (facility_id, determined_abo, determined_rh);
-- Work queue: donations awaiting completion of mandatory testing.
CREATE INDEX donations_pending_screening_idx
  ON donations (facility_id, collection_started_at)
  WHERE screening_complete_at IS NULL AND status NOT IN ('discarded', 'in_progress');

COMMENT ON COLUMN donations.din IS
  'Donation Identification Number. Globally unique and never reused. Inherited '
  'by every component produced from this donation, forming the traceability spine.';

-- The donor link is the root of every look-back query. Repointing it would
-- silently corrupt the traceability chain, so it is immutable (SI-8).
CREATE TRIGGER donations_donor_immutable
  BEFORE UPDATE ON donations
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change('donor_id', 'din');

-- ---------------------------------------------------------------------------
-- donation_adverse_reactions
-- Donor safety record (FR-DON-03).
-- ---------------------------------------------------------------------------
CREATE TABLE donation_adverse_reactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  donation_id     uuid NOT NULL REFERENCES donations (id) ON DELETE RESTRICT,
  donor_id        uuid NOT NULL REFERENCES donors (id) ON DELETE RESTRICT,

  reaction_type   text NOT NULL,
  severity        reaction_severity NOT NULL,
  onset_at        timestamptz NOT NULL,
  description     text NOT NULL,
  management      text,
  outcome         text,
  recorded_by     uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- Whether this reaction resulted in a deferral.
  resulted_in_deferral_id uuid REFERENCES donor_deferrals (id) ON DELETE SET NULL,

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT donation_adverse_reactions_described
    CHECK (length(btrim(description)) >= 10)
);

CREATE INDEX donation_adverse_reactions_donation_idx ON donation_adverse_reactions (donation_id);
CREATE INDEX donation_adverse_reactions_donor_idx    ON donation_adverse_reactions (donor_id, onset_at DESC);
CREATE INDEX donation_adverse_reactions_severity_idx
  ON donation_adverse_reactions (facility_id, severity, onset_at DESC);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER donors_version BEFORE UPDATE ON donors
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER donations_version BEFORE UPDATE ON donations
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER collection_sessions_version BEFORE UPDATE ON collection_sessions
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
