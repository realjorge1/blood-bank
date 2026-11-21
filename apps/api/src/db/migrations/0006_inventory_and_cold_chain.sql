-- ============================================================================
-- 0006_inventory_and_cold_chain.sql
-- The movement ledger, stock counts, inter-facility transfers, temperature
-- monitoring and excursions.
--
-- inventory_movements is the authoritative history of custody. blood_units
-- holds the CURRENT state as a performance convenience; the ledger holds how it
-- got there. The two are reconciled by a scheduled integrity check, and the
-- ledger wins any disagreement.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- inventory_movements
-- Append-only. One row per state change of one unit (SI-10).
-- ---------------------------------------------------------------------------
CREATE TABLE inventory_movements (
  id                  bigserial PRIMARY KEY,
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  kind                movement_kind NOT NULL,

  -- Transition recorded explicitly on both sides, so the ledger is readable
  -- without reconstructing prior rows.
  status_before       unit_status,
  status_after        unit_status NOT NULL,
  location_before_id  uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,
  location_after_id   uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,

  occurred_at         timestamptz NOT NULL DEFAULT now(),

  -- The actor. NULL only for mechanical system transitions (expiry sweep),
  -- which are safety-conservative by construction: they can only ever make a
  -- unit less available. Every clinically meaningful movement names a person.
  performed_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  is_system_generated boolean NOT NULL DEFAULT false,

  -- What caused this movement. At most one is set, depending on `kind`.
  request_id          uuid,   -- FK added in 0007
  reservation_id      uuid,   -- FK added in 0007
  issuance_id         uuid,   -- FK added in 0007
  transfer_id         uuid,   -- FK added later in this file
  stock_count_id      uuid,   -- FK added later in this file
  excursion_id        uuid,   -- FK added later in this file

  reason_code_id      uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  reason_detail       text,

  -- Correlation id of the request that produced this movement, for tracing a
  -- ledger row back to an HTTP request and its audit entry.
  correlation_id      text,

  CONSTRAINT inventory_movements_actor_present
    CHECK (is_system_generated OR performed_by IS NOT NULL),
  -- Discards, recalls and count adjustments must always be reasoned.
  CONSTRAINT inventory_movements_reasoned
    CHECK (kind NOT IN ('discard', 'recall', 'count_adjust')
           OR reason_code_id IS NOT NULL OR reason_detail IS NOT NULL),
  CONSTRAINT inventory_movements_no_self_transition
    CHECK (status_before IS NULL
           OR status_before <> status_after
           OR kind IN ('relocate', 'modify', 'label', 'count_adjust'))
);

-- Unit lifecycle history (FR-AUD-07): the primary read pattern.
CREATE INDEX inventory_movements_unit_idx
  ON inventory_movements (blood_unit_id, occurred_at DESC, id DESC);
CREATE INDEX inventory_movements_facility_time_idx
  ON inventory_movements (facility_id, occurred_at DESC);
CREATE INDEX inventory_movements_kind_idx
  ON inventory_movements (facility_id, kind, occurred_at DESC);
CREATE INDEX inventory_movements_location_idx
  ON inventory_movements (location_after_id, occurred_at DESC)
  WHERE location_after_id IS NOT NULL;
