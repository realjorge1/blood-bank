-- ============================================================================
-- 0010_safety_invariants.sql
-- The unit state machine, the release gate, the issue gate, separation-of-duty
-- enforcement, and the read models the hospital portal is built on.
--
-- Everything in this file exists because of NFR-01: a safety invariant that
-- lives only in application code is one refactor away from being gone. The
-- application enforces these rules first, with clear error messages; the
-- database enforces them again, as the thing that is true regardless of which
-- code path ran.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- unit_status_transitions
-- The state machine as data. Declaring it in a table rather than a CASE
-- expression makes it inspectable ("what can happen to a quarantined unit?")
-- and keeps the diagram in the documentation verifiably in step with the code.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_status_transitions (
  status_from     unit_status NOT NULL,
  status_to       unit_status NOT NULL,
  movement        movement_kind NOT NULL,
  -- Permission required of the actor. Checked by the API; recorded here so the
  -- state machine and the permission matrix are described in one place.
  required_permission text NOT NULL,
  requires_reason boolean NOT NULL DEFAULT false,
  description     text NOT NULL,

  PRIMARY KEY (status_from, status_to, movement),
  CONSTRAINT unit_status_transitions_not_identity
    CHECK (status_from <> status_to
           OR movement IN ('relocate', 'modify', 'label', 'count_adjust'))
);

INSERT INTO unit_status_transitions
  (status_from, status_to, movement, required_permission, requires_reason, description) VALUES
  -- Preparation
  ('in_preparation', 'in_preparation', 'label',        'unit:label:print',  false, 'Label printed and verified'),
  ('in_preparation', 'quarantined',    'create',       'unit:create',       false, 'Component prepared; enters mandatory quarantine'),
  ('in_preparation', 'discarded',      'discard',      'unit:discard:approve', true,  'Discarded during preparation'),

  -- The release gate
  ('quarantined',    'available',      'release',      'unit:release',      false, 'Released to issuable stock after testing'),
  ('quarantined',    'discarded',      'discard',      'unit:discard:approve', true,  'Discarded from quarantine'),
  ('quarantined',    'expired',        'expire',       'unit:release',      false, 'Expired while in quarantine'),
  ('quarantined',    'recalled',       'recall',       'unit:recall',       true,  'Recalled during quarantine'),
  ('quarantined',    'quarantined',    'relocate',     'inventory:move',    false, 'Moved within quarantine storage'),
  ('quarantined',    'quarantined',    'modify',       'unit:modify',       false, 'Processed while quarantined'),
  ('quarantined',    'in_transit',     'transfer_out', 'inventory:transfer:create', false, 'Despatched for processing elsewhere'),

  -- Available stock
  ('available',      'reserved',       'reserve',      'reservation:create', false, 'Reserved against a request'),
  ('available',      'quarantined',    'quarantine',   'unit:quarantine',   true,  'Withdrawn from stock'),
  ('available',      'expired',        'expire',       'unit:release',      false, 'Reached expiry'),
  ('available',      'discarded',      'discard',      'unit:discard:approve', true,  'Discarded from stock'),
  ('available',      'recalled',       'recall',       'unit:recall',       true,  'Recalled from stock'),
  ('available',      'in_transit',     'transfer_out', 'inventory:transfer:create', false, 'Despatched to another facility'),
  ('available',      'available',      'relocate',     'inventory:move',    false, 'Moved between storage locations'),
  ('available',      'available',      'modify',       'unit:modify',       false, 'Irradiated, washed or leucodepleted'),
  ('available',      'available',      'count_adjust', 'inventory:count:reconcile', true, 'Stock count reconciliation'),

  -- Reserved
  ('reserved',       'available',       'unreserve',   'reservation:cancel', false, 'Reservation released or lapsed'),
  ('reserved',       'issued',          'issue',       'issuance:issue',     false, 'Issued to a hospital'),
  ('reserved',       'quarantined',     'quarantine',  'unit:quarantine',    true,  'Withdrawn while reserved'),
  ('reserved',       'expired',         'expire',      'unit:release',       false, 'Expired while reserved'),
  ('reserved',       'recalled',        'recall',      'unit:recall',        true,  'Recalled while reserved'),
  ('reserved',       'reserved',        'relocate',    'inventory:move',     false, 'Moved while reserved'),

  -- Issued and beyond
  ('issued',         'transfused',      'issue',       'transfusion:outcome:record', false, 'Transfusion confirmed'),
  ('issued',         'returned',        'return',      'issuance:return:receive',   false, 'Returned unused'),
  ('returned',       'available',       'release',     'issuance:return:disposition', true,  'Returned unit passed assessment and rejoined stock'),
  ('returned',       'discarded',       'discard',     'issuance:return:disposition', true,  'Returned unit failed assessment'),
  ('returned',       'quarantined',     'quarantine',  'unit:quarantine',    true,  'Returned unit held pending investigation'),

  -- Transfer
  ('in_transit',     'available',       'transfer_in', 'inventory:transfer:receive', false, 'Received and accepted at destination'),
  ('in_transit',     'quarantined',     'transfer_in', 'inventory:transfer:receive', false, 'Received into quarantine at destination'),
  ('in_transit',     'discarded',       'discard',     'unit:discard:approve',       true,  'Lost or spoiled in transit'),

  -- Expiry and recall
  ('expired',        'discarded',       'discard',     'unit:discard:approve', true,  'Expired unit disposed of'),
  ('recalled',       'available',       'release',     'unit:release',         true,  'Recall lifted after investigation'),
  ('recalled',       'discarded',       'discard',     'unit:discard:approve', true,  'Recalled unit destroyed'),
  ('recalled',       'quarantined',     'quarantine',  'unit:quarantine',      true,  'Recalled unit held for testing');

