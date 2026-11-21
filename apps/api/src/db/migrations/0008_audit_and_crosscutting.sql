-- ============================================================================
-- 0008_audit_and_crosscutting.sql
-- Audit log, documents, notifications and the outbox, idempotency keys,
-- quality reviews and deviations.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- audit_logs
-- Append-only, hash-chained, partitioned by month.
--
-- Partitioned because retention is measured in decades (NFR-15): closed
-- partitions can be compressed and moved to cold storage without touching the
-- live table, and the hash chain remains verifiable across the boundary.
--
-- The primary key must include the partition key, hence (id, occurred_at).
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at         timestamptz NOT NULL DEFAULT now(),

  -- Monotonic position within the facility's chain. Allocated by the
  -- application inside the transaction, under a per-facility advisory lock, so
  -- the chain has no gaps and no two entries share a position.
  chain_position      bigint NOT NULL,
  facility_id         uuid,

  -- --- Who -----------------------------------------------------------------
  actor_user_id       uuid REFERENCES users (id) ON DELETE RESTRICT,
  actor_display_name  text,
  -- The role the actor was acting under, as a key. Stored as text, not a FK,
  -- so that renaming or deleting a role cannot rewrite history.
  actor_role_key      text,
  actor_audience      user_audience,
  actor_hospital_id   uuid REFERENCES hospitals (id) ON DELETE RESTRICT,
  is_system_generated boolean NOT NULL DEFAULT false,

  -- --- What ----------------------------------------------------------------
  action              audit_action_kind NOT NULL,
  -- Dotted action name, e.g. 'unit.release', 'issuance.issue'.
  action_name         text NOT NULL,
  entity_type         text NOT NULL,
  entity_id           uuid,
  -- Human-readable identifier of the entity (unit_number, request_number), so
  -- the log is readable without joining to tables that may have been archived.
  entity_label        text,

  -- --- Change --------------------------------------------------------------
  -- Field-level before/after. PHI is stored as a redacted marker, never as
  -- plaintext: the audit log records THAT a name changed, not what it was.
  changes             jsonb NOT NULL DEFAULT '{}'::jsonb,
  state_before        text,
  state_after         text,

  -- --- Why -----------------------------------------------------------------
  -- Mandatory for overrides, cancellations, discards and emergency actions
  -- (FR-AUD-03). Enforced by trigger in 0010, which can inspect action_name.
  reason              text,
  reason_code         text,

  -- --- Context -------------------------------------------------------------
  correlation_id      text,
  session_id          uuid,
  ip_address          inet,
  user_agent          text,
  http_method         text,
  http_route          text,
  http_status         integer,

  -- --- Tamper evidence (FR-AUD-05) ----------------------------------------
  -- hash = SHA256(prev_hash || canonical_json(entry)), computed by the
  -- application. Chained per facility.
  prev_hash           bytea,
  entry_hash          bytea NOT NULL,

  PRIMARY KEY (id, occurred_at),

  CONSTRAINT audit_logs_changes_object CHECK (jsonb_typeof(changes) = 'object'),
  CONSTRAINT audit_logs_actor_present
    CHECK (is_system_generated OR actor_user_id IS NOT NULL),
  CONSTRAINT audit_logs_chain_position_positive CHECK (chain_position > 0),
  CONSTRAINT audit_logs_hash_length CHECK (octet_length(entry_hash) = 32),
  CONSTRAINT audit_logs_prev_hash_length
    CHECK (prev_hash IS NULL OR octet_length(prev_hash) = 32),
  CONSTRAINT audit_logs_action_name_format
    CHECK (action_name ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')
) PARTITION BY RANGE (occurred_at);

-- Chain integrity: one entry per position per facility. The COALESCE makes
-- platform-level entries (facility_id IS NULL) participate in their own chain.
CREATE UNIQUE INDEX audit_logs_chain_key
  ON audit_logs (COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'::uuid),
                 chain_position, occurred_at);

