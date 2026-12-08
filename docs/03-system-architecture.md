# System Architecture

**Version:** 1.0.0
**Last updated:** 2026-11-21
**Related:** [PRD](./01-product-requirements.md) ·
[RBAC](./02-roles-and-permissions.md) · [Data model](./04-data-model.md) ·
[ADRs](./adr/)

---

## 1. Architectural goals and the forces behind them

| Goal                                                    | Consequence for the design                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| One authoritative inventory record                      | Exactly one service writes to the database; no second writer, ever                 |
| Safety gates that cannot be bypassed                    | Invariants enforced in PostgreSQL, not only in TypeScript                          |
| Internal platform and hospital portal share one backend | One API, two frontends, audience-separated tokens                                  |
| Audit everything, tamper-evidently                      | Audit as a cross-cutting infrastructure concern, not per-module code               |
| Multi-facility from day one                             | `facility_id` on every operational row + row-level security                        |
| Unreliable connectivity                                 | Read caching with explicit staleness; async notification outbox; idempotent writes |
| 30-year retention                                       | Append-only ledgers, partitioning, archival strategy from the start                |
| Small team, long life                                   | Boring, well-documented technology; one language across the stack                  |

### 1.1 The single most important decision

**The API is the only writer to the database.** No batch job, no admin tool, no
reporting process and no human with `psql` writes to operational tables in
normal operation. Every write passes through one place that applies validation,
authorisation, the state machine, separation of duties and audit. Database
constraints exist as a second line of defence for the case where that place has
a bug — not as the primary control.

This is why there is one `api` service and not a set of microservices. A blood
unit's state transition is a single transaction spanning units, reservations,
the movement ledger and the audit log. Splitting those across services would
replace an ACID transaction with a distributed saga, and a half-completed saga in
this domain means a bag of blood in an unknown state. The modular monolith is not
a compromise here; it is the correct architecture for this problem.

---

## 2. Technology selection

### 2.1 The stack

| Layer                  | Choice                               | Version |
| ---------------------- | ------------------------------------ | ------- |
| Language (everywhere)  | TypeScript                           | 5.7+    |
| Runtime                | Node.js                              | 22 LTS  |
| HTTP framework         | Fastify                              | 5.x     |
| Validation & contracts | Zod                                  | 3.x     |
| ORM / query builder    | Drizzle ORM + drizzle-kit            | latest  |
| Database               | PostgreSQL                           | 16      |
| Cache, queue, locks    | Redis                                | 7.x     |
| Background jobs        | BullMQ                               | 5.x     |
| Object storage         | S3-compatible (MinIO on-prem)        | —       |
| Frontend               | React 19 + Vite 6                    | —       |
| Routing / data         | React Router 7 + TanStack Query 5    | —       |
| Styling                | Tailwind CSS 4                       | —       |
| Tests                  | Vitest + Testcontainers + Playwright | —       |
| Logging                | Pino (structured JSON)               | —       |
| Telemetry              | OpenTelemetry                        | —       |
| Monorepo               | npm workspaces                       | npm 11  |

### 2.2 Why these, and what was rejected

**TypeScript end to end.** A small team maintaining a long-lived healthcare
product cannot afford two language ecosystems. One language means the Zod schema
that validates an inbound request also types the React form that produces it —
the contract cannot drift because there is only one copy of it. Rejected: Java/
Spring (heavier operational footprint than this team can carry), Python/FastAPI
(weaker compile-time guarantees across the client boundary), Go (excellent
runtime, but no type sharing with the browser).

**PostgreSQL, non-negotiable.** This decision does more work than any other.
We need: real ACID transactions across six tables in one issue operation;
`CHECK` constraints and triggers to enforce safety invariants below the
application; partial unique indexes for "at most one active reservation per
unit"; row-level security for facility isolation; `JSONB` for audit before/after
snapshots and flexible questionnaire responses; `tstzrange` with exclusion
constraints for non-overlapping deferral periods; `SERIALIZABLE` isolation
available where it matters; partitioning for 30-year ledgers; and point-in-time
recovery. Rejected: MySQL (no RLS, weaker constraint and range support), MongoDB
(no multi-document ACID guarantees of the shape this domain requires — the
reservation race is not solvable cleanly), SQLite (single-writer; no RLS).

