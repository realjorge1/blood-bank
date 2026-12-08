-- ============================================================================
-- 0011_unit_provenance.sql
-- Unit provenance as a first-class variant: in-house and external units in
-- one inventory, one release gate and one issue path.
--
-- See docs/adr/0009-unit-provenance.md for the decision and its alternatives.
--
-- WHY THIS EXISTS
--
-- Until this migration, every row in blood_units had to descend from a
-- donation collected at the same facility: blood_units.donation_id was NOT
-- NULL and donations.donor_id was NOT NULL. That models a *collecting* blood
-- bank. It cannot model a hospital transfusion laboratory, which holds stock
-- it did not collect, received from a regional or national blood service.
--
-- Haemos supports both facility profiles on one schema (PRD §4.4), so a unit's
-- provenance becomes an explicit, immutable, database-enforced variant:
--
--   origin = 'in_house'  -> donation_id NOT NULL. Collected here. The existing
--                           release gate applies unchanged: every mandatory
--                           assay present, non-blocking and verified.
--   origin = 'external'  -> unit_receipt_id NOT NULL. Received from a
--                           registered supplier that performed and released
--                           the testing. The gate applies a DIFFERENT and
--                           EXPLICIT set of checks (see below).
--
-- THE HAZARD THIS MIGRATION IS WRITTEN AGAINST
--
-- Making donation_id nullable without rewriting app.unit_release_blockers
-- would have been actively dangerous. That function reaches the mandatory-test
-- checks through the donation:
--
--     SELECT * INTO d FROM donations WHERE id = u.donation_id;
--     ... WHERE pm.facility_id = d.facility_id AND pm.donation_kind = d.kind
--
-- With a NULL donation_id the record `d` is all NULLs, no test_panel_members
-- row matches, and the count of missing mandatory tests comes back ZERO. The
-- infectious-disease half of SI-1 would then be satisfied by *absence of data*
-- rather than by a decision — the worst failure mode available to this
-- product. An untested unit would be releasable and the panel would show no
-- blockers.
--
-- So the function below branches on origin and returns early, and the in-house
-- branch additionally refuses to proceed when the donation row is missing.
-- A unit never falls through one provenance's checks into the other's.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- The variant discriminator.
-- ---------------------------------------------------------------------------
CREATE TYPE unit_origin AS ENUM ('in_house', 'external');

COMMENT ON TYPE unit_origin IS
  'How a unit entered this facility''s custody. Immutable once set: it selects '
  'which release gate applies, so it is part of the traceability spine.';

-- ---------------------------------------------------------------------------
-- Facility capabilities
--
-- Which profile a facility operates. These are columns rather than keys in
-- facilities.settings because they gate a safety path: a release decision
-- reads external_group_confirmation_required, and a typed, constrained column
-- is the right home for anything a trigger depends on.
-- ---------------------------------------------------------------------------
ALTER TABLE facilities
  -- May collect from donors and prepare units in house (a collecting blood
  -- bank, collection centre or processing centre).
  ADD COLUMN collects_donations     boolean NOT NULL DEFAULT true,

  -- May take units into stock from a registered external supplier (a hospital
  -- transfusion laboratory, and also a collecting bank that imports stock).
  ADD COLUMN receives_external_units boolean NOT NULL DEFAULT false,

  -- Whether an external unit must have a verified ABO/Rh group determined
  -- HERE, on a sample from the unit, before it may be released to stock.
  --
  -- Defaults to true, which is the fail-safe reading: requiring a confirmatory
  -- group can waste a little reagent, while not requiring one accepts the
  -- supplier's label as the sole statement of a unit's group. Whether the
  -- jurisdiction's standard mandates it is OD-13, for the medical director.
  ADD COLUMN external_group_confirmation_required boolean NOT NULL DEFAULT true;

-- A facility that can neither collect nor receive can never hold stock, which
-- is a configuration mistake rather than a legitimate state.
ALTER TABLE facilities
  ADD CONSTRAINT facilities_has_a_source_of_stock
    CHECK (collects_donations OR receives_external_units);

