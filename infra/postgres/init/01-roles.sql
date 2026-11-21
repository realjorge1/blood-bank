-- ============================================================================
-- Development role bootstrap.
--
-- Runs once, on first container start, BEFORE the migrations. Creates the
-- runtime roles that migration 0009 grants to, plus development logins.
--
-- In production these roles and their passwords are created by the deployment
-- process from injected secrets; this file exists so a developer gets the same
-- four-role separation locally and therefore hits the same permission errors
-- they would hit in production, rather than discovering them at release.
-- ============================================================================

-- haemos_app: the API's runtime identity. DML only.
CREATE ROLE haemos_app_login LOGIN PASSWORD 'haemos_dev_only';
CREATE ROLE haemos_readonly_login LOGIN PASSWORD 'haemos_dev_only';

-- The group roles themselves are created idempotently by migration 0009; the
-- logins are granted into them after migration with:
--   GRANT haemos_app TO haemos_app_login;
--   GRANT haemos_readonly TO haemos_readonly_login;
--
-- Done as a post-migration step (infra/scripts/grant-dev-roles.sql) because the
-- group roles do not exist until 0009 has run.

COMMENT ON ROLE haemos_app_login IS
  'Development login for the API. Production injects its own credential.';