CREATE INDEX audit_logs_entity_idx    ON audit_logs (entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_logs_actor_idx     ON audit_logs (actor_user_id, occurred_at DESC);
CREATE INDEX audit_logs_facility_idx  ON audit_logs (facility_id, occurred_at DESC);
CREATE INDEX audit_logs_action_idx    ON audit_logs (action_name, occurred_at DESC);
CREATE INDEX audit_logs_correlation_idx ON audit_logs (correlation_id)
  WHERE correlation_id IS NOT NULL;

-- Initial partitions. The scheduler creates the next month ahead of time; the
-- default partition is a safety net so a missing partition can never cause a
-- write to fail — losing an audit entry is worse than a misfiled one.
CREATE TABLE audit_logs_2026_11 PARTITION OF audit_logs
  FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
CREATE TABLE audit_logs_2026_12 PARTITION OF audit_logs
  FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');
CREATE TABLE audit_logs_2027_01 PARTITION OF audit_logs
  FOR VALUES FROM ('2027-01-01 00:00:00+00') TO ('2027-02-01 00:00:00+00');
CREATE TABLE audit_logs_default PARTITION OF audit_logs DEFAULT;

-- FR-AUD-04: append-only, enforced at the table. No application role,
-- including system administrator, can update or delete an entry. The
-- application's database role additionally lacks UPDATE/DELETE on this table
-- (see 0009), so this trigger is the second of two independent barriers.
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

COMMENT ON TABLE audit_logs IS
  'Append-only, hash-chained audit trail. Partitioned monthly for decade-scale '
  'retention. Written inside the same transaction as the change it records, so '
  'a change cannot commit without its audit entry.';
COMMENT ON COLUMN audit_logs.changes IS
  'Field-level diff. Values for PHI-bearing fields are replaced with a '
  'redaction marker: the log records that a field changed, never its content.';
COMMENT ON COLUMN audit_logs.entry_hash IS
  'SHA-256 over the canonical serialisation of this entry prefixed by '
  'prev_hash. Removing or altering any entry breaks the chain at that point.';

-- ---------------------------------------------------------------------------
-- documents
-- Metadata for files in object storage. The bytes never live in PostgreSQL.
-- ---------------------------------------------------------------------------
CREATE TABLE documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,
  -- Set when the document was uploaded through the portal, so RLS can scope it.
  hospital_id         uuid REFERENCES hospitals (id) ON DELETE RESTRICT,

  -- Polymorphic owner. Kept as (type, id) rather than a column per entity
  -- because documents attach to many kinds of record; integrity is enforced by
  -- the application and by an allowlist CHECK on entity_type.
  entity_type         text NOT NULL,
  entity_id           uuid NOT NULL,
  document_kind       text NOT NULL,

  -- Storage key. Generated, never derived from the uploaded filename.
  storage_key         text NOT NULL,
  original_filename   text,
  content_type        text NOT NULL,
  size_bytes          bigint NOT NULL,
  sha256              bytea NOT NULL,

  scan_status         document_scan_status NOT NULL DEFAULT 'pending',
  scanned_at          timestamptz,
  scan_detail         text,

  uploaded_at         timestamptz NOT NULL DEFAULT now(),
  uploaded_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  deleted_at          timestamptz,
  deleted_by          uuid REFERENCES users (id) ON DELETE RESTRICT,
  deletion_reason     text,

  CONSTRAINT documents_entity_type_allowed CHECK (entity_type IN (
    'donor', 'donation', 'blood_unit', 'patient', 'blood_request',
    'patient_sample', 'transfusion_reaction', 'temperature_excursion',
    'deviation', 'hospital', 'facility', 'stock_count', 'transfer'
  )),
  CONSTRAINT documents_content_type_allowed CHECK (content_type IN (
    'application/pdf', 'image/jpeg', 'image/png', 'image/webp'
  )),
  CONSTRAINT documents_size_bounded CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  CONSTRAINT documents_sha256_length CHECK (octet_length(sha256) = 32),
  CONSTRAINT documents_deletion_complete
    CHECK (deleted_at IS NULL OR (deleted_by IS NOT NULL AND deletion_reason IS NOT NULL))
);

CREATE UNIQUE INDEX documents_storage_key_key ON documents (storage_key);
CREATE INDEX documents_entity_idx ON documents (entity_type, entity_id) WHERE deleted_at IS NULL;
CREATE INDEX documents_facility_idx ON documents (facility_id, uploaded_at DESC);
CREATE INDEX documents_hospital_idx ON documents (hospital_id) WHERE hospital_id IS NOT NULL;
-- The scan worker's queue. Pending documents are not downloadable.
CREATE INDEX documents_scan_pending_idx ON documents (uploaded_at)
  WHERE scan_status = 'pending';

COMMENT ON COLUMN documents.storage_key IS
  'Generated object key: {facility}/{entity_type}/{entity_id}/{uuid}. Never '
  'derived from the uploaded filename, which is untrusted input.';

