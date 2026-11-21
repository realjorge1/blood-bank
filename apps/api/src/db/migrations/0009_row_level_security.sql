-- ============================================================================
-- 0009_row_level_security.sql
-- Database roles, grants and row-level security policies.
--
-- This migration implements NFR-13 and principle P5: facility isolation is
-- enforced by PostgreSQL, not only by the application's WHERE clauses. A
-- repository method that forgets its facility predicate returns nothing rather
-- than another facility's data.
--
-- Four roles, least privilege (architecture §11):
--   haemos_migrator  owns the schema; DDL. Used by CI/deploy only.
--   haemos_app       the API's runtime role. DML only; NO UPDATE/DELETE on
--                    audit_logs; no DDL. RLS applies (FORCE, so ownership
--                    cannot be used to bypass it).
--   haemos_readonly  reporting and analytics. SELECT only. RLS applies.
--   haemos_backup    pg_read_all_data for backup tooling.
--
-- The split matters: an attacker holding the application's database password
-- still cannot alter the schema or rewrite the record of what they did.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Roles (idempotent — a deployment may pre-create them)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'haemos_app') THEN
    CREATE ROLE haemos_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'haemos_readonly') THEN
    CREATE ROLE haemos_readonly NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'haemos_backup') THEN
    CREATE ROLE haemos_backup NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, app TO haemos_app, haemos_readonly;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO haemos_app, haemos_readonly;

-- Broad DML to the application role, then revoke what it must never have.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO haemos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO haemos_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO haemos_readonly;

-- FR-AUD-04, second barrier: the application cannot rewrite history. The
-- append-only trigger is the first barrier; this grant removal is the second,
-- and it holds even if someone drops the trigger.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON inventory_movements FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON login_attempts FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON issuance_units FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON unit_releases FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON unit_modifications FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON unit_parents FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON request_status_history FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON temperature_readings FROM haemos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON schema_migrations FROM haemos_app;

-- Nothing operational is ever hard-deleted by the application. Records reach
-- terminal states; they do not vanish. Retention is handled by the archival
-- job running as the migrator role, not by ad-hoc deletes.
REVOKE DELETE ON donors, donations, blood_units, patients, blood_requests,
                 reservations, issuances, test_results, compatibility_tests,
                 transfusion_outcomes, transfusion_reactions, facilities, hospitals
  FROM haemos_app;

-- ---------------------------------------------------------------------------
-- Facility-scoped policy template
--
-- Readable when:
--   * the caller is a platform/system principal (migrations, scheduled jobs), or
--   * cross-facility read has been explicitly granted for this request, or
--   * the row's facility matches the caller's active facility.
--
-- Writable only within the active facility. FORCE ROW LEVEL SECURITY makes the
-- policies apply to the table owner too, so owning the schema is not a bypass.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  facility_scoped text[] := ARRAY[
    'hospitals', 'blood_products', 'storage_locations', 'test_definitions',
    'test_panel_members', 'donors', 'donor_deferrals', 'donor_screenings',
    'collection_sessions', 'donations', 'donation_adverse_reactions',
    'test_results', 'blood_units', 'unit_modifications', 'unit_releases',
    'unit_discards', 'inventory_movements', 'temperature_readings',
    'temperature_excursions', 'stock_counts', 'patients', 'blood_requests',
    'blood_request_items', 'request_status_history', 'patient_samples',
    'compatibility_tests', 'reservations', 'issuances', 'unit_returns',
    'transfusion_outcomes', 'transfusion_reactions', 'documents',
    'quality_reviews', 'deviations', 'notifications', 'notification_outbox',
    'identifier_sequences', 'permission_elevations'
  ];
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
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Hospital-scoped policies
--
-- Layered ON TOP of the facility policies above. PostgreSQL combines multiple
-- permissive policies with OR, which would WIDEN access, so the hospital
-- restriction is expressed as a RESTRICTIVE policy: it is ANDed with the rest.
--
-- Semantics: when the caller is a hospital principal, the row's hospital_id
-- must equal theirs. Internal callers are unaffected.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  hospital_scoped text[] := ARRAY[
    'patients', 'blood_requests', 'issuances', 'hospitals'
  ];
BEGIN
  FOREACH t IN ARRAY hospital_scoped LOOP
    EXECUTE format($f$
      CREATE POLICY %1$I_hospital_isolation ON %1$I AS RESTRICTIVE
        FOR ALL
        USING (
          app.current_audience() <> 'hospital'
          OR %2$I = app.current_hospital_id()
        )
        WITH CHECK (
          app.current_audience() <> 'hospital'
          OR %2$I = app.current_hospital_id()
        )
    $f$, t, CASE WHEN t = 'hospitals' THEN 'id' ELSE 'hospital_id' END);
  END LOOP;
END
$$;

-- Rows reachable only through a parent that carries hospital_id.
CREATE POLICY blood_request_items_hospital_isolation ON blood_request_items
  AS RESTRICTIVE FOR ALL
  USING (
    app.current_audience() <> 'hospital'
    OR EXISTS (
      SELECT 1 FROM blood_requests r
      WHERE r.id = blood_request_items.request_id
        AND r.hospital_id = app.current_hospital_id()
    )
  )
  WITH CHECK (
    app.current_audience() <> 'hospital'
    OR EXISTS (
      SELECT 1 FROM blood_requests r
      WHERE r.id = blood_request_items.request_id
        AND r.hospital_id = app.current_hospital_id()
    )
  );

