-- ============================================================================
-- 0001_foundation.sql
-- Extensions, schemas, enumerated types and shared helper functions.
--
-- Haemos — Smart Digital Blood Banking Management System
-- Target: PostgreSQL 16
--
-- Conventions used throughout the migration set:
--   * snake_case identifiers, plural table names
--   * surrogate primary key `id uuid DEFAULT gen_random_uuid()`
--   * every operational table carries `facility_id` for isolation (RLS)
--   * all timestamps are `timestamptz` (UTC); never `timestamp`
--   * `version integer` on mutable tables supports optimistic locking
--   * monetary/volume quantities are integers in base units (mL), never floats
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Session context helpers
--
-- The application sets these GUCs immediately after authentication. Row-level
-- security policies (0009) read them. Reading an unset GUC must not error, so
-- every accessor passes `true` as the second argument to current_setting().
-- ---------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS app;

COMMENT ON SCHEMA app IS
  'Helper functions reading per-request session context used by RLS policies.';

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
  $$;

CREATE OR REPLACE FUNCTION app.current_facility_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('app.current_facility_id', true), '')::uuid
  $$;

CREATE OR REPLACE FUNCTION app.current_hospital_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('app.current_hospital_id', true), '')::uuid
  $$;

-- 'internal' | 'hospital' | 'system'. 'system' is used only by migrations and
-- scheduled maintenance jobs, and bypasses facility scoping deliberately.
CREATE OR REPLACE FUNCTION app.current_audience() RETURNS text
  LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.current_audience', true), ''), 'none')
  $$;

-- True when the caller may see every facility (platform maintenance, or a
-- principal explicitly granted cross-facility read).
CREATE OR REPLACE FUNCTION app.is_cross_facility() RETURNS boolean
  LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.cross_facility', true), ''), 'off') = 'on'
  $$;

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    NEW.updated_at := now();
    RETURN NEW;
  END;
  $$;

-- Optimistic locking: any UPDATE that does not advance `version` is rejected,
-- so a lost update cannot pass silently.
CREATE OR REPLACE FUNCTION app.bump_version() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.version IS NOT DISTINCT FROM OLD.version THEN
      NEW.version := OLD.version + 1;
    ELSIF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION
        'optimistic lock failure on %.% (expected version %, got %)',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.version + 1, NEW.version
        USING ERRCODE = '40001';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END;
  $$;

-- Append-only guard. Attached to ledgers and the audit log.
CREATE OR REPLACE FUNCTION app.forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION
      '%.% is append-only; % is not permitted',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = '42501';
  END;
  $$;

-- Immutability guard for a single column, e.g. donation->donor and unit->donation
-- links, which must never be repointed once written (SI-8, SI-9).
-- Usage: CREATE TRIGGER ... EXECUTE FUNCTION app.forbid_column_change('donor_id');
CREATE OR REPLACE FUNCTION app.forbid_column_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
  DECLARE
    col      text;
    old_val  text;
    new_val  text;
  BEGIN
    FOREACH col IN ARRAY TG_ARGV LOOP
      EXECUTE format('SELECT ($1).%I::text', col) INTO old_val USING OLD;
      EXECUTE format('SELECT ($1).%I::text', col) INTO new_val USING NEW;
      IF old_val IS DISTINCT FROM new_val THEN
        RAISE EXCEPTION
          'column %.%.% is immutable (attempted % -> %)',
          TG_TABLE_SCHEMA, TG_TABLE_NAME, col,
          COALESCE(old_val, 'NULL'), COALESCE(new_val, 'NULL')
          USING ERRCODE = '23514';
      END IF;
    END LOOP;
    RETURN NEW;
  END;
  $$;

-- ---------------------------------------------------------------------------
-- Enumerated types
--
-- A PostgreSQL ENUM is used where the set is a state machine or a clinical
-- constant: the value set is small, stable, and an unexpected value must be a
-- hard error. Catalogues that sites extend (discard reasons, assay codes) are
-- reference TABLES instead, so a site can add a row without a migration.
-- ---------------------------------------------------------------------------