COMMENT ON COLUMN facilities.collects_donations IS
  'Whether this facility collects from donors. False for a hospital '
  'transfusion laboratory, which holds only units it received.';
COMMENT ON COLUMN facilities.external_group_confirmation_required IS
  'Whether a verified ABO/Rh group determined on the unit itself is required '
  'before an external unit may be released. Default true (fail-safe); the '
  'policy question is OD-13.';

-- ---------------------------------------------------------------------------
-- external_suppliers
--
-- The blood establishments this facility accepts stock from. Facility-scoped,
-- because a supplier relationship is a property of the receiving facility and
-- must be isolated by the same RLS policies as everything else.
--
-- A supplier is the terminus of the reverse trace for an external unit: where
-- an in-house unit traces back to a donor, an external unit traces back to the
-- supplier, their despatch note and their release documentation. That is the
-- furthest traceability this facility can honestly assert, and the schema says
-- so rather than implying a donor it never saw.
-- ---------------------------------------------------------------------------
CREATE TABLE external_suppliers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id           uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  -- Short local code, used on screens and in reports.
  code                  text NOT NULL,
  name                  text NOT NULL,

  -- The supplier's ICCBBA-registered facility code, when they have one. Units
  -- from an ISBT 128 supplier carry it as the first five characters of the
  -- DIN, which is what makes their identifiers safe to hold in the same
  -- namespace as ours (ADR-0004, OD-14).
  isbt128_facility_code text,

  status                facility_status NOT NULL DEFAULT 'active',

  licence_number        text,
  licence_expires_on    date,

  contact_name          text,
  contact_phone         text,
  contact_email         text,

  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_by            uuid REFERENCES users (id) ON DELETE SET NULL,
  version               integer NOT NULL DEFAULT 1,

  CONSTRAINT external_suppliers_code_format
    CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,23}$'),
  CONSTRAINT external_suppliers_name_present
    CHECK (length(btrim(name)) >= 2),
  -- Same shape as facilities.isbt128_facility_code: five characters, upper.
  CONSTRAINT external_suppliers_isbt_format
    CHECK (isbt128_facility_code IS NULL OR isbt128_facility_code ~ '^[A-Z0-9]{5}$')
);

CREATE UNIQUE INDEX external_suppliers_code_key
  ON external_suppliers (facility_id, code);
CREATE INDEX external_suppliers_active_idx
  ON external_suppliers (facility_id, name) WHERE status = 'active';

COMMENT ON TABLE external_suppliers IS
  'Blood establishments from which this facility accepts units. The terminus '
  'of the reverse trace for an external unit.';

-- ---------------------------------------------------------------------------
-- unit_receipts
--
-- One consignment arriving from a supplier. Append-only: a receipt is the
-- contemporaneous record of a physical hand-over, and the arrival temperature
-- in particular must not be editable after the fact. A discrepancy found later
-- is recorded as a deviation, not by rewriting the receipt.
-- ---------------------------------------------------------------------------
CREATE TABLE unit_receipts (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id             uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  supplier_id             uuid NOT NULL REFERENCES external_suppliers (id) ON DELETE RESTRICT,

  received_at             timestamptz NOT NULL DEFAULT now(),
  received_by             uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  -- The supplier's despatch note / consignment number, so the paper and the
  -- record can be reconciled at inspection.
  supplier_reference      text NOT NULL,

  -- The supplier's statement that these units were tested and released:
  -- certificate or release-note reference. An external unit may not be
  -- released without it, which is the external analogue of "every mandatory
  -- assay verified" for an in-house unit.
  documentation_reference text NOT NULL,

  -- Units declared on the despatch note, for reconciliation against the units
  -- actually entered. A mismatch is an operational discrepancy to investigate,
  -- not something the database can resolve, so it is recorded and reported
  -- rather than constrained.
  declared_unit_count     integer,

  -- Cold chain on arrival (FR-INV-07 applied at the facility boundary). A
  -- consignment that arrived out of temperature cannot pass its units into
  -- stock: cold_chain_acceptable = false blocks release of every unit on it.
  transport_temperature_c numeric(4, 1),
  cold_chain_acceptable   boolean NOT NULL,
  cold_chain_assessment   text,

  notes                   text,

  created_at              timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT unit_receipts_supplier_reference_present
    CHECK (length(btrim(supplier_reference)) >= 1),
  CONSTRAINT unit_receipts_documentation_present
    CHECK (length(btrim(documentation_reference)) >= 1),
  CONSTRAINT unit_receipts_declared_count_positive
    CHECK (declared_unit_count IS NULL OR declared_unit_count >= 1),
  -- Refusing the cold chain is a judgement that must be written down.
  CONSTRAINT unit_receipts_rejection_reasoned
    CHECK (cold_chain_acceptable
           OR (cold_chain_assessment IS NOT NULL
               AND length(btrim(cold_chain_assessment)) >= 10)),
  CONSTRAINT unit_receipts_temperature_range
    CHECK (transport_temperature_c IS NULL
           OR transport_temperature_c BETWEEN -80 AND 50)
);