COMMENT ON TABLE unit_status_transitions IS
  'The unit state machine, as data. A transition absent from this table is '
  'rejected by trigger (FR-INV-03). Terminal states (discarded, transfused) '
  'appear only as destinations.';

-- ---------------------------------------------------------------------------
-- app.unit_release_blockers(unit)
-- Returns the reasons a unit may NOT be released. An empty array means the
-- gate is satisfied. This is the single implementation of SI-1, called by the
-- trigger below and exposed read-only to the API so the user interface can
-- show the operator exactly what is outstanding.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.unit_release_blockers(p_unit_id uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  blockers   text[] := ARRAY[]::text[];
  u          record;
  d          record;
  missing    integer;
  blocked    integer;
  unverified integer;
BEGIN
  SELECT bu.*, bp.component
    INTO u
    FROM blood_units bu
    JOIN blood_products bp ON bp.id = bu.blood_product_id
   WHERE bu.id = p_unit_id;

  IF NOT FOUND THEN
    RETURN ARRAY['UNIT_NOT_FOUND'];
  END IF;

  SELECT * INTO d FROM donations WHERE id = u.donation_id;

  -- Donation-level blocks.
  IF d.status = 'discarded' THEN
    blockers := blockers || 'DONATION_DISCARDED';
  END IF;

  IF d.determined_abo IS NULL OR d.determined_rh IS NULL THEN
    blockers := blockers || 'DONATION_GROUP_NOT_DETERMINED';
  END IF;

  -- FR-TST-02: the determined group must agree with the donor's history.
  IF d.group_discrepancy THEN
    blockers := blockers || 'GROUP_DISCREPANCY_UNRESOLVED';
  END IF;

  -- Unit-level blocks.
  IF u.abo_group IS NULL OR u.rh_factor IS NULL THEN
    blockers := blockers || 'UNIT_GROUP_NOT_SET';
  END IF;

  IF u.label_verified_at IS NULL THEN
    blockers := blockers || 'LABEL_NOT_VERIFIED';
  END IF;

  IF u.expires_at <= now() THEN
    blockers := blockers || 'UNIT_EXPIRED';
  END IF;

  -- FR-TST-07: every mandatory panel member must have a result at all.
  SELECT count(*) INTO missing
    FROM test_panel_members pm
    JOIN test_definitions td ON td.id = pm.test_definition_id
   WHERE pm.facility_id = d.facility_id
     AND pm.donation_kind = d.kind
     AND pm.is_required
     AND (pm.effective_to IS NULL OR pm.effective_to > d.collection_started_at::date)
     AND pm.effective_from <= d.collection_started_at::date
     AND td.is_mandatory_for_release
     AND td.is_active
     AND NOT EXISTS (
       SELECT 1 FROM test_results tr
        WHERE tr.donation_id = d.id
          AND tr.test_definition_id = td.id
          AND tr.verification <> 'amended'
     );

  IF missing > 0 THEN
    blockers := blockers || format('MANDATORY_TESTS_MISSING:%s', missing);
  END IF;

  -- FR-TST-04: a reactive or indeterminate result is a hard block.
  SELECT count(*) INTO blocked
    FROM test_results tr
    JOIN test_definitions td ON td.id = tr.test_definition_id
   WHERE tr.donation_id = d.id
     AND tr.verification <> 'amended'
     AND td.is_mandatory_for_release
     AND tr.outcome = ANY (td.blocking_outcomes);

  IF blocked > 0 THEN
    blockers := blockers || format('BLOCKING_TEST_RESULTS:%s', blocked);
  END IF;

  -- FR-TST-06: a result that gates release must have been verified by a
  -- second person.
  SELECT count(*) INTO unverified
    FROM test_results tr
    JOIN test_definitions td ON td.id = tr.test_definition_id
   WHERE tr.donation_id = d.id
     AND tr.verification <> 'amended'
     AND td.is_mandatory_for_release
     AND td.requires_verification
     AND tr.verification <> 'verified';

  IF unverified > 0 THEN
    blockers := blockers || format('TESTS_AWAITING_VERIFICATION:%s', unverified);
  END IF;

  RETURN blockers;
END;
$$;

COMMENT ON FUNCTION app.unit_release_blockers(uuid) IS
  'The single implementation of SI-1. Returns an empty array when a unit may '
  'be released, otherwise the specific reasons it may not.';

-- ---------------------------------------------------------------------------
-- Unit transition trigger: state machine + release gate + expiry
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_unit_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  blockers text[];
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN

    -- FR-INV-03: the transition must exist in the state machine.
    IF NOT EXISTS (
      SELECT 1 FROM unit_status_transitions
       WHERE status_from = OLD.status AND status_to = NEW.status
    ) THEN
      RAISE EXCEPTION
        'illegal unit status transition % -> % for unit %',
        OLD.status, NEW.status, OLD.unit_number
        USING ERRCODE = '23514',
              HINT = 'See unit_status_transitions for the permitted transitions.';
    END IF;

    -- SI-1: becoming available requires the release gate to be satisfied.
    -- 'returned' -> 'available' is assessed by unit_returns instead (its own
    -- constraint requires a complete passing physical assessment), and the
    -- recall-lifting path is a documented quality decision.
    IF NEW.status = 'available' AND OLD.status NOT IN ('reserved', 'returned', 'recalled', 'in_transit') THEN
      blockers := app.unit_release_blockers(NEW.id);
      IF array_length(blockers, 1) > 0 THEN
        RAISE EXCEPTION
          'unit % cannot be released: %',
          OLD.unit_number, array_to_string(blockers, ', ')
          USING ERRCODE = '23514';
      END IF;
    END IF;

    -- SI-2: an expired unit can never become issuable. Checked against server
    -- time at the moment of the transition, which is why this is a trigger and
    -- not a CHECK constraint (now() is not immutable).
    IF NEW.status IN ('available', 'reserved', 'issued') AND NEW.expires_at <= now() THEN
      RAISE EXCEPTION
        'unit % expired at % and cannot enter status %',
        OLD.unit_number, NEW.expires_at, NEW.status
        USING ERRCODE = '23514';
    END IF;

  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_transition
  BEFORE UPDATE OF status ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_unit_transition();

-- Initial state: a unit is born in preparation or in quarantine, never
-- available (FR-DON-04 extended to components).
CREATE OR REPLACE FUNCTION app.enforce_unit_initial_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('in_preparation', 'quarantined') THEN
    RAISE EXCEPTION
      'a new unit must start in in_preparation or quarantined, not %', NEW.status
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_initial_state
  BEFORE INSERT ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_unit_initial_state();

-- ---------------------------------------------------------------------------
-- SOD-3: the releaser must not be anyone who recorded a gating test result
-- for that unit's donation.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_release_separation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
      JOIN blood_units bu ON bu.id = NEW.blood_unit_id
     WHERE tr.donation_id = bu.donation_id
       AND td.is_mandatory_for_release
       AND tr.verification <> 'amended'
       AND tr.recorded_by = NEW.released_by
  ) THEN
    RAISE EXCEPTION
      'separation of duties: user % recorded a gating test result for this '
      'unit and may not also release it', NEW.released_by
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER unit_releases_enforce_separation
  BEFORE INSERT ON unit_releases
  FOR EACH ROW EXECUTE FUNCTION app.enforce_release_separation();