-- ---------------------------------------------------------------------------
-- notification_outbox
-- Written inside the business transaction (the transactional outbox pattern),
-- so a committed operation always has its notification queued, and a failing
-- notification channel never rolls back clinical work (FR-NTF-04).
-- ---------------------------------------------------------------------------
CREATE TABLE notification_outbox (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid REFERENCES facilities (id) ON DELETE CASCADE,

  event_type          text NOT NULL,
  channel             notification_channel NOT NULL,
  status              outbox_status NOT NULL DEFAULT 'pending',

  recipient_user_id   uuid REFERENCES users (id) ON DELETE CASCADE,
  recipient_address   text,

  template_key        text NOT NULL,
  -- Template variables. MUST NOT contain patient-identifying data for the
  -- email or sms channels (FR-NTF-05); asserted by the privacy test suite and
  -- by the trigger in 0010.
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- Correlates a notification to the operation that caused it.
  correlation_id      text,
  -- Deduplication: at-least-once delivery with an idempotent key means a
  -- replayed worker cannot double-send.
  dedupe_key          text,

  available_at        timestamptz NOT NULL DEFAULT now(),
  attempts            integer NOT NULL DEFAULT 0,
  max_attempts        integer NOT NULL DEFAULT 6,
  last_attempt_at     timestamptz,
  last_error          text,
  sent_at             timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT notification_outbox_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT notification_outbox_attempts_bounded
    CHECK (attempts >= 0 AND max_attempts BETWEEN 1 AND 50),
  CONSTRAINT notification_outbox_target
    CHECK (recipient_user_id IS NOT NULL OR recipient_address IS NOT NULL),
  CONSTRAINT notification_outbox_sent_paired
    CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

CREATE UNIQUE INDEX notification_outbox_dedupe_key
  ON notification_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL;
-- The worker's claim query.
CREATE INDEX notification_outbox_claim_idx
  ON notification_outbox (available_at, id) WHERE status = 'pending';
CREATE INDEX notification_outbox_dead_letter_idx
  ON notification_outbox (created_at DESC) WHERE status = 'dead_letter';

-- ---------------------------------------------------------------------------
-- notifications
-- The in-app inbox. This is the only channel permitted to carry identifying
-- detail, because it sits behind authentication and authorisation.
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid REFERENCES facilities (id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,

  event_type          text NOT NULL,
  severity            severity_level NOT NULL DEFAULT 'info',
  title               text NOT NULL,
  body                text NOT NULL,

  -- Deep link target within the application.
  entity_type         text,
  entity_id           uuid,

  read_at             timestamptz,
  acknowledged_at     timestamptz,
  -- Emergency notifications must be acknowledged, and escalate if they are not.
  requires_acknowledgement boolean NOT NULL DEFAULT false,
  escalated_at        timestamptz,

  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz
);

CREATE INDEX notifications_user_unread_idx
  ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unacknowledged_idx
  ON notifications (created_at)
  WHERE requires_acknowledgement AND acknowledged_at IS NULL;

-- ---------------------------------------------------------------------------
-- idempotency_keys
-- Makes every mutating endpoint safe to retry (NFR-04). A staff member whose
-- connection drops mid-issue and retries does not issue twice.
-- ---------------------------------------------------------------------------
CREATE TABLE idempotency_keys (
  key                 text NOT NULL,
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  route               text NOT NULL,

  -- Hash of the request body. A replay with the same key but a different body
  -- is a client bug and is rejected (409 IDEMPOTENCY_KEY_REUSED) rather than
  -- silently served the first response.
  request_hash        bytea NOT NULL,

  response_status     integer,
  response_body       jsonb,

  -- 'in_progress' until the handler completes, so two concurrent requests with
  -- the same key cannot both execute.
  state               text NOT NULL DEFAULT 'in_progress',
  locked_at           timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  expires_at          timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),

  PRIMARY KEY (key, user_id),

  CONSTRAINT idempotency_keys_state CHECK (state IN ('in_progress', 'completed', 'failed')),
  CONSTRAINT idempotency_keys_hash_length CHECK (octet_length(request_hash) = 32),
  CONSTRAINT idempotency_keys_completed_has_response
    CHECK (state <> 'completed' OR (response_status IS NOT NULL AND completed_at IS NOT NULL)),
  CONSTRAINT idempotency_keys_key_format CHECK (length(key) BETWEEN 8 AND 255)
);

CREATE INDEX idempotency_keys_expiry_idx ON idempotency_keys (expires_at);

-- ---------------------------------------------------------------------------
-- quality_reviews
-- The retrospective review queue. Created automatically by any action that
-- bypassed a normal control: emergency issue, deferral override, release
-- override, permission elevation, single-operator-mode use.
--
-- Closure must be by a different person from the one who triggered it.
-- ---------------------------------------------------------------------------
CREATE TABLE quality_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  trigger_type        text NOT NULL,
  severity            severity_level NOT NULL DEFAULT 'medium',
  status              quality_review_status NOT NULL DEFAULT 'open',

  entity_type         text NOT NULL,
  entity_id           uuid NOT NULL,

  -- The action and actor that triggered the review.
  triggered_at        timestamptz NOT NULL DEFAULT now(),
  triggered_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  trigger_detail      text NOT NULL,
  audit_log_id        uuid,

  due_at              timestamptz,

  reviewed_at         timestamptz,
  reviewed_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  review_outcome      text,
  review_notes        text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT quality_reviews_trigger_type CHECK (trigger_type IN (
    'emergency_issue', 'deferral_override', 'release_override',
    'permission_elevation', 'single_operator_mode', 'manual_identifier_entry',
    'stock_variance', 'reservation_extension', 'retrospective_incompatible',
    'audit_chain_mismatch', 'other'
  )),
  CONSTRAINT quality_reviews_trigger_described
    CHECK (length(btrim(trigger_detail)) >= 10),
  -- Closure requires a reviewer, an outcome and notes.
  CONSTRAINT quality_reviews_closure_complete
    CHECK (status <> 'closed'
           OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL
               AND review_outcome IS NOT NULL AND review_notes IS NOT NULL)),
  -- The person who triggered the review cannot be the one who closes it.
  CONSTRAINT quality_reviews_distinct_reviewer
    CHECK (reviewed_by IS NULL OR triggered_by IS NULL OR reviewed_by <> triggered_by)
);