CREATE INDEX unit_receipts_facility_idx ON unit_receipts (facility_id, received_at DESC);
CREATE INDEX unit_receipts_supplier_idx ON unit_receipts (supplier_id, received_at DESC);
-- Work queue: consignments whose cold chain was refused and whose units
-- therefore need dispositioning.
CREATE INDEX unit_receipts_cold_chain_idx
  ON unit_receipts (facility_id, received_at DESC) WHERE NOT cold_chain_acceptable;

COMMENT ON TABLE unit_receipts IS
  'A consignment of units received from an external supplier. Append-only: '
  'the arrival cold-chain assessment is a contemporaneous record and is not '
  'editable afterwards.';

CREATE TRIGGER unit_receipts_append_only
  BEFORE UPDATE OR DELETE ON unit_receipts
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- A facility that does not receive external units cannot book a consignment in.
CREATE OR REPLACE FUNCTION app.enforce_receipt_capability() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  SELECT receives_external_units INTO allowed
    FROM facilities WHERE id = NEW.facility_id;

  IF allowed IS NOT TRUE THEN
    RAISE EXCEPTION
      'facility % is not configured to receive external units', NEW.facility_id
      USING ERRCODE = '23514',
            HINT = 'Set facilities.receives_external_units for this facility first.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER unit_receipts_enforce_capability
  BEFORE INSERT ON unit_receipts
  FOR EACH ROW EXECUTE FUNCTION app.enforce_receipt_capability();

-- The mirror rule: a facility that does not collect cannot record a donation.
CREATE OR REPLACE FUNCTION app.enforce_collection_capability() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  SELECT collects_donations INTO allowed
    FROM facilities WHERE id = NEW.facility_id;

  IF allowed IS NOT TRUE THEN
    RAISE EXCEPTION
      'facility % is not configured to collect donations', NEW.facility_id
      USING ERRCODE = '23514',
            HINT = 'A transfusion laboratory holds only units it received.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER donations_enforce_capability
  BEFORE INSERT ON donations
  FOR EACH ROW EXECUTE FUNCTION app.enforce_collection_capability();

-- ---------------------------------------------------------------------------
-- blood_units gains its provenance
-- ---------------------------------------------------------------------------
ALTER TABLE blood_units
  ADD COLUMN origin                unit_origin NOT NULL DEFAULT 'in_house',
  ADD COLUMN unit_receipt_id       uuid REFERENCES unit_receipts (id) ON DELETE RESTRICT,
  -- The product code exactly as printed on the supplier's label, kept verbatim
  -- alongside the local blood_products row it was mapped to. The mapping is a
  -- human judgement and the original must remain auditable.
  ADD COLUMN supplier_product_code text;

-- An external unit has no local donation. This is the change that makes the
-- gate's provenance branch load-bearing rather than cosmetic.
ALTER TABLE blood_units
  ALTER COLUMN donation_id DROP NOT NULL;

