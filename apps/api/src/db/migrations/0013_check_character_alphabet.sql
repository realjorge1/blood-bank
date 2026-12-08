-- =============================================================================
-- 0013 — Admit '*' as a DIN check character
-- =============================================================================
--
-- ISO/IEC 7064 MOD 37-2, the algorithm ISBT 128 specifies for the DIN check
-- character, has a 37-symbol alphabet: 0-9, A-Z and '*' (value 36). The
-- formats in 0004, 0005 and 0011 allowed only [0-9A-Z] in the check position,
-- so about one DIN in 37 that `formatDin` generates correctly — serial 389 for
-- prefix K0001 in 2026, for instance — would have been refused here. The
-- donation could not have been recorded, its units could not have existed,
-- and the donor would have been bled for a record the system would not keep.
--
-- The widening is to the check position ONLY. '*' anywhere else in a DIN, a
-- product code or a division suffix is still refused, and so is '*' anywhere
-- in a supplier's own token. Probes ID-1 to ID-6 in verify.ts assert both
-- halves.
--
-- A received unit gets the same allowance when, and only when, its number has
-- the ISBT shape: a registered supplier's DIN carries the same alphabet, and
-- refusing one in 37 of their units at booking-in would be the same defect.
-- A non-ISBT supplier token is unchanged (OD-14).
--
-- What this does NOT do: verify the check character itself. The database
-- checks shape; the check character is verified by `hasValidMod37CheckCharacter`
-- at every scan, in the browser and again in the API. A '*' that is wrong for
-- its DIN is refused there, exactly as a wrong letter is.
--
-- Forward-only. 0004, 0005 and 0011 are applied and immutable, so the
-- constraints are replaced here under their SAME names, which the error
-- mapper in apps/api/src/core/errors.ts matches on. Kept in step with
-- IDENTIFIER_PATTERNS in packages/contracts/src/identifiers.ts and
-- apps/web/src/lib/domain/identifiers.ts.
-- =============================================================================

ALTER TABLE donations DROP CONSTRAINT donations_din_format;

ALTER TABLE donations
  ADD CONSTRAINT donations_din_format
    CHECK (din ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z*]$');

ALTER TABLE blood_units DROP CONSTRAINT blood_units_number_format;

ALTER TABLE blood_units
  ADD CONSTRAINT blood_units_number_format CHECK (
    CASE origin
      WHEN 'in_house' THEN
        unit_number ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z*]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$'
      WHEN 'external' THEN
        unit_number ~ '^[A-Z0-9][A-Z0-9-]{3,47}$'
        OR unit_number ~ '^[A-Z0-9]{5}[0-9]{2}[0-9]{6}[0-9A-Z*]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$'
    END
  );