-- ---------------------------------------------------------------------------
-- The issue gate: SI-2, SI-4, SI-5 re-validated at the instant of issue.
--
-- The whole gate is re-evaluated here rather than trusting the checks made
-- when the unit was reserved, because time has passed: the unit may have
-- expired, been recalled, or been caught by a temperature excursion since.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_issue_gate() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  u    record;
  iss  record;
  res  record;
  xm   record;
BEGIN
  SELECT * INTO u FROM blood_units WHERE id = NEW.blood_unit_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unit % not found', NEW.blood_unit_id USING ERRCODE = '23503';
  END IF;

  SELECT * INTO iss FROM issuances WHERE id = NEW.issuance_id;

  -- SI-2: not expired, at this instant.
  IF u.expires_at <= now() THEN
    RAISE EXCEPTION
      'unit % expired at % and cannot be issued', u.unit_number, u.expires_at
      USING ERRCODE = '23514';
  END IF;

  -- SI-1 carried forward: the unit must have been released.
  IF u.released_at IS NULL THEN
    RAISE EXCEPTION
      'unit % has not been released to available stock and cannot be issued',
      u.unit_number
      USING ERRCODE = '23514';
  END IF;

  -- Blocking states.
  IF u.status IN ('quarantined', 'recalled', 'discarded', 'expired', 'in_transit') THEN
    RAISE EXCEPTION
      'unit % is in status % and cannot be issued', u.unit_number, u.status
      USING ERRCODE = '23514';
  END IF;

  -- SI-5: not already out. A re-issue is legitimate only after a documented
  -- return that put the unit back into stock.
  IF u.status IN ('issued', 'transfused') THEN
    RAISE EXCEPTION
      'unit % is already issued; it must be returned to stock before re-issue',
      u.unit_number
      USING ERRCODE = '23514';
  END IF;

  IF iss.basis = 'emergency_uncrossmatched' THEN
    -- FR-REQ-15: the emergency pathway skips the crossmatch requirement but
    -- nothing else. The reason and authoriser are already mandated by the
    -- issuances constraints, and a quality review is raised by the service.
    RETURN NEW;
  END IF;

  -- SI-4: the unit must be actively reserved to THIS request and patient.
  IF NEW.reservation_id IS NULL THEN
    RAISE EXCEPTION
      'unit % has no reservation for this issue; only an emergency '
      'uncrossmatched issue may proceed without one', u.unit_number
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO res FROM reservations WHERE id = NEW.reservation_id;

  IF res.blood_unit_id <> NEW.blood_unit_id THEN
    RAISE EXCEPTION 'reservation % is not for unit %',
      NEW.reservation_id, u.unit_number USING ERRCODE = '23514';
  END IF;

  IF res.status <> 'active' THEN
    RAISE EXCEPTION
      'reservation for unit % is % and cannot support an issue',
      u.unit_number, res.status
      USING ERRCODE = '23514';
  END IF;

  IF res.expires_at <= now() THEN
    RAISE EXCEPTION
      'reservation for unit % expired at %', u.unit_number, res.expires_at
      USING ERRCODE = '23514';
  END IF;

  IF res.patient_id <> iss.patient_id THEN
    RAISE EXCEPTION
      'unit % is reserved for a different patient and must not be issued '
      'against this request', u.unit_number
      USING ERRCODE = '23514';
  END IF;

  IF res.request_id <> iss.request_id THEN
    RAISE EXCEPTION
      'unit % is reserved against a different request', u.unit_number
      USING ERRCODE = '23514';
  END IF;

  -- FR-REQ-09 / FR-REQ-13: the crossmatch must be compatible AND verified.
  SELECT * INTO xm FROM compatibility_tests WHERE id = res.compatibility_test_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'no compatibility test recorded for unit %', u.unit_number
      USING ERRCODE = '23514';
  END IF;

  IF xm.outcome <> 'compatible' THEN
    RAISE EXCEPTION
      'compatibility result for unit % is % and does not permit issue',
      u.unit_number, xm.outcome
      USING ERRCODE = '23514';
  END IF;

  IF xm.verification <> 'verified' THEN
    RAISE EXCEPTION
      'compatibility result for unit % has not been independently verified',
      u.unit_number
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER issuance_units_enforce_gate
  BEFORE INSERT ON issuance_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_issue_gate();

