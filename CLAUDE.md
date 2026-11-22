# CLAUDE.md

Guidance for AI assistants working in this repository.

## What this is

Haemos — a blood banking management system. Section 1 (foundation) is complete:
architecture, data model, permission system, scaffolding. No operational module
is implemented. Section 2 builds them; see `docs/12-roadmap-section-2.md`.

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

## Commands

```bash
npm run db:verify   # 10 migrations + 53 invariant probes against PGlite. No server needed
npm run verify      # format:check, typecheck, lint, test
npm test            # 72 tests
npm run build       # contracts first, then api, then both frontends
```

`npm run db:verify` is the fastest way to know the schema is sound. Run it after
any migration change.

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

## Architecture in one paragraph

One API is the only writer to the database. Layers: route (transport) → service
(transaction boundary, audit) → domain (pure rules, no I/O) → repository (SQL) →
PostgreSQL (constraints, triggers, RLS as the last line of defence). Two
frontends share one contract package. Facility isolation is enforced by
application scoping _and_ row-level security. The hospital portal reaches only
`/api/v1/portal/*` and is denied all access to 26 internal tables at the
database level.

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
apps/api/src/db/migrations/             10 SQL files; 0010 holds the gates
apps/api/src/db/verify.ts               the 53 invariant probes
apps/api/src/plugins/authorization.ts   deny-by-default route registration
```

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
  (not public). Noted in the code and as OD-02.
- No operational module exists yet. That is the expected end state of Section 1.

## Before suggesting a change to a safety path

Ask, and answer in the PR description:

1. Is the rule enforced in the database too?
2. Does a test attempt to violate it?
3. Is the audit entry inside the transaction?
4. Would row-level security catch a missing facility predicate?
5. Could two users contend? Is there a test?
6. Does any log line or notification now carry PHI?
