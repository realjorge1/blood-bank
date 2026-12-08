# ADR-0003 — Shared schema with row-level security for multi-facility isolation

**Status:** Accepted
**Date:** 2026-11-21
**Related:** FR-IAM-10, NFR-13, SI-11, OD-12

## Context

The platform must support multiple facilities (PRD §9.1) with strict isolation:
a user at facility A must not see facility B's donors, units or patients. But a
blood _network_ also needs the opposite — cross-facility stock visibility and
inter-facility transfer — because a shortage at one site alongside a surplus at
another is the most common avoidable wastage there is.

Three standard options:

1. Database per facility.
2. Schema per facility, one database.
3. Shared schema, `facility_id` on every row.

## Decision

**Shared schema**, with `facility_id NOT NULL` on every operational table, and
isolation enforced twice: application query scoping **and** PostgreSQL row-level
security with `FORCE ROW LEVEL SECURITY`.

Policies read session variables set at the start of every transaction with
`set_config(..., true)`, so they are transaction-local and a pooled connection
cannot carry one request's scope into the next.

Three policy layers:

| Layer              | Shape           | Effect                                                         |
| ------------------ | --------------- | -------------------------------------------------------------- |
| Facility           | permissive      | A row is visible when `facility_id` matches                    |
| Hospital isolation | **restrictive** | A hospital principal sees only its own `hospital_id`           |
| Hospital denial    | **restrictive** | A hospital principal sees nothing at all in 28 internal tables |

The hospital layers are restrictive rather than permissive, and that detail is
load-bearing: PostgreSQL combines permissive policies with `OR`, which would
_widen_ access. A restrictive policy is `AND`ed and can only narrow.

## Why not database per facility

It is the strongest isolation and it was genuinely tempting. Rejected because:

- **Cross-facility queries become distributed queries.** "Where is there O-neg
  within 50 km?" turns from one indexed query into fan-out across N databases
  with no transactional consistency.
- **Transfer becomes a distributed transaction.** SI-11 requires that an
  in-transit unit is owned by neither facility. In one database that is a status
  value. Across two databases it is two-phase commit, and a half-committed
  transfer means a bag of blood belonging to nobody.
- **Operational cost scales with facility count.** N databases to back up,
  patch, monitor and migrate, with migrations that can partially succeed across
  the fleet.
- **Shared reference data must be replicated**, and a drifted product catalogue
  between facilities is a clinical safety problem.

## Why not schema per facility

Most of the same problems, plus a worse one: `search_path` manipulation becomes
a security boundary. `search_path` is the kind of thing a connection pool, a
migration tool or a careless `SET` can disturb, and an isolation boundary that
depends on a session variable _the application routinely changes for other
reasons_ is a fragile boundary.

Row-level security also depends on session variables, but on ones used for
nothing else, read only by policies, and set in exactly one place.

## Consequences

**Good.** Cross-facility visibility is a permissioned query, not an architecture
project. Transfers are ordinary transactions. One database to operate. Reference
data is shared. A new facility is a row.

**Bad, and accepted:**

- **A single RLS misconfiguration affects every facility.** This is the real
  cost. Mitigated by: the policies living in the migration set and reviewed as
  code; `FORCE ROW LEVEL SECURITY`, so the table owner is not exempt; and probes
  that authenticate as `haemos_app` — deliberately not a superuser, which
  bypasses RLS entirely and would make the probes pass for the wrong reason —
  and assert zero visibility across the boundary in both directions.
- **Every query carries a predicate**, adding a little planning cost. Mitigated
  by `facility_id` leading the composite indexes.
- **A very large facility cannot easily be moved to its own hardware.**
  Accepted: a blood bank is not a hyperscale workload. NFR-20 targets 500k units
  per facility, which one well-specified host handles comfortably.
- **RLS must not be forgotten on a new table.** Mitigated by the policy loop in
  migration 0009 taking an explicit table list, and by a probe that would reveal
  a new table as hospital-readable.

## Verification

```
PASS RLS-1   A user at facility A sees only facility A donors
PASS RLS-3   Facility B cannot see a facility A donor, even by exact identifier
PASS RLS-4   Facility B sees no facility A units
PASS RLS-5   A user cannot insert a row into a facility outside their scope
PASS RLS-6   A hospital principal can read NO blood units at all
PASS RLS-10  A hospital cannot read another hospital's patient by direct id
```
