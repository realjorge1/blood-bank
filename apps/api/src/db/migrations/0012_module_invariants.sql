-- ============================================================================
-- 0012_module_invariants.sql
-- Database-level rules that modules M2 (donor & donation), M3 (testing &
-- components) and M4 (inventory & cold chain) rest on.
--
-- Every rule here is checked by the application first, so the operator gets a
-- message naming what is wrong and what to do. These are the second line: true
-- whichever code path ran, including a direct SQL session. Each has a probe in
-- verify.ts with the prefix MOD-.
--
-- Errors raised by the triggers below carry a constraint name
-- (RAISE ... USING CONSTRAINT), so the API's error mapper turns a trigger
-- refusal into the same actionable message a named CHECK would produce. A
-- trigger that raised without one would reach the operator as a generic
-- "refused by a data integrity rule".
--
-- Three defects in the 0011 release gate are also fixed here; see section F.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- A. Identifier allocation gains quality reviews
--
-- A deferral override raises a quality review (FR-DNR-07), and a review needs
-- a reference a person can quote. The allocator's kind list is a CHECK, so it
-- is widened here rather than by editing 0002.
-- ---------------------------------------------------------------------------
ALTER TABLE identifier_sequences DROP CONSTRAINT identifier_sequences_kind;
ALTER TABLE identifier_sequences
  ADD CONSTRAINT identifier_sequences_kind
    CHECK (kind IN ('donor', 'donation', 'unit', 'request', 'sample',
                    'transfer', 'count', 'deviation', 'excursion', 'quality_review'));

-- ---------------------------------------------------------------------------
-- B. Donations
-- ---------------------------------------------------------------------------

-- A donation is born in progress (collection under way) or collected
-- (recorded after the fact). Never processed or discarded on arrival: both of
-- those are states a donation reaches by something happening to it, and each
-- of those happenings is a recorded act.
CREATE OR REPLACE FUNCTION app.enforce_donation_initial_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('in_progress', 'collected') THEN
    RAISE EXCEPTION
      'a new donation must start in_progress or collected, not %', NEW.status
      USING ERRCODE = '23514', CONSTRAINT = 'donations_initial_state';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER donations_enforce_initial_state
  BEFORE INSERT ON donations
  FOR EACH ROW EXECUTE FUNCTION app.enforce_donation_initial_state();

-- FR-DNR-07: a donation cannot be taken from an actively deferred donor unless
-- a named person overrode the deferral with a reason. The override columns are
-- already constrained to be reasoned and paired (0004); this makes them
-- REQUIRED whenever a deferral is in force.
--
-- A deferral is in force on date d when starts_on <= d <= ends_on, with a NULL
-- ends_on (permanent) never ending. The end date is INCLUSIVE — the last day
-- the donor is deferred — because that is the safe reading of an ambiguous
-- boundary, and it is the reading the eligibility screen uses. A donor
-- deferred "until the 14th" does not give on the 14th.
--
-- Lifted deferrals do not count: lifting is itself reasoned and attributed
-- (donor_deferrals_lift_reasoned).
--
-- Deferral dates are calendar dates on the facility's calendar, so the
-- collection instant is converted with the facility's time zone, not the
-- database session's. At 01:00 in Nairobi it is still yesterday in UTC, and a
-- deferral ending "today" would otherwise be read against the wrong day.
CREATE OR REPLACE FUNCTION app.enforce_donation_deferral() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  in_force  integer;
  local_day date;
BEGIN
  SELECT (NEW.collection_started_at AT TIME ZONE f.timezone)::date
    INTO local_day
    FROM facilities f WHERE f.id = NEW.facility_id;

  -- A facility row this context cannot read leaves local_day NULL; fall back
  -- to the UTC date rather than to no check at all.
  local_day := COALESCE(local_day, (NEW.collection_started_at AT TIME ZONE 'UTC')::date);

  SELECT count(*) INTO in_force
    FROM donor_deferrals dd
   WHERE dd.donor_id = NEW.donor_id
     AND dd.lifted_at IS NULL
     AND dd.starts_on <= local_day
     AND (dd.ends_on IS NULL OR dd.ends_on >= local_day);

  IF in_force > 0 AND NEW.deferral_override_by IS NULL THEN
    RAISE EXCEPTION
      'donor % has an active deferral; a donation requires a reasoned override', NEW.donor_id
      USING ERRCODE = '23514', CONSTRAINT = 'donations_donor_not_deferred',
            HINT = 'Lift the deferral with a reason, or record a reasoned override (donor:defer:override).';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER donations_enforce_deferral
  BEFORE INSERT ON donations
  FOR EACH ROW EXECUTE FUNCTION app.enforce_donation_deferral();

