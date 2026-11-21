-- ============================================================================
-- 0002_identity_and_facilities.sql
-- Facilities, hospitals, users, roles, permissions, sessions, elevations.
--
-- Circular references (facilities.created_by -> users.id, users.hospital_id ->
-- hospitals.id) are resolved with deferred ALTER TABLE statements at the end.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- facilities
-- The tenant boundary. Every operational row in the system belongs to exactly
-- one facility, and row-level security keys off it.
-- ---------------------------------------------------------------------------
CREATE TABLE facilities (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Short stable code used in human-readable identifiers (e.g. 'KBB01').
  code                    text NOT NULL,
  name                    text NOT NULL,
  kind                    facility_kind NOT NULL DEFAULT 'blood_bank',
  status                  facility_status NOT NULL DEFAULT 'active',

  -- ICCBBA-registered facility identification number, once registered.
  -- NULL until registration completes; see OD-02 in the open decisions log.
  isbt128_facility_code   text,

  -- The 5-character prefix actually used in Donation Identification Numbers.
  -- Before ISBT 128 registration this is a locally assigned, centrally unique
  -- value; after registration it is set to isbt128_facility_code and historical
  -- DINs keep the old prefix, so no identifier is ever rewritten (OD-02).
  din_prefix              char(5) NOT NULL,

  licence_number          text,
  licence_expires_on      date,

  address_line1           text,
  address_line2           text,
  city                    text,
  region                  text,
  country_code            char(2) NOT NULL DEFAULT 'KE',
  phone                   text,
  email                   text,

  -- All timestamps are stored UTC; this drives presentation and daily cutoffs.
  timezone                text NOT NULL DEFAULT 'Africa/Nairobi',

  -- Operational policy, per facility. Validated by the application against a
  -- Zod schema; stored as JSONB so a facility can be tuned without migration.
  --   reservation_ttl_minutes, discard_approval_threshold,
  --   require_authoriser_distinct_from_issuer, single_operator_mode_rules, ...
  settings                jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_by              uuid,
  version                 integer NOT NULL DEFAULT 1,

  CONSTRAINT facilities_code_format
    CHECK (code ~ '^[A-Z0-9]{3,12}$'),
  CONSTRAINT facilities_isbt_format
    CHECK (isbt128_facility_code IS NULL OR isbt128_facility_code ~ '^[A-Z0-9]{5}$'),
  CONSTRAINT facilities_din_prefix_format
    CHECK (din_prefix ~ '^[A-Z0-9]{5}$'),
  CONSTRAINT facilities_settings_is_object
    CHECK (jsonb_typeof(settings) = 'object')
);

CREATE UNIQUE INDEX facilities_code_key ON facilities (code);
CREATE UNIQUE INDEX facilities_din_prefix_key ON facilities (din_prefix);
CREATE UNIQUE INDEX facilities_isbt128_key
  ON facilities (isbt128_facility_code) WHERE isbt128_facility_code IS NOT NULL;

COMMENT ON TABLE facilities IS
  'Blood bank facilities. The isolation boundary for all operational data.';

-- ---------------------------------------------------------------------------
-- hospitals
-- External client organisations. A hospital is registered against one
-- facility (its supplying blood bank).
-- ---------------------------------------------------------------------------
CREATE TABLE hospitals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  code                text NOT NULL,
  name                text NOT NULL,
  status              hospital_status NOT NULL DEFAULT 'pending',

  licence_number      text,
  licence_expires_on  date,

  -- Where units are physically delivered / collected from.
  address_line1       text,
  address_line2       text,
  city                text,
  region              text,
  country_code        char(2) NOT NULL DEFAULT 'KE',

  primary_contact_name   text,
  primary_contact_phone  text,
  primary_contact_email  text,

  -- Set by the blood bank: how many portal accounts this hospital may create.
  max_portal_users    integer NOT NULL DEFAULT 10,

  approved_at         timestamptz,
  approved_by         uuid,
  suspended_at        timestamptz,
  suspended_by        uuid,
  suspension_reason   text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_by          uuid,
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT hospitals_code_format
    CHECK (code ~ '^[A-Z0-9-]{3,16}$'),
  CONSTRAINT hospitals_max_users_positive
    CHECK (max_portal_users BETWEEN 1 AND 500),
  -- An approved hospital must carry the evidence of who approved it and when.
  CONSTRAINT hospitals_approval_complete
    CHECK (status <> 'approved' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL)),
  -- A suspension must be reasoned.
  CONSTRAINT hospitals_suspension_reasoned
    CHECK (status <> 'suspended'
           OR (suspended_at IS NOT NULL AND suspension_reason IS NOT NULL
               AND length(btrim(suspension_reason)) >= 10))
);