-- Exactly one provenance, completely specified. This is the structural half of
-- the rule; the gate enforces the rest.
ALTER TABLE blood_units
  ADD CONSTRAINT blood_units_provenance_arc CHECK (
       (origin = 'in_house'
          AND donation_id     IS NOT NULL
          AND unit_receipt_id IS NULL
          AND supplier_product_code IS NULL)
    OR (origin = 'external'
          AND donation_id     IS NULL
          AND unit_receipt_id IS NOT NULL)
  );

-- The unit number must be what is printed on the bag, because the issuing
-- officer scans the bag and the system has to find it. An in-house number is
-- generated by us and is strictly ISBT-shaped. A supplier's number is theirs:
-- still constrained to a scannable, unambiguous token, but not to our layout,
-- since not every blood service is ISBT 128 registered (OD-14).
ALTER TABLE blood_units DROP CONSTRAINT blood_units_number_format;

ALTER TABLE blood_units
  ADD CONSTRAINT blood_units_number_format CHECK (
    CASE origin
      WHEN 'in_house' THEN
        unit_number ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$'
      WHEN 'external' THEN
        unit_number ~ '^[A-Z0-9][A-Z0-9-]{3,47}$'
    END
  );

CREATE INDEX blood_units_receipt_idx
  ON blood_units (unit_receipt_id) WHERE unit_receipt_id IS NOT NULL;
CREATE INDEX blood_units_external_idx
  ON blood_units (facility_id, created_at) WHERE origin = 'external';

COMMENT ON COLUMN blood_units.origin IS
  'Provenance variant. Selects which release gate applies, so it is immutable '
  'and part of the traceability spine (SI-9).';
COMMENT ON COLUMN blood_units.unit_receipt_id IS
  'The consignment this unit arrived on. The reverse trace for an external '
  'unit ends here, at the supplier and their documentation.';

-- Provenance joins the immutable spine. Recreating the trigger is the only way
-- to extend its argument list; 0005 stays untouched (migrations are immutable
-- once applied, and are corrected forward).
DROP TRIGGER blood_units_lineage_immutable ON blood_units;

CREATE TRIGGER blood_units_lineage_immutable
  BEFORE UPDATE ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change(
    'donation_id', 'unit_number', 'din', 'parent_unit_id', 'collected_at',
    'origin', 'unit_receipt_id');

-- A split or aliquot inherits its parent's provenance. Without this, dividing
-- an external unit could mint an 'in_house' child, and a child with no
-- donation and no receipt would be a unit whose gate is undefined.
CREATE OR REPLACE FUNCTION app.enforce_provenance_inheritance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent record;
BEGIN
  IF NEW.parent_unit_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT origin, unit_receipt_id, unit_number
    INTO parent
    FROM blood_units WHERE id = NEW.parent_unit_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'parent unit % not found', NEW.parent_unit_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.origin <> parent.origin THEN
    RAISE EXCEPTION
      'a unit derived from % must keep its provenance (% ), not %',
      parent.unit_number, parent.origin, NEW.origin
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin = 'external'
     AND NEW.unit_receipt_id IS DISTINCT FROM parent.unit_receipt_id THEN
    RAISE EXCEPTION
      'a unit derived from % must cite the same consignment', parent.unit_number
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER blood_units_enforce_provenance_inheritance
  BEFORE INSERT ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.enforce_provenance_inheritance();