-- ---------------------------------------------------------------------------
-- C. Test results: supersede and retain
--
-- A result, once written, is a statement of what the bench found. It is never
-- edited. A correction is an AMENDMENT: the old row is marked 'amended' and
-- kept, and a new row points at it through supersedes_id with a reason. That
-- is what lets an investigation see that a donation was once recorded HIV
-- reactive, by whom, and why it no longer is.
--
-- Permitted changes to an existing row, and nothing else:
--   * a 'pending' placeholder receives its result, once;
--   * unverified -> verified or rejected, by the person who checked it;
--   * unverified, verified or rejected -> amended, when superseded.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_result_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The subject and the assay never change: a result moved to another
  -- donation is a result that now describes the wrong bag.
  IF ROW(NEW.test_definition_id, NEW.subject_kind, NEW.donation_id,
         NEW.patient_id, NEW.blood_unit_id, NEW.facility_id, NEW.supersedes_id)
     IS DISTINCT FROM
     ROW(OLD.test_definition_id, OLD.subject_kind, OLD.donation_id,
         OLD.patient_id, OLD.blood_unit_id, OLD.facility_id, OLD.supersedes_id) THEN
    RAISE EXCEPTION
      'test result % cannot be moved to another subject or assay', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'test_results_result_immutable';
  END IF;

  -- The finding itself. Settable once on a pending placeholder; fixed after.
  IF OLD.outcome <> 'pending' AND
     ROW(NEW.outcome, NEW.result_detail, NEW.abo_result, NEW.rh_result,
         NEW.assay_name, NEW.assay_lot, NEW.analyser_id, NEW.tested_at,
         NEW.recorded_by, NEW.recorded_at, NEW.amendment_reason)
     IS DISTINCT FROM
     ROW(OLD.outcome, OLD.result_detail, OLD.abo_result, OLD.rh_result,
         OLD.assay_name, OLD.assay_lot, OLD.analyser_id, OLD.tested_at,
         OLD.recorded_by, OLD.recorded_at, OLD.amendment_reason) THEN
    RAISE EXCEPTION
      'test result % is a recorded finding and cannot be edited; amend it instead', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'test_results_result_immutable',
            HINT = 'Supersede the result with a new one (test:amend) and give the reason.';
  END IF;

  IF NEW.verification IS DISTINCT FROM OLD.verification THEN
    IF NOT (
         (OLD.verification = 'unverified'
            AND NEW.verification IN ('verified', 'rejected', 'amended'))
      OR (OLD.verification IN ('verified', 'rejected') AND NEW.verification = 'amended')
    ) THEN
      RAISE EXCEPTION
        'test result % cannot move from % to %', OLD.id, OLD.verification, NEW.verification
        USING ERRCODE = '23514', CONSTRAINT = 'test_results_verification_transition';
    END IF;
  END IF;

  -- Who checked it is as much a part of the record as what was found.
  IF OLD.verification <> 'unverified' AND
     ROW(NEW.verified_by, NEW.verified_at) IS DISTINCT FROM ROW(OLD.verified_by, OLD.verified_at) THEN
    RAISE EXCEPTION
      'the verification of test result % is recorded and cannot be changed', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'test_results_verification_transition';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER test_results_enforce_immutability
  BEFORE UPDATE ON test_results
  FOR EACH ROW EXECUTE FUNCTION app.enforce_result_immutability();

-- ---------------------------------------------------------------------------
-- D. Units
-- ---------------------------------------------------------------------------

