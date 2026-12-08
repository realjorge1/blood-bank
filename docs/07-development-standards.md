# Development Standards

**Version:** 1.0.0
**Last updated:** 2026-11-21

---

## 1. Getting set up

```bash
# Node 22 (see .nvmrc)
node --version

npm install                 # installs all workspaces; sets up git hooks

cp .env.example .env        # then generate real secrets — the app rejects placeholders
openssl rand -base64 48     # for each *_KEY_B64
openssl genpkey -algorithm ed25519 -out jwt.key
openssl pkey -in jwt.key -pubout -out jwt.pub
```

### Verify the schema without any database at all

```bash
npm run db:verify
```

Applies all ten migrations to PGlite (PostgreSQL compiled to WebAssembly) and
runs 53 safety-invariant probes. No Docker, no server, about ten seconds. This
is the fastest way to know the schema is sound, and it is what CI runs.

### With Docker

```bash
docker compose up -d postgres redis minio mailpit
npm run db:migrate
npm run db:seed
npm run dev        # the web app on :3000
npm run dev:api    # the API on :3001
```

Or `./infra/scripts/dev-up.sh` for all of it.

The web app needs none of the services above — it reads from an in-memory demo
store. `npm install && npm run dev` is enough to see every screen. See
[the web app](./13-web-app.md).

### Everything before pushing

```bash
npm run verify    # format:check, typecheck, lint, test
```

---

## 2. Repository layout

```
packages/contracts/     Zod schemas, permissions, roles, identifiers, error codes
apps/api/               The only writer to the database
apps/web-internal/      Staff application (LAN-restricted in deployment)
apps/web-hospital/      Hospital portal (internet-facing)
docs/                   This documentation; docs/adr/ for decisions
infra/                  Local bootstrap scripts
scripts/                Repository tooling
```

`packages/contracts` is built **first**: the API and both frontends resolve
`@haemos/contracts` to its emitted output, so `npm run build` is ordered
explicitly rather than relying on workspace topology.

---

## 3. Layering, and the one rule that matters

```
route      transport only: parse, validate, call, serialise
service    orchestration, transaction boundary, audit emission
domain     pure business rules — NO I/O
repository typed SQL, facility-scoped
```

**The domain layer has no I/O.** A state transition is a pure function
`(currentState, event, context) => Result<newState, DomainError>`. That is what
makes every safety invariant testable in milliseconds, exhaustively, without a
database — which is what makes NFR-36 ("every invariant has a test") affordable
rather than aspirational.

This is enforced by lint: a `domain.ts` importing `pg`, `drizzle-orm` or a
repository is an error.

A module may depend on `core`, `db` and `@haemos/contracts`. **Cross-module
dependencies go through services, never repositories** — one module never reads
another's tables directly, so each module's invariants stay enforceable by its
own service.

---

## 4. Adding a module

```
apps/api/src/modules/<name>/
  routes.ts       HTTP surface; every route declares a permission
  service.ts      orchestration; opens the transaction; emits audit
  domain.ts       pure rules and state machine
  repository.ts   SQL
  schemas.ts      Zod, re-exported from @haemos/contracts
  <name>.test.ts
```

### The checklist

1. Add any new permissions to `packages/contracts/src/permissions.ts` **and**
   `docs/02-roles-and-permissions.md`. The tests compare them.
2. Declare `config: { permission: '...' }` on every route. A route without an
   access decision throws at registration and the app will not boot.
3. Put the rules in `domain.ts`, as pure functions.
4. Open the transaction in `service.ts` via `withTransaction`, which applies the
   RLS session variables.
5. Emit the audit entry **inside** that transaction.
6. Write a ledger row for every unit state change.
7. Write a test that **attempts to violate** each invariant you touch.
8. Add a concurrency test if two users can contend.
9. If you added a portal endpoint, the privacy suite picks it up automatically —
   check that it passes.

---

## 5. Code style

Prettier and ESLint decide formatting and most style. What they cannot decide:

### Comments

Comment the **why**, never the what. The code says what it does.

```ts
// Bad — restates the code
// Set the status to available
unit.status = 'available';

// Good — explains the decision
// Re-validated inside the row lock rather than before it: the gate must see
// the state at the moment of the write, not as it was when we read it.
assertReservable(unit, now);
```

A comment explaining a _clinical_ reason is worth more than one explaining a
technical one, because the next reader will know TypeScript and may not know
transfusion practice:

```ts
// Irradiation re-anchors expiry to the irradiation date and shortens shelf
// life to 14 days, so the original 35-day expiry must not be preserved.
```

### Naming

Use the domain's vocabulary, not a programmer's paraphrase.

| Use                                 | Not                              |
| ----------------------------------- | -------------------------------- |
| `donation`                          | `collection`, `draw`             |
| `blood_unit`                        | `bag`, `item`, `product`         |
| `blood_product`                     | `componentType`, `sku`           |
| `crossmatch` / `compatibility_test` | `match`, `check`                 |
| `issue`                             | `dispatch`, `send`, `deliver`    |
| `release`                           | `approve`, `publish`, `activate` |
| `quarantine`                        | `hold`, `block`, `disable`       |
| `deferral`                          | `ban`, `suspension`              |

`release` and `approve` are not synonyms here: `unit:release` puts a bag into
stock, `issuance:authorise` permits a request to be fulfilled. Conflating them
in a variable name is how they eventually get conflated in code.

### TypeScript

- `strict`, plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
  These two catch real bugs in an application full of optional clinical fields.
- No `any`. No non-null assertions (`!`).
- Prefer discriminated unions to optional-field soup.
- Return `Result<T, E>` from domain functions; throw from services upward.
- Branded types for identifiers where confusion is plausible
  (`UnitId` vs `DonationId`).

### Errors

Throw a typed `AppError`. Never throw a string. For an invariant violation,
**always** supply `blockingReasons` and `requiredAction` — the constructor
requires them, because an error at the issue window is read by someone with a
patient waiting.

```ts
throw new InvariantViolationError('UNIT_EXPIRED', `Unit ${unit.unitNumber} expired on …`, {
  blockingReasons: [`expired at ${unit.expiresAt.toISOString()}`],
  requiredAction: 'Quarantine this unit and select another.',
});
```

---

## 6. Database changes

### Rules

1. **Forward-only.** No `down` migrations. A `down` migration against production
   clinical data is a data-loss event waiting for a bad afternoon.
2. **Immutable once applied.** The runner refuses to proceed if an applied
   migration's checksum has changed. Correct a mistake with a new migration.
3. **One transaction each.** Already handled by the runner.
4. **Backward-compatible.** The previous application version must keep working
   during a rolling deploy: add a nullable column, backfill, then add the
   constraint in a later migration.
5. **Every safety rule gets a database constraint**, not only application code.
6. **No `now()` or `CURRENT_DATE` in a CHECK constraint or index predicate.**
   Not immutable, and a row valid at insert could fail a later `pg_restore` —
   blocking the recovery exactly when it is needed.
7. **Add a probe.** A new invariant without a probe in `verify.ts` is not
   verified.

### Naming

```
NNNN_lower_snake_case_description.sql
```

Constraints are named explicitly, because the error mapper matches on the name
to produce an actionable message:

```sql
CONSTRAINT blood_units_released_has_group CHECK (...)
```

An unnamed constraint produces `blood_units_check3` in a user-facing error.

---

## 7. Testing

| Level       | Tool                          | What                                                              |
| ----------- | ----------------------------- | ----------------------------------------------------------------- |
| Unit        | Vitest                        | Domain rules, state machines, check digits, permission resolution |
| Integration | Vitest + PGlite               | Repositories, constraints, triggers, RLS                          |
| Invariant   | Vitest + PGlite               | 80 probes attempting violations                                   |
| Concurrency | Vitest, parallel transactions | Reservation race, double issue                                    |
| Privacy     | Automated enumeration         | No portal endpoint leaks a unit identifier or PHI                 |
| End-to-end  | Playwright                    | Donation → release → request → crossmatch → issue                 |
| Performance | k6                            | NFR-16 to NFR-21                                                  |

### Write the violation test first

For a safety rule, write the test that **attempts the violation** before writing
the code. A test written afterwards tends to assert what the code does rather
than what the rule is.

```ts
it('refuses to issue a unit reserved for a different patient', async () => {
  await expect(issueUnit(ctx, { unitId, issuanceId: otherPatientIssuance })).rejects.toMatchObject({
    code: 'UNIT_NOT_RESERVED_FOR_PATIENT',
  });
});
```

### Never fabricate clinical data outside a test