-- Identity -------------------------------------------------------------------
CREATE TYPE principal_kind   AS ENUM ('human', 'service');
CREATE TYPE user_audience    AS ENUM ('internal', 'hospital');
CREATE TYPE user_status      AS ENUM ('invited', 'active', 'suspended', 'deactivated');
CREATE TYPE mfa_kind         AS ENUM ('totp', 'webauthn', 'recovery_code');

-- Facilities and hospitals ---------------------------------------------------
CREATE TYPE facility_kind    AS ENUM ('blood_bank', 'collection_centre', 'processing_centre');
CREATE TYPE facility_status  AS ENUM ('active', 'suspended', 'closed');
CREATE TYPE hospital_status  AS ENUM ('pending', 'approved', 'suspended', 'terminated');

-- Blood group ----------------------------------------------------------------
CREATE TYPE abo_group        AS ENUM ('A', 'B', 'AB', 'O');
CREATE TYPE rh_factor        AS ENUM ('positive', 'negative');

-- Donors ---------------------------------------------------------------------
CREATE TYPE donor_kind       AS ENUM ('voluntary', 'replacement', 'autologous', 'directed', 'apheresis_panel');
CREATE TYPE donor_status     AS ENUM ('active', 'deferred_temporary', 'deferred_permanent', 'inactive', 'deceased');
CREATE TYPE deferral_kind    AS ENUM ('temporary', 'permanent');
CREATE TYPE sex_at_birth     AS ENUM ('male', 'female', 'intersex', 'undisclosed');

-- Donations ------------------------------------------------------------------
CREATE TYPE donation_kind    AS ENUM ('whole_blood', 'apheresis_platelet', 'apheresis_plasma',
                                      'apheresis_red_cell', 'autologous', 'therapeutic');
CREATE TYPE donation_status  AS ENUM ('in_progress', 'collected', 'in_processing',
                                      'processed', 'discarded');

-- Components and units -------------------------------------------------------
CREATE TYPE component_class  AS ENUM ('whole_blood', 'red_cells', 'platelets', 'plasma',
                                      'cryoprecipitate', 'granulocytes', 'other');

-- The unit state machine. Transitions are declared in 0010 and enforced by
-- trigger; this type only enumerates the legal states.
CREATE TYPE unit_status      AS ENUM (
  'in_preparation',  -- bag created, not yet labelled/complete
  'quarantined',     -- mandatory initial state after preparation
  'available',       -- released to stock and issuable
  'reserved',        -- held against a specific request
  'issued',          -- handed over, outside blood bank custody
  'transfused',      -- terminal: confirmed transfused
  'returned',        -- back in custody, pending disposition
  'in_transit',      -- inter-facility transfer, owned by neither side
  'expired',         -- terminal unless discarded
  'discarded',       -- terminal
  'recalled'         -- blocked pending look-back outcome
);

CREATE TYPE unit_modification_kind AS ENUM ('irradiation', 'leucodepletion', 'washing',
                                            'volume_reduction', 'split', 'pooling', 'relabel');

-- Testing --------------------------------------------------------------------
CREATE TYPE test_subject_kind AS ENUM ('donation', 'patient', 'unit');
CREATE TYPE test_category     AS ENUM ('abo_rh_grouping', 'infectious_marker', 'antibody_screen',
                                       'antibody_identification', 'phenotype', 'haemoglobin', 'other');
CREATE TYPE test_outcome      AS ENUM ('pending', 'non_reactive', 'reactive', 'indeterminate',
                                       'invalid', 'positive', 'negative', 'not_done');