**Fastify over Express.** Schema-first routing: the Zod schema attached to a
route performs runtime validation _and_ generates the OpenAPI document, so
NFR-37 (contract cannot drift from validation) is structural rather than
aspirational. Encapsulated plugin scopes give us real isolation between the
internal and portal route trees. Express would require assembling the same
guarantees from middleware by convention. Rejected: NestJS (the DI and decorator
machinery is more indirection than a team this size benefits from), tRPC (we need
a documented HTTP contract for future hospital HIS integration, not a
TypeScript-only RPC boundary).

**Drizzle over Prisma.** This is the least obvious choice and deserves the most
justification. Our schema needs hand-written `CHECK` constraints, triggers, RLS
policies, partial indexes, exclusion constraints and partitioned tables. Prisma's
declarative schema cannot express most of these, so they would live in escape-
hatch raw-SQL migrations, meaning Prisma's model would no longer describe the
real database — a dangerous divergence in a system whose safety depends on
database-level enforcement. Drizzle is SQL-first: migrations are plain `.sql`
files we own and can read, while the TypeScript schema still provides full type
inference. We accept a less mature ecosystem in exchange for the database being
exactly what we wrote. Rejected: Prisma (above), raw `pg` (loses type safety at
the boundary we most want it), TypeORM (active-record patterns and migration
history we do not want).

**Redis + BullMQ.** Needed for distributed locks (belt-and-braces alongside
database row locks), the notification outbox worker, scheduled sweeps (expiry,
reservation expiry, temperature checks) and rate limiting. Rejected: a
database-only job table (workable, and in fact our outbox _is_ a database table —
but Redis gives us cheap locks and rate limiting we would otherwise build).

**React + Vite.** Large component ecosystem, straightforward accessibility
story, and PWA support we need for offline-aware reads. Two separate Vite apps
rather than one: the hospital portal must not ship a single byte of internal
code. An attacker reading the portal bundle learns nothing about internal
workflows, and no routing misconfiguration can expose an internal screen because
the internal screens are not in that build. Rejected: Next.js (SSR adds a second
server-side trust boundary and a second place authorisation could be
misimplemented, for no benefit in an authenticated internal tool), a single app
with role-gated routes (one bug away from exposure).

---

## 3. Deployment topology

```
                        ┌──────────────────────────┐
                        │ Hospital users (internet)│
                        └────────────┬─────────────┘
                                     │ HTTPS
┌────────────────────────────────────▼──────────────────────────────────┐
│ EDGE                                                                   │
│  Reverse proxy (Caddy/Nginx) · TLS 1.3 · WAF · rate limit · HSTS       │
│  portal.<domain>  →  static portal bundle                              │
│  app.<domain>     →  static internal bundle   (LAN-restricted)         │
│  api.<domain>     →  API service                                       │
└────────────────────────────────────┬──────────────────────────────────┘
                                     │
┌────────────────────────────────────▼──────────────────────────────────┐
│ APPLICATION TIER (stateless, horizontally scalable)                    │
│  ┌────────────────────┐  ┌────────────────────┐  ┌──────────────────┐  │
│  │ api (Fastify) × N  │  │ worker (BullMQ) ×M │  │ scheduler × 1    │  │
│  │ the only DB writer │  │ outbox, sweeps     │  │ cron triggers    │  │
│  └─────────┬──────────┘  └─────────┬──────────┘  └────────┬─────────┘  │
└────────────┼───────────────────────┼──────────────────────┼────────────┘
             │                       │                      │
┌────────────▼───────────────────────▼──────────────────────▼────────────┐
│ DATA TIER (private network only — no route from the internet)           │
│  PostgreSQL 16 primary ──streaming──▶ hot standby                      │
│       │                                                                 │
│       └──WAL archive──▶ pgBackRest ──▶ encrypted offsite                │
│  Redis 7 (AOF)      MinIO (versioned, SSE)      OTel collector         │
└─────────────────────────────────────────────────────────────────────────┘
```

**Internal app is LAN-restricted by default.** `app.<domain>` is served only to
the facility network (or via VPN). The hospital portal is the only
internet-exposed user surface. This is a cheap, large reduction in attack
surface: the high-authority interface is not on the public internet at all.

**Deployment target.** Docker Compose on a single well-specified host for a
single facility (the common case — a blood bank is not a hyperscale workload);
Kubernetes only when a multi-facility regional deployment justifies it. The
application is stateless and 12-factor, so this is a deployment decision, not an
architecture change.

---

## 4. Backend architecture

### 4.1 Layering

