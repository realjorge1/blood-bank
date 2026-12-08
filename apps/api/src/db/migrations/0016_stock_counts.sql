-- ============================================================================
-- 0016_stock_counts.sql
-- Stock counts (FR-INV-08): the rules 0006 left for when counts were built.
--
-- 0006 created stock_counts and stock_count_lines with the shape of a count.
-- This adds what makes a count trustworthy as evidence:
--
--   A. one count in progress per facility, so two counts cannot disagree about
--      the same shelf at the same time;
--   B. a count moves one way, and a closed count never changes;
--   C. SOD-9: whoever reconciles a count did not take part in it;
--   D. a line is append-only evidence, written only while its count is open,
--      shaped by its outcome, and only inside the count's area;
--   E. one line per unit per count;
--   F. the state machine rows for the one thing a count does to a unit: a
--      bag the count did not find is withdrawn from issuable stock, and its
--      location is cleared, because the record no longer knows where it is.
--
-- Section F is the clinical point. A unit recorded as available that is not
-- on the shelf is phantom stock: it inflates the group counts, the portal's
-- availability, and the list someone picks a unit from. Withdrawing it is a
-- stop, and the docs/02 asymmetry applies — stopping is cheap and safe;
-- putting it back is the release gate, by someone else (SOD-3), as for any
-- quarantined unit.
--
-- Nothing here uses now() in a CHECK or an index predicate (non-negotiable 8).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- A. One count in progress per facility
--
-- Overlapping counts would disagree: a bag scanned in a fridge count but
-- missed by a concurrent full count would be "found" and "missing" at once,
-- and withdrawn while it sat on the shelf. Several people count together by
-- scanning into the SAME count; every line records who scanned it.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX stock_counts_one_open_per_facility
  ON stock_counts (facility_id) WHERE status = 'in_progress';

-- ---------------------------------------------------------------------------
-- B. Abandonment is reasoned, completion is recorded
-- ---------------------------------------------------------------------------
ALTER TABLE stock_counts
  ADD COLUMN abandoned_at   timestamptz,
  ADD COLUMN abandoned_by   uuid REFERENCES users (id) ON DELETE RESTRICT,
  ADD COLUMN abandon_reason text,
  -- The person who completed the count, for SOD-9 and the record.
  ADD COLUMN completed_by   uuid REFERENCES users (id) ON DELETE RESTRICT;

ALTER TABLE stock_counts
  ADD CONSTRAINT stock_counts_abandon_reasoned
    CHECK (status <> 'abandoned'
           OR (abandoned_at IS NOT NULL AND abandoned_by IS NOT NULL
               AND abandon_reason IS NOT NULL AND length(btrim(abandon_reason)) >= 10)),
  -- A count that left 'in_progress' for review carries its totals: the
  -- variance report is what the reconciler signs.
  ADD CONSTRAINT stock_counts_completion_recorded
    CHECK (status NOT IN ('pending_reconciliation', 'reconciled')
           OR (completed_at IS NOT NULL AND completed_by IS NOT NULL
               AND expected_count IS NOT NULL AND counted_count IS NOT NULL
               AND variance_count IS NOT NULL)),
  ADD CONSTRAINT stock_counts_variance_nonneg
    CHECK (variance_count IS NULL OR variance_count >= 0);

-- A count is born in progress. It reaches every other state by an act.
CREATE OR REPLACE FUNCTION app.enforce_stock_count_initial_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'in_progress' THEN
    RAISE EXCEPTION 'a stock count starts in progress, not %', NEW.status
      USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_initial_state';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_counts_enforce_initial_state
  BEFORE INSERT ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION app.enforce_stock_count_initial_state();

