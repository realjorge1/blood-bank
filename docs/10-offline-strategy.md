# Offline and Degraded-Connectivity Strategy

**Version:** 1.0.0
**Last updated:** 2026-11-21

---

## 1. The position, stated up front

Connectivity will fail. The facility LAN is usually reliable; the internet link
is not; mains power is not; mobile drives may have neither.

The design draws one firm line:

> **Read widely offline. Write cautiously offline. Never release, reserve or
> issue offline.**

That is not timidity. Releasing, reserving and issuing require the
_authoritative, current_ state of a unit, and an offline client cannot know
whether that unit was recalled thirty seconds ago, caught by a temperature
excursion, or already issued by a colleague. A system that permitted an offline
issue would be trading a safety guarantee for convenience.

When the network is down, the documented paper fallback applies, and the records
are reconciled afterwards. That is a worse user experience and a better outcome.

---

## 2. What works offline

| Operation                               | Offline                   | Mechanism                                                 |
| --------------------------------------- | ------------------------- | --------------------------------------------------------- |
| View cached stock position              | Yes                       | TanStack Query cache + staleness banner                   |
| View product catalogue, locations, SOPs | Yes                       | Rarely changes; cached aggressively                       |
| View a donor's history                  | Yes, if previously loaded | Cache only; never pre-fetched in bulk                     |
| Draft a donor registration              | Yes                       | Queued in IndexedDB                                       |
| Draft a donation record                 | Yes                       | Queued                                                    |
| Record a temperature reading            | Yes                       | Queued; the reading's timestamp is preserved              |
| Record a pre-donation screening         | Yes                       | Queued                                                    |
| **Release a unit**                      | **No**                    | Requires the authoritative release gate                   |
| **Create a reservation**                | **No**                    | Requires the single-active-reservation guarantee          |
| **Issue a unit**                        | **No**                    | Requires full gate re-validation at the instant of issue  |
| **Authorise an issue**                  | **No**                    | Requires current state                                    |
| **Verify a test result**                | **No**                    | Requires the separation-of-duties check against live data |

### Why those five are excluded

| Operation | What an offline client cannot know                                                     |
| --------- | -------------------------------------------------------------------------------------- |
| Release   | Whether every mandatory result is now verified; whether a recall was raised            |
| Reserve   | Whether another scientist reserved this unit a moment ago — SI-3 is a global invariant |
| Issue     | Whether the unit expired, was recalled, or was caught by an excursion since            |
| Authorise | The current state of the request and its units                                         |
| Verify    | Who recorded the result, and therefore whether SOD-1 is satisfied                      |

Each of these is a _global_ property. No amount of local caching makes it
knowable from one disconnected device.

---

## 3. Degraded, not disconnected

Most real connectivity problems are not binary. The common case is a slow or
intermittent link, and the UI must behave honestly:

| State        | Behaviour                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------- |
| Online       | Normal. Background refresh on focus                                                           |
| Slow         | Show cached data immediately, refresh in the background, show a subtle spinner                |
| Stale        | **Visible banner** naming the age: "Stock shown as at 09:14 — 23 minutes ago"                 |
| Offline      | Prominent banner; safety-critical actions **disabled with an explanation**, not merely greyed |
| Reconnecting | Sync queued writes, report outcomes individually                                              |

Two details that matter:

- **Staleness is named in minutes, not implied.** "Last updated 23 minutes ago"
  lets a person judge whether to trust it. A spinner does not.
- **A disabled safety action says why.** "Issuing requires a live connection —
  the unit's current state must be confirmed with the server." Not a grey button.

---

## 4. The write queue

Queued writes are **drafts of records**, never completed clinical acts.

```
IndexedDB (Dexie)
  queued_writes
    id              client-generated UUID — used as the Idempotency-Key
    endpoint        the API path
    method, body
    created_at      when the operator acted, not when it synced
    attempts
    status          pending | syncing | synced | conflict | failed
    error
```

### Properties

1. **The client UUID is the idempotency key.** A retried sync cannot create a
   duplicate record (NFR-04).
2. **Timestamps preserve when the operator acted**, not when the sync happened.
   A temperature reading taken at 02:00 and synced at 07:00 is a 02:00 reading,
   and the cold-chain record would be wrong otherwise.
3. **Order is preserved per entity.** A donor registration syncs before the
   donation that references it.
4. **Conflicts are reported, never silently merged.** A conflicting write moves
   to `conflict` and is shown to the operator for resolution. Automatic merge of
   clinical data is not acceptable.
5. **Nothing is discarded.** A failed write stays in the queue, visible, until
   resolved. A silently dropped donation record is a donation that happened and
   was never recorded.

### Sync

Triggered on reconnect, on an interval, and on demand. Outcomes are reported per
item — "12 of 14 synced, 2 need attention" — rather than as one opaque success
or failure.

---

## 5. Caching