CREATE UNIQUE INDEX hospitals_facility_code_key ON hospitals (facility_id, code);
CREATE INDEX hospitals_facility_status_idx ON hospitals (facility_id, status);
CREATE INDEX hospitals_name_trgm_idx ON hospitals (facility_id, lower(name));

COMMENT ON TABLE hospitals IS
  'Registered client hospitals. Only status = approved may authenticate (FR-HSP-02).';

-- ---------------------------------------------------------------------------
-- users
-- One table for internal staff and hospital portal users, separated by
-- `audience`. A single table keeps authentication, session handling and audit
-- uniform; the audience column plus the CHECK constraints below make the two
-- populations structurally distinct.
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  principal_kind         principal_kind NOT NULL DEFAULT 'human',
  audience               user_audience NOT NULL,
  status                 user_status NOT NULL DEFAULT 'invited',

  -- Staff number / payroll id for internal users; optional.
  staff_number           text,

  email                  text NOT NULL,
  phone                  text,

  -- PII. Encrypted at the column level by the application before write; the
  -- ciphertext is opaque to SQL. `display_name` is a non-sensitive label
  -- ("A. Mwangi") safe to show in audit views and pick lists.
  given_name_enc         bytea,
  family_name_enc        bytea,
  display_name           text NOT NULL,

  password_hash          text,            -- Argon2id encoded string; NULL for service principals
  password_changed_at    timestamptz,
  must_change_password   boolean NOT NULL DEFAULT false,

  mfa_required           boolean NOT NULL DEFAULT false,
  mfa_enrolled_at        timestamptz,

  -- Hospital portal users only.
  hospital_id            uuid,

  -- Default facility selected at login when the user has several assignments.
  primary_facility_id    uuid REFERENCES facilities (id) ON DELETE RESTRICT,

  failed_login_count     integer NOT NULL DEFAULT 0,
  locked_until           timestamptz,
  last_login_at          timestamptz,

  -- Bumped whenever this user's role assignments change. Access tokens carry
  -- the value they were minted with; a mismatch forces a token refresh, so a
  -- revoked permission cannot outlive the change (see architecture 7.1).
  permissions_version    integer NOT NULL DEFAULT 1,

  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_by             uuid,
  deactivated_at         timestamptz,
  version                integer NOT NULL DEFAULT 1,

  CONSTRAINT users_email_format
    CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  CONSTRAINT users_display_name_present
    CHECK (length(btrim(display_name)) >= 2),

  -- A hospital user has a hospital; an internal user never does.
  CONSTRAINT users_hospital_matches_audience
    CHECK ((audience = 'hospital') = (hospital_id IS NOT NULL)),

  -- Service principals are machine accounts: no password, no MFA, no hospital.
  -- They exist for integrations only and are barred from clinical permissions
  -- by a trigger in 0010 (enforcement of "no AI/automation in authorisation").
  CONSTRAINT users_service_has_no_credentials
    CHECK (principal_kind = 'human'
           OR (password_hash IS NULL AND mfa_required = false AND hospital_id IS NULL)),

  -- An active human user must be able to authenticate.
  CONSTRAINT users_active_human_has_password
    CHECK (status <> 'active' OR principal_kind = 'service' OR password_hash IS NOT NULL),

  CONSTRAINT users_failed_login_sane
    CHECK (failed_login_count >= 0 AND failed_login_count <= 1000)
);

-- Email is unique per audience, case-insensitively: the same address could
-- legitimately belong to a staff member and to a hospital contact.
CREATE UNIQUE INDEX users_email_audience_key ON users (lower(email), audience);
CREATE UNIQUE INDEX users_staff_number_key
  ON users (staff_number) WHERE staff_number IS NOT NULL;