CREATE OR REPLACE FUNCTION app.enforce_stock_count_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A closed count is a record. Nothing on it changes afterwards.
  IF OLD.status IN ('reconciled', 'abandoned') THEN
    RAISE EXCEPTION 'stock count % is closed and cannot change', OLD.reference
      USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_closed_immutable';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'in_progress' AND NEW.status IN ('pending_reconciliation', 'abandoned'))
    OR (OLD.status = 'pending_reconciliation' AND NEW.status = 'reconciled')
  ) THEN
    RAISE EXCEPTION 'stock count % cannot go from % to %', OLD.reference, OLD.status, NEW.status
      USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_status_transition';
  END IF;

  -- A count under review is not recounted in place: its totals are what the
  -- reconciler is signing.
  IF OLD.status = 'pending_reconciliation'
     AND (NEW.expected_count IS DISTINCT FROM OLD.expected_count
          OR NEW.counted_count IS DISTINCT FROM OLD.counted_count
          OR NEW.variance_count IS DISTINCT FROM OLD.variance_count
          OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
          OR NEW.completed_by IS DISTINCT FROM OLD.completed_by) THEN
    RAISE EXCEPTION 'stock count % is awaiting reconciliation; its totals cannot change', OLD.reference
      USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_status_transition';
  END IF;

  -- C. SOD-9: the reconciler took no part in the count — not its starter,
  -- not whoever completed it, not anyone who scanned a line of it.
  IF NEW.status = 'reconciled' AND (
       NEW.reconciled_by = NEW.started_by
    OR NEW.reconciled_by = NEW.completed_by
    OR EXISTS (SELECT 1 FROM stock_count_lines l
                WHERE l.stock_count_id = NEW.id AND l.counted_by = NEW.reconciled_by)
  ) THEN
    RAISE EXCEPTION 'stock count % cannot be reconciled by someone who took part in it', OLD.reference
      USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_reconciler_independent',
            HINT = 'SOD-9: refer the reconciliation to someone who did not count.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_counts_enforce_transition
  BEFORE UPDATE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION app.enforce_stock_count_transition();

-- A count is never deleted: its lines are evidence, and the cascade from 0006
-- would take them with it.
CREATE OR REPLACE FUNCTION app.forbid_stock_count_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock count % is a record and cannot be deleted', OLD.reference
    USING ERRCODE = '23514', CONSTRAINT = 'stock_counts_closed_immutable';
END;
$$;

CREATE TRIGGER stock_counts_forbid_delete
  BEFORE DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION app.forbid_stock_count_delete();

-- ---------------------------------------------------------------------------
-- D. Lines: shaped by their outcome, explained when they differ, append-only
-- ---------------------------------------------------------------------------
ALTER TABLE stock_count_lines
  ADD CONSTRAINT stock_count_lines_outcome_shape
    CHECK (CASE outcome
             -- A label that resolved to nothing: the raw scan is the evidence.
             WHEN 'unknown_identifier'
               THEN blood_unit_id IS NULL AND scanned_identifier IS NOT NULL
                    AND found_location_id IS NOT NULL
             -- Expected and not found: there is no found location.
             WHEN 'missing'
               THEN blood_unit_id IS NOT NULL AND found_location_id IS NULL
             -- Matched, misplaced, unexpected: a real unit, found somewhere.
             ELSE blood_unit_id IS NOT NULL AND found_location_id IS NOT NULL
           END),
  -- "Misplaced" means the record and the shelf disagree about where.
  ADD CONSTRAINT stock_count_lines_misplaced_differs
    CHECK (outcome <> 'misplaced' OR expected_location_id IS DISTINCT FROM found_location_id),
  -- 0006 required an explanation for anything but a match; require one a
  -- person could act on, not a single character.
  ADD CONSTRAINT stock_count_lines_variance_substantive
    CHECK (outcome = 'matched'
           OR variance_reason_code_id IS NOT NULL
           OR length(btrim(coalesce(variance_detail, ''))) >= 10);

CREATE OR REPLACE FUNCTION app.enforce_stock_count_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a stock count line is evidence and cannot be changed or removed'
      USING ERRCODE = '23514', CONSTRAINT = 'stock_count_lines_append_only';
  END IF;

  SELECT sc.status, sc.scope_location_id, scope.path AS scope_path
    INTO c
    FROM stock_counts sc
    LEFT JOIN storage_locations scope ON scope.id = sc.scope_location_id
   WHERE sc.id = NEW.stock_count_id;

  IF c.status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'stock count is % and is not taking lines', coalesce(c.status::text, 'missing')
      USING ERRCODE = '23514', CONSTRAINT = 'stock_count_lines_count_open';
  END IF;

  -- A bag found outside the count's area is not part of this count.
  -- starts_with rather than LIKE: a location code may contain '_', which
  -- LIKE would read as a wildcard.
  IF c.scope_location_id IS NOT NULL AND NEW.found_location_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM storage_locations f
     WHERE f.id = NEW.found_location_id
       AND (f.path = c.scope_path OR starts_with(f.path, c.scope_path || '/'))
  ) THEN
    RAISE EXCEPTION 'that location is outside the area this count covers'
      USING ERRCODE = '23514', CONSTRAINT = 'stock_count_lines_within_scope';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_count_lines_enforce
  BEFORE INSERT OR UPDATE OR DELETE ON stock_count_lines
  FOR EACH ROW EXECUTE FUNCTION app.enforce_stock_count_line();