-- ============================================================================
-- THE RELEASE GATE, BRANCHED ON PROVENANCE
--
-- Replaces the 0010 implementation. The in-house branch is carried over
-- unchanged in substance; what is new is that it can no longer be reached by
-- an external unit, and that a missing donation row is a blocker instead of a
-- silent pass.
--
-- ALSO FIXES A BUG IN THE 0010 VERSION. Every blocker there was appended as
-- `blockers := blockers || 'SOME_BLOCKER'`, and an untyped literal on the
-- right of || makes PostgreSQL resolve the operator as array || array rather
-- than array || element. It then tries to parse 'SOME_BLOCKER' as an array
-- literal and raises:
--
--     malformed array literal: "GROUP_DISCREPANCY_UNRESOLVED"
--
-- So five of the nine blocker conditions raised a parser error instead of
-- returning a blocker list, and unit_release_status — the view behind the
-- "why can't I release this?" panel — threw rather than answering, for exactly
-- the units whose problem a scientist most needs explained. The release gate
-- itself still held (an exception blocks the transition), but it refused
-- without saying why, which non-negotiable 10 exists to prevent.
--
-- The `::text` casts below are therefore load-bearing. Do not remove them;
-- the blocker names are also asserted directly from the view by probe SI-1g,
-- so a regression fails the build rather than passing on a coincidence.
-- ============================================================================
CREATE OR REPLACE FUNCTION app.unit_release_blockers(p_unit_id uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  blockers    text[] := ARRAY[]::text[];
  u           record;
  d           record;
  r           record;
  confirm_req boolean;
  missing     integer;
  blocked     integer;
  unverified  integer;
  confirmed   integer;
  recorded    integer;
  discrepant  integer;
BEGIN
  SELECT bu.*, bp.component
    INTO u
    FROM blood_units bu
    JOIN blood_products bp ON bp.id = bu.blood_product_id
   WHERE bu.id = p_unit_id;

  IF NOT FOUND THEN
    RETURN ARRAY['UNIT_NOT_FOUND'];
  END IF;

  -- Checks common to both provenances: these are statements about the bag in
  -- front of the operator, not about how it got here.
  IF u.abo_group IS NULL OR u.rh_factor IS NULL THEN
    blockers := blockers || 'UNIT_GROUP_NOT_SET'::text;
  END IF;

  IF u.label_verified_at IS NULL THEN
    blockers := blockers || 'LABEL_NOT_VERIFIED'::text;
  END IF;

  IF u.expires_at <= now() THEN
    blockers := blockers || 'UNIT_EXPIRED'::text;
  END IF;

  -- =========================================================================
  -- EXTERNAL: the supplier performed and released the testing. We verify the
  -- chain of custody and documentation, and — by default — confirm the group
  -- ourselves. We do NOT look for local donation test results, because there
  -- are none and their absence must never read as satisfaction.
  -- =========================================================================
  IF u.origin = 'external' THEN

    SELECT ur.*, es.status AS supplier_status, es.name AS supplier_name
      INTO r
      FROM unit_receipts ur
      JOIN external_suppliers es ON es.id = ur.supplier_id
     WHERE ur.id = u.unit_receipt_id;

    IF NOT FOUND THEN
      -- Unreachable while blood_units_provenance_arc holds. Kept because a
      -- gate that cannot explain itself must refuse, not assume.
      RETURN blockers || 'RECEIPT_RECORD_MISSING'::text;
    END IF;

    IF r.supplier_status <> 'active' THEN
      blockers := blockers || format('SUPPLIER_NOT_ACTIVE:%s', r.supplier_status);
    END IF;

    -- The supplier's release statement is the external analogue of SI-1's
    -- "every mandatory assay verified". Without it we hold a bag of unknown
    -- testing status.
    IF r.documentation_reference IS NULL
       OR length(btrim(r.documentation_reference)) = 0 THEN
      blockers := blockers || 'SUPPLIER_DOCUMENTATION_MISSING'::text;
    END IF;

    -- Arrived out of temperature: no unit on this consignment goes to stock
    -- until it is dispositioned.
    IF NOT r.cold_chain_acceptable THEN
      blockers := blockers || 'RECEIPT_COLD_CHAIN_UNACCEPTABLE'::text;
    END IF;

    -- The facility's own policy. `facilities` carries FORCE ROW LEVEL
    -- SECURITY, so in a context that cannot see this facility's row the
    -- SELECT finds nothing and the variable is NULL. A gate that cannot read
    -- its own policy must not fall through to the permissive reading, so NULL
    -- is treated as "required" and the unreadability is itself a blocker.
    SELECT external_group_confirmation_required
      INTO confirm_req FROM facilities WHERE id = u.facility_id;

    IF NOT FOUND THEN
      blockers := blockers || 'FACILITY_CONFIGURATION_UNREADABLE'::text;
    END IF;

    -- A confirmatory group recorded HERE, on a sample from this unit, and
    -- independently verified (SOD-1 applies through test_results' own CHECK).
    SELECT
      count(*) FILTER (WHERE tr.verification = 'verified'),
      count(*) FILTER (WHERE tr.verification <> 'amended')
      INTO confirmed, recorded
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.blood_unit_id = u.id
       AND tr.subject_kind = 'unit'
       AND td.category = 'abo_rh_grouping'
       AND tr.verification <> 'amended';

    IF COALESCE(confirm_req, true) AND confirmed = 0 THEN
      IF recorded > 0 THEN
        blockers := blockers || 'GROUP_CONFIRMATION_AWAITING_VERIFICATION'::text;
      ELSE
        blockers := blockers || 'GROUP_CONFIRMATION_MISSING'::text;
      END IF;
    END IF;

    -- A confirmatory group that CONTRADICTS the label blocks release whether
    -- or not confirmation was required. Two statements of a unit's ABO group
    -- disagreeing is a potential wrong-blood-in-patient event in waiting; it
    -- is resolved by investigation and by quarantining the unit, never by
    -- preferring one of the two readings.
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
  -- IN-HOUSE: the full SI-1 gate, as 0010 defined it.
  -- =========================================================================
  SELECT * INTO d FROM donations WHERE id = u.donation_id;

  IF NOT FOUND THEN
    -- Also unreachable while the provenance arc holds, and also a refusal
    -- rather than an assumption: without the donation there is nothing to
    -- evaluate the mandatory panel against, and "no rows" must not read as
    -- "no outstanding tests".
    RETURN blockers || 'DONATION_RECORD_MISSING'::text;
  END IF;

  IF d.status = 'discarded' THEN
    blockers := blockers || 'DONATION_DISCARDED'::text;
  END IF;

  IF d.determined_abo IS NULL OR d.determined_rh IS NULL THEN
    blockers := blockers || 'DONATION_GROUP_NOT_DETERMINED'::text;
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
  'The single implementation of SI-1, branched on unit provenance. Returns an '
  'empty array when a unit may be released, otherwise the specific reasons it '
  'may not. An external unit is evaluated against supplier documentation, '
  'arrival cold chain and a confirmatory group; it never reaches the in-house '
  'donation-testing checks, whose emptiness would otherwise read as a pass.';

-- ---------------------------------------------------------------------------
-- SOD-3, extended to cover both provenances.
--
-- In-house: the releaser may not have recorded a gating test result for the
-- unit's donation (unchanged).
--
-- External: there are no donation results, so the in-house clause is vacuous
-- and two further rules carry the separation —
--   * whoever recorded the confirmatory group on the unit may not release it;
--   * whoever booked the consignment in may not release units from it, so the
--     physical hand-over and the decision to trust it are two people.
--
-- A single-operator site cannot satisfy the second rule. That is deliberate:
-- operating with one person is OD-06, a decision the medical director signs in
-- writing, and the exception belongs in that decision rather than as a quiet
-- default here.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.enforce_release_separation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  u record;
BEGIN
  SELECT origin, donation_id, unit_receipt_id, unit_number
    INTO u FROM blood_units WHERE id = NEW.blood_unit_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unit % not found', NEW.blood_unit_id USING ERRCODE = '23503';
  END IF;

  -- Gating results recorded against the donation (in-house).
  IF u.donation_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.donation_id = u.donation_id
       AND td.is_mandatory_for_release
       AND tr.verification <> 'amended'
       AND tr.recorded_by = NEW.released_by
  ) THEN
    RAISE EXCEPTION
      'separation of duties: user % recorded a gating test result for this '
      'unit and may not also release it', NEW.released_by
      USING ERRCODE = '23514';
  END IF;

  -- The confirmatory group recorded against the unit itself (external, and
  -- any future unit-level gating assay).
  IF EXISTS (
    SELECT 1
      FROM test_results tr
      JOIN test_definitions td ON td.id = tr.test_definition_id
     WHERE tr.blood_unit_id = NEW.blood_unit_id
       AND tr.subject_kind = 'unit'
       AND td.category = 'abo_rh_grouping'
       AND tr.verification <> 'amended'
       AND tr.recorded_by = NEW.released_by
  ) THEN
    RAISE EXCEPTION
      'separation of duties: user % determined the confirmatory group for '
      'this unit and may not also release it', NEW.released_by
      USING ERRCODE = '23514';
  END IF;

  -- Receipt and release are two acts by two people.
  IF u.unit_receipt_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM unit_receipts ur
     WHERE ur.id = u.unit_receipt_id
       AND ur.received_by = NEW.released_by
  ) THEN
    RAISE EXCEPTION
      'separation of duties: user % received this consignment and may not '
      'also release its units', NEW.released_by
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION app.enforce_release_separation() IS
  'SOD-3 across both provenances: the releaser recorded neither a gating '
  'donation result nor this unit''s confirmatory group, and did not book in '
  'the consignment it arrived on.';

