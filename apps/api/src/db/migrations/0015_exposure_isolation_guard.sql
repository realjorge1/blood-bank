-- ============================================================================
-- 0015_exposure_isolation_guard.sql
-- 0014's serialisation holds only under READ COMMITTED or SERIALIZABLE.
--
-- 0014 makes a placement and an out-of-range reading on the same device wait
-- for each other (FOR SHARE against FOR NO KEY UPDATE on the device row), then
-- re-read. Under READ COMMITTED each statement after the wait takes a fresh
-- snapshot, so the second to commit sees the first. Under SERIALIZABLE, SSI
-- aborts one side and the caller retries.
--
-- Under REPEATABLE READ neither happens. The snapshot is fixed at the
-- transaction's first statement — before the lock wait — so the re-read still
-- sees the world as it was: a placement misses the excursion that the wait was
-- for, or a reading misses the unit placed while it waited. A row that was only
-- locked, never updated, raises no serialisation error, so the race reopens
-- silently. Nothing in the API runs at REPEATABLE READ today, but the
-- transaction helper's type allows it, and one future caller would undo 0014
-- without failing a probe.
--
-- So the triggers refuse to decide exposure under REPEATABLE READ. That is a
-- defect in the calling code, not something an operator can act on, so the
-- error is NOT a CHECK-class refusal: SQLSTATE 55000 (object not in
-- prerequisite state), which the API surfaces as a server error with this
-- constraint name in the log. Probes MOD-18 and MOD-19.
--
-- 0014's functions are replaced here rather than edited: an applied migration
-- is immutable (non-negotiable 6).
-- ============================================================================

CREATE OR REPLACE FUNCTION app.assert_exposure_snapshot_is_fresh() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') = 'repeatable read' THEN
    RAISE EXCEPTION
      'excursion exposure cannot be decided under REPEATABLE READ: the snapshot predates the device lock, so a concurrent placement or reading would be missed'
      USING ERRCODE = '55000', CONSTRAINT = 'excursion_exposure_needs_fresh_snapshot',
            HINT = 'Run this write at READ COMMITTED (the default) or SERIALIZABLE.';
  END IF;
END;
$$;

COMMENT ON FUNCTION app.assert_exposure_snapshot_is_fresh() IS
  'Refuses under REPEATABLE READ, where the re-check after a device lock would '
  'read a snapshot from before the lock and miss a concurrent exposure (0014, 0015).';

-- ---------------------------------------------------------------------------
-- Placement: 0014's function, with the guard once the target is known to be
-- inside a device. A placement into a room or a site is unaffected: no
-- excursion can be running there.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_no_placement_into_excursion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_path text;
  in_device boolean;
  running uuid;
  running_ref text;
  device_name text;
BEGIN
  IF NEW.location_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id THEN
    RETURN NEW;
  END IF;

  SELECT path INTO target_path FROM storage_locations WHERE id = NEW.location_id;
  SELECT EXISTS (
    SELECT 1 FROM storage_locations dev
     WHERE dev.facility_id = NEW.facility_id
       AND dev.kind = 'device'
       AND (target_path = dev.path OR starts_with(target_path, dev.path || '/'))
  ) INTO in_device;
  IF NOT in_device THEN
    RETURN NEW;
  END IF;

  PERFORM app.assert_exposure_snapshot_is_fresh();

  -- Wait for any reading in flight on a device on this path to commit.
  PERFORM 1
     FROM storage_locations dev
    WHERE dev.facility_id = NEW.facility_id
      AND dev.kind = 'device'
      AND (target_path = dev.path OR starts_with(target_path, dev.path || '/'))
      FOR SHARE;

  running := app.running_excursion_for_location(NEW.location_id);
  IF running IS NULL THEN
    RETURN NEW;
  END IF;

  -- Moving a bag already recorded as exposed to THIS excursion, within the
  -- same device, is not a new exposure.
  IF TG_OP = 'UPDATE' AND EXISTS (
       SELECT 1 FROM excursion_affected_units
        WHERE excursion_id = running AND blood_unit_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT te.reference, sl.name INTO running_ref, device_name
    FROM temperature_excursions te JOIN storage_locations sl ON sl.id = te.location_id
   WHERE te.id = running;

  RAISE EXCEPTION
    'unit % cannot be placed in %: excursion % is running and the device has not been read back in range',
    NEW.unit_number, device_name, running_ref
    USING ERRCODE = '23514', CONSTRAINT = 'blood_units_not_into_running_excursion',
          HINT = 'Choose another store, or record a reading inside the range first.';
END;
$$;

-- ---------------------------------------------------------------------------
-- Readings: the guard applies to an out-of-range reading, the one whose
-- exposure list must not miss a unit. An in-range reading decides nothing
-- about exposure and still takes the lock.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.lock_device_for_reading() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_out_of_range THEN
    PERFORM app.assert_exposure_snapshot_is_fresh();
  END IF;
  PERFORM 1 FROM storage_locations WHERE id = NEW.location_id FOR NO KEY UPDATE;
  RETURN NEW;
END;
$$;