CREATE INDEX inventory_movements_request_idx
  ON inventory_movements (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX inventory_movements_actor_idx
  ON inventory_movements (performed_by, occurred_at DESC) WHERE performed_by IS NOT NULL;

CREATE TRIGGER inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON TABLE inventory_movements IS
  'Append-only custody ledger. The authoritative account of every unit state '
  'change; blood_units.status is a materialised convenience derived from it.';
COMMENT ON COLUMN inventory_movements.is_system_generated IS
  'True only for mechanical transitions (expiry, reservation lapse). These can '
  'only reduce availability, never grant it, so an actorless row is safe.';

-- ---------------------------------------------------------------------------
-- temperature_readings
-- Append-only cold-chain record (FR-INV-06). Readings attach to a device
-- (a storage_location of kind 'device').
-- ---------------------------------------------------------------------------
CREATE TABLE temperature_readings (
  id              bigserial PRIMARY KEY,
  facility_id     uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  location_id     uuid NOT NULL REFERENCES storage_locations (id) ON DELETE RESTRICT,

  temperature_c   numeric(5,2) NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),

  -- 'manual' | 'datalogger' | 'probe'. Manual readings name the person.
  source          text NOT NULL DEFAULT 'manual',
  recorded_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  device_serial   text,

  -- Evaluated against the device's configured range at write time, so a later
  -- change to the range cannot silently reclassify history.
  is_out_of_range boolean NOT NULL DEFAULT false,
  range_min_c     numeric(5,2),
  range_max_c     numeric(5,2),

  excursion_id    uuid,   -- FK added later in this file
  notes           text,

  CONSTRAINT temperature_readings_plausible
    CHECK (temperature_c BETWEEN -100 AND 100),
  CONSTRAINT temperature_readings_source
    CHECK (source IN ('manual', 'datalogger', 'probe')),
  CONSTRAINT temperature_readings_manual_has_actor
    CHECK (source <> 'manual' OR recorded_by IS NOT NULL),
  CONSTRAINT temperature_readings_range_ordered
    CHECK (range_min_c IS NULL OR range_max_c IS NULL OR range_max_c > range_min_c)
);

CREATE INDEX temperature_readings_location_time_idx
  ON temperature_readings (location_id, recorded_at DESC);
CREATE INDEX temperature_readings_facility_time_idx
  ON temperature_readings (facility_id, recorded_at DESC);
CREATE INDEX temperature_readings_out_of_range_idx
  ON temperature_readings (facility_id, recorded_at DESC) WHERE is_out_of_range;

CREATE TRIGGER temperature_readings_append_only
  BEFORE UPDATE OR DELETE ON temperature_readings
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON COLUMN temperature_readings.range_min_c IS
  'The acceptable range in force when the reading was taken, copied from the '
  'device. Retained so a later recalibration cannot rewrite compliance history.';

-- ---------------------------------------------------------------------------
-- temperature_excursions
-- A period during which a device was out of range (FR-INV-07). Affected units
-- are quarantined and must each receive a disposition before closure.
-- ---------------------------------------------------------------------------
CREATE TABLE temperature_excursions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  location_id         uuid NOT NULL REFERENCES storage_locations (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  status              excursion_status NOT NULL DEFAULT 'open',
  severity            severity_level NOT NULL DEFAULT 'medium',

  started_at          timestamptz NOT NULL,
  ended_at            timestamptz,
  min_temperature_c   numeric(5,2),
  max_temperature_c   numeric(5,2),
  duration_minutes    integer,

  detected_at         timestamptz NOT NULL DEFAULT now(),
  detected_by         uuid REFERENCES users (id) ON DELETE RESTRICT,

  reviewed_at         timestamptz,
  reviewed_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  root_cause          text,
  corrective_action   text,
  disposition_note    text,

  units_affected      integer NOT NULL DEFAULT 0,
  units_discarded     integer NOT NULL DEFAULT 0,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT temperature_excursions_period
    CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT temperature_excursions_counts
    CHECK (units_affected >= 0 AND units_discarded >= 0 AND units_discarded <= units_affected),
  CONSTRAINT temperature_excursions_duration
    CHECK (duration_minutes IS NULL OR duration_minutes >= 0),
  -- Closure requires a reviewer, a root cause and a corrective action. An
  -- excursion cannot be quietly marked resolved.
  CONSTRAINT temperature_excursions_closure_complete
    CHECK (status NOT IN ('closed_acceptable', 'closed_units_discarded')
           OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL
               AND root_cause IS NOT NULL AND length(btrim(root_cause)) >= 10
               AND corrective_action IS NOT NULL))
);

CREATE UNIQUE INDEX temperature_excursions_reference_key
  ON temperature_excursions (facility_id, reference);
CREATE INDEX temperature_excursions_open_idx
  ON temperature_excursions (facility_id, started_at DESC)
  WHERE status IN ('open', 'under_review');
CREATE INDEX temperature_excursions_location_idx
  ON temperature_excursions (location_id, started_at DESC);