-- A unit cannot be prepared from a donation that has already shown a reactive
-- mandatory marker, or from one that was discarded at collection. The release
-- gate would hold such a unit anyway; refusing to create it means there is no
-- bag on a shelf with a clean-looking label waiting to be mistaken for stock.
--
-- Only 'reactive' blocks preparation, not 'indeterminate'. Components are
-- prepared within hours of collection, before testing completes, and an
-- indeterminate marker is routinely resolved by repeat testing; refusing
-- preparation then would waste platelets that cannot wait. Such units are
-- still held by the release gate until the result is resolved.
--
-- Branches on origin, never on a NULL donation_id (CLAUDE.md, rule 11).
CREATE OR REPLACE FUNCTION app.enforce_unit_source_donation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin <> 'in_house' THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM donations d WHERE d.id = NEW.donation_id AND d.status = 'discarded'
  ) THEN
    RAISE EXCEPTION
      'unit % cannot be prepared: its donation was discarded', NEW.unit_number
      USING ERRCODE = '23514', CONSTRAINT = 'blood_units_not_from_discarded_donation';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.donation_id = NEW.donation_id
       AND tr.verification IN ('unverified', 'verified')
       AND td.is_mandatory_for_release
       AND tr.outcome = 'reactive'
  ) THEN
    RAISE EXCEPTION
      'unit % cannot be prepared: its donation has a reactive mandatory marker', NEW.unit_number
      USING ERRCODE = '23514', CONSTRAINT = 'blood_units_not_from_reactive_donation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_source_donation
  BEFORE INSERT ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_unit_source_donation();

-- Processing can only shorten shelf life (FR-CMP-06). unit_modifications
-- already refuses a modification row that records an extension; this makes
-- the unit itself refuse one, so no code path — including one that forgets to
-- write the modification row — can move an expiry later.
CREATE OR REPLACE FUNCTION app.forbid_expiry_extension() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.expires_at > OLD.expires_at THEN
    RAISE EXCEPTION
      'unit % expiry cannot be moved later (% -> %)',
      OLD.unit_number, OLD.expires_at, NEW.expires_at
      USING ERRCODE = '23514', CONSTRAINT = 'blood_units_expiry_never_extended';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_forbid_expiry_extension
  BEFORE UPDATE OF expires_at ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.forbid_expiry_extension();

-- Once a unit has been released, its group is what the label, the stock count
-- and every crossmatch decision since have relied on. Changing it in place
-- would rewrite that history silently. A unit whose group is wrong is
-- quarantined and investigated, never relabelled in the database.
CREATE OR REPLACE FUNCTION app.enforce_released_group_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_at IS NOT NULL
     AND ROW(NEW.abo_group, NEW.rh_factor) IS DISTINCT FROM ROW(OLD.abo_group, OLD.rh_factor) THEN
    RAISE EXCEPTION
      'unit % has been released as % %; its group cannot be changed',
      OLD.unit_number, OLD.abo_group, OLD.rh_factor
      USING ERRCODE = '23514', CONSTRAINT = 'blood_units_group_fixed_after_release',
            HINT = 'Quarantine the unit and raise a deviation.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_released_group_fixed
  BEFORE UPDATE OF abo_group, rh_factor ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_released_group_fixed();

-- SOD-6, structural half: a unit reaches 'discarded' only through an approved
-- discard. unit_discards already requires the approver to differ from the
-- requester; without this, a direct status update would skip both people.
CREATE OR REPLACE FUNCTION app.enforce_discard_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'discarded' AND OLD.status IS DISTINCT FROM 'discarded' THEN
    IF NOT EXISTS (
      SELECT 1 FROM unit_discards ud
       WHERE ud.blood_unit_id = NEW.id
         AND ud.approved_at IS NOT NULL
         AND ud.rejected_at IS NULL
    ) THEN
      RAISE EXCEPTION
        'unit % cannot be discarded without an approved discard request', OLD.unit_number
        USING ERRCODE = '23514', CONSTRAINT = 'blood_units_discard_approved',
              HINT = 'Request the discard; a second person approves it (SOD-6).';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_discard_approval
  BEFORE UPDATE OF status ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_discard_approval();

-- ---------------------------------------------------------------------------
-- E. Temperature excursions
--
-- A unit that sat in a device while it was out of range is HELD until a person
-- with temperature:excursion:review decides what happens to it. It is not
-- auto-quarantined: quarantine must be physical (blood_units are refused a
-- quarantined status outside a quarantine store, 0010), and moving a bag is
-- something a person does with their hands. So the hold is enforced at every
-- gate the unit could pass through instead:
--
--   * release            — the release gate lists TEMPERATURE_EXCURSION_UNRESOLVED;
--   * reservation, issue — refused by the triggers below;
--   * closing the excursion — refused while any unit is undecided.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.unit_has_unresolved_excursion(p_unit_id uuid)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM excursion_affected_units eau
     WHERE eau.blood_unit_id = p_unit_id
       AND eau.disposition = 'pending'
  )
$$;