-- ============================================================================
-- READ MODELS
-- ============================================================================

-- ---------------------------------------------------------------------------
-- unit_traceability
--
-- DEFECT FIXED HERE. The 0010 definition inner-joined donations and donors, so
-- a unit with no local donation would have been absent from the view
-- altogether — a look-back on an external unit would have returned no rows and
-- said nothing about why. Silent absence is the worst possible answer from a
-- traceability view, so the donation side becomes a LEFT JOIN and the supplier
-- side is added as the external reverse-trace terminus.
--
-- Columns are appended, never reordered or renamed, so CREATE OR REPLACE is
-- valid and existing readers keep working.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW unit_traceability AS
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
    tro.result           AS transfusion_result,
    -- Appended: the provenance half of the trace.
    bu.origin,
    ur.id                AS unit_receipt_id,
    ur.received_at,
    ur.supplier_reference,
    ur.documentation_reference,
    es.id                AS supplier_id,
    es.code              AS supplier_code,
    es.name              AS supplier_name,
    es.isbt128_facility_code AS supplier_isbt128_facility_code
  FROM blood_units bu
  JOIN blood_products bp ON bp.id = bu.blood_product_id
  LEFT JOIN donations d  ON d.id  = bu.donation_id
  LEFT JOIN donors dn    ON dn.id = d.donor_id
  LEFT JOIN unit_receipts ur      ON ur.id = bu.unit_receipt_id
  LEFT JOIN external_suppliers es ON es.id = ur.supplier_id
  LEFT JOIN issuance_units iu ON iu.blood_unit_id = bu.id
  LEFT JOIN issuances iss     ON iss.id = iu.issuance_id
  LEFT JOIN patients p        ON p.id = iss.patient_id
  LEFT JOIN hospitals h       ON h.id = iss.hospital_id
  LEFT JOIN transfusion_outcomes tro
         ON tro.blood_unit_id = bu.id AND tro.issuance_id = iss.id;