COMMENT ON FUNCTION app.enforce_issue_gate() IS
  'Re-validates the complete issue gate at the instant of issue. Deliberately '
  'trusts nothing checked earlier: expiry, recall and excursion state can all '
  'have changed since the unit was reserved.';

-- ---------------------------------------------------------------------------
-- Machine principals may never hold clinical authority (architecture §9.2).
-- This is the structural guarantee behind "no AI decision-making in clinical
-- authorisation": there is no non-human principal that can hold the permission.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_no_clinical_service_accounts() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  offending text;
BEGIN
  SELECT p.key INTO offending
    FROM role_permissions rp
    JOIN permissions p ON p.key = rp.permission_key
    JOIN users u ON u.id = NEW.user_id
   WHERE rp.role_id = NEW.role_id
     AND p.is_clinical
     AND u.principal_kind = 'service'
   LIMIT 1;

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'service principals may not hold clinical permission %', offending
      USING ERRCODE = '42501',
            HINT = 'Clinical authorisation requires a named human user.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ura_no_clinical_service_accounts
  BEFORE INSERT OR UPDATE ON user_role_assignments
  FOR EACH ROW EXECUTE FUNCTION app.enforce_no_clinical_service_accounts();

-- Clinical permissions may never be granted by break-glass elevation either
-- (RBAC §7, rule 6).
CREATE OR REPLACE FUNCTION app.enforce_no_clinical_elevation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM permissions WHERE key = NEW.permission_key AND is_clinical) THEN
    RAISE EXCEPTION
      'permission % is clinical and cannot be granted by elevation', NEW.permission_key
      USING ERRCODE = '42501',
            HINT = 'If the authorised person is unavailable, contact them; do not escalate around them.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER elevations_no_clinical
  BEFORE INSERT ON permission_elevations
  FOR EACH ROW EXECUTE FUNCTION app.enforce_no_clinical_elevation();