CREATE INDEX users_hospital_idx ON users (hospital_id) WHERE hospital_id IS NOT NULL;
CREATE INDEX users_status_idx ON users (status) WHERE status <> 'deactivated';

COMMENT ON TABLE users IS
  'Staff and hospital portal accounts. Named individuals only (FR-IAM-01); '
  'shared accounts are prevented by policy and by the audit requirement.';
COMMENT ON COLUMN users.permissions_version IS
  'Incremented on any role change; forces access-token refresh so revocation is prompt.';

-- ---------------------------------------------------------------------------
-- permissions / roles / role_permissions
-- The catalogue is seeded from packages/contracts/src/permissions.ts and
-- asserted identical by test. Storing it in the database lets administrators
-- inspect and report on it, and lets custom roles be composed at runtime.
-- ---------------------------------------------------------------------------
CREATE TABLE permissions (
  key           text PRIMARY KEY,
  resource      text NOT NULL,
  action        text NOT NULL,
  qualifier     text,
  description   text NOT NULL,

  -- True for permissions that authorise a clinical act. A service principal
  -- may never hold one of these (trigger in 0010).
  is_clinical   boolean NOT NULL DEFAULT false,
  -- True where the action additionally requires a recorded reason.
  needs_reason  boolean NOT NULL DEFAULT false,
  -- True where the action is subject to a different-actor rule.
  needs_second_actor boolean NOT NULL DEFAULT false,

  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT permissions_key_format
    CHECK (key ~ '^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$')
);

COMMENT ON TABLE permissions IS
  'Canonical permission catalogue. Source of truth is docs/02-roles-and-permissions.md.';

CREATE TABLE roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL,
  audience      user_audience NOT NULL,

  -- System roles are seeded and immutable; custom roles may be composed by a
  -- system administrator from permissions they already hold.
  is_system     boolean NOT NULL DEFAULT false,

  -- Facility-scoped roles are evaluated within the user's active facility.
  -- Global roles (system_admin) are not facility-bound.
  is_global     boolean NOT NULL DEFAULT false,

  requires_mfa          boolean NOT NULL DEFAULT false,
  session_idle_minutes  integer NOT NULL DEFAULT 30,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1,

  CONSTRAINT roles_key_format CHECK (key ~ '^[a-z][a-z0-9_]{2,40}$'),
  CONSTRAINT roles_idle_sane  CHECK (session_idle_minutes BETWEEN 5 AND 240)
);

CREATE UNIQUE INDEX roles_key_key ON roles (key);

CREATE TABLE role_permissions (
  role_id        uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions (key) ON DELETE RESTRICT,

  -- 'grant'     : held normally
  -- 'elevation' : break-glass only, time-boxed, raises a quality review item
  grant_mode     text NOT NULL DEFAULT 'grant',

  created_at     timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (role_id, permission_key),
  CONSTRAINT role_permissions_mode CHECK (grant_mode IN ('grant', 'elevation'))
);

CREATE INDEX role_permissions_permission_idx ON role_permissions (permission_key);

-- ---------------------------------------------------------------------------
-- user_role_assignments
-- A user holds a role at a facility for a period. Time-bounded by design
-- (FR-IAM-04, principle P7): expiry is automatic rather than remembered.
-- ---------------------------------------------------------------------------
CREATE TABLE user_role_assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id         uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,

  -- NULL for a global role (system_admin); required otherwise, enforced by the
  -- trigger in 0010 which reads roles.is_global.
  facility_id     uuid REFERENCES facilities (id) ON DELETE CASCADE,

  effective_from  timestamptz NOT NULL DEFAULT now(),
  effective_to    timestamptz,

  granted_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  grant_reason    text,
  revoked_at      timestamptz,
  revoked_by      uuid REFERENCES users (id) ON DELETE RESTRICT,
  revoke_reason   text,

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ura_period_ordered
    CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT ura_revocation_reasoned
    CHECK (revoked_at IS NULL OR (revoked_by IS NOT NULL AND revoke_reason IS NOT NULL))
);