CREATE POLICY request_status_history_hospital_isolation ON request_status_history
  AS RESTRICTIVE FOR ALL
  USING (
    app.current_audience() <> 'hospital'
    OR EXISTS (
      SELECT 1 FROM blood_requests r
      WHERE r.id = request_status_history.request_id
        AND r.hospital_id = app.current_hospital_id()
    )
  )
  WITH CHECK (
    app.current_audience() <> 'hospital'
    OR EXISTS (
      SELECT 1 FROM blood_requests r
      WHERE r.id = request_status_history.request_id
        AND r.hospital_id = app.current_hospital_id()
    )
  );

-- ---------------------------------------------------------------------------
-- Hospital denial policies
--
-- The portal has no business reading these tables at all. The application
-- never exposes them to a hospital token (route separation + permissions), and
-- this is the backstop: even a defective internal query executed in a hospital
-- request context returns nothing.
--
-- FR-HSP-05 ("never expose unit identifiers, donor identity, donation dates or
-- test results") is therefore enforced in the database as well as the API.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  hospital_forbidden text[] := ARRAY[
    'donors', 'donor_deferrals', 'donor_screenings', 'collection_sessions',
    'donations', 'donation_adverse_reactions', 'test_results', 'blood_units',
    'unit_modifications', 'unit_releases', 'unit_discards',
    'inventory_movements', 'temperature_readings', 'temperature_excursions',
    'stock_counts', 'compatibility_tests', 'reservations', 'unit_returns',
    'quality_reviews', 'deviations', 'blood_products', 'storage_locations',
    'test_definitions', 'test_panel_members', 'identifier_sequences',
    'permission_elevations'
  ];
BEGIN
  FOREACH t IN ARRAY hospital_forbidden LOOP
    EXECUTE format($f$
      CREATE POLICY %1$I_no_hospital_access ON %1$I AS RESTRICTIVE
        FOR ALL
        USING (app.current_audience() <> 'hospital')
        WITH CHECK (app.current_audience() <> 'hospital')
    $f$, t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Non-facility-scoped tables
-- ---------------------------------------------------------------------------

-- users: a hospital principal may see only their own hospital's users
-- (hospital:user:read:own) and themselves.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

CREATE POLICY users_select ON users FOR SELECT
  USING (
    app.current_audience() = 'system'
    OR id = app.current_user_id()
    OR (app.current_audience() = 'internal')
    OR (app.current_audience() = 'hospital' AND hospital_id = app.current_hospital_id())
  );

CREATE POLICY users_insert ON users FOR INSERT
  WITH CHECK (
    app.current_audience() = 'system'
    OR app.current_audience() = 'internal'
    OR (app.current_audience() = 'hospital' AND hospital_id = app.current_hospital_id())
  );

CREATE POLICY users_update ON users FOR UPDATE
  USING (
    app.current_audience() = 'system'
    OR app.current_audience() = 'internal'
    OR id = app.current_user_id()
    OR (app.current_audience() = 'hospital' AND hospital_id = app.current_hospital_id())
  )
  WITH CHECK (
    app.current_audience() = 'system'
    OR app.current_audience() = 'internal'
    OR id = app.current_user_id()
    OR (app.current_audience() = 'hospital' AND hospital_id = app.current_hospital_id())
  );

-- audit_logs: SELECT is governed by facility; INSERT is always permitted so a
-- record can never be suppressed by a scoping error. UPDATE/DELETE have no
-- policy at all and are additionally revoked and trigger-blocked.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_logs_select ON audit_logs FOR SELECT
  USING (
    app.current_audience() = 'system'
    OR app.is_cross_facility()
    OR facility_id = app.current_facility_id()
  );

CREATE POLICY audit_logs_insert ON audit_logs FOR INSERT WITH CHECK (true);

-- Sessions and tokens: a principal sees only their own.
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY sessions_own ON sessions FOR ALL
  USING (app.current_audience() IN ('system', 'internal') OR user_id = app.current_user_id())
  WITH CHECK (app.current_audience() IN ('system', 'internal') OR user_id = app.current_user_id());

ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY refresh_tokens_own ON refresh_tokens FOR ALL
  USING (app.current_audience() = 'system' OR user_id = app.current_user_id())
  WITH CHECK (app.current_audience() = 'system' OR user_id = app.current_user_id());

ALTER TABLE mfa_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY mfa_credentials_own ON mfa_credentials FOR ALL
  USING (app.current_audience() IN ('system', 'internal') OR user_id = app.current_user_id())
  WITH CHECK (app.current_audience() IN ('system', 'internal') OR user_id = app.current_user_id());

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY idempotency_keys_own ON idempotency_keys FOR ALL
  USING (app.current_audience() = 'system' OR user_id = app.current_user_id())
  WITH CHECK (app.current_audience() = 'system' OR user_id = app.current_user_id());

-- facilities: visible when it is the caller's active facility. Hospitals see
-- only their supplying facility's name and contact details, through a view.
ALTER TABLE facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE facilities FORCE ROW LEVEL SECURITY;
CREATE POLICY facilities_select ON facilities FOR SELECT
  USING (
    app.current_audience() = 'system'
    OR app.is_cross_facility()
    OR id = app.current_facility_id()
  );
CREATE POLICY facilities_write ON facilities FOR ALL
  USING (app.current_audience() = 'system' OR id = app.current_facility_id())
  WITH CHECK (app.current_audience() = 'system' OR id = app.current_facility_id());

-- transfers span two facilities, so the policy accepts either side.
ALTER TABLE transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfers FORCE ROW LEVEL SECURITY;
CREATE POLICY transfers_either_side ON transfers FOR ALL
  USING (
    app.current_audience() = 'system'
    OR app.is_cross_facility()
    OR from_facility_id = app.current_facility_id()
    OR to_facility_id   = app.current_facility_id()
  )
  WITH CHECK (
    app.current_audience() = 'system'
    OR from_facility_id = app.current_facility_id()
    OR to_facility_id   = app.current_facility_id()
  );
CREATE POLICY transfers_no_hospital_access ON transfers AS RESTRICTIVE FOR ALL
  USING (app.current_audience() <> 'hospital')
  WITH CHECK (app.current_audience() <> 'hospital');

-- Reference catalogues readable by any authenticated principal; reason_codes
-- may be global (facility_id IS NULL) or facility-specific.
ALTER TABLE reason_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reason_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY reason_codes_select ON reason_codes FOR SELECT
  USING (
    app.current_audience() = 'system'
    OR facility_id IS NULL
    OR facility_id = app.current_facility_id()
  );
CREATE POLICY reason_codes_write ON reason_codes FOR ALL
  USING (app.current_audience() IN ('system', 'internal'))
  WITH CHECK (app.current_audience() IN ('system', 'internal'));

-- Child tables reached only via a facility-scoped parent.
DO $$
DECLARE
  spec record;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('transfer_units',          'transfers',              'transfer_id'),
      ('stock_count_lines',       'stock_counts',           'stock_count_id'),
      ('excursion_affected_units','temperature_excursions', 'excursion_id'),
      ('issuance_units',          'issuances',              'issuance_id')
    ) AS v(child, parent, fk)
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', spec.child);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', spec.child);
    EXECUTE format($f$
      CREATE POLICY %1$I_via_parent ON %1$I FOR ALL
        USING (
          app.current_audience() = 'system'
          OR EXISTS (SELECT 1 FROM %2$I p WHERE p.id = %1$I.%3$I)
        )
        WITH CHECK (
          app.current_audience() = 'system'
          OR EXISTS (SELECT 1 FROM %2$I p WHERE p.id = %1$I.%3$I)
        )
    $f$, spec.child, spec.parent, spec.fk);
  END LOOP;