-- ---------------------------------------------------------------------------
-- E. One line per unit, and per unresolved label, in a count
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX stock_count_lines_unit_once
  ON stock_count_lines (stock_count_id, blood_unit_id) WHERE blood_unit_id IS NOT NULL;
CREATE UNIQUE INDEX stock_count_lines_identifier_once
  ON stock_count_lines (stock_count_id, scanned_identifier) WHERE blood_unit_id IS NULL;

-- ---------------------------------------------------------------------------
-- F. What a count may do to a unit it did not find
--
-- Issuable or promised stock is withdrawn into quarantine. A bag that was
-- already not issuable keeps its status. Either way its location is cleared
-- and it is marked as not found by this count; the ledger row is a
-- count_adjust carrying the count's id and the counter's explanation
-- (inventory_movements_reasoned already requires one).
--
-- "Location unknown" needs a place in the schema, because 0005's
-- blood_units_location_presence says a bag in storage is always somewhere —
-- rightly, and the honest record of a bag nobody found is not a guess at
-- which fridge it is in. So the presence rule gains one exception, and only
-- with a marker naming the count that lost it:
--
--   - a bag may have no location while in storage ONLY when it carries
--     location_unknown_since and the count that set it;
--   - an issuable or promised bag (available, reserved) can NEVER carry the
--     marker: a bag nobody can find is not stock;
--   - giving the bag a location again clears the marker (trigger below), so
--     every existing act that places a bag — a move, a quarantine — ends it
--     without having to know about counts.
-- ---------------------------------------------------------------------------
ALTER TABLE blood_units
  ADD COLUMN location_unknown_since    timestamptz,
  ADD COLUMN location_unknown_count_id uuid REFERENCES stock_counts (id) ON DELETE RESTRICT;

ALTER TABLE blood_units DROP CONSTRAINT blood_units_location_presence;
ALTER TABLE blood_units
  ADD CONSTRAINT blood_units_location_presence
    CHECK ((status IN ('in_transit', 'in_preparation', 'issued', 'transfused', 'discarded')
            OR location_id IS NOT NULL
            OR location_unknown_since IS NOT NULL)
           AND (status NOT IN ('in_transit', 'issued', 'transfused') OR location_id IS NULL)),
  ADD CONSTRAINT blood_units_location_unknown_shape
    CHECK (location_unknown_since IS NULL
           OR (location_id IS NULL
               AND location_unknown_count_id IS NOT NULL
               AND status NOT IN ('available', 'reserved', 'issued', 'transfused', 'in_transit')));

CREATE OR REPLACE FUNCTION app.clear_location_unknown() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.location_id IS NOT NULL THEN
    NEW.location_unknown_since := NULL;
    NEW.location_unknown_count_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- Named to sort before the enforce_* triggers, which then see the cleared row.
CREATE TRIGGER blood_units_clear_location_unknown
  BEFORE UPDATE OF location_id ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.clear_location_unknown();
INSERT INTO unit_status_transitions
  (status_from, status_to, movement, required_permission, requires_reason, description) VALUES
  ('available',      'quarantined',    'count_adjust', 'inventory:count', true,
   'Not found at a stock count: withdrawn from issuable stock until found'),
  ('reserved',       'quarantined',    'count_adjust', 'inventory:count', true,
   'Reserved unit not found at a stock count: withdrawn until found'),
  ('quarantined',    'quarantined',    'count_adjust', 'inventory:count', true,
   'Not found at a stock count: location cleared'),
  ('in_preparation', 'in_preparation', 'count_adjust', 'inventory:count', true,
   'Not found at a stock count: location cleared'),
  ('expired',        'expired',        'count_adjust', 'inventory:count', true,
   'Not found at a stock count: location cleared'),
  ('recalled',       'recalled',       'count_adjust', 'inventory:count', true,
   'Not found at a stock count: location cleared'),
  ('returned',       'returned',       'count_adjust', 'inventory:count', true,
   'Not found at a stock count: location cleared');
