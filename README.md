# HeartBeat

**Smart Digital Blood Banking Management System**

A dedicated platform for managing blood bank inventory, hospital requests, blood
reservations, issuing, traceability and operational analytics.

> **Status: Section 1 foundation complete; Section 2 modules M2, M3 and M4 built.**
> Donors and donations, testing and components (the release gate is live),
> inventory, cold chain and receipt from suppliers work end to end, in the API
> and the web app, in development. Requests and issue (M6) are next; login (M1)
> is built last, so nothing runs for real yet.
> See the [roadmap](./docs/12-roadmap-section-2.md).

---

## What this is

Two interfaces over one authoritative backend and one inventory ledger:

- **Internal platform** — blood bank staff. Full operational control, full
  traceability, full clinical authority.
- **Hospital portal** — registered hospitals. Aggregate availability counts plus
  request submission and tracking. No clinical authority, no unit identifiers,
  no donor data.

### The governing principle

> The blood bank keeps its existing physical and operational workflow. The
> software records, enforces and improves that workflow. It does not replace it,
> and it never makes a clinical decision.

### What "smart" means here

Operational intelligence, not clinical intelligence.

| In scope                           | Explicitly out of scope       |
| ---------------------------------- | ----------------------------- |
| Expiry forecasting, FEFO prompting | Deciding whether to transfuse |
| Demand analytics, shortage warning | Selecting the unit to release |
| Wastage root-cause reporting       | Interpreting a crossmatch     |
| Cold-chain excursion detection     | Authorising an issue          |

No automated or AI-derived output may authorise, approve, release or issue a
blood unit, nor determine compatibility. Algorithms rank, warn and remind; a
licensed human decides. This is enforced architecturally — service principals
are structurally barred from holding clinical permissions, and the database
rejects the grant — not merely stated as policy.

---

## Quick start

```bash
node --version          # 22.x — see .nvmrc
npm install             # installs all workspaces, sets up git hooks
```

### Verify the schema with no database at all

```bash
npm run db:verify
```

Applies all sixteen migrations to PGlite (PostgreSQL compiled to WebAssembly),
then **attempts to violate** each of the safety invariants and requires the
database to refuse:

```
Schema: 65 tables, 622 constraints, 291 indexes, 77 triggers, 222 RLS policies
Probes: 140 passed, 0 failed
```

No Docker, no server, about ten seconds.

### Run everything

```bash
npm run verify          # format, typecheck, lint, 582 tests
```

### With Docker

```bash
cp .env.example .env    # then generate real secrets; placeholders are rejected
docker compose up -d postgres redis minio mailpit
npm run db:migrate
npm run db:seed

npm run dev:pg --workspace @haemos/api   # the API on that database :3001
HAEMOS_API_URL=http://127.0.0.1:3001/api/v1 npm run dev:web
```

Or `./infra/scripts/dev-up.sh`. On a real database the API fails closed on
authentication until module M1: use the path below to drive the app.

### Just run it

See [single-deployment setup](docs/one-deployment.md) for production.

No Docker, no database server, no login. The development API keeps its data in
an embedded PostgreSQL (PGlite) under `apps/api/.data/`, applies the
migrations and reference data on first start, and acts as whichever seeded role
the web app's DEV IDENTITY band selects:

```bash
npm install
npm run dev        # One Next.js server at http://localhost:3000
```

It starts empty: no donor, donation or unit exists until you record one.
Delete `apps/api/.data/` to start again.

---

## Layout

```
packages/contracts/     Permissions, roles, identifiers, error codes, Zod schemas
apps/api/               The only writer to the database
apps/web/               The operational UI (Next.js). Reads and writes only through the API
docs/                   Documentation and ADRs
infra/                  Local bootstrap
```

The hospital portal is deferred. When it arrives it must still be a separate
deployable that ships no internal code — that separation is a trust boundary
(ADR-0003), not a folder convention.

---

## Documentation

Start at **[docs/00-index.md](./docs/00-index.md)**.