-- One live assignment of a given role at a given facility per user. The
-- COALESCE makes the global-role case (facility_id IS NULL) participate in the
-- uniqueness check, which a plain multi-column unique index would not.
CREATE UNIQUE INDEX ura_live_unique
  ON user_role_assignments (user_id, role_id, COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE revoked_at IS NULL;

CREATE INDEX ura_user_idx     ON user_role_assignments (user_id) WHERE revoked_at IS NULL;
CREATE INDEX ura_facility_idx ON user_role_assignments (facility_id) WHERE revoked_at IS NULL;

COMMENT ON TABLE user_role_assignments IS
  'Role grants, scoped to a facility and bounded in time. Revocation is soft so '
  'the historical authority of a past action remains reconstructible.';

-- ---------------------------------------------------------------------------
-- mfa_credentials
-- ---------------------------------------------------------------------------
CREATE TABLE mfa_credentials (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind           mfa_kind NOT NULL,

  -- TOTP shared secret / WebAuthn public key / hashed recovery code.
  -- Encrypted by the application with a key held outside the database.
  secret_enc     bytea NOT NULL,
  label          text,

  confirmed_at   timestamptz,
  last_used_at   timestamptz,
  -- Replay guard for TOTP: the last accepted time step.
  last_counter   bigint,

  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES users (id) ON DELETE RESTRICT,
  revoke_reason  text,

  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX mfa_one_active_totp_per_user
  ON mfa_credentials (user_id) WHERE kind = 'totp' AND revoked_at IS NULL;
CREATE INDEX mfa_user_idx ON mfa_credentials (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- sessions
-- Server-side session record. Checked on every request so that deactivation
-- and revocation take effect immediately (FR-IAM-08).
-- ---------------------------------------------------------------------------
CREATE TABLE sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,

  audience             user_audience NOT NULL,
  active_facility_id   uuid REFERENCES facilities (id) ON DELETE RESTRICT,
  hospital_id          uuid REFERENCES hospitals (id) ON DELETE RESTRICT,

  -- Authentication methods satisfied, e.g. ['pwd','mfa'].
  amr                  text[] NOT NULL DEFAULT ARRAY[]::text[],
  mfa_satisfied        boolean NOT NULL DEFAULT false,

  ip_address           inet,
  user_agent           text,

  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,

  revoked_at           timestamptz,
  revoked_by           uuid REFERENCES users (id) ON DELETE SET NULL,
  revoke_reason        text,

  CONSTRAINT sessions_expiry_ordered
    CHECK (absolute_expires_at > created_at AND idle_expires_at > created_at)
);

CREATE INDEX sessions_user_live_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry_idx    ON sessions (absolute_expires_at) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- refresh_tokens
-- Opaque, rotating, stored only as a SHA-256 hash. Reuse of a rotated token
-- indicates theft and revokes the whole family.
-- ---------------------------------------------------------------------------
CREATE TABLE refresh_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,

  token_hash     bytea NOT NULL,
  -- Rotation chain: every refresh issues a child and consumes its parent.
  family_id      uuid NOT NULL,
  parent_id      uuid REFERENCES refresh_tokens (id) ON DELETE SET NULL,

  issued_at      timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz,
  revoked_at     timestamptz,
  revoke_reason  text,

  CONSTRAINT refresh_tokens_expiry CHECK (expires_at > issued_at)
);

CREATE UNIQUE INDEX refresh_tokens_hash_key ON refresh_tokens (token_hash);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_session_idx ON refresh_tokens (session_id);

COMMENT ON TABLE refresh_tokens IS
  'Rotating refresh tokens. Presentation of an already-consumed token revokes '
  'the entire family_id and raises a security alert.';

-- ---------------------------------------------------------------------------
-- login_attempts
-- Append-only. Records failures as well as successes (FR-IAM-09).
-- ---------------------------------------------------------------------------
CREATE TABLE login_attempts (
  id             bigserial PRIMARY KEY,
  -- Stored as given (lower-cased) even when no such user exists, so that
  -- credential-stuffing against unknown accounts is still visible.
  email_attempted text NOT NULL,
  user_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  audience       user_audience,
  succeeded      boolean NOT NULL,
  failure_reason text,
  mfa_used       boolean NOT NULL DEFAULT false,
  ip_address     inet,
  user_agent     text,
  occurred_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX login_attempts_email_time_idx ON login_attempts (lower(email_attempted), occurred_at DESC);
CREATE INDEX login_attempts_ip_time_idx    ON login_attempts (ip_address, occurred_at DESC);
CREATE INDEX login_attempts_user_time_idx  ON login_attempts (user_id, occurred_at DESC);

CREATE TRIGGER login_attempts_append_only
  BEFORE UPDATE OR DELETE ON login_attempts
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------------------
-- permission_elevations
-- Break-glass grants. Time-boxed, reasoned, audited, and reviewed afterwards.
-- Clinical permissions can never be elevated (enforced in 0010).
-- ---------------------------------------------------------------------------
CREATE TABLE permission_elevations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  facility_id       uuid REFERENCES facilities (id) ON DELETE CASCADE,
  permission_key    text NOT NULL REFERENCES permissions (key) ON DELETE RESTRICT,

  reason_code       text NOT NULL,
  reason_detail     text NOT NULL,

  granted_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  use_count         integer NOT NULL DEFAULT 0,

  -- Raised automatically; must be closed by a different person.
  quality_review_id uuid,

  CONSTRAINT elevations_window     CHECK (expires_at > granted_at),
  CONSTRAINT elevations_reasoned   CHECK (length(btrim(reason_detail)) >= 10),
  CONSTRAINT elevations_use_count  CHECK (use_count >= 0)
);

-- No `WHERE expires_at > now()` predicate: an index predicate must be
-- IMMUTABLE, and a time-dependent one would also be wrong after a restore.
-- The query filters on expires_at, which this index serves.
CREATE INDEX elevations_live_idx ON permission_elevations (user_id, expires_at);

-- ---------------------------------------------------------------------------
-- identifier_sequences
-- Allocator for human-readable, facility-scoped, gap-tolerant identifiers
-- (donor numbers, request numbers, DINs). A row per (facility, kind, period)
-- incremented under a row lock, so numbers are unique and monotonic per
-- facility without a global sequence becoming a contention point.
-- ---------------------------------------------------------------------------
CREATE TABLE identifier_sequences (
  facility_id   uuid NOT NULL REFERENCES facilities (id) ON DELETE CASCADE,
  kind          text NOT NULL,
  period        text NOT NULL,          -- 'ALL' or e.g. '2026' / '2026-11'
  next_value    bigint NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (facility_id, kind, period),
  CONSTRAINT identifier_sequences_kind
    CHECK (kind IN ('donor', 'donation', 'unit', 'request', 'sample',
                    'transfer', 'count', 'deviation', 'excursion')),
  CONSTRAINT identifier_sequences_next_positive CHECK (next_value >= 1)
);

COMMENT ON TABLE identifier_sequences IS
  'Per-facility allocator for human-readable identifiers. Numbers are never '
  'reused; a rolled-back transaction leaves a gap, which is acceptable and '
  'preferable to reuse (FR-DNR-01).';

-- ---------------------------------------------------------------------------
-- Resolve the circular foreign keys now that all three tables exist.
-- ---------------------------------------------------------------------------
ALTER TABLE facilities
  ADD CONSTRAINT facilities_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT facilities_updated_by_fkey
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE hospitals
  ADD CONSTRAINT hospitals_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT hospitals_updated_by_fkey
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT hospitals_approved_by_fkey
    FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT hospitals_suspended_by_fkey
    FOREIGN KEY (suspended_by) REFERENCES users (id) ON DELETE RESTRICT;

ALTER TABLE users
  ADD CONSTRAINT users_hospital_id_fkey
    FOREIGN KEY (hospital_id) REFERENCES hospitals (id) ON DELETE RESTRICT,
  ADD CONSTRAINT users_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT users_updated_by_fkey
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- updated_at / version triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER facilities_version BEFORE UPDATE ON facilities
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER hospitals_version BEFORE UPDATE ON hospitals
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER users_version BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER roles_version BEFORE UPDATE ON roles
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