```
HTTP (Fastify route)         ← transport only: parse, validate, call, serialise
  ↓
Plugin pipeline              ← cross-cutting, declarative, applied uniformly
  ↓
Application service          ← orchestration, transaction boundary, audit emission
  ↓
Domain                       ← pure business rules, state machines, invariants
  ↓                            NO I/O — fully unit-testable without a database
Repository                   ← typed SQL via Drizzle; facility scoping applied
  ↓
PostgreSQL                   ← constraints, triggers, RLS = the last line of defence
```

The **domain layer has no I/O**. A state machine transition is a pure function
`(currentState, event, context) => Result<newState, DomainError>`. That makes
every safety invariant testable in milliseconds, exhaustively, without a
database — which is what makes NFR-36 (every invariant has a test) affordable
rather than aspirational.

### 4.2 Request pipeline

Every request traverses the same ordered pipeline. Order is load-bearing.

```
1  request-id            assign/propagate correlation id
2  structured logging    bind correlation id, redact PHI
3  rate limiting         per-IP, then per-user; stricter on portal + auth routes
4  body limits           reject oversized payloads before parsing
5  authentication        verify access token signature, expiry, audience
6  session validation    confirm the session is still active (revocation)
7  request context       build { userId, roles, permissions, facilityId,
                                 hospitalId, correlationId }
8  authorization         assert the route's declared permission is held
9  facility scoping      set app.current_facility / app.current_hospital
                         session GUCs → activates RLS
10 schema validation     Zod parse of params, query, body
11 idempotency           replay a stored response if the key was seen before
12 handler               → service → domain → repository
13 audit                 emit from inside the service's transaction
14 response serialise    whitelist-based; PHI only where permitted
15 error mapping         domain/db errors → stable API error codes
```

Steps 5–9 run before validation deliberately: an unauthenticated or
unauthorised caller should learn nothing about the shape of a valid request
body.

### 4.3 Module layout

```
apps/api/src/
  core/          errors, logger, ids, result, pagination, idempotency,
                 separation-of-duties, crypto
  db/            client, schema/*, migrations/*.sql, seed/*
  plugins/       authentication, authorization, request-context, error-handler,
                 audit, rate-limit, openapi, idempotency
  modules/
    <module>/
      routes.ts      HTTP surface + declared permissions
      service.ts     orchestration + transaction boundary
      domain.ts      pure rules and state machine
      repository.ts  SQL
      schemas.ts     Zod (re-exported from @haemos/contracts)
      <module>.test.ts
```

A module may depend on `core`, `db` and `@haemos/contracts`. **Cross-module
dependencies go through services, never repositories** — one module never reads
another's tables directly, so each module's invariants stay enforceable by its
own service.

### 4.4 Transactions and the reservation race

The reservation race — two scientists reserving the same unit at the same instant
— is the canonical concurrency hazard here. The resolution has three layers:

```ts
// 1. Pessimistic row lock: serialises concurrent attempts.
const [unit] = await tx
  .select().from(bloodUnits)
  .where(and(eq(bloodUnits.id, unitId), eq(bloodUnits.facilityId, ctx.facilityId)))
  .for('update');                       // SELECT … FOR UPDATE

// 2. Re-validate every gate INSIDE the lock, against server time.
assertReservable(unit, now);            // pure domain function

// 3. Database guarantee: at most one active reservation per unit.
//    Partial unique index — holds even if layers 1 and 2 are wrong.
await tx.insert(reservations).values({ ... });
```

The partial unique index
`CREATE UNIQUE INDEX … ON reservations (blood_unit_id) WHERE status = 'active'`
means that even a future code path that forgets to take the lock cannot create a
double reservation. It fails with a constraint violation, which the error mapper
converts to `RESERVATION_CONFLICT`. **Correctness does not depend on every
future developer remembering the lock** — which is the only kind of correctness
worth having in this domain.

Isolation: `READ COMMITTED` by default with explicit row locks;
`SERIALIZABLE` with bounded retry for stock counts and multi-unit issue
operations.

### 4.5 Idempotency

Every mutating endpoint accepts `Idempotency-Key`. Semantics:

- First request with a key: process, store `(key, user, route, request_hash,
response, status)`, return the response.
- Repeat with the same key and the same request hash: return the stored response
  without re-executing. A retried issue cannot issue twice.
- Same key with a _different_ request hash: `409 IDEMPOTENCY_KEY_REUSED`.
- Keys expire after 24 hours.

This is what makes the system safe to use over an unreliable network: a staff
member who loses connectivity mid-issue and retries does not double-issue.

### 4.6 Error handling