COMMENT ON FUNCTION app.unit_has_unresolved_excursion(uuid) IS
  'True while a unit was exposed to a temperature excursion and nobody has yet '
  'decided whether it may be kept. Such a unit may not be released, reserved or issued.';

CREATE OR REPLACE FUNCTION app.enforce_excursion_closure() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  undecided integer;
BEGIN
  IF NEW.status IN ('closed_acceptable', 'closed_units_discarded')
     AND OLD.status NOT IN ('closed_acceptable', 'closed_units_discarded') THEN
    SELECT count(*) INTO undecided
      FROM excursion_affected_units
     WHERE excursion_id = NEW.id AND disposition = 'pending';

    IF undecided > 0 THEN
      RAISE EXCEPTION
        'excursion % cannot be closed: % affected unit(s) have no disposition',
        OLD.reference, undecided
        USING ERRCODE = '23514', CONSTRAINT = 'temperature_excursions_units_dispositioned',
              HINT = 'Record retained, discarded or quarantined for every affected unit first.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER temperature_excursions_enforce_closure
  BEFORE UPDATE OF status ON temperature_excursions
  FOR EACH ROW EXECUTE FUNCTION app.enforce_excursion_closure();

CREATE OR REPLACE FUNCTION app.enforce_no_unresolved_excursion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF app.unit_has_unresolved_excursion(NEW.blood_unit_id) THEN
    RAISE EXCEPTION
      'unit % was exposed to a temperature excursion that has not been reviewed', NEW.blood_unit_id
      USING ERRCODE = '23514', CONSTRAINT = 'unit_temperature_excursion_unresolved',
            HINT = 'A reviewer must disposition the unit on the excursion before it can be used.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reservations_enforce_no_unresolved_excursion
  BEFORE INSERT ON reservations
  FOR EACH ROW EXECUTE FUNCTION app.enforce_no_unresolved_excursion();

CREATE TRIGGER issuance_units_enforce_no_unresolved_excursion
  BEFORE INSERT ON issuance_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_no_unresolved_excursion();