COMMENT ON VIEW unit_traceability IS
  'Donor -> donation -> unit -> issue -> patient for in-house units, and '
  'supplier -> consignment -> unit -> issue -> patient for external ones '
  '(FR-AUD-06). Every unit appears exactly once regardless of provenance. '
  'Internal use only; never exposed to the portal.';

-- ---------------------------------------------------------------------------
-- unit_release_status
-- Gains origin so the "why can't I release this?" panel can label itself and
-- show the right checklist. Appended column; same single source of truth.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW unit_release_status AS
  SELECT
    bu.id            AS blood_unit_id,
    bu.facility_id,
    bu.unit_number,
    bu.status,
    bu.released_at,
    app.unit_release_blockers(bu.id) AS blockers,
    array_length(app.unit_release_blockers(bu.id), 1) IS NULL AS is_releasable,
    bu.origin,
    bu.unit_receipt_id
  FROM blood_units bu
  WHERE bu.status IN ('in_preparation', 'quarantined');

-- ---------------------------------------------------------------------------
-- external_stock_position
-- Where received stock came from, for the supplier-performance and
-- reconciliation reports in M9. Counts only; no identifiers.
-- ---------------------------------------------------------------------------
-- security_invoker: the view runs with the CALLER's privileges, so the
-- hospital-denial policies on blood_units, unit_receipts and
-- external_suppliers all apply through it. Without this it would run as the
-- schema owner and a hospital-context query would read supplier names and
-- stock positions straight out of a view that is not on the denial list.
-- Probe RLS-14 asserts a hospital principal reads nothing here.
CREATE VIEW external_stock_position
WITH (security_invoker = true) AS
  SELECT
    bu.facility_id,
    es.id            AS supplier_id,
    es.code          AS supplier_code,
    es.name          AS supplier_name,
    bp.code          AS product_code,
    bp.component,
    bu.abo_group,
    bu.rh_factor,
    bu.status,
    count(*)         AS unit_count,
    min(bu.expires_at) AS earliest_expiry
  FROM blood_units bu
  JOIN unit_receipts ur      ON ur.id = bu.unit_receipt_id
  JOIN external_suppliers es ON es.id = ur.supplier_id
  JOIN blood_products bp     ON bp.id = bu.blood_product_id
  WHERE bu.origin = 'external'
  GROUP BY bu.facility_id, es.id, es.code, es.name,
           bp.code, bp.component, bu.abo_group, bu.rh_factor, bu.status;