-- ---------------------------------------------------------------------------
-- A facility-scoped role assignment must name a facility; a global one must not.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_role_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  global boolean;
BEGIN
  SELECT is_global INTO global FROM roles WHERE id = NEW.role_id;

  IF global AND NEW.facility_id IS NOT NULL THEN
    RAISE EXCEPTION 'global roles must not be scoped to a facility'
      USING ERRCODE = '23514';
  END IF;

  IF NOT global AND NEW.facility_id IS NULL THEN
    RAISE EXCEPTION 'facility-scoped roles require a facility_id'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ura_enforce_role_scope
  BEFORE INSERT OR UPDATE ON user_role_assignments
  FOR EACH ROW EXECUTE FUNCTION app.enforce_role_scope();

-- ---------------------------------------------------------------------------
-- FR-AUD-03: actions that bypass or override a control must carry a reason.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_audit_reason() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.action IN ('override', 'delete')
      OR NEW.action_name LIKE '%.override%'
      OR NEW.action_name LIKE '%.discard%'
      OR NEW.action_name LIKE '%.cancel%'
      OR NEW.action_name LIKE '%.emergency%'
      OR NEW.action_name LIKE '%.recall%')
     AND (NEW.reason IS NULL OR length(btrim(NEW.reason)) < 10) THEN
    RAISE EXCEPTION
      'audit entry for % requires a reason of at least 10 characters', NEW.action_name
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audit_logs_enforce_reason
  BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.enforce_audit_reason();

-- ---------------------------------------------------------------------------
-- FR-NTF-05: no patient-identifying content may leave the trust boundary.
-- Email and SMS payloads are restricted to an allowlist of non-identifying
-- keys. The in-app channel, which sits behind authentication, is unrestricted.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_outbox_no_phi() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := ARRAY[
    'requestNumber', 'issuanceReference', 'unitCount', 'urgency', 'status',
    'facilityName', 'facilityPhone', 'hospitalName', 'deepLink', 'componentName',
    'expiresAt', 'dueAt', 'excursionReference', 'deviceName', 'temperature',
    'reviewReference', 'thresholdName', 'recipientName', 'actionLabel'
  ];
  offending text;
BEGIN
  IF NEW.channel IN ('email', 'sms') THEN
    SELECT k INTO offending
      FROM jsonb_object_keys(NEW.payload) AS k
     WHERE NOT (k = ANY (allowed))
     LIMIT 1;

    IF offending IS NOT NULL THEN
      RAISE EXCEPTION
        'notification payload key "%" is not permitted on the % channel', offending, NEW.channel
        USING ERRCODE = '42501',
              HINT = 'External channels carry a reference and a sign-in prompt, never patient detail (FR-NTF-05).';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER notification_outbox_no_phi
  BEFORE INSERT OR UPDATE ON notification_outbox
  FOR EACH ROW EXECUTE FUNCTION app.enforce_outbox_no_phi();