| Data                                       | Staleness budget        | Why                                             |
| ------------------------------------------ | ----------------------- | ----------------------------------------------- |
| Product catalogue, locations, reason codes | 24 hours                | Changes rarely                                  |
| Permission set                             | Token lifetime (15 min) | Already in the token                            |
| Stock position (aggregate)                 | 30 seconds              | Changes constantly                              |
| Unit detail                                | 10 seconds              | Decisions depend on it                          |
| Request queue                              | 15 seconds              | —                                               |
| Donor record                               | 5 minutes               | —                                               |
| **Patient identity**                       | **Not cached to disk**  | PHI on a shared workstation                     |
| **Test results**                           | **Not cached to disk**  | A reactive marker is a life-altering disclosure |

### What is never written to persistent storage

- Patient or donor identifying attributes.
- Test results.
- Access tokens — in memory only, gone when the tab closes.

In-memory cache is acceptable for all of these during a session. Persisting them
to IndexedDB on a shared cold-room workstation is not, and a lint rule blocks
`localStorage.setItem` with an explanation.

---

## 6. Mobile drives

The hardest case: a school hall, no connectivity, 80 donors in four hours.

**MVP:** tethered or deferred. Staff record on paper or on a laptop that syncs
on return. The drive session is created in advance so donations attach to it.

**Future (FR-DON-08, gated on [OD-07](./11-open-architectural-decisions.md)):**
a genuinely offline-capable drive mode. The work it needs is not the UI but the
protocol:

| Problem                   | Approach                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| DIN allocation offline    | Pre-allocate a block of DINs to the device before departure. Unused ones are returned, not reused                          |
| Duplicate donor detection | Ship a blind-index subset for the expected catchment; warn locally, resolve centrally                                      |
| Deferral checking         | Ship active deferrals for the catchment; a donor not in the set is flagged for a central check before release, not refused |
| Conflict on sync          | Reported, never merged                                                                                                     |

Pre-allocating DINs is the key move: it keeps identifiers globally unique without
the device needing to reach the sequence allocator. The returned-not-reused rule
preserves FR-DNR-01.

---

## 7. The paper fallback (NFR-25)

For total unavailability — power, hardware, or both.

| Element              | Requirement                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------- |
| Forms                | Pre-printed, stocked **at the bench**                                                         |
| Issue log            | Unit number, patient, time, issuer, **checker** — the two-person check still applies on paper |
| Temperature log      | Manual, at the configured interval                                                            |
| Crossmatch worksheet | Full manual record                                                                            |
| Re-entry             | Back-entry workflow, flagged retrospective, carrying the paper reference                      |
| Reconciliation       | Every paper record accounted for before the fallback closes                                   |
| Rehearsal            | Quarterly, with the staff who would use it                                                    |

Records entered retrospectively are **distinguishable in the audit trail** from
records captured live. An inspector will ask, and the honest answer must be
available.

---

## 8. Progressive web app

| Capability             | Used for                                                    |
| ---------------------- | ----------------------------------------------------------- |
| Service worker         | Cache the application shell and static assets               |
| Offline page           | A useful screen rather than a browser error                 |
| IndexedDB              | The write queue and the non-sensitive cache                 |
| Installable            | Kiosk-style use on bench tablets                            |
| Background sync        | Opportunistic queue flush                                   |
| **Push notifications** | **Not used** — would carry clinical content outside the app |

The service worker caches the shell and static assets, **never API responses for
clinical data**. Clinical caching is handled by TanStack Query in memory, where
it is bounded by the session.

---

## 9. What this does not solve

Stated plainly, so nobody assumes otherwise:

- **A disconnected facility cannot issue blood through this system.** It issues
  on paper and reconciles afterwards.
- **A disconnected facility cannot see another facility's stock**, so a
  transfer cannot be initiated during an outage.
- **Hospital portal requests do not arrive during an internet outage.**
  Hospitals telephone, and staff enter the request — which is why
  `request:create` exists for staff as well as `request:create:own` for
  hospitals.
- **Offline duplicate-donor detection is approximate**, because the full blind
  index is not shipped to a device.

The mitigation for all four is the same: the paper procedure, rehearsed, with a
back-entry workflow that preserves the record.

---

## 10. Testing

| Test               | Covers                                                                  |
| ------------------ | ----------------------------------------------------------------------- |
| Offline read       | Cached views render with an accurate staleness banner                   |
| Offline write      | A draft queues and survives a page reload                               |
| Sync               | Queued writes apply once, in order                                      |
| Retry              | A replayed sync does not duplicate — same idempotency key               |
| Conflict           | Reported to the operator, never auto-merged                             |
| Safety block       | Release, reserve and issue are disabled offline **with an explanation** |
| No PHI at rest     | IndexedDB contains no patient or donor identity, and no test results    |
| Timestamp fidelity | A reading taken offline keeps its original time after sync              |