-- ============================================================================
-- F. THE RELEASE GATE, REVISED
--
-- Replaces the 0011 implementation. The provenance branch, the early returns
-- and the load-bearing ::text casts are carried over unchanged. Five things
-- are added, and three of them close holes in 0011:
--
-- 1. (both)     TEMPERATURE_EXCURSION_UNRESOLVED — section E above.
--
-- 2. (external) DEFECT FIXED. 0011 counted a confirmatory group as present when
--    it was merely VERIFIED. A verified grouping row that states no group —
--    abo_result NULL, outcome 'indeterminate' — satisfied "confirmed", so a
--    bench that could not group a bag would have opened the gate for it. A
--    confirmation now has to state a group and carry a non-blocking outcome.
--
-- 3. (in-house) DEFECT FIXED. 0011 checked that the donation HAD a determined
--    group and that the unit HAD a group, but never that they were the SAME.
--    A unit labelled A positive from a donation determined O negative passed.
--    UNIT_GROUP_DIFFERS_FROM_DONATION closes that.
--
-- 4. (in-house) The donation's determined group must be stated by a live,
--    verified grouping result, and no live grouping result may contradict it.
--    The group is written by the application; this checks the application
--    wrote what the bench found.
--
-- 5. (in-house) DEFECT FIXED. With no mandatory panel in force for the
--    donation's kind and date, 0011 found nothing missing, nothing blocking and
--    nothing unverified, and passed. MANDATORY_PANEL_UNDEFINED closes that.
-- ============================================================================
CREATE OR REPLACE FUNCTION app.unit_release_blockers(p_unit_id uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  blockers      text[] := ARRAY[]::text[];
  u             record;
  d             record;
  r             record;
  confirm_req   boolean;
  missing       integer;
  blocked       integer;
  unverified    integer;
  confirmed     integer;
  recorded      integer;
  discrepant    integer;
  supporting    integer;
  contradicting integer;
  panel_size    integer;
BEGIN
  SELECT bu.*, bp.component
    INTO u
    FROM blood_units bu
    JOIN blood_products bp ON bp.id = bu.blood_product_id
   WHERE bu.id = p_unit_id;

  IF NOT FOUND THEN
    RETURN ARRAY['UNIT_NOT_FOUND'];
  END IF;

  -- Checks common to both provenances: statements about the bag in front of
  -- the operator, not about how it got here.
  IF u.abo_group IS NULL OR u.rh_factor IS NULL THEN
    blockers := blockers || 'UNIT_GROUP_NOT_SET'::text;
  END IF;

  IF u.label_verified_at IS NULL THEN
    blockers := blockers || 'LABEL_NOT_VERIFIED'::text;
  END IF;

  IF u.expires_at <= now() THEN
    blockers := blockers || 'UNIT_EXPIRED'::text;
  END IF;

  IF app.unit_has_unresolved_excursion(u.id) THEN
    blockers := blockers || 'TEMPERATURE_EXCURSION_UNRESOLVED'::text;
  END IF;

  -- =========================================================================
  -- EXTERNAL: the supplier performed and released the testing.
  -- =========================================================================
  IF u.origin = 'external' THEN

    SELECT ur.*, es.status AS supplier_status, es.name AS supplier_name
      INTO r
      FROM unit_receipts ur
      JOIN external_suppliers es ON es.id = ur.supplier_id
     WHERE ur.id = u.unit_receipt_id;

    IF NOT FOUND THEN
      RETURN blockers || 'RECEIPT_RECORD_MISSING'::text;
    END IF;

    IF r.supplier_status <> 'active' THEN
      blockers := blockers || format('SUPPLIER_NOT_ACTIVE:%s', r.supplier_status);
    END IF;

    IF r.documentation_reference IS NULL
       OR length(btrim(r.documentation_reference)) = 0 THEN
      blockers := blockers || 'SUPPLIER_DOCUMENTATION_MISSING'::text;
    END IF;

    IF NOT r.cold_chain_acceptable THEN
      blockers := blockers || 'RECEIPT_COLD_CHAIN_UNACCEPTABLE'::text;
    END IF;

    -- NULL (unreadable) is read as "required", never as permission.
    SELECT external_group_confirmation_required
      INTO confirm_req FROM facilities WHERE id = u.facility_id;

    IF NOT FOUND THEN
      blockers := blockers || 'FACILITY_CONFIGURATION_UNREADABLE'::text;
    END IF;

    -- A confirmation must STATE a group, with an outcome the assay does not
    -- treat as blocking, and be independently verified (item 2 above).
    --
    -- The three ways of falling short are reported separately because each
    -- sends the operator somewhere different: a verified reading that found
    -- no group needs a repeat test, not a second signature.
    SELECT
      count(*) FILTER (WHERE tr.verification = 'verified'
                         AND tr.abo_result IS NOT NULL
                         AND NOT (tr.outcome = ANY (td.blocking_outcomes))),
      count(*) FILTER (WHERE tr.verification = 'unverified'),
      count(*) FILTER (WHERE tr.verification = 'verified')
      INTO confirmed, unverified, recorded
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.blood_unit_id = u.id
       AND tr.subject_kind = 'unit'
       AND td.category = 'abo_rh_grouping'
       AND tr.verification NOT IN ('amended', 'rejected');

    IF COALESCE(confirm_req, true) AND confirmed = 0 THEN
      IF recorded > 0 THEN
        blockers := blockers || 'GROUP_CONFIRMATION_INCONCLUSIVE'::text;
      ELSIF unverified > 0 THEN
        blockers := blockers || 'GROUP_CONFIRMATION_AWAITING_VERIFICATION'::text;
      ELSE
        blockers := blockers || 'GROUP_CONFIRMATION_MISSING'::text;
      END IF;
    END IF;

    -- Two statements of a unit's group disagreeing blocks release whether or
    -- not confirmation was required. A REJECTED reading still counts here:
    -- rejecting a contradiction is not the same as resolving it, and only a
    -- superseding result (an amendment, with its reason) clears it.
    SELECT count(*) INTO discrepant
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.blood_unit_id = u.id
       AND tr.subject_kind = 'unit'
       AND td.category = 'abo_rh_grouping'
       AND tr.verification <> 'amended'
       AND tr.abo_result IS NOT NULL
       AND (tr.abo_result IS DISTINCT FROM u.abo_group
         OR tr.rh_result  IS DISTINCT FROM u.rh_factor);

    IF discrepant > 0 THEN
      blockers := blockers || 'GROUP_CONFIRMATION_DISCREPANT'::text;
    END IF;

    RETURN blockers;
  END IF;

  -- =========================================================================
  -- IN-HOUSE: the full SI-1 gate.
  -- =========================================================================
  SELECT * INTO d FROM donations WHERE id = u.donation_id;

  IF NOT FOUND THEN
    RETURN blockers || 'DONATION_RECORD_MISSING'::text;
  END IF;

  IF d.status = 'discarded' THEN
    blockers := blockers || 'DONATION_DISCARDED'::text;
  END IF;

  -- Item 5 (DEFECT FIXED): the counts below are "panel members with no
  -- result", "results that block" and "results not verified". If NO mandatory
  -- panel is in force for this donation's kind on its collection date — a
  -- kind nobody configured, or a collection dated before the panel took
  -- effect — all three are zero and every infectious-marker check passes on
  -- absence of data. An empty panel is the most-blocked state there is.
  SELECT count(*) INTO panel_size
    FROM test_panel_members pm
    JOIN test_definitions td ON td.id = pm.test_definition_id
   WHERE pm.facility_id = d.facility_id
     AND pm.donation_kind = d.kind
     AND pm.is_required
     AND (pm.effective_to IS NULL OR pm.effective_to > d.collection_started_at::date)
     AND pm.effective_from <= d.collection_started_at::date
     AND td.is_mandatory_for_release
     AND td.is_active;

  IF panel_size = 0 THEN
    blockers := blockers || 'MANDATORY_PANEL_UNDEFINED'::text;
  END IF;

  IF d.determined_abo IS NULL OR d.determined_rh IS NULL THEN
    blockers := blockers || 'DONATION_GROUP_NOT_DETERMINED'::text;
  ELSE
    -- Item 4: the determined group must be what a verified result says, and
    -- nothing live may say otherwise. As above, a rejected contradiction
    -- still holds the gate until it is superseded.
    SELECT
      count(*) FILTER (WHERE tr.verification = 'verified'
                         AND tr.abo_result = d.determined_abo
                         AND tr.rh_result = d.determined_rh),
      count(*) FILTER (WHERE tr.abo_result IS NOT NULL
                         AND (tr.abo_result <> d.determined_abo
                           OR tr.rh_result <> d.determined_rh))
      INTO supporting, contradicting
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.donation_id = d.id
       AND tr.subject_kind = 'donation'
       AND td.category = 'abo_rh_grouping'
       AND tr.verification <> 'amended';

    IF supporting = 0 THEN
      blockers := blockers || 'DONATION_GROUP_UNSUPPORTED'::text;
    END IF;

    IF contradicting > 0 THEN
      blockers := blockers || 'DONATION_GROUP_CONTRADICTED'::text;
    END IF;

    -- Item 3: the bag carries the donation's group, or it does not leave.
    IF u.abo_group IS NOT NULL
       AND (u.abo_group <> d.determined_abo OR u.rh_factor <> d.determined_rh) THEN
      blockers := blockers || 'UNIT_GROUP_DIFFERS_FROM_DONATION'::text;
    END IF;
  END IF;

  -- FR-TST-02: the determined group must agree with the donor's history.
  IF d.group_discrepancy THEN
    blockers := blockers || 'GROUP_DISCREPANCY_UNRESOLVED'::text;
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
  -- second person. A rejected result is not verified, so it holds the gate
  -- until it is superseded.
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
  'The single implementation of SI-1, branched on unit provenance (0011, '
  'revised 0012). Returns an empty array when a unit may be released, '
  'otherwise the specific reasons it may not.';

-- ---------------------------------------------------------------------------
-- G. Finding a donor by name
--
-- Donor names are encrypted (0004), so SQL cannot search them. The existing
-- blind indexes answer exact questions — this national id, this phone — but
-- the commonest question at a donor clinic is "is Wanjiku Kamau already
-- registered?", asked with nothing but a name.
--
-- name_search_bidx is a keyed HMAC of the Soundex code of the family name.
-- It is deliberately coarse: hundreds of donors share each code, so the index
-- narrows a search to a candidate set that the application decrypts and
-- filters, and it discloses nothing an attacker could not guess from the
-- distribution of surnames. It is NOT a duplicate detector — that is
-- identity_bidx, which also takes the initial and birth year.
-- ---------------------------------------------------------------------------
ALTER TABLE donors ADD COLUMN name_search_bidx bytea;

CREATE INDEX donors_name_search_idx
  ON donors (facility_id, name_search_bidx)
  WHERE name_search_bidx IS NOT NULL;

COMMENT ON COLUMN donors.name_search_bidx IS
  'Keyed HMAC of soundex(family name). Coarse by design: narrows a name search '
  'to candidates the application decrypts and filters; never matched alone.';