COMMENT ON VIEW external_stock_position IS
  'Received stock by supplier, product, group and status. Counts only.';

-- ============================================================================
-- GRANTS AND ROW-LEVEL SECURITY
--
-- The two new tables are internal, facility-scoped and forbidden to the
-- portal, exactly like the tables 0009 covers. The policy shapes below are the
-- same template; 0009 is immutable, so they are applied here.
-- ============================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON external_suppliers, unit_receipts TO haemos_app;
GRANT SELECT ON external_suppliers, unit_receipts TO haemos_readonly;
GRANT SELECT ON external_stock_position TO haemos_app, haemos_readonly;

-- Append-only, second barrier: the grant removal holds even if the trigger is
-- dropped (the same pairing 0009 applies to the other ledgers).
REVOKE UPDATE, DELETE, TRUNCATE ON unit_receipts FROM haemos_app;
-- A supplier record is suspended, never deleted: external units reference it
-- for the life of the retention period.
REVOKE DELETE ON external_suppliers FROM haemos_app;

DO $$
DECLARE
  t text;
  facility_scoped text[] := ARRAY['external_suppliers', 'unit_receipts'];
BEGIN
  FOREACH t IN ARRAY facility_scoped LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);

    EXECUTE format($f$
      CREATE POLICY %1$I_facility_select ON %1$I FOR SELECT
        USING (
          app.current_audience() = 'system'
          OR app.is_cross_facility()
          OR facility_id = app.current_facility_id()
        )
    $f$, t);

    EXECUTE format($f$
      CREATE POLICY %1$I_facility_insert ON %1$I FOR INSERT
        WITH CHECK (
          app.current_audience() = 'system'
          OR facility_id = app.current_facility_id()
        )
    $f$, t);

    EXECUTE format($f$
      CREATE POLICY %1$I_facility_update ON %1$I FOR UPDATE
        USING (
          app.current_audience() = 'system'
          OR facility_id = app.current_facility_id()
        )
        WITH CHECK (
          app.current_audience() = 'system'
          OR facility_id = app.current_facility_id()
        )
    $f$, t);

    EXECUTE format($f$
      CREATE POLICY %1$I_facility_delete ON %1$I FOR DELETE
        USING (app.current_audience() = 'system')
    $f$, t);

    -- FR-HSP-05 backstop: a hospital principal reads nothing here. Supplier
    -- relationships and consignment references are commercially and
    -- operationally internal, and unit_receipts is one join from a unit.
    EXECUTE format($f$
      CREATE POLICY %1$I_no_hospital_access ON %1$I AS RESTRICTIVE
        FOR ALL
        USING (app.current_audience() <> 'hospital')
        WITH CHECK (app.current_audience() <> 'hospital')
    $f$, t);
  END LOOP;
END
$$;