CREATE TYPE verification_state AS ENUM ('unverified', 'verified', 'rejected', 'amended');
CREATE TYPE compatibility_outcome AS ENUM ('pending', 'compatible', 'incompatible', 'inconclusive');
CREATE TYPE crossmatch_method  AS ENUM ('immediate_spin', 'saline_37', 'iat_tube', 'iat_gel',
                                        'solid_phase', 'electronic', 'not_performed');

-- Requests, reservations, issue ---------------------------------------------
CREATE TYPE request_urgency   AS ENUM ('routine', 'urgent', 'emergency', 'mtp');
CREATE TYPE request_status    AS ENUM (
  'draft', 'submitted', 'accepted', 'rejected', 'awaiting_sample', 'sample_received',
  'sample_rejected', 'in_testing', 'crossmatching', 'ready_for_issue',
  'partially_fulfilled', 'fulfilled', 'cancelled', 'expired'
);
CREATE TYPE reservation_status AS ENUM ('active', 'consumed', 'expired', 'cancelled');
CREATE TYPE issuance_status    AS ENUM ('issued', 'receipt_confirmed', 'partially_returned',
                                        'returned', 'transfused', 'disputed');
CREATE TYPE issue_basis        AS ENUM ('crossmatched', 'electronic_crossmatch',
                                        'emergency_uncrossmatched', 'autologous');
CREATE TYPE return_disposition AS ENUM ('pending_assessment', 'back_to_stock', 'discard');
CREATE TYPE transfusion_result AS ENUM ('completed', 'partially_transfused', 'not_transfused',
                                        'reaction_suspected');
CREATE TYPE reaction_severity  AS ENUM ('none', 'mild', 'moderate', 'severe', 'life_threatening', 'fatal');

-- Inventory ------------------------------------------------------------------
-- The ledger vocabulary. Every unit state change writes one of these rows.
CREATE TYPE movement_kind AS ENUM (
  'create',        -- unit brought into existence from a donation
  'label',         -- label applied and verified
  'relocate',      -- physical move between storage locations
  'quarantine',
  'unquarantine',
  'release',       -- released to available stock (the safety gate)
  'reserve',
  'unreserve',
  'issue',
  'return',
  'transfer_out',
  'transfer_in',
  'discard',
  'expire',
  'recall',
  'count_adjust',  -- stock count reconciliation
  'modify'         -- irradiation, split, etc.
);

CREATE TYPE location_kind   AS ENUM ('site', 'room', 'device', 'shelf', 'position', 'transport');
CREATE TYPE device_kind     AS ENUM ('refrigerator', 'freezer', 'platelet_incubator',
                                     'plasma_freezer', 'transport_box', 'quarantine_store', 'other');
CREATE TYPE transfer_status AS ENUM ('draft', 'despatched', 'received', 'partially_received',
                                     'cancelled', 'lost');
CREATE TYPE excursion_status AS ENUM ('open', 'under_review', 'closed_acceptable',
                                      'closed_units_discarded');
CREATE TYPE stock_count_status AS ENUM ('in_progress', 'pending_reconciliation', 'reconciled', 'abandoned');

-- Cross-cutting --------------------------------------------------------------
CREATE TYPE audit_action_kind AS ENUM ('create', 'read', 'update', 'delete', 'state_change',
                                       'authorise', 'override', 'login', 'logout', 'export',
                                       'print', 'verify');
CREATE TYPE document_scan_status AS ENUM ('pending', 'clean', 'infected', 'failed', 'skipped');
CREATE TYPE notification_channel AS ENUM ('in_app', 'email', 'sms');
CREATE TYPE outbox_status        AS ENUM ('pending', 'sending', 'sent', 'failed', 'dead_letter');
CREATE TYPE quality_review_status AS ENUM ('open', 'in_review', 'closed');
CREATE TYPE deviation_status      AS ENUM ('open', 'investigating', 'closed', 'escalated');
CREATE TYPE severity_level        AS ENUM ('info', 'low', 'medium', 'high', 'critical');