COMMENT ON FUNCTION app.enforce_outbox_no_phi() IS
  'Allowlist guard on outbound email and SMS payloads. A new template that '
  'tries to interpolate a patient name fails here rather than in production.';

-- ---------------------------------------------------------------------------
-- storage_locations: maintain the materialised path and depth.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.maintain_location_path() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_path  text;
  parent_depth integer;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.path  := NEW.code;
    NEW.depth := 0;
  ELSE
    SELECT path, depth INTO parent_path, parent_depth
      FROM storage_locations WHERE id = NEW.parent_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'parent location % not found', NEW.parent_id USING ERRCODE = '23503';
    END IF;

    NEW.path  := parent_path || '/' || NEW.code;
    NEW.depth := parent_depth + 1;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER storage_locations_maintain_path
  BEFORE INSERT OR UPDATE OF parent_id, code ON storage_locations
  FOR EACH ROW EXECUTE FUNCTION app.maintain_location_path();

-- ---------------------------------------------------------------------------
-- Quarantined units must physically sit in quarantine storage, so the digital
-- state and the shelf agree. A mismatch here is exactly the condition that
-- causes a quarantined bag to be picked by mistake.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_quarantine_location() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  is_quarantine_store boolean;
BEGIN
  IF NEW.status = 'quarantined' AND NEW.location_id IS NOT NULL THEN
    SELECT sl.is_quarantine_store INTO is_quarantine_store
      FROM storage_locations sl WHERE sl.id = NEW.location_id;

    IF NOT COALESCE(is_quarantine_store, false) THEN
      -- Walk up the hierarchy: a shelf inside a quarantine fridge qualifies.
      SELECT EXISTS (
        SELECT 1 FROM storage_locations anc
         WHERE anc.is_quarantine_store
           AND (SELECT path FROM storage_locations WHERE id = NEW.location_id)
               LIKE anc.path || '%'
      ) INTO is_quarantine_store;
    END IF;

    IF NOT COALESCE(is_quarantine_store, false) THEN
      RAISE EXCEPTION
        'a quarantined unit must be stored in a location flagged as quarantine storage'
        USING ERRCODE = '23514',
              HINT = 'Move the bag to the quarantine store, or flag this location as one.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_quarantine_location
  BEFORE INSERT OR UPDATE OF status, location_id ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_quarantine_location();

-- ============================================================================
-- READ MODELS
-- ============================================================================

-- ---------------------------------------------------------------------------
-- availability_aggregate
-- The hospital portal's ONLY window onto inventory (FR-HSP-04).
--
-- Privacy by construction: the view projects counts and nothing else. There is
-- no unit identifier, no DIN, no donation date, no donor attribute and no
-- patient attribute in its column list, so no portal response built from it can
-- leak one (FR-HSP-05, SI-12).
--
-- Not security_invoker: the view is owned by the schema owner and therefore
-- reads blood_units without being blocked by the hospital-denial policy in
-- 0009. The facility predicate below is consequently load-bearing and is
-- covered by its own test.
-- ---------------------------------------------------------------------------
CREATE VIEW availability_aggregate
WITH (security_barrier = true) AS
  SELECT
    bu.facility_id,
    bp.id            AS blood_product_id,
    bp.code          AS product_code,
    bp.name          AS product_name,
    bp.component,
    bu.abo_group,
    bu.rh_factor,
    count(*)                                                      AS available_count,
    count(*) FILTER (WHERE bu.expires_at <= now() + interval '3 days')  AS expiring_3d,
    count(*) FILTER (WHERE bu.expires_at <= now() + interval '7 days')  AS expiring_7d,
    count(*) FILTER (WHERE bu.is_irradiated)                       AS irradiated_count,
    count(*) FILTER (WHERE bu.is_leucodepleted)                    AS leucodepleted_count,
    count(*) FILTER (WHERE bu.is_cmv_negative IS TRUE)             AS cmv_negative_count,
    min(bu.expires_at)                                             AS earliest_expiry,
    now()                                                          AS as_of
  FROM blood_units bu
  JOIN blood_products bp ON bp.id = bu.blood_product_id
  WHERE bu.status = 'available'          -- FR-HSP-06: issuable stock only
    AND bu.expires_at > now()
    AND bu.released_at IS NOT NULL
    AND bu.facility_id = app.current_facility_id()
  GROUP BY bu.facility_id, bp.id, bp.code, bp.name, bp.component, bu.abo_group, bu.rh_factor;

