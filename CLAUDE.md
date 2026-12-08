# CLAUDE.md

Guidance for AI assistants working in this repository.

## What this is

Haemos — a blood banking management system. Section 1 (foundation) is complete:
architecture, data model, permission system, scaffolding. Section 2 builds the
operational modules; see `docs/12-roadmap-section-2.md`.

**M2, M3 and M4 are built**, in the API and in the UI: donors and donations,
testing and components (the release gate is live), inventory, cold chain,
receipt from suppliers, and stock counts. `npm run dev` starts the API (embedded PGlite, no
database server) and the web app together; the web app reads and writes only
through the API. Requests and issue (M6) are not built, and their screens say
so. Login (M1) is built last. See `docs/13-web-app.md` before changing the UI.

**This is clinical software.** A bug here can contribute to a wrong-blood-in-
patient event. Prefer refusing an operation over permitting a doubtful one.

## Read before changing anything

| Change                   | Read first                                                             |
| ------------------------ | ---------------------------------------------------------------------- |
| Anything                 | `docs/07-development-standards.md`                                     |
| Permissions or roles     | `docs/02-roles-and-permissions.md` — it is normative                   |
| Database                 | `docs/04-data-model.md`, `docs/adr/0007-invariants-in-the-database.md` |
| An endpoint              | `docs/05-api-conventions.md`                                           |
| Auth                     | `docs/adr/0005-auth-and-session-model.md`                              |
| Audit                    | `docs/adr/0006-audit-log-integrity.md`                                 |
| Anything offline-related | `docs/adr/0008-offline-posture.md`                                     |
| Units, provenance, stock | `docs/adr/0009-unit-provenance.md`                                     |
| The web app or any UI    | `docs/13-web-app.md`                                                   |

## Commands

```bash
npm run dev         # API on :3001 (PGlite in apps/api/.data) + web app on :3000
npm run dev:api     # the development API alone (DEV identity stub, PGlite)
npm run dev:web     # the web app alone; it needs an API at HAEMOS_API_URL
npm run db:verify   # 16 migrations + 140 invariant probes against PGlite. No server needed
npm run verify      # format:check, typecheck, lint, test
npm test            # 582 tests (211 api, 64 contracts, 307 web); 2 more need real PostgreSQL
npm run e2e --workspace @haemos/web   # the browser walk-through, on its own servers
npm run build       # contracts first, then api, then the web app
```

`npm run db:verify` is the fastest way to know the schema is sound. Run it after
any migration change. The development database in `apps/api/.data/` is
git-ignored, along with its generated secrets; delete the folder to start
empty. A migration already applied there cannot be edited (non-negotiable 6) —
write a new one.

## Non-negotiables

These are not style preferences. Breaking one is a defect.

1. **Safety invariants are enforced in the database as well as the
   application.** A rule in TypeScript only is one refactor from gone. Add a
   `CHECK`, a partial unique index, or a trigger — and add a probe to
   `apps/api/src/db/verify.ts`.

2. **Every route declares a permission.** `config: { permission: '...' }` or
   `config: { public: true }`. A route with neither throws at registration and
   the app will not boot. Do not work around this.

3. **Audit inside the transaction.** Never after it. A change must not be able
   to commit without its audit entry.

4. **No PHI in logs or external notifications.** `console` is a lint error
   because it bypasses redaction. Email and SMS payloads are allowlisted by a
   database trigger.

5. **No clinical decision-making by machine.** Service principals cannot hold
   clinical permissions, and the database rejects the grant. Suggestion
   endpoints return `{ advisory: true }` and have no side effects.

6. **Migrations are forward-only and immutable once applied.** The runner
   refuses a changed checksum. Correct a mistake with a new migration.

7. **Never fabricate clinical records.** The seeder loads reference data only,
   and a test asserts the clinical tables are empty afterwards. Test fixtures
   live in tests and do not persist.

8. **No `now()` or `CURRENT_DATE` in a CHECK constraint or index predicate.**
   Not immutable, and a row valid at insert could fail a later `pg_restore` —
   blocking a recovery exactly when it is needed.

9. **No safety-critical write offline.** Release, reserve, issue, authorise and
   verify require the server. See ADR-0008; this will be requested, and the
   answer is no, with reasons.