END
$$;

-- The EXISTS sub-selects above are themselves subject to the parent's
-- policies, so a hospital principal cannot see a child row whose parent it
-- cannot see. Isolation composes rather than needing to be restated.

-- Platform-wide catalogues: readable by all authenticated principals, written
-- only by migrations.
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY permissions_read ON permissions FOR SELECT USING (true);
CREATE POLICY permissions_write ON permissions FOR ALL
  USING (app.current_audience() = 'system') WITH CHECK (app.current_audience() = 'system');

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY roles_read ON roles FOR SELECT USING (true);
CREATE POLICY roles_write ON roles FOR ALL
  USING (app.current_audience() = 'system') WITH CHECK (app.current_audience() = 'system');

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY role_permissions_read ON role_permissions FOR SELECT USING (true);
CREATE POLICY role_permissions_write ON role_permissions FOR ALL
  USING (app.current_audience() = 'system') WITH CHECK (app.current_audience() = 'system');

-- Role assignments: internal principals see them; a hospital principal sees
-- only assignments for users of its own hospital.
ALTER TABLE user_role_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_role_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY ura_access ON user_role_assignments FOR ALL
  USING (
    app.current_audience() IN ('system', 'internal')
    OR EXISTS (SELECT 1 FROM users u
               WHERE u.id = user_role_assignments.user_id
                 AND u.hospital_id = app.current_hospital_id())
  )
  WITH CHECK (
    app.current_audience() IN ('system', 'internal')
    OR EXISTS (SELECT 1 FROM users u
               WHERE u.id = user_role_assignments.user_id
                 AND u.hospital_id = app.current_hospital_id())
  );

-- login_attempts: deliberately NOT readable by the application role beyond
-- its own rate-limiting needs; security review reads it as haemos_readonly.
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY login_attempts_insert ON login_attempts FOR INSERT WITH CHECK (true);
CREATE POLICY login_attempts_select ON login_attempts FOR SELECT
  USING (app.current_audience() IN ('system', 'internal'));

-- ---------------------------------------------------------------------------
-- Default privileges for objects created by later migrations.
-- ---------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO haemos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO haemos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO haemos_readonly;
