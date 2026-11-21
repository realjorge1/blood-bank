# ADR-0002 — Technology stack: TypeScript, Fastify, PostgreSQL, Drizzle, React

**Status:** Accepted
**Date:** 2026-11-21

## Context

A production healthcare product, built and maintained by a small team, expected
to run for decades under regulatory retention. The stack must be boring enough
to hire for, strong enough to enforce safety guarantees, and operable without a
platform team.

## Decisions and rejected alternatives

### One language end to end: TypeScript on Node 22

A small team maintaining a long-lived product cannot afford two ecosystems. One
language means the Zod schema that validates an inbound request also types the
React form that produces it: the contract cannot drift because there is only one
copy of it (NFR-37, NFR-38).

**Rejected.** Java/Spring — heavier operational footprint than this team can
carry. Python/FastAPI — weaker compile-time guarantees across the client
boundary, which is exactly where we want them. Go — excellent runtime, but no
type sharing with the browser, so the contract exists twice.

### PostgreSQL 16, non-negotiable

This decision does more work than any other. The schema needs, and uses: real
ACID transactions across six tables in one issue operation; `CHECK` constraints
and triggers to enforce safety invariants below the application
([ADR-0007](./0007-invariants-in-the-database.md)); **partial unique indexes**
for "at most one active reservation per unit"; **row-level security** for
facility isolation ([ADR-0003](./0003-multi-facility-isolation.md)); `JSONB` for
audit snapshots and versioned questionnaires; declarative **partitioning** for
30-year audit retention; `SERIALIZABLE` where it matters; and point-in-time
recovery.

**Rejected.** MySQL — no row-level security, weaker constraint support. MongoDB
— the reservation race is not cleanly solvable without the multi-document
guarantees we would be giving up. SQLite — single-writer, no RLS.

### Fastify 5 over Express

Schema-first routing: the schema attached to a route performs runtime validation
_and_ generates the OpenAPI document, making "the contract cannot drift from
validation" structural rather than aspirational. Encapsulated plugin scopes give
real isolation between the internal and portal route trees — an internal handler
is not reachable under `/portal` because it is not registered there, which is
layer 2 of four authorisation layers.

**Rejected.** Express — the same guarantees would have to be assembled from
middleware by convention. NestJS — the DI and decorator machinery is more
indirection than a team this size benefits from. tRPC — we need a documented
HTTP contract for future hospital HIS integration (FR-HSP-14), not a
TypeScript-only RPC boundary.

### Drizzle over Prisma — the least obvious choice

Our schema needs hand-written `CHECK` constraints, triggers, RLS policies,
partial indexes and partitioned tables. **Prisma's declarative schema cannot
express most of these**, so they would live in escape-hatch raw-SQL migrations —
meaning Prisma's model would no longer describe the real database. In a system
whose safety depends on database-level enforcement, that divergence is the
dangerous kind: the model would say one thing and the database another.

Drizzle is SQL-first. Migrations are plain `.sql` files we own and can read,
while the TypeScript schema still provides full type inference.

**Accepted cost.** A less mature ecosystem and a smaller community than Prisma's.
We accept that in exchange for the database being exactly what we wrote.
Mitigation: because the migrations are plain SQL, replacing the _query layer_
later would not require rewriting the _schema_.

**Rejected.** Prisma — above. Raw `pg` — loses type safety at the boundary we
most want it. TypeORM — active-record patterns and a migration history we do not
want.

### Modular monolith, not microservices

A unit state transition is a single transaction spanning `blood_units`,
`reservations`, `inventory_movements`, `issuances`, `issuance_units` and
`audit_logs`. Splitting those across services would replace an ACID transaction
with a distributed saga, and **a half-completed saga in this domain means a bag
of blood in an unknown state.**

The API is the only writer to the database. Every write passes through one place
that applies validation, authorisation, the state machine, separation of duties
and audit.

This is not a compromise pending a "proper" architecture. It is the correct
architecture for this problem.

### Two frontends, not one

`web-internal` and `web-hospital` are separate Vite applications. The hospital
portal must not ship a single byte of internal code: an attacker reading the
portal bundle learns nothing about internal workflows, and no routing
misconfiguration can expose an internal screen because the internal screens are
not in that build.

**Rejected.** One app with role-gated routes — one bug away from exposure.
Next.js — SSR adds a second server-side trust boundary and a second place
authorisation could be misimplemented, for no benefit in an authenticated
internal tool.

### Supporting choices

| Choice                        | Reason                                                                  |
| ----------------------------- | ----------------------------------------------------------------------- |
| Zod                           | One schema for runtime validation, types and OpenAPI                    |
| Redis + BullMQ                | Distributed locks, the outbox worker, scheduled sweeps, rate limiting   |
| S3-compatible storage (MinIO) | Same interface on-premises and in cloud; file bytes never in PostgreSQL |
| Pino                          | Structured JSON with a redaction config we can test against             |
| Vitest + PGlite               | The invariant suite runs against real PostgreSQL with no server         |
| `@node-rs/argon2`             | Prebuilt binaries; avoids a node-gyp build in CI and on Windows         |
| npm workspaces                | No extra tooling; npm 11 is sufficient                                  |

## Consequences

**Good.** One language, one database, one deployable, conventional patterns.
A new developer needs TypeScript and SQL. The safety guarantees are enforceable
because PostgreSQL can express them.

**Bad, and accepted:**

- **Single-service writer is a single point of failure.** Mitigated: stateless,
  run two or more replicas, hot standby database, and a documented paper
  fallback for total unavailability.
- **Node is not the fastest runtime available.** Irrelevant at this scale
  (NFR-19: 200 concurrent users per facility).
- **Drizzle's ecosystem is smaller.** Accepted above.
- **Two frontends mean some duplicated shell code.** Accepted: the duplication
  is small and the isolation is worth more.
- **A single Vite major must be pinned across the workspace** via `overrides`,
  because Vitest's range admits an older major and two copies of Vite produce
  two incompatible sets of types. Recorded here because it is non-obvious and
  cost real time.