One hierarchy, mapped once, in one place
([`core/errors.ts`](../apps/api/src/core/errors.ts)).

| Class                     | HTTP | Example code                                                |
| ------------------------- | ---- | ----------------------------------------------------------- |
| `ValidationError`         | 400  | `VALIDATION_FAILED`                                         |
| `AuthenticationError`     | 401  | `TOKEN_EXPIRED`, `MFA_REQUIRED`                             |
| `AuthorizationError`      | 403  | `PERMISSION_DENIED`, `FACILITY_SCOPE_VIOLATION`             |
| `NotFoundError`           | 404  | `UNIT_NOT_FOUND`                                            |
| `ConflictError`           | 409  | `RESERVATION_CONFLICT`, `OPTIMISTIC_LOCK_FAILED`            |
| `InvariantViolationError` | 422  | `UNIT_NOT_RELEASED`, `UNIT_EXPIRED`, `SAME_ACTOR_FORBIDDEN` |
| `RateLimitError`          | 429  | `RATE_LIMIT_EXCEEDED`                                       |
| `InternalError`           | 500  | `INTERNAL_ERROR`                                            |

`InvariantViolationError` is the one that matters. It means a _safety gate_
refused the operation, and its message must tell the operator what is wrong and
what to do:

```json
{
  "error": {
    "code": "UNIT_NOT_RELEASED",
    "message": "Unit W123424012345 cannot be issued: not released to available stock.",
    "details": {
      "unitId": "...",
      "currentStatus": "quarantined",
      "blockingReasons": ["HIV screening result pending"],
      "requiredAction": "Complete and verify mandatory testing, then request release."
    },
    "correlationId": "01JD...",
    "timestamp": "2026-11-21T09:14:02.511Z"
  }
}
```

Internal errors never leak a stack trace, SQL fragment or PHI to the client. The
correlation id is the bridge: the operator reports it, support finds the full
context in the logs.

### 4.7 Logging and observability

Pino structured JSON; every line carries `correlationId`, `userId`, `facilityId`,
`route`, `durationMs`.

**PHI never enters a log.** A Pino redaction serialiser removes a denylist of
paths (`name`, `firstName`, `lastName`, `nationalId`, `phone`, `email`,
`address`, `dateOfBirth`) at every depth, and a unit test asserts that a payload
containing each denylisted key produces a log line that does not contain its
value. Identifiers in logs are opaque UUIDs — resolvable by an authorised person
through the application, meaningless in a log aggregator.

Three signals: structured logs (Pino → stdout → collector), metrics
(Prometheus — request rate/latency/errors, plus domain metrics: units available
by component, reservations active, issues per hour, gate rejections by reason),
and traces (OpenTelemetry, with the correlation id as a span attribute).

Domain-specific alerts: any safety-gate rejection that should have been
impossible, audit chain verification failure, outbox depth growing, temperature
excursion unreviewed beyond threshold, reservation expiry sweep not completing.

---

## 5. Frontend architecture

> **Implementation status.** The target below is two applications. What exists
> today is one: `apps/web`, the staff application, built with Next.js and
> documented in [13-web-app.md](./13-web-app.md). The hospital portal is
> deferred, not cancelled — and when it is built it must be a separate
> deployable that ships no internal code, because the row below marked **no**
> is a trust boundary and not a bundling preference.

### 5.1 Two applications, one contract

|                                  | `web` (internal) | `web-hospital` (deferred) |
| -------------------------------- | ---------------- | ------------------------- |
| Audience                         | Blood bank staff | Registered hospitals      |
| Exposure                         | LAN / VPN        | Internet                  |
| Token audience                   | `internal`       | `hospital`                |
| API surface                      | `/api/v1/*`      | `/api/v1/portal/*` only   |
| Bundle contains internal screens | yes              | **no**                    |
| Offline reads                    | yes (PWA)        | limited                   |
| Barcode scanning                 | yes (central)    | no                        |

Both consume `@haemos/contracts` — the same Zod schemas the API validates
against. A field renamed in the contract breaks the client build, not
production.

### 5.2 State

| Kind          | Tool                            | Note                                                 |
| ------------- | ------------------------------- | ---------------------------------------------------- |
| Server state  | TanStack Query                  | Cache, retry, background refresh, optimistic updates |
| Auth/session  | React context + httpOnly cookie | Access token in memory only, never `localStorage`    |
| Form state    | React Hook Form + Zod resolver  | Same schema as the API                               |
| Ephemeral UI  | `useState` / `useReducer`       | —                                                    |
| Offline queue | IndexedDB (Dexie)               | Non-safety-critical writes only                      |