ALTER TABLE temperature_readings
  ADD CONSTRAINT temperature_readings_excursion_fkey
    FOREIGN KEY (excursion_id) REFERENCES temperature_excursions (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- excursion_affected_units
-- The join between an excursion and the units exposed to it, each with its own
-- disposition. Closure of the excursion requires every row to be dispositioned.
-- ---------------------------------------------------------------------------
CREATE TABLE excursion_affected_units (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  excursion_id        uuid NOT NULL REFERENCES temperature_excursions (id) ON DELETE CASCADE,
  blood_unit_id       uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  exposure_minutes    integer,
  status_at_exposure  unit_status NOT NULL,

  disposition         text NOT NULL DEFAULT 'pending',
  disposition_at      timestamptz,
  disposition_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  disposition_reason  text,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT excursion_units_disposition
    CHECK (disposition IN ('pending', 'retained', 'discarded', 'quarantined_pending_test')),
  CONSTRAINT excursion_units_disposition_complete
    CHECK (disposition = 'pending'
           OR (disposition_at IS NOT NULL AND disposition_by IS NOT NULL
               AND disposition_reason IS NOT NULL)),
  CONSTRAINT excursion_units_exposure CHECK (exposure_minutes IS NULL OR exposure_minutes >= 0),
  UNIQUE (excursion_id, blood_unit_id)
);

CREATE INDEX excursion_affected_units_unit_idx ON excursion_affected_units (blood_unit_id);
CREATE INDEX excursion_affected_units_pending_idx
  ON excursion_affected_units (excursion_id) WHERE disposition = 'pending';

ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_excursion_fkey
    FOREIGN KEY (excursion_id) REFERENCES temperature_excursions (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- stock_counts / stock_count_lines
-- Physical verification against system state (FR-INV-08). A variance must be
-- reconciled with a reason by someone with authority, which is how the system
-- avoids quietly "correcting" itself into agreement with a miscount.
-- ---------------------------------------------------------------------------
CREATE TABLE stock_counts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  status              stock_count_status NOT NULL DEFAULT 'in_progress',

  -- NULL means a full-facility count.
  scope_location_id   uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,

  started_at          timestamptz NOT NULL DEFAULT now(),
  started_by          uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  completed_at        timestamptz,

  reconciled_at       timestamptz,
  reconciled_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  reconciliation_note text,

  expected_count      integer,
  counted_count       integer,
  variance_count      integer,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT stock_counts_period CHECK (completed_at IS NULL OR completed_at >= started_at),
  -- Reconciliation requires an authorising person and a substantive note.
  CONSTRAINT stock_counts_reconciliation_complete
    CHECK (status <> 'reconciled'
           OR (reconciled_at IS NOT NULL AND reconciled_by IS NOT NULL
               AND reconciliation_note IS NOT NULL AND length(btrim(reconciliation_note)) >= 10)),
  CONSTRAINT stock_counts_counts_nonneg
    CHECK ((expected_count IS NULL OR expected_count >= 0)
           AND (counted_count IS NULL OR counted_count >= 0))
);

CREATE UNIQUE INDEX stock_counts_reference_key ON stock_counts (facility_id, reference);
CREATE INDEX stock_counts_open_idx ON stock_counts (facility_id, started_at DESC)
  WHERE status IN ('in_progress', 'pending_reconciliation');

CREATE TABLE stock_count_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_count_id      uuid NOT NULL REFERENCES stock_counts (id) ON DELETE CASCADE,
  blood_unit_id       uuid REFERENCES blood_units (id) ON DELETE RESTRICT,

  -- A scanned barcode that resolved to nothing is still evidence and is kept.
  scanned_identifier  text,

  expected_location_id uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,
  found_location_id    uuid REFERENCES storage_locations (id) ON DELETE RESTRICT,
  expected_status      unit_status,

  outcome             text NOT NULL,
  variance_reason_code_id uuid REFERENCES reason_codes (id) ON DELETE RESTRICT,
  variance_detail     text,

  counted_at          timestamptz NOT NULL DEFAULT now(),
  counted_by          uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  CONSTRAINT stock_count_lines_outcome
    CHECK (outcome IN ('matched', 'misplaced', 'missing', 'unexpected', 'unknown_identifier')),
  -- Either we resolved a unit or we have the raw scan; otherwise the line is
  -- meaningless.
  CONSTRAINT stock_count_lines_subject
    CHECK (blood_unit_id IS NOT NULL OR scanned_identifier IS NOT NULL),
  -- Anything other than a clean match must be explained.
  CONSTRAINT stock_count_lines_variance_reasoned
    CHECK (outcome = 'matched'
           OR variance_reason_code_id IS NOT NULL OR variance_detail IS NOT NULL)
);