10. **Errors name what is wrong and what to do.** `InvariantViolationError`
    requires `blockingReasons` and `requiredAction`. Someone reads these with a
    patient waiting.

11. **Branch on `blood_units.origin`, never on a NULL `donation_id`.** A unit
    is `in_house` (collected here, has a donation) or `external` (received
    from a supplier, has a consignment). `donation_id` is nullable, so code
    that reasons from its absence is one NULL away from applying the wrong
    release gate — and the in-house gate proves "nothing outstanding" by
    counting rows that a missing donation makes zero, which is a silent pass
    on an untested unit. Provenance branches once, in
    `app.unit_release_blockers`; the issue path does not branch at all and
    must not start to. See ADR-0009 and probe PROV-5.

## Architecture in one paragraph

One API is the only writer to the database. Layers: route (transport) → service
(transaction boundary, audit) → domain (pure rules, no I/O) → repository (SQL) →
PostgreSQL (constraints, triggers, RLS as the last line of defence). Two
frontends share one contract package. A unit is either collected here or
received from a registered supplier, and that provenance selects its release
gate while both share one inventory and one issue path. Facility isolation is
enforced by application scoping _and_ row-level security. The hospital portal
reaches only `/api/v1/portal/*` and is denied all access to 28 internal tables
at the database level.

## Conventions that matter

- Use the domain's vocabulary: `donation` not `collection`, `blood_unit` not
  `bag`, `release` not `approve`. `unit:release` and `issuance:authorise` are
  **different acts**; do not conflate them in naming.
- Comment the _why_, especially the clinical why. The next reader knows
  TypeScript and may not know transfusion practice.
- `strict` TypeScript plus `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. No `any`, no `!`.
- Name every database constraint — the error mapper matches on the name to
  produce an actionable message.
- Write the violation-attempt test before the feature. A test written afterwards
  asserts what the code does, not what the rule is.

## Where things live

```
packages/contracts/src/permissions.ts   the permission catalogue (normative doc: docs/02)
packages/contracts/src/roles.ts         role grants + PORTAL_ENVELOPE
packages/contracts/src/identifiers.ts   DIN/unit formats, MOD 37-2 check character
apps/api/src/core/errors.ts             error hierarchy + PostgreSQL constraint mapping
apps/api/src/core/logger.ts             PHI redaction denylist
apps/api/src/core/separation-of-duties.ts
apps/api/src/db/migrations/             16 SQL files; 0010 holds the gates,
                                        0011 the provenance variant, 0012 the
                                        M2–M4 rules, 0013 the check-character
                                        alphabet, 0014 excursion exposure,
                                        0015 its isolation guard, 0016 stock counts
apps/api/src/db/verify.ts               the 140 invariant probes
apps/api/tests/exposure-contention.test.ts
                                        two connections at once; real PostgreSQL
                                        only (CI), skipped on PGlite
apps/api/src/plugins/authorization.ts   deny-by-default route registration
apps/api/src/modules/                   donors, donations, testing, components,
                                        units, inventory, cold-chain, receipt,
                                        stock-counts
apps/api/src/core/route.ts              the route helper: permission, schema,
                                        idempotency peek/claim/complete
apps/api/src/db/client.ts               withTransaction: settings, RLS role,
                                        idempotency claim, all in one tx
apps/api/src/dev/serve.ts               `npm run dev:api`: PGlite + dev fixtures

apps/web/src/lib/data/gateway.ts        every read: one API call each
apps/web/src/lib/data/actions.ts        every write: one server action per act
apps/web/src/lib/data/clock.ts          the only place a clock is read
apps/web/src/lib/domain/                pure rules. No I/O, no React, no clock
apps/web/src/components/actions/        ActionForm + one form per act
apps/web/src/components/domain/         blood-bank components
apps/web/e2e/                           the Playwright walk-through and its
                                        throwaway API (serve-api.mjs)