The access token lives in memory and dies with the tab. The refresh token is an
httpOnly, `Secure`, `SameSite=Strict` cookie, invisible to JavaScript. An XSS
bug therefore cannot exfiltrate a long-lived credential.

### 5.3 Scanning

A central `useBarcodeScanner` hook handles both modes:

- **Keyboard-wedge (HID)** — the default. Scanners type. We detect a scan by
  inter-keystroke timing (a burst faster than human typing terminated by Enter)
  and route it to the focused scan target. No driver, no installation, works with
  any scanner on the market.
- **Camera** — `BarcodeDetector` where available, ZXing-WASM as fallback, for
  phones and tablets on ward rounds and stock sweeps.

Every scan target declares the identifier type it expects. Scanning a donor card
into a unit field is rejected client-side with a clear message and never sent.
Server-side validation repeats the check — the client is a convenience, not a
control.

### 5.4 Offline posture (MVP)

| Operation                                             | Offline                              |
| ----------------------------------------------------- | ------------------------------------ |
| View cached stock, locations, product catalogue, SOPs | Yes, with a visible staleness banner |
| Draft a donor registration or donation record         | Yes, queued                          |
| Record a temperature reading                          | Yes, queued                          |
| **Release a unit**                                    | **No**                               |
| **Create a reservation**                              | **No**                               |
| **Issue a unit**                                      | **No**                               |

Rationale (NFR-27): releasing, reserving and issuing require the _authoritative,
current_ state of a unit. An offline client cannot know whether the unit was
recalled thirty seconds ago. A system that permitted an offline issue would be
trading a safety guarantee for convenience. When the network is down, the
documented paper fallback (NFR-25) applies, and the records are reconciled
afterwards through a dedicated back-entry workflow that marks them as
retrospectively entered.

Queued writes carry a client-generated UUID used as the idempotency key, so a
sync that is retried cannot duplicate records.

---

## 6. API structure

Full detail in [API conventions](./05-api-conventions.md). Summary:

```
/api/v1/auth/*             login, MFA, refresh, logout            (public/limited)
/api/v1/admin/*            facilities, users, roles               (internal)
/api/v1/donors/*           donors, deferrals, screening           (internal)
/api/v1/donations/*        donations, sessions                    (internal)
/api/v1/units/*            components, release, modify, split     (internal)
/api/v1/inventory/*        movements, locations, counts, transfers (internal)
/api/v1/temperature/*      readings, excursions                   (internal)
/api/v1/hospitals/*        registration, approval                 (internal)
/api/v1/patients/*         transfusion-scoped patient records     (internal)
/api/v1/requests/*         lifecycle, samples                     (internal)
/api/v1/compatibility/*    crossmatch                             (internal)
/api/v1/reservations/*     reserve, extend, cancel                (internal)
/api/v1/issuance/*         authorise, issue, return               (internal)
/api/v1/availability/*     detail view                            (internal)
/api/v1/trace/*            forward/reverse traceability           (internal)
/api/v1/audit/*            audit log, verification                (internal)
/api/v1/reports/*          operational reports                    (internal)

/api/v1/portal/availability          aggregate counts only        (hospital)
/api/v1/portal/requests/*            own requests                 (hospital)
/api/v1/portal/patients/*            own patients                 (hospital)
/api/v1/portal/issuances/*           own issues, receipt confirm  (hospital)
/api/v1/portal/users/*               own hospital's users         (hospital)
```

The `/portal` tree is a separate Fastify plugin scope with its own
authentication strategy, its own rate limits and no internal handlers registered
within it. Scope encapsulation means an internal route physically cannot be
reached through the portal tree.

---

## 7. Authentication and authorisation

### 7.1 Authentication

| Element             | Decision                                                                  |
| ------------------- | ------------------------------------------------------------------------- |
| Password hashing    | Argon2id (m=64 MiB, t=3, p=4)                                             |
| Password policy     | ≥12 chars, breach-list checked, 5-generation history, no forced rotation  |
| Second factor       | TOTP (RFC 6238), mandatory for privileged roles; WebAuthn later           |
| Access token        | JWT, EdDSA (Ed25519), 15-minute TTL, in memory only                       |
| Refresh token       | Opaque 256-bit random, stored hashed (SHA-256), rotating, httpOnly cookie |
| Reuse detection     | A replayed refresh token revokes the whole token family and alerts        |
| Session record      | Server-side row; revocable immediately                                    |
| Lockout             | 5 failures → 15-minute lock, exponential; audited                         |
| Brute-force defence | Per-IP and per-account rate limits; constant-time comparison              |

