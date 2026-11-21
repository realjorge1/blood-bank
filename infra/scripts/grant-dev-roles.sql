-- Run AFTER migrations, once, in development:
--   psql "$DATABASE_MIGRATION_URL" -f infra/scripts/grant-dev-roles.sql
--
-- Puts the development logins into the group roles that migration 0009
-- created and granted privileges to.

GRANT haemos_app      TO haemos_app_login;
GRANT haemos_readonly TO haemos_readonly_login;

-- Make RLS apply to the login roles exactly as it will in production.
ALTER ROLE haemos_app_login      SET role = haemos_app;
ALTER ROLE haemos_readonly_login SET role = haemos_readonly;