CREATE INDEX stock_count_lines_count_idx ON stock_count_lines (stock_count_id);
CREATE INDEX stock_count_lines_unit_idx  ON stock_count_lines (blood_unit_id) WHERE blood_unit_id IS NOT NULL;
CREATE INDEX stock_count_lines_variance_idx
  ON stock_count_lines (stock_count_id) WHERE outcome <> 'matched';

ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_stock_count_fkey
    FOREIGN KEY (stock_count_id) REFERENCES stock_counts (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- transfers / transfer_units
-- Inter-facility movement (FR-INV-11). While in transit a unit is owned by
-- neither facility (SI-11): its status is 'in_transit', it has no storage
-- location, and it appears in neither facility's available stock.
-- ---------------------------------------------------------------------------
CREATE TABLE transfers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  reference           text NOT NULL,
  status              transfer_status NOT NULL DEFAULT 'draft',

  from_facility_id    uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  to_facility_id      uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  despatched_at       timestamptz,
  despatched_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  transport_container text,
  transport_operator  text,
  expected_arrival_at timestamptz,

  received_at         timestamptz,
  received_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  -- Cold-chain evidence on arrival.
  arrival_temperature_c numeric(5,2),
  receipt_note        text,

  cancelled_at        timestamptz,
  cancelled_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  cancellation_reason text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT transfers_distinct_facilities CHECK (from_facility_id <> to_facility_id),
  CONSTRAINT transfers_despatch_complete
    CHECK (status = 'draft' OR status = 'cancelled'
           OR (despatched_at IS NOT NULL AND despatched_by IS NOT NULL)),
  CONSTRAINT transfers_receipt_complete
    CHECK (status NOT IN ('received', 'partially_received')
           OR (received_at IS NOT NULL AND received_by IS NOT NULL)),
  CONSTRAINT transfers_receipt_after_despatch
    CHECK (received_at IS NULL OR despatched_at IS NULL OR received_at >= despatched_at),
  CONSTRAINT transfers_cancellation_reasoned
    CHECK (cancelled_at IS NULL
           OR (cancelled_by IS NOT NULL AND cancellation_reason IS NOT NULL
               AND length(btrim(cancellation_reason)) >= 10))
);

CREATE UNIQUE INDEX transfers_reference_key ON transfers (reference);
CREATE INDEX transfers_from_idx ON transfers (from_facility_id, created_at DESC);
CREATE INDEX transfers_to_idx   ON transfers (to_facility_id, created_at DESC);
CREATE INDEX transfers_in_flight_idx ON transfers (status) WHERE status = 'despatched';

CREATE TABLE transfer_units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id     uuid NOT NULL REFERENCES transfers (id) ON DELETE CASCADE,
  blood_unit_id   uuid NOT NULL REFERENCES blood_units (id) ON DELETE RESTRICT,

  despatched_at   timestamptz,
  received_at     timestamptz,
  -- 'pending' | 'in_transit' | 'received' | 'rejected' | 'lost'
  line_status     text NOT NULL DEFAULT 'pending',
  rejection_reason text,

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT transfer_units_line_status
    CHECK (line_status IN ('pending', 'in_transit', 'received', 'rejected', 'lost')),
  CONSTRAINT transfer_units_rejection_reasoned
    CHECK (line_status <> 'rejected' OR rejection_reason IS NOT NULL),
  UNIQUE (transfer_id, blood_unit_id)
);

-- A unit can be on only one in-flight transfer at a time.
CREATE UNIQUE INDEX transfer_units_one_in_flight_per_unit
  ON transfer_units (blood_unit_id)
  WHERE line_status IN ('pending', 'in_transit');
CREATE INDEX transfer_units_transfer_idx ON transfer_units (transfer_id);

ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_transfer_fkey
    FOREIGN KEY (transfer_id) REFERENCES transfers (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER temperature_excursions_version BEFORE UPDATE ON temperature_excursions
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER stock_counts_version BEFORE UPDATE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER transfers_version BEFORE UPDATE ON transfers
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