Access-token claims: `sub`, `aud` (`internal` | `hospital`), `sid` (session),
`fac` (active facility), `hos` (hospital, portal only), `rol`, `per`
(permissions), `amr` (methods used, including `mfa`), `iat`, `exp`, `jti`.

Permissions are embedded in the token for a 15-minute window to avoid a
permission lookup on every request. The cost is that a revoked permission can
remain effective for up to 15 minutes. We accept that for permissions but **not**
for sessions: the session is checked against the database on every request
(pipeline step 6), so deactivating a user takes effect immediately (FR-IAM-08).
Revoking a _permission_ within the window additionally bumps a session
`permissions_version`, which invalidates the token on the next request.

### 7.2 Authorisation

Four independent layers. Each must fail for an authorisation bypass to occur:

1. **Token audience** — wrong audience, rejected before anything else.
2. **Route scope** — portal and internal handlers are in disjoint plugin scopes.
3. **Declared permission** — `app.authorize('unit:release')` on every route;
   a route with no declaration fails startup.
4. **Row-level security** — PostgreSQL policies on `facility_id` /
   `hospital_id`, driven by session GUCs set from the token. Even a repository
   method that forgets its `WHERE facility_id = …` returns nothing.

---

## 8. Cross-cutting infrastructure

### 8.1 Audit

Audit is infrastructure, not per-module code. The service layer's transaction
helper emits the audit entry inside the same transaction as the change:

```ts
await withAudit(ctx, { action: 'unit.release', entity: 'blood_unit', entityId }, async (tx) => {
  /* the change */
});
```

Because the audit write shares the transaction, **a change cannot be committed
without its audit entry** — they commit or roll back together. No fire-and-forget
audit, no eventual consistency on the record of who did what.

Tamper evidence: each entry stores
`hash = SHA256(prev_hash || canonical_json(entry))`, forming a chain per
facility. Altering or deleting any entry breaks the chain at that point.
A scheduled job verifies the chain and alerts on mismatch; `audit:verify`
exposes it on demand. Append-only is enforced by a `BEFORE UPDATE OR DELETE`
trigger that raises an exception, and by the application's database role lacking
`UPDATE`/`DELETE` on the table.

### 8.2 File and document storage

| Concern       | Decision                                                                    |
| ------------- | --------------------------------------------------------------------------- |
| Backing store | S3-compatible; MinIO on-premises, versioning on                             |
| Dev driver    | Local filesystem behind the same interface                                  |
| Metadata      | `documents` table: owner entity, type, size, SHA-256, uploader, scan status |
| Keys          | `{facility}/{entity_type}/{entity_id}/{uuid}` — never user-supplied names   |
| Validation    | Magic-byte sniffing, not extension or declared MIME type                    |
| Allowed types | PDF, JPEG, PNG, WebP only                                                   |
| Size limit    | 10 MB                                                                       |
| Malware       | Queued ClamAV scan; `pending` documents are not downloadable                |
| Access        | Short-lived pre-signed URLs (5 min), issued only after a permission check   |
| Encryption    | SSE at rest; TLS in transit                                                 |
| Direct access | The bucket is not publicly reachable; every download is audited             |

A document is never served from a path the client controls, and never trusted on
the basis of its filename.

### 8.3 Notifications — the transactional outbox

```
Service (inside the operational transaction)
   └── INSERT INTO notification_outbox (…)     ← same transaction as the change
                      ↓
           worker polls / is woken
                      ↓
      ┌───────────────┼────────────────┐
   in-app          email (SMTP)     SMS (gateway)
      ↓               ↓                ↓
  delivery attempts recorded, exponential backoff, dead-letter after N
```

The outbox row is written in the same transaction as the business change. This
gives exactly the guarantee we want (NFR-NTF-04): if the operation commits, the
notification _will_ be attempted; if the notification channel is down, the
operation still committed. Delivery is at-least-once; templates are idempotent.

**No PHI in email or SMS** (FR-NTF-05). An SMS says "Request REQ-2026-000142 has
been fulfilled. Sign in to view details." — never a patient name, never a
diagnosis. Only the in-app channel, behind authentication and authorisation, can
show identifying detail.

### 8.4 Barcode and identifiers

See [Barcode and labelling](./09-barcode-and-labelling.md). Architecturally:

- A single `packages/contracts/src/identifiers.ts` owns generation, formatting,
  parsing and check-digit validation for every identifier type.
- Identifier _type_ is encoded in the scanned payload, so the system can always
  tell a donor card from a unit label from a location label, and refuse a
  mismatch.
- ISBT 128 is the target standard (Data Matrix + Code 128). Until an ICCBBA
  facility code is registered, a documented internal scheme with the same
  structure and a Mod-37-2 check character is used, with a migration path that
  preserves historical identifiers as aliases. See
  [OD-02](./11-open-architectural-decisions.md).

### 8.5 Scheduled work

| Job                  | Cadence      | Action                                           |
| -------------------- | ------------ | ------------------------------------------------ |
| Expiry sweep         | every 5 min  | Transition expired units; ledger + audit entries |
| Reservation expiry   | every 1 min  | Release lapsed reservations back to available    |
| Low-stock check      | every 15 min | Compare to thresholds; notify                    |
| Expiry horizon alert | daily 06:00  | Units expiring within the horizon                |
| Temperature check    | every 10 min | Flag devices with no recent reading              |
| Audit chain verify   | daily 02:00  | Verify; alert on mismatch                        |
| Backup verify        | weekly       | Restore to scratch, run integrity checks         |
| Idempotency cleanup  | hourly       | Purge keys older than 24 h                       |
| Session cleanup      | hourly       | Purge expired sessions and refresh tokens        |

Every job is idempotent, takes an advisory lock so only one instance runs, and
records its outcome. A job that has not completed within its expected window
raises an alert — a silent expiry sweep failure would mean expired units
appearing available, so its _absence_ must be noisy.

### 8.6 Backup and recovery

Summary; full procedures in [Backup and recovery](./08-backup-and-recovery.md).

| Element          | Decision                                                      |
| ---------------- | ------------------------------------------------------------- |
| Continuous       | WAL archiving to object storage (≈ RPO 5 min)                 |
| Base backup      | Nightly full via pgBackRest; incremental every 6 h            |
| Retention        | 30 daily, 12 monthly, 7 annual; traceability archive 30 years |
| Encryption       | AES-256 at rest, independent key custody, offsite copy        |
| Replication      | Streaming hot standby, monitored lag                          |
| Object store     | MinIO versioning + lifecycle, replicated                      |
| Verification     | Automated weekly restore test; quarterly full DR drill        |
| RPO / RTO        | ≤ 5 min / ≤ 4 h                                               |
| Migration safety | Pre-migration snapshot; forward-only, backward-compatible     |

Backups that have never been restored are not backups. The weekly automated
restore test is a hard requirement, not a nice-to-have.

---

## 9. How "no AI in clinical authorisation" is enforced architecturally

A policy statement is not an enforcement mechanism. These are:

1. **Authority requires a session.** Every release, authorisation, reservation
   and issue records `actor_user_id` as a non-null foreign key to a human user
   account. There is no service-account pathway to these endpoints; the schema
   rejects an actorless authorisation.
2. **No machine principal holds clinical permissions.** Service accounts are a
   distinct principal type and are structurally barred from holding
   `unit:release`, `issuance:authorise`, `issuance:issue`, `test:record`,
   `test:verify`, `compatibility:perform` or `compatibility:verify`. Asserted by
   test.
3. **Advisory outputs are typed as advisory.** Suggestion endpoints return
   `{ suggestions: [...], advisory: true }` and have no side effects. They cannot
   create a reservation or change a status — they return data for a human to act
   on.
4. **Separation of concerns in code.** Analytics and suggestion code lives in a
   module with no write access to operational tables; its database role is
   read-only. An attempt to make it write fails at the database.
5. **Audit records the human.** Every gate-passing action names a person. There
   is no "system" actor for a clinical decision; `system` appears as an actor only
   for mechanical transitions like expiry, which are safety-conservative by
   construction (they only ever make a unit _less_ available).

---

## 10. Multi-facility design

| Aspect               | Decision                                                                         |
| -------------------- | -------------------------------------------------------------------------------- |
| Model                | Shared schema, shared database, `facility_id` on every operational row           |
| Isolation            | PostgreSQL RLS keyed on `app.current_facility` + application scoping             |
| Cross-facility reads | Only via explicit, permissioned, audited endpoints                               |
| Transfers            | Despatch/receive protocol; in-transit units owned by neither side                |
| Configuration        | Per-facility product catalogue, test panel, thresholds, timezone                 |
| Identifiers          | Facility code embedded in human-readable identifiers                             |
| Users                | A user may hold different roles at different facilities                          |
| Active facility      | Chosen at login, held in the token; switching re-issues the token                |
| Reporting            | Facility-scoped by default; aggregate requires `audit:read:all`-class permission |