COMMENT ON VIEW availability_aggregate IS
  'Aggregate availability for the hospital portal. Counts only: the view has no '
  'column capable of carrying a unit identifier or any personal data (FR-HSP-05). '
  'Indicative, with as_of as the freshness timestamp required by FR-HSP-07.';

GRANT SELECT ON availability_aggregate TO haemos_app, haemos_readonly;

-- ---------------------------------------------------------------------------
-- unit_traceability
-- Forward and reverse trace in one row per unit (FR-AUD-06).
-- Internal only; carries identifiers by design.
-- ---------------------------------------------------------------------------
CREATE VIEW unit_traceability AS
  SELECT
    bu.id                AS blood_unit_id,
    bu.facility_id,
    bu.unit_number,
    bu.din,
    bu.status,
    bu.abo_group,
    bu.rh_factor,
    bu.collected_at,
    bu.expires_at,
    bp.code              AS product_code,
    bp.component,
    d.id                 AS donation_id,
    d.kind               AS donation_kind,
    d.collection_started_at,
    dn.id                AS donor_id,
    dn.donor_number,
    bu.parent_unit_id,
    iss.id               AS issuance_id,
    iss.reference        AS issuance_reference,
    iss.issued_at,
    p.id                 AS patient_id,
    p.patient_number,
    h.id                 AS hospital_id,
    h.name               AS hospital_name,
    tro.result           AS transfusion_result
  FROM blood_units bu
  JOIN blood_products bp ON bp.id = bu.blood_product_id
  JOIN donations d       ON d.id  = bu.donation_id
  JOIN donors dn         ON dn.id = d.donor_id
  LEFT JOIN issuance_units iu ON iu.blood_unit_id = bu.id
  LEFT JOIN issuances iss     ON iss.id = iu.issuance_id
  LEFT JOIN patients p        ON p.id = iss.patient_id
  LEFT JOIN hospitals h       ON h.id = iss.hospital_id
  LEFT JOIN transfusion_outcomes tro
         ON tro.blood_unit_id = bu.id AND tro.issuance_id = iss.id;

COMMENT ON VIEW unit_traceability IS
  'Donor -> donation -> unit -> issue -> patient, in both directions '
  '(FR-AUD-06). Internal use only; never exposed to the portal.';

GRANT SELECT ON unit_traceability TO haemos_app, haemos_readonly;

-- ---------------------------------------------------------------------------
-- unit_release_status
-- Drives the "why can't I release this?" panel in the user interface, using
-- the same function the trigger enforces, so the screen and the gate can never
-- disagree.
-- ---------------------------------------------------------------------------
CREATE VIEW unit_release_status AS
  SELECT
    bu.id            AS blood_unit_id,
    bu.facility_id,
    bu.unit_number,
    bu.status,
    bu.released_at,
    app.unit_release_blockers(bu.id) AS blockers,
    array_length(app.unit_release_blockers(bu.id), 1) IS NULL AS is_releasable
  FROM blood_units bu
  WHERE bu.status IN ('in_preparation', 'quarantined');

GRANT SELECT ON unit_release_status TO haemos_app, haemos_readonly;

-- ---------------------------------------------------------------------------
-- Stock position for internal dashboards.
-- ---------------------------------------------------------------------------
CREATE VIEW stock_position AS
  SELECT
    bu.facility_id,
    bp.code       AS product_code,
    bp.component,
    bu.abo_group,
    bu.rh_factor,
    bu.status,
    count(*)      AS unit_count,
    min(bu.expires_at) AS earliest_expiry,
    count(*) FILTER (WHERE bu.expires_at <= now() + interval '24 hours') AS expiring_24h,
    count(*) FILTER (WHERE bu.expires_at <= now() + interval '7 days')   AS expiring_7d
  FROM blood_units bu
  JOIN blood_products bp ON bp.id = bu.blood_product_id
  WHERE bu.status NOT IN ('discarded', 'transfused')
  GROUP BY bu.facility_id, bp.code, bp.component, bu.abo_group, bu.rh_factor, bu.status;

GRANT SELECT ON stock_position TO haemos_app, haemos_readonly;
