# ADR-0008 — No safety-critical writes offline

**Status:** Accepted
**Date:** 2026-11-21
**Related:** NFR-26, NFR-27, NFR-25, OD-07

## Context

The operating environment has unreliable internet connectivity and unreliable
mains power. Mobile collection drives may have neither. A reasonable reading of
"design for unreliable connectivity" is "make everything work offline".

That reading is wrong here, and this ADR records why, because it is a decision a
future team will be tempted to reverse under user pressure.

## Decision

| Operation                                       | Offline                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| Read cached stock, catalogues, locations, SOPs  | **Yes**, with a visible staleness banner naming the age in minutes |
| Draft a donor registration, donation, screening | **Yes**, queued                                                    |
| Record a temperature reading                    | **Yes**, queued, preserving the original timestamp                 |
| **Release a unit to stock**                     | **No**                                                             |
| **Create a reservation**                        | **No**                                                             |
| **Issue a unit**                                | **No**                                                             |
| **Authorise an issue**                          | **No**                                                             |
| **Verify a test result**                        | **No**                                                             |

Queued writes carry a client-generated UUID used as the idempotency key, so a
retried sync cannot duplicate records. Conflicts are **reported, never merged**.

## Why those five are excluded

Each depends on a **global** property that no amount of local caching makes
knowable from a disconnected device:

| Operation | What the offline client cannot know                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------ |
| Release   | Whether every mandatory result is now verified; whether a recall was raised                            |
| Reserve   | Whether a colleague reserved this unit a moment ago — SI-3 is global                                   |
| Issue     | Whether the unit expired, was recalled, or was caught by a temperature excursion since it was reserved |
| Authorise | The current state of the request and its units                                                         |
| Verify    | Who recorded the result, and therefore whether SOD-1 is satisfied                                      |

The issue gate is the clearest case. It exists precisely to re-validate
everything at the instant of issue, _because time has passed since the unit was
reserved_. An offline issue would be the gate running against a stale snapshot —
which is the condition the gate was built to eliminate.

## The honest trade-off

Permitting offline issue would make the software more usable and less safe. We
are choosing the less usable option, and that choice has a real cost: during an
outage, staff fall back to paper and re-enter afterwards. That is slower and
people will dislike it.

The reason it is still right: a wrong-unit issue is irreversible and can kill,
whereas a paper record is merely inconvenient and is recoverable. The asymmetry
decides it.

The mitigation is not to weaken the rule but to make the fallback good:

- A documented, **rehearsed** paper procedure (NFR-25), drilled quarterly with
  the staff who would use it.
- Pre-printed forms stocked at the bench, with the two-person check still
  present on the issue log.
- A back-entry workflow that flags records as retrospectively entered and
  carries the paper reference, so they are distinguishable in the audit trail.
- Reconciliation before the fallback is closed.

## Why reads are cached generously but selectively

Reading offline is safe, so it is permitted widely — with two exceptions written
to persistent storage never:

- **Patient and donor identity.** A shared cold-room workstation with PHI in
  IndexedDB is a disclosure waiting for a stolen laptop.
- **Test results.** A reactive marker is a life-altering disclosure.

In-memory caching of both during a session is fine. Persisting them is not, and
a lint rule blocks `localStorage.setItem` with an explanation.

## Staleness must be named, not implied

A spinner tells a person the data is loading. It does not tell them the stock
figure they are reading is 23 minutes old. The banner names the age in minutes,
because that is what lets someone judge whether to trust it before acting.

Similarly, a disabled safety action says **why**: "Issuing requires a live
connection — the unit's current state must be confirmed with the server." Not a
grey button.

## Consequences

**Good.** No safety guarantee depends on client-side state. The invariants stay
enforceable at the single authoritative writer. The sync protocol stays simple
because nothing safety-critical flows through it. Staff get honest information
about what they are looking at.

**Bad, and accepted:**

- **A disconnected facility cannot issue blood through this system.** It issues
  on paper. This is the cost, stated plainly.
- **Mobile drives need tethered or deferred entry in MVP.** Full offline drive
  capture is scoped as a Section 2 extension (OD-07), and the hard part is the
  protocol — pre-allocated DIN blocks, shipped deferral subsets, conflict
  reporting — not the UI.
- **Hospital portal requests do not arrive during an internet outage.**
  Hospitals telephone, and staff enter the request, which is why
  `request:create` exists for staff alongside `request:create:own` for
  hospitals.
- **Users will ask for offline issue.** The answer is in this ADR, and it should
  be given with the reasoning rather than as a refusal.

## Alternatives considered

- **Full offline with eventual consistency.** Rejected: there is no correct
  automatic resolution for "two devices both issued the same unit". The only
  safe merge is "neither", which is worse than refusing up front.
- **Offline issue with a local reservation lock.** Rejected: a local lock is not
  a lock. Two devices each hold one.
- **Offline issue limited to emergency group O.** Genuinely tempting, and
  rejected: it is the highest-stakes operation, so it is the worst candidate for
  the weakest guarantee. The emergency pathway already exists online, and the
  paper procedure covers the offline emergency.
- **Refuse all offline capability.** Rejected as unnecessarily harsh: reads and
  drafts are safe, and a cached stock view during a brief outage is genuinely
  useful.