Shared-schema rather than schema-per-tenant or database-per-tenant: a blood
_network_ needs cross-facility stock visibility and transfer, which a hard
physical partition makes expensive. RLS gives logical isolation strong enough to
satisfy the requirement while leaving controlled sharing possible. The trade-off
— a single RLS misconfiguration affects all facilities — is mitigated by making
RLS policies part of the migration set, tested explicitly by a test that
authenticates as facility A and asserts zero visibility of facility B's rows.

---

## 11. Security architecture summary

| Layer          | Controls                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Network        | Internal app LAN-restricted; data tier unreachable from the internet; WAF; TLS 1.3                                                   |
| Transport      | HSTS, secure cookies, strict CORS allowlist, no wildcard origins                                                                     |
| Application    | Helmet headers, strict CSP (no `unsafe-inline`), CSRF tokens on cookie-authenticated routes, rate limits                             |
| Input          | Zod validation on every input; parameterised queries only; magic-byte file checks                                                    |
| Output         | Response allowlisting — PHI fields are opt-in per endpoint, never by default                                                         |
| Authentication | Argon2id, mandatory MFA for privileged roles, rotating refresh tokens with reuse detection                                           |
| Authorisation  | Four independent layers (§7.2)                                                                                                       |
| Data at rest   | Volume encryption + column-level encryption for direct identifiers, keys outside the database                                        |
| Secrets        | Runtime injection only; `.env` git-ignored; startup fails on a missing or default secret                                             |
| Audit          | Append-only, hash-chained, in-transaction, read-restricted from infrastructure roles                                                 |
| Dependencies   | Lockfile committed, `npm audit` + Dependabot in CI, build fails on high/critical                                                     |
| Database roles | `haemos_app` (DML, no DDL, no audit UPDATE/DELETE), `haemos_migrator` (DDL, CI only), `haemos_readonly` (reporting), `haemos_backup` |

The four database roles matter: the application's own credential cannot alter
schema or rewrite audit history. An attacker with the application's database
password still cannot quietly edit the record of what they did.

---

## 12. Testing strategy

| Level       | Tool                                      | Covers                                                                       |
| ----------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| Unit        | Vitest                                    | Domain rules, state machines, identifier check digits, permission resolution |
| Integration | Vitest + Testcontainers (real PostgreSQL) | Repositories, constraints, triggers, RLS policies                            |
| Contract    | Zod + OpenAPI snapshot                    | Request/response contracts; drift detection                                  |
| Concurrency | Vitest, parallel transactions             | Reservation race, double-issue, stock-count races                            |
| Security    | Automated suite                           | Permission matrix conformance, portal envelope, PHI leakage, RLS isolation   |
| End-to-end  | Playwright                                | Donation→release→request→crossmatch→issue; emergency pathway                 |
| Performance | k6                                        | NFR-16 to NFR-21                                                             |

Two suites are treated as release blockers in their own right:

- **Invariant suite** — one test per safety invariant (SI-1 … SI-12), each
  attempting the violation by every route available to it, including direct SQL,
  and asserting it fails.
- **Privacy suite** — enumerates every portal endpoint, calls it with a hospital
  token, and asserts that no response contains a unit identifier, a donor field,
  or another hospital's data. New portal endpoints are automatically included,
  so this cannot be forgotten.

---

## 13. Architectural risks

| Risk                                               | Mitigation                                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Single-service writer is a single point of failure | Stateless, run ≥2 replicas behind the proxy; standby database; documented paper fallback                          |
| RLS misconfiguration exposes cross-facility data   | Policies in migrations, isolation test in CI, deny-by-default policies                                            |
| Drizzle ecosystem less mature than Prisma          | Migrations are plain SQL we own; replacing the query layer would not require rewriting the schema                 |
| 15-minute permission staleness in tokens           | Session checked per request; `permissions_version` forces refresh on change                                       |
| Audit volume over 30 years                         | Monthly partitioning, archival of closed partitions to compressed cold storage with the hash chain preserved      |
| Offline writes conflict on sync                    | Safety-critical writes are online-only; queued writes are idempotent and conflict-reported, never silently merged |
| Team unfamiliarity with the stack                  | One language, conventional patterns, ADRs recording why; module template to copy                                  |