| Document                                                        | Covers                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Product Requirements](./docs/01-product-requirements.md)       | Objectives, users, 120 FRs, 38 NFRs, workflows, the 12 safety invariants   |
| [Roles and Permissions](./docs/02-roles-and-permissions.md)     | 133 permissions, 10 roles, the full matrix, separation of duties           |
| [System Architecture](./docs/03-system-architecture.md)         | Stack and rationale, topology, pipeline, transactions, auth, audit         |
| [Data Model](./docs/04-data-model.md)                           | 65 tables, the spine, unit provenance, state machine, gates, RLS           |
| [API Conventions](./docs/05-api-conventions.md)                 | URLs, status codes, errors, pagination, idempotency                        |
| [Security and Compliance](./docs/06-security-and-compliance.md) | Threat model, data protection, retention                                   |
| [Development Standards](./docs/07-development-standards.md)     | Setup, layering, testing, git, review                                      |
| [Backup and Recovery](./docs/08-backup-and-recovery.md)         | RPO/RTO, scenarios, the key-loss risk, paper fallback                      |
| [Barcode and Labelling](./docs/09-barcode-and-labelling.md)     | ISBT 128, check characters, scanning, labels                               |
| [Offline Strategy](./docs/10-offline-strategy.md)               | What works offline and what deliberately does not                          |
| **[Open Decisions](./docs/11-open-architectural-decisions.md)** | **12 unresolved decisions and who must settle them**                       |
| **[Roadmap](./docs/12-roadmap-section-2.md)**                   | **9 modules, sequencing, acceptance tests, schedule**                      |
| **[The Web Application](./docs/13-web-app.md)**                 | **`apps/web`: data from the API, how an act is made, accessibility rules** |

---

## Technology

| Layer        | Choice                                                                   |
| ------------ | ------------------------------------------------------------------------ |
| Language     | TypeScript 5.7, Node 22 LTS                                              |
| API          | Fastify 5, Zod                                                           |
| Database     | PostgreSQL 16 with row-level security, Drizzle ORM, plain SQL migrations |
| Frontend     | React 19, Vite 6, TanStack Query, Tailwind 4                             |
| Queue, cache | Redis 7, BullMQ                                                          |
| Storage      | S3-compatible (MinIO on-premises)                                        |
| Tests        | Vitest, PGlite, Playwright                                               |

Reasoning in [ADR-0002](./docs/adr/0002-technology-stack.md), including why
Drizzle rather than Prisma — the schema depends on triggers, row-level security
and partial indexes that Prisma's model cannot express, and a model that does
not describe the real database is dangerous in a system whose safety rests on
database-level enforcement.

---

## How safety is enforced

Every safety invariant is enforced **twice**: in the application, which produces
an error an operator can act on, and in PostgreSQL, which holds regardless of
which code path ran ([ADR-0007](./docs/adr/0007-invariants-in-the-database.md)).

A few examples of what that means concretely:

```
PASS SI-1a   A unit with no test results cannot become available
PASS SI-1c   A reactive mandatory marker blocks release
PASS SI-2    An expired unit cannot become available
PASS SI-3b   A second ACTIVE reservation on the same unit is impossible
PASS SI-4    A unit reserved for one patient cannot be issued to another
PASS SI-5    An already-issued unit cannot be issued again
PASS SI-7    The issuing officer cannot also be the independent checker
PASS SI-8    A donation cannot be repointed to a different donor
PASS SOD-3   A unit cannot be released by whoever recorded its gating results
PASS AUDIT-1 An audit entry cannot be updated
PASS PHI-1   A patient name cannot be placed in an SMS payload
PASS AI-1    A service principal cannot be granted a clinical permission
PASS RLS-6   A hospital principal can read NO blood units at all
PASS PRIV-1  availability_aggregate exposes no identifier column
```

The single most important index in the schema:

```sql
CREATE UNIQUE INDEX reservations_one_active_per_unit
  ON reservations (blood_unit_id) WHERE status = 'active';
```

The application guards the reservation race with a row lock and in-lock
revalidation. But locks depend on every future developer remembering to take
them; this index does not. Correctness that depends on everyone remembering is
not correctness.

---

## Before this touches real blood

Twelve decisions remain open — see
[docs/11-open-architectural-decisions.md](./docs/11-open-architectural-decisions.md).
Six block go-live. One should not wait:

> **OD-10 — PHI encryption key custody.** Donor and patient identities are
> encrypted with keys held outside the database. **Losing
> `PHI_ENCRYPTION_KEY_B64` makes every donor and patient name permanently
> unreadable.** Backups do not help, by design. Escrow with at least two
> independent custodians, and a rehearsed retrieval procedure, must exist before
> go-live.

Also required: the jurisdiction and its standard (OD-01), the mandatory test
panel (OD-04), confirmed shelf lives (OD-05), the deployment and residency model
(OD-03), and a written decision on single-operator mode (OD-06).

---

## Contributing

Read [Development Standards](./docs/07-development-standards.md) first.

The short version:

1. Routes declare a permission, or the application will not boot.
2. Business rules go in `domain.ts`, with no I/O, so they are testable without a
   database.
3. For a safety rule, write the test that **attempts the violation** first.
4. Audit entries go inside the transaction, never after it.
5. Errors name what is wrong **and** what to do about it.
6. Migrations are forward-only and immutable once applied.
7. No PHI in logs, ever. `console` is a lint error because it bypasses
   redaction.

---

## Licence

Unlicensed / proprietary. Not for distribution.
# blood-bank
# blood-bank
