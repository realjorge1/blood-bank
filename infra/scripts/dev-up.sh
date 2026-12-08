#!/usr/bin/env bash
# One-command local setup. Idempotent.
set -euo pipefail

cd "$(dirname "$0")/../.."

if [ ! -f .env ]; then
  echo "creating .env from .env.example"
  cp .env.example .env
  echo
  echo "  .env created. It contains PLACEHOLDER secrets that the application"
  echo "  will reject at startup. Generate real ones:"
  echo
  echo "    openssl rand -base64 48      # for each *_KEY_B64"
  echo "    openssl genpkey -algorithm ed25519 -out jwt.key"
  echo
  exit 1
fi

echo "starting dependencies"
docker compose up -d postgres redis minio mailpit

echo "waiting for postgres"
until docker compose exec -T postgres pg_isready -U haemos_migrator -d haemos >/dev/null 2>&1; do
  sleep 1
done

echo "applying migrations"
DATABASE_MIGRATION_URL="postgres://haemos_migrator:haemos_dev_only@localhost:5432/haemos" \
  npm run db:migrate

echo "granting development logins into the runtime roles"
docker compose exec -T postgres psql -U haemos_migrator -d haemos \
  -f /dev/stdin < infra/scripts/grant-dev-roles.sql

echo
echo "ready. next:"
echo "  npm run db:seed    # reference data and a first administrator"
echo "  npm run dev:pg --workspace @haemos/api   # the API on this database, :3001"
echo "  npm run dev:web                          # the web app on :3000"
echo "  (authentication fails closed here until M1; 'npm run dev' runs the stubbed dev stack)"
