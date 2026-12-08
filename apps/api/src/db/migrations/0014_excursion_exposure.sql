-- ============================================================================
-- 0014_excursion_exposure.sql
-- Every unit exposed to a temperature excursion is recorded as exposed.
--
-- Found by driving the web app end to end: a unit could be released into a
-- fridge whose excursion was still running, and it was never held, because
-- the affected units were captured once, when the excursion opened, and
-- nothing stopped a unit arriving afterwards. A unit in an out-of-range fridge
-- that the system shows as unaffected is exactly the failure an excursion
-- record exists to prevent.
--
-- Three rules close it, each true whatever code path ran:
--
--   A. A unit may not be PLACED (inserted, or moved) into a device whose
--      excursion is still running — open, and not yet read back in range.
--   B. Every out-of-range reading linked to an excursion records each unit
--      then in the device as exposed to it (idempotently).
--   C. The two serialise on the device row, so a placement and a reading
--      committing in the same instant cannot both miss each other: the
--      placement takes FOR SHARE on the device, the reading FOR NO KEY UPDATE.
--      Whichever commits second sees the first. NO KEY UPDATE rather than
--      UPDATE so that ordinary foreign-key checks against the device row
--      (FOR KEY SHARE) are not blocked.
--
-- The application checks A first so the operator reads a sentence, not a
-- constraint name, and the API opens a NEW excursion when a device that was
-- back in range goes out again (rather than reopening one already under
-- review, whose retained units were decided for the earlier exposure only).
-- Probes MOD-15 to MOD-17 in verify.ts.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- The running excursion, if any, of the device a location is or sits inside.
-- A location belongs to every device on its path; any of them running counts.
--
-- VOLATILE, not STABLE: it is called after taking a row lock, and under READ
-- COMMITTED only a volatile function's statements take a fresh snapshot — a
-- stable one would read the snapshot from before the lock wait and miss the
-- excursion that the wait was for.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.running_excursion_for_location(p_location_id uuid)
RETURNS uuid
LANGUAGE sql VOLATILE AS $$
  SELECT te.id
    FROM storage_locations target
    JOIN storage_locations dev
      ON dev.facility_id = target.facility_id
     AND dev.kind = 'device'
     AND (target.path = dev.path OR starts_with(target.path, dev.path || '/'))
    JOIN temperature_excursions te ON te.location_id = dev.id
   WHERE target.id = p_location_id
     AND te.status IN ('open', 'under_review')
     AND te.ended_at IS NULL
   ORDER BY te.started_at DESC
   LIMIT 1
$$;

COMMENT ON FUNCTION app.running_excursion_for_location(uuid) IS
  'The excursion still running (open and not read back in range) on the device '
  'a location is, or sits inside. NULL when there is none.';

-- ---------------------------------------------------------------------------
-- A + C. No placement into a running excursion.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_no_placement_into_excursion() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_path text;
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

  -- C: wait for any reading in flight on a device on this path to commit.
  SELECT path INTO target_path FROM storage_locations WHERE id = NEW.location_id;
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

CREATE TRIGGER blood_units_enforce_no_placement_into_excursion
  BEFORE INSERT OR UPDATE OF location_id ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_no_placement_into_excursion();

-- ---------------------------------------------------------------------------
-- B + C. An out-of-range reading records every unit present as exposed.
--
-- BEFORE INSERT so the device lock is taken before the row exists; the
-- exposure rows themselves are written AFTER, when the reading is certain.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.lock_device_for_reading() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM storage_locations WHERE id = NEW.location_id FOR NO KEY UPDATE;
  RETURN NEW;
END;
$$;

CREATE TRIGGER temperature_readings_lock_device
  BEFORE INSERT ON temperature_readings
  FOR EACH ROW EXECUTE FUNCTION app.lock_device_for_reading();

CREATE OR REPLACE FUNCTION app.record_excursion_exposure() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  device_path text;
BEGIN
  IF NOT NEW.is_out_of_range OR NEW.excursion_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT path INTO device_path FROM storage_locations WHERE id = NEW.location_id;

  -- The statuses in which a bag is physically in our custody (SI-11 minus
  -- in_transit, which is in nobody's fridge).
  INSERT INTO excursion_affected_units (excursion_id, blood_unit_id, status_at_exposure)
  SELECT NEW.excursion_id, bu.id, bu.status
    FROM blood_units bu
    JOIN storage_locations sl ON sl.id = bu.location_id
   WHERE sl.facility_id = NEW.facility_id
     AND (sl.path = device_path OR starts_with(sl.path, device_path || '/'))
     AND bu.status IN ('in_preparation', 'quarantined', 'available', 'reserved',
                       'returned', 'recalled')
  ON CONFLICT (excursion_id, blood_unit_id) DO NOTHING;

  UPDATE temperature_excursions te
     SET units_affected = (SELECT count(*) FROM excursion_affected_units
                            WHERE excursion_id = te.id)
   WHERE te.id = NEW.excursion_id
     AND te.units_affected IS DISTINCT FROM (SELECT count(*) FROM excursion_affected_units
                                              WHERE excursion_id = te.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER temperature_readings_record_exposure
  AFTER INSERT ON temperature_readings
  FOR EACH ROW EXECUTE FUNCTION app.record_excursion_exposure();