```

The release gate is the database's (`app.unit_release_blockers`, the ONE
switch on `origin`); the web shows what the API returns. The web's own
`lib/domain/release-gate.ts` is no longer used by any screen — see
`docs/13-web-app.md` before relying on it.

## Known gaps, deliberately

- `apps/api/src/index.ts` wires a token verifier that **throws**. Authentication
  fails closed until module M1. A stub that accepted tokens would be worse.
- **Development identity stub (`DEV_AUTH_STUB=true`).** Login is being built
  last, so development runs act as a seeded user per request instead of
  presenting a credential. It is a stub, not a bypass: the request context,
  `authorize()` and RLS scoping all still run, and `X-Dev-Role` switches role so
  a 403 in development is a real 403. It cannot be enabled in production —
  config refuses to parse, the plugin refuses to register, and `server.ts`
  checks again. Do not loosen any of those three, and do not grant the stub a
  wildcard permission set; the whole point is that module work is built against
  real permission behaviour. See `apps/api/src/dev/dev-authentication.ts`.
- The MOD 37-2 check character is unvalidated against ICCBBA's test vectors
  (not public). Noted in the code and as OD-02. Its alphabet is 0-9, A-Z and
  `*`, so about one DIN in 37 ends in `*`; the patterns admit `*` in the check
  position and nowhere else (migration 0013, probes ID-1 to ID-6). Do not
  narrow them back.
- **Every screen carries a `DEV IDENTITY` band.** It switches the development
  role the web app sends as `X-Dev-Role`. It is not a login; do not restyle it
  into something that looks like one, and do not remove it while the stub is
  how the app is driven. The demo store it replaced is deleted: no screen shows
  data the API did not return.
- **M6 (requests, crossmatch, reservation, issue) is not built.** `/requests`
  says so. Do not put a count or a placeholder list there — a zero reads as "no
  patient is waiting".
- **Deferred from M2–M4, deliberately:** collection sessions,
  inter-facility transfers, splitting and pooling, look-back, identity-read
  auditing (FR-AUD-08) and the PHI re-encryption batch (the key-rotation path
  exists; the batch that walks old rows does not).
- **Stock counts withdraw what they cannot find.** Completing a count moves
  every bag the record holds in the area that nobody scanned out of issuable
  stock into quarantine, with no location and a `location_unknown_since`
  marker (migration 0016). An issuable bag can never carry the marker, and
  placing the bag anywhere clears it. Do not "fix" this by recording a guessed
  location. Reconciliation is SOD-10: nobody who started, scanned or completed
  a count may reconcile it. Scans and completion serialise on the count row's
  lock; that race has no real-PostgreSQL test yet.
- **Contention is tested only in CI.** Migration 0014 makes a placement and an
  out-of-range reading on one device wait for each other; 0015 refuses both
  under REPEATABLE READ, where the wait would be useless. PGlite runs one
  connection, so `exposure-contention.test.ts` is skipped locally and runs in
  CI's real-PostgreSQL job (`HAEMOS_CONTENTION_DATABASE_URL`). Do not run a
  write that places units or records readings at REPEATABLE READ.
- **`apps/web-internal` and `apps/web-hospital` are gone.** They held an
  `App.tsx` and an API client between them and no screens; `apps/web` replaces
  them. They remain in git history at commit `3a04696`. The hospital portal is
  deferred, not cancelled — when it returns it must still be a separate
  deployable that cannot import internal code (ADR-0003).

## One extra non-negotiable, for the UI

**Clinical state is never carried by colour alone.** The validated state
palette puts "cleared" green and "blocked" red 4.1 ΔE apart under
deuteranopia — the same colour, in effect, for roughly one man in twelve.
`StateBadge` is the only component allowed to render a state colour, its label
is a required prop, and each tone has a distinct icon. `Badge` has no
`success`/`danger` variant on purpose. Do not add a bare coloured dot, and do
not colour-code the eight blood groups. See `docs/13-web-app.md`.

## Before suggesting a change to a safety path

Ask, and answer in the PR description:

1. Is the rule enforced in the database too?
2. Does a test attempt to violate it?
3. Is the audit entry inside the transaction?
4. Would row-level security catch a missing facility predicate?
5. Could two users contend? Is there a test?
6. Does any log line or notification now carry PHI?
7. Does it hold for a received unit as well as a collected one — and does it
   branch on `origin` rather than on a missing `donation_id`?
