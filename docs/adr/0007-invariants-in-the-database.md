# ADR-0007 — Enforce safety invariants in the database as well as the application

**Status:** Accepted
**Date:** 2026-11-21
**Related:** NFR-01, all of SI-1 … SI-12

## Context

Twelve safety invariants define correct behaviour (PRD §7.5). Examples: a unit
cannot be available unless every mandatory test is complete and non-reactive; a
unit holds at most one active reservation; the issuing officer and the
independent checker must be different people.

Where should those live?

The usual answer in a well-structured application is "in the domain layer,
tested, with the database as dumb storage". That answer is correct for most
software, and it is not sufficient here.

## Decision

Every safety invariant is enforced **twice**: in the application, and in
PostgreSQL.

| Layer                                                | Role                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| Application (domain + service)                       | Enforces first. Produces the actionable error an operator can act on |
| Database (CHECK, partial unique index, trigger, RLS) | Enforces regardless of which code path ran                           |

The application layer provides the _explanation_. The database provides the
_guarantee_.

Concretely:

- `CHECK` for same-row rules — `issuances_distinct_checker`,
  `test_results_distinct_verifier`.
- Partial unique index for cross-row rules — `reservations_one_active_per_unit`.
- Trigger where a query is needed — the release gate, the issue gate, SOD-3.
- Row-level security for scoping — facility and hospital isolation.
- Append-only triggers **and** revoked grants for the ledgers.

## Why this is not belt-and-braces paranoia

Three concrete reasons, each of which has happened in real systems:

1. **A future code path forgets the check.** The reservation race is guarded by
   a row lock plus in-lock revalidation. Locks depend on every future developer
   remembering to take them. The partial unique index does not. Correctness that
   depends on everyone remembering is not correctness.

2. **Not all writes go through the application.** A data migration, a
   correction script, an emergency `psql` session during an incident. Each is a
   legitimate necessity and a plausible route to an inconsistent unit state.

3. **The database outlives the application.** A restored backup, a replica used
   for reporting, a future service: the constraints travel with the data.

## Consequences

**Good.** The guarantees hold against direct SQL. The invariant suite can probe
them by attempting violations, which is a far stronger test than asserting
application behaviour. A restored backup is as safe as the live system.

**Bad, and accepted:**

- **Duplication.** A rule is expressed twice, and the two could drift. Mitigated
  by the probe suite, which tests the _database_, and by naming constraints so
  the error mapper can translate them into the same message the application
  would have produced.
- **Error messages from the database are worse.** Mitigated by `CONSTRAINT_MAP`
  in `core/errors.ts`, which maps a named constraint to an actionable message
  and required action.
- **Triggers are harder to debug than functions.** Accepted. The triggers are
  few, named, commented, and each has a probe.
- **Some logic cannot be expressed in SQL.** The release gate needs a query, so
  it is a plpgsql function. That is more complexity in the database than a
  purist would like.

## Alternatives considered

- **Application only.** Rejected: see the three reasons above. This is the
  standard choice and it is wrong for this domain.
- **Database only.** Rejected: SQL error messages are unusable at an issue
  window, and complex clinical logic in plpgsql is hard to test and harder to
  review.
- **Application plus a reconciliation job.** Rejected: detecting an invariant
  violation _after_ a unit has been issued is not a safety control. It is a
  post-mortem.