The seeder loads reference data only — no donors, donations, units, patients or
requests, and `tests/seed.test.ts` asserts those tables are empty afterwards. A
development database full of plausible-looking clinical records is one somebody
will eventually demo from or mistake for real.

Test fixtures live in the test suite, are obviously synthetic, and do not
persist.

---

## 8. Git

### Branches

```
main                      always deployable
feat/m1-totp-enrolment
fix/reservation-expiry-sweep
chore/upgrade-fastify
docs/update-rbac-matrix
```

### Commits

```
<type>(<scope>): <imperative summary>

Why this change is needed, if not obvious from the summary.

Refs: FR-REQ-10, SI-3
```

Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `perf`, `security`.

**Reference the requirement or invariant** in anything touching a safety path.
In two years someone will ask why a constraint exists, and the commit is the
cheapest place to answer.

### Hooks

Installed by `npm install`:

- **pre-commit** — refuses to commit a `.env` file or key material; warns on
  editing an existing migration.
- **pre-push** — typecheck and tests.

A committed secret must be _rotated_, not merely reverted, so catching it before
it lands is the only cheap moment.

---

## 9. Pull requests

### Required

- CI green: format, typecheck, lint, all tests, build, migrations against a real
  PostgreSQL, dependency audit.
- One reviewer. **Two** for anything touching: the release gate, the issue gate,
  a separation-of-duties rule, RLS policies, the permission matrix, or audit.
- A description stating what changed, why, and what was tested.

### Review checklist for a safety path

1. Is the rule enforced in the database as well as the application?
2. Does the invariant have a test that attempts to violate it?
3. Is the audit entry inside the transaction?
4. Is there a ledger row for the state change?
5. Does the error name what is wrong **and** what to do?
6. Is facility scoping applied — and would RLS catch it if not?
7. Could two users contend? Is there a test?
8. Does any log line or notification now carry PHI?
9. Is the migration forward-only and backward-compatible?

---

## 10. Observability

Every log line carries `correlationId`, and where authenticated, `userId` and
`facilityId`.

| Level   | Use                                                              |
| ------- | ---------------------------------------------------------------- |
| `fatal` | The process cannot continue                                      |
| `error` | An internal fault needing investigation                          |
| `warn`  | A safety gate refused (expected), authentication denied, a retry |
| `info`  | A state change, a completed request                              |
| `debug` | Development detail                                               |

A safety-gate refusal is `warn`, not `error`. It is the system working. Logging
it as an error buries real faults under correct refusals.

**Never `console.log`** — it bypasses PHI redaction. It is a lint error.

---

## 11. Performance

Targets are in NFR-16 to NFR-21. Two deserve attention while coding:

- **Barcode lookup, 200 ms p95.** It happens at the issue window with a patient
  waiting. It must be a single indexed lookup on `blood_units_number_key`.
- **Availability, 300 ms p95.** Served by
  `blood_units_available_idx`, a partial index over available stock only.

Scope work queues with **partial** indexes (`WHERE status = 'quarantined' AND
released_at IS NULL`). A partial index over the open items stays small as closed
ones accumulate, which is what keeps a work queue fast at year five.

---

## 12. Accessibility and clinical usability

Not optional, and not only about disability. The environment is a cold room at
3 a.m.

| Requirement                                 | Why                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 16 px minimum body text                     | Low light, protective eyewear                                                                                |
| WCAG 2.2 AA contrast                        | Same                                                                                                         |
| **Never colour alone** for status           | Colour blindness is common; so are bad monitors. Every status badge carries a text label and a letter marker |
| 44 px minimum touch targets                 | Gloved hands                                                                                                 |
| Keyboard + scanner only for bench workflows | NFR-28. A mouse is awkward with gloves                                                                       |
| Visible focus ring everywhere               | Required for the above to be usable                                                                          |
| Destructive confirmations name the entity   | "Discard unit K0001260000019-RBCLR?" not "Are you sure?"                                                     |
| `role="alert"` on safety-gate panels        | The operator may be looking at the bag, not the screen                                                       |

---

## 13. Dependencies

Before adding one, ask: can this be twenty lines instead? A dependency in a
30-year clinical system is a 30-year commitment.

A new dependency needs: a stated reason, a licence check, a maintenance check
(last release, open issues), a transitive-size check, and a note in the PR.

Avoid native modules where a prebuilt alternative exists — `@node-rs/argon2`
over a node-gyp build — for both build reliability and a smaller compiled
surface.