CREATE UNIQUE INDEX quality_reviews_reference_key ON quality_reviews (facility_id, reference);
CREATE INDEX quality_reviews_open_idx
  ON quality_reviews (facility_id, severity DESC, triggered_at)
  WHERE status IN ('open', 'in_review');
CREATE INDEX quality_reviews_entity_idx ON quality_reviews (entity_type, entity_id);
CREATE INDEX quality_reviews_overdue_idx ON quality_reviews (due_at)
  WHERE status IN ('open', 'in_review') AND due_at IS NOT NULL;

COMMENT ON CONSTRAINT quality_reviews_distinct_reviewer ON quality_reviews IS
  'A control bypass is not reviewed by the person who bypassed it.';

ALTER TABLE permission_elevations
  ADD CONSTRAINT permission_elevations_quality_review_fkey
    FOREIGN KEY (quality_review_id) REFERENCES quality_reviews (id) ON DELETE SET NULL;
ALTER TABLE issuances
  ADD CONSTRAINT issuances_quality_review_fkey
    FOREIGN KEY (quality_review_id) REFERENCES quality_reviews (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- deviations
-- Non-conformance register. Anyone can raise one; only management and quality
-- can close one.
-- ---------------------------------------------------------------------------
CREATE TABLE deviations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id         uuid NOT NULL REFERENCES facilities (id) ON DELETE RESTRICT,

  reference           text NOT NULL,
  title               text NOT NULL,
  description         text NOT NULL,
  category            text NOT NULL,
  severity            severity_level NOT NULL DEFAULT 'medium',
  status              deviation_status NOT NULL DEFAULT 'open',

  entity_type         text,
  entity_id           uuid,

  raised_at           timestamptz NOT NULL DEFAULT now(),
  raised_by           uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,

  investigation_notes text,
  root_cause          text,
  corrective_action   text,
  preventive_action   text,

  closed_at           timestamptz,
  closed_by           uuid REFERENCES users (id) ON DELETE RESTRICT,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,

  CONSTRAINT deviations_described CHECK (length(btrim(description)) >= 20),
  CONSTRAINT deviations_category CHECK (category IN (
    'labelling', 'testing', 'storage', 'cold_chain', 'documentation',
    'issue_error', 'equipment', 'process', 'staffing', 'other'
  )),
  -- Closure requires root cause and a corrective action.
  CONSTRAINT deviations_closure_complete
    CHECK (status <> 'closed'
           OR (closed_at IS NOT NULL AND closed_by IS NOT NULL
               AND root_cause IS NOT NULL AND length(btrim(root_cause)) >= 10
               AND corrective_action IS NOT NULL))
);

CREATE UNIQUE INDEX deviations_reference_key ON deviations (facility_id, reference);
CREATE INDEX deviations_open_idx ON deviations (facility_id, severity DESC, raised_at)
  WHERE status IN ('open', 'investigating', 'escalated');
CREATE INDEX deviations_entity_idx ON deviations (entity_type, entity_id)
  WHERE entity_type IS NOT NULL;

-- ---------------------------------------------------------------------------
-- schema_migrations
-- Applied-migration ledger for the in-house runner. Append-only.
-- ---------------------------------------------------------------------------
CREATE TABLE schema_migrations (
  version       text PRIMARY KEY,
  name          text NOT NULL,
  checksum      bytea NOT NULL,
  applied_at    timestamptz NOT NULL DEFAULT now(),
  duration_ms   integer,

  CONSTRAINT schema_migrations_checksum_length CHECK (octet_length(checksum) = 32)
);

COMMENT ON TABLE schema_migrations IS
  'Applied migrations with a checksum of the file as applied. The runner '
  'refuses to start if an already-applied migration file has been edited.';

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER quality_reviews_version BEFORE UPDATE ON quality_reviews
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
CREATE TRIGGER deviations_version BEFORE UPDATE ON deviations
  FOR EACH ROW EXECUTE FUNCTION app.bump_version();
