# Implementation Roadmap — Section 2 and beyond

**Version:** 1.2.0
**Last updated:** 2026-11-29
**Prerequisite:** Section 1 complete (this foundation)

---

## 1. What Section 1 leaves you

Before planning what comes next, what is actually in place:

| Built and verified                                                              | Where                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------- |
| 65-table schema with 612 constraints, 222 RLS policies                          | `apps/api/src/db/migrations/`               |
| 80 safety-invariant probes, all passing against real PostgreSQL                 | `npm run db:verify`                         |
| Release gate and issue gate, enforced in the database                           | `0010_safety_invariants.sql`                |
| Unit state machine as queryable data                                            | `unit_status_transitions`                   |
| Permission catalogue (133 permissions), role matrix, 32 conformance tests       | `packages/contracts/`                       |
| Facility and hospital isolation, probed as `haemos_app`                         | `0009_row_level_security.sql`               |
| Identifier generation and MOD 37-2 check characters, 28 tests                   | `packages/contracts/src/identifiers.ts`     |
| Error hierarchy with actionable invariant messages                              | `apps/api/src/core/errors.ts`               |
| PHI-redacting logger, with redaction tested                                     | `apps/api/src/core/logger.ts`               |
| Request pipeline: correlation, auth, authz, RLS scoping                         | `apps/api/src/server.ts`                    |
| Deny-by-default route registration (a route with no decision aborts boot)       | `apps/api/src/plugins/authorization.ts`     |
| Transaction helper applying RLS context + retry on serialisation failure        | `apps/api/src/db/client.ts`                 |
| Separation-of-duties guards, 22 tests                                           | `apps/api/src/core/separation-of-duties.ts` |
| Development identity stub: real grants per role, refused in production          | `apps/api/src/dev/`                         |
| Migration runner: one transaction each, advisory-locked, checksum-guarded       | `apps/api/src/db/migrate.ts`                |
| Idempotent seeder, verified twice-through                                       | `apps/api/src/db/seed/`                     |
| Web app on demo data (writes nothing), gates as pure functions, scanner hook    | `apps/web/`                                 |
| CI: format, typecheck, lint, 405 tests, build, real-PostgreSQL migration, audit | `.github/workflows/ci.yml`                  |

**What is deliberately not built:** any operational module. No donor can be
registered yet, because `donors` has no routes. That is the correct state for
end of Section 1 — the foundation is proven, the modules are next.

**One thing to know before you start.** `apps/api/src/index.ts` wires a token
verifier that _throws_, so real authentication fails closed until M1 replaces
it, and M1 is now built last. A verifier that accepted any token would be far
worse than one that accepts none. Development runs use the identity stub
instead (`DEV_AUTH_STUB=true`). It acts as a seeded user per role, and
authorisation, separation of duties and RLS scoping all still run. It cannot
start in production.

---

## 2. Sequencing principle

Modules are ordered so that **each one completes a piece of somebody's real
job**, rather than by dependency convenience. The test is: at the end of this
module, could somebody do their actual job with it?

**Identity & Access (M1) is built last.** M2 to M9 are built and accepted
against the development identity stub, which gives every request a real context
for a seeded user per role. A 403 in development is a real 403, and nothing
built on the stub needs rewriting when login lands. The cost is that the stub
cannot run in production: **no module reaches real staff, and no pilot starts,
until M1 ships.** Until then, "could do their job" means demonstrable end to end
in development.

That forces one unusual choice — the request-to-issue path (M6) comes _after_
inventory (M4) and _before_ the hospital portal (M5)'s full build. The blood bank
must be able to fulfil a telephoned request before hospitals are invited to
submit their own, because otherwise the first portal request arrives with no
workflow behind it.

This ordering is for a **collecting** blood bank. A hospital transfusion
laboratory needs M1, M4 (including `FR-RCV` receipt), M6 and M9 — it never
collects, so M2 and M3 do not apply to it, and it can pilot once M4, M6 and M1
exist. See PRD §4.4 and [ADR-0009](./adr/0009-unit-provenance.md).

```
M2 Donor & Donation           ──> M3
M3 Testing & Components       ──> M4   (the release gate becomes reachable)
M4 Inventory & Cold Chain     ──> M6
M6 Request → Issue            ──> M5   (fulfilment exists before hospitals ask)
M5 Hospital Portal            ──> M8
M7 Traceability & Audit UI    ──  cross-cutting; surfaces what M2-M6 recorded
M8 Notifications              ──  cross-cutting
M9 Reporting                  ──  late; needs real data to be worth building
M1 Identity & Access          ──  last; replaces the identity stub, then pilot
```

---

## 3. Module M2 — Donor & Donation

**Delivers:** a donor can be registered, screened, deferred, and a donation
recorded with a printed, scanned-back label.

> **Status (2026-11-29): built, API and UI.** Registration with duplicate
> detection by blind index (refusals list the candidate records), consent,
> screening as the assessor's recorded decision, deferrals in the facility's
> time zone with an inclusive end date, donations with an audited override and
> quality review, and the DIN label. Rules in migration 0012 (MOD- probes).
> **Not built:** collection sessions; adverse reactions and consent withdrawal
> have API routes but no screen.

### Scope

| Area              | Work                                                                       |
| ----------------- | -------------------------------------------------------------------------- |
| Donors            | Registration, column encryption + blind indexes, duplicate warning, search |
| Eligibility       | Deferral check, inter-donation interval, return-eligibility date           |
| Deferrals         | Apply, lift (reasoned), reasoned override that raises a quality review     |
| Screening         | Questionnaire (versioned), vitals with range validation                    |
| Consent           | Capture with version                                                       |
| Sessions          | Fixed-site and mobile drive sessions                                       |
| Donations         | Creation, DIN allocation, quarantine as the only initial state             |
| Labels            | DIN label generation, print, scan-back confirmation                        |
| Adverse reactions | Recording, severity, link to resulting deferral                            |

### Acceptance tests

- A donation cannot be created for an actively deferred donor without a reasoned
  override, and the override raises a quality review.
- A new donation is `quarantined`; no other initial state is accepted.
- A duplicate-looking donor surfaces a warning and is **never** auto-merged.
- A donor's national identifier is unique within a facility, and the plaintext
  never appears in a query log.
- A donation's `donor_id` cannot be changed afterwards (SI-8, already proven at
  the database; assert through the API).
- A DIN is never reused, and a rolled-back transaction leaves a gap rather than
  reissuing.

### Notes

**Encryption lands here.** `given_name_enc` / `national_id_bidx` and friends are
first written in this module. Build the crypto helper and its key-rotation path
now, while there are zero rows, rather than later with a million.

**Settle OD-10 (PHI key custody) before building the crypto helper.** It is the
one open decision whose mishandling is unrecoverable, and with login built last,
this module, not M1, is where key loading first matters.

**Effort:** 4–5 weeks.

---

## 4. Module M3 — Testing & Components

**Delivers:** results are recorded and verified, components are prepared, and
**the release gate becomes reachable**. This is the module where the product
starts being a safety system rather than a database.

> **Status (2026-11-29): built, API and UI.** Results recorded by one person
> and verified by another (SOD-1, in the application and the database);
> amendments supersede and never overwrite; group discrepancies against the
> donor's history block release until resolved; components are prepared into
> quarantine, labelled by the system and scanned back; release is refused to
> anyone who recorded, verified or prepared the evidence (SOD-3). The gate is
> `app.unit_release_blockers`, and the web shows its blockers in the API's
> words. **Not built:** splitting and pooling.

### Scope

| Area          | Work                                                                         |
| ------------- | ---------------------------------------------------------------------------- |
| Result entry  | Per-assay entry, grouping (forward + reverse), marker panel, antibody screen |
| Verification  | Second-person verification, SOD-1 enforced with a clear message              |
| Discrepancy   | Determined vs historical group comparison, blocking until resolved           |
| Amendment     | Supersede-and-retain, reasoned                                               |
| Components    | Preparation from a donation, 1..n units, expiry from product + anchor        |
| Modifications | Irradiation, leucodepletion, washing, volume reduction; expiry re-anchoring  |
| Splitting     | Paediatric aliquots with derived identifiers                                 |
| Labels        | Unit label generation, print, scan-back verification                         |
| **Release**   | The gate UI driven by `unit_release_status`, release action, SOD-3           |
| Look-back     | Obligations triggered by a newly reactive donor                              |

### Acceptance tests

Every SI-1 probe, exercised through the API rather than SQL:

- A unit with a missing mandatory result cannot be released — and the response
  _names which test is missing_.
- A unit with an unverified result cannot be released.
- A reactive marker blocks release; resolution is discard or a reasoned,
  dual-authorised quality decision.
- A group discrepancy blocks release until resolved.
- The releaser cannot be anyone who recorded a gating result (SOD-3).
- Irradiation shortens expiry and re-anchors it; a modification that would
  extend expiry is rejected.
- A unit prepared from a reactive donation cannot be created.

### Notes

**Build the "why can't I release this?" panel first, before the release button.**
The `unit_release_status` view already exists for exactly this. A scientist's
most frequent question is not "release this" but "what is this waiting for?",
and answering it well removes most of the support load.

**Depends on OD-04 and OD-05** being settled.

**Effort:** 5–6 weeks. The largest module, and the one to resist compressing.

---

## 5. Module M4 — Inventory & Cold Chain

**Delivers:** physical custody is tracked, stock is countable, and the cold chain
is evidenced.

> **Status (2026-11-29): built, API and UI.** Moves,
> quarantine, recall and two-person discard (SOD-6); the expiry sweep, as the
> system, with ledger and audit; manual temperature readings that open an
> excursion and hold every unit in the device until a person records a
> disposition for each; receipt from registered suppliers into quarantine,
> released only after a confirmatory group here. Migration 0014 closes a gap
> found by driving the UI: no unit can be placed in a device whose excursion
> is still running, every out-of-range reading records the units present, and
> a device that goes out of range again opens a new excursion. Migration 0015
> refuses both paths under REPEATABLE READ, where the lock would not help.
> Stock counts followed the same day (migration 0016): scan-driven, one open
> count per facility, every variance explained by the person holding the bag
> before it is recorded, every bag nobody found withdrawn from issuable stock
> at completion (location unknown) with a quality review, and reconciliation
> by someone who took no part (SOD-10, new). **Not built:** inter-facility
> transfers, datalogger ingestion (the database already records exposure for
> any reading linked to an excursion), look-back.

### Scope

| Area         | Work                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Locations    | Hierarchy management, labels, quarantine-store flags                                                                      |
| Movements    | Scan-driven relocation, the ledger, lifecycle history view                                                                |
| Availability | Internal detail view, FEFO ordering, expiry horizons                                                                      |
| Expiry       | The sweep job, horizon alerts                                                                                             |
| Stock counts | Scan-based counting, variance reporting, reasoned reconciliation                                                          |
| Quarantine   | Quarantine, unquarantine, discard request/approve with SOD-6                                                              |
| Temperature  | Manual entry, excursion detection, affected-unit identification, disposition                                              |
| Transfers    | Despatch/receive, in-transit ownership by neither side                                                                    |
| Scanning     | The scanner hook wired into every inventory screen                                                                        |
| **Receipt**  | Supplier register, consignment booking-in, arrival cold chain, confirmatory grouping, provenance-aware release (`FR-RCV`) |

### Acceptance tests

- The expiry sweep transitions units exactly at expiry and writes ledger and
  audit entries.
- A quarantined unit must physically sit in a quarantine store (already a
  trigger; assert through the API).
- An excursion auto-quarantines affected units and cannot be closed until every
  one is dispositioned.
- A stock count variance cannot be reconciled without a reason and an authorised
  actor.
- An in-transit unit appears in neither facility's availability (SI-11).
- `blood_units.status` reconciles with the ledger — the integrity check finds no
  drift.
- A received unit cannot be released without supplier documentation, an
  accepted arrival cold chain and (where required) a verified confirmatory
  group — each refusal naming which one is outstanding.
- A received unit whose confirmatory group contradicts its label cannot be
  released, however the facility is configured.
- Whoever booked a consignment in cannot release its units.
- A received unit appears in the look-back trace, terminating at the supplier.
- A transfusion laboratory configured not to collect cannot record a donation,
  and a collecting-only facility cannot book a consignment in.

### Notes

**M4 is the whole product for a hospital transfusion laboratory.** That profile
collects nothing, so M2 and M3 never apply to it: its stock arrives already
tested and released. The `FR-RCV` work in this module is what makes that
deployment possible at all, and it is why such a site needs nothing from M2 or
M3. See
[ADR-0009](./adr/0009-unit-provenance.md), and settle OD-13 before this module
ships to such a site.

**Do not let the external path grow its own issue code.** Provenance branches
in exactly one function, `app.unit_release_blockers`. The issue gate does not
mention it and must not start to: a second route through the issue window is a
second place for SI-2, SI-4, SI-5 and SI-7 to be got wrong.

**The expiry sweep's _failure_ must be loud.** A silent sweep failure means
expired units showing as available, which is a direct patient-safety issue.
Alert on the job not completing, not merely on it erroring.

**Effort:** 4–5 weeks.

---

## 6. Module M6 — Request → Issue

**Delivers:** the safety-critical core. A request becomes crossmatched, reserved,
authorised and issued units.

**Built before the portal** so that fulfilment exists before hospitals are
invited to submit requests.

### Scope

| Area          | Work                                                                               |
| ------------- | ---------------------------------------------------------------------------------- |
| Patients      | Transfusion-scoped records, encryption, blood-bank grouping                        |
| Requests      | Intake (staff-entered first), items, urgency, state machine, queue                 |
| Samples       | Receipt, acceptance/rejection with reason, validity window                         |
| Crossmatch    | Candidate selection (**staff only**), per-unit testing, SOD-2 verification         |
| Reservations  | Create, extend (reasoned), cancel, auto-expiry sweep                               |
| Authorisation | `issuance:authorise` as a distinct act                                             |
| Issue         | Scan-driven, two-person check (SI-7), full gate re-validation, transport           |
| Emergency     | Uncrossmatched group O pathway, reasoned, quality review, retrospective crossmatch |
| Returns       | Receipt, cold-chain assessment, back-to-stock or discard                           |
| Outcomes      | Transfusion outcome, reaction reporting and investigation                          |

### Acceptance tests

Every remaining safety invariant, through the API, **plus concurrency**:

- Two concurrent reservations of the same unit: exactly one succeeds, the other
  gets `RESERVATION_CONFLICT` with an actionable message.
- A unit reserved for patient A cannot be issued to patient B (SI-4).
- An expired unit cannot be issued, checked at the instant of issue (SI-2).
- An unreleased unit cannot be issued (SI-1).
- An already-issued unit cannot be re-issued without a documented return (SI-5).
- Issuer and checker must differ (SI-7).
- An uncrossmatched issue requires the emergency pathway, a reason and an
  authoriser; it raises a quality review.
- A retrospectively incompatible emergency crossmatch raises an immediate alert.
- Cancelling a request releases all its reservations.
- A retried issue with the same idempotency key does not issue twice.

### Notes

**The issue window screen deserves disproportionate care.** It is used under
time pressure, with a patient waiting, by someone holding a bag. It must be
completable by scanner and keyboard alone (NFR-28), it must re-validate every
gate server-side at the moment of issue, and when it refuses it must say _what
is wrong and what to do_ — which is what `SafetyGatePanel` and
`InvariantViolationError` already exist to do.

**Write the concurrency tests first.** The reservation race is the hazard most
likely to be got wrong, and the database already guards it; the tests prove the
API surfaces it correctly rather than crashing.

**Effort:** 6–7 weeks. The most safety-critical module.

---

## 7. Module M5 — Hospital Portal

**Delivers:** registered hospitals self-serve availability and submit requests.

### Scope

| Area         | Work                                                              |
| ------------ | ----------------------------------------------------------------- |
| Registration | Hospital registration, approval (`hospital:approve`), suspension  |
| Portal users | Hospital-administered accounts within the blood-bank limit        |
| Availability | Aggregate counts from `availability_aggregate`, freshness banner  |
| Requests     | Submission, own-request list, status timeline                     |
| Documents    | Upload with magic-byte validation, size limit, malware scan gate  |
| Receipt      | Acknowledgement of issued units                                   |
| Outcomes     | Transfusion outcome and reaction reporting from the hospital side |

### Acceptance tests

The **privacy suite** is the centrepiece here, and it must enumerate endpoints
automatically so new ones are covered without anyone remembering:

- For every portal endpoint, with a hospital token: no response contains a unit
  identifier, a DIN, a donor field, or test results.
- A hospital cannot read another hospital's patients, requests or issues — by
  list _or_ by direct id (already RLS-proven; assert through the API).
- Availability excludes quarantined, reserved, expired and in-transit units.
- A hospital cannot change a request's urgency.
- A suspended hospital cannot transact; its history remains. (That it cannot
  authenticate is an M1 test, because M5 is built against the identity stub.)
- An uploaded file is not downloadable until the scan passes.
- The union of all hospital-role permissions equals `PORTAL_ENVELOPE` exactly.

### Notes

**The hospital portal is the only internet-exposed user surface.** Tighter rate
limits, a separate bundle, and its own authentication instance are already in
place; keep them that way.

**Effort:** 4–5 weeks.

---

## 8. Module M7 — Traceability & Audit UI

**Delivers:** the recorded history becomes usable by an inspector.

Cross-cutting. The _recording_ is already built in Section 1; this module
surfaces it.

### Scope

- Forward trace: donation → every component → every recipient.
- Reverse trace: recipient → unit → donation → donor.
- Unit lifecycle timeline from the ledger.
- Audit log browsing, filtering, export as a tamper-evident package.
- Hash-chain verification on demand and on a schedule.
- Quality review queue and closure.
- Deviation register.
- Look-back workflow when a donor becomes reactive.

### Acceptance tests

- A full look-back trace returns in under a minute (success metric §9.3 of the PRD).
- `audit:verify` detects a tampered entry; a tampered chain fails loudly.
- `system_admin` can run verification but cannot read audit content.
- A quality review cannot be closed by whoever triggered it.
- Reading patient or donor identity is itself audited (FR-AUD-08).

**Effort:** 3–4 weeks.

---

## 9. Module M8 — Notifications

**Delivers:** people find out things without being told by telephone.

### Scope

- The outbox worker, with backoff and dead-lettering.
- In-app inbox; email via SMTP; SMS via a driver.
- Per-user, per-event preferences.
- Urgency escalation; unacknowledged-emergency escalation to a secondary.
- Templates for request state changes, low stock, imminent expiry, excursions,
  reservation expiry.

### Acceptance tests

- A committed operation always queues its notification; a failing channel never
  rolls back clinical work.
- No patient-identifying content reaches email or SMS (trigger-enforced; assert
  through the service).
- Delivery is at-least-once and templates are idempotent, so a replayed worker
  does not double-send.
- An unacknowledged emergency notification escalates.

**Depends on OD-11** for the SMS provider.

**Effort:** 2–3 weeks.

---

## 10. Module M9 — Reporting

**Delivers:** the operational picture. Late, because reports built before real
data exists are reports nobody wanted. With login built last, even M9 comes
before any production data, so expect to revise it after the pilot.

### Scope

- Stock by component, group, status and expiry horizon.
- Donation volume by period, type, site, demographic band.
- Issue volume by hospital, component, urgency.
- Wastage by cause, from `reason_codes.wastage_category`.
- Request turnaround against urgency targets.
- Cold-chain compliance and excursion history.
- Crossmatch-to-transfusion ratio.
- Async generation for anything over 5 seconds.
- Export, audited; identified exports behind `report:export:identified`.

### Acceptance tests

- Every export is audited.
- A patient-identifying export requires the elevated permission.
- Reports run against the read-only database role.
- A report over 5 seconds runs asynchronously with progress and notification.

**Notes.** Reporting queries run as `haemos_readonly`. That role physically
cannot write, so an analytics query can never mutate operational state — which
is also part of how "no automated clinical decision-making" is enforced
(architecture §9.4).

**Effort:** 3–4 weeks.

---

## 11. Module M1 — Identity & Access

**Delivers:** staff can sign in, with MFA, and the permission system is live.

**Why last:** login was deferred so the operational modules could be built, and
seen, first. Until it lands, development runs use the identity stub in
`apps/api/src/dev/`, which supplies a real `RequestContext` for a seeded user
per role, so every module is built against real authorisation, separation of
duties, RLS and audit. Replacing it is a wiring change: delete the
`DEV_AUTH_STUB` branch in `server.ts` and the `dev/` directory. The real plugin
decorates the same `app.authenticate` with the same context shape, so nothing
above it changes.

**What last costs:** three independent barriers refuse the stub in production,
so nothing reaches real staff until this module ships. It is still the only
module whose absence fails closed.

### Scope

| Area            | Work                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------- |
| Credentials     | Argon2id hashing (`@node-rs/argon2`, already a dependency), policy, history, breach-list check |
| MFA             | TOTP enrol/verify, replay guard via `mfa_credentials.last_counter`, recovery codes             |
| Tokens          | Ed25519 signing, 15-minute access token, rotating opaque refresh token                         |
| Reuse detection | A replayed refresh token revokes the whole `family_id` and alerts                              |
| Sessions        | Per-request validation, idle and absolute expiry, immediate revocation                         |
| Lockout         | Threshold, backoff, `login_attempts` recording                                                 |
| Users & roles   | CRUD, assignment with `effective_from`/`effective_to`, `permissions_version` bump              |
| Elevation       | Break-glass grant, time-boxed, raising a quality review                                        |
| Facility switch | Re-issue the token with a new active facility                                                  |
| Bootstrap       | First-administrator creation, interactive, no default credential                               |

### Acceptance tests

- A deactivated user's next request fails, with no wait for token expiry.
- A role revocation invalidates the existing token via `permissions_version`.
- A hospital token on an internal route is rejected on **audience**, before
  authorisation runs.
- A suspended or pending (unapproved) hospital cannot authenticate. These move
  here from M5, which is built against the stub.
- A replayed refresh token revokes the family and raises an alert.
- A user cannot grant a permission they do not hold (SOD-8).
- A service principal cannot be assigned a clinical role (already enforced by
  trigger; assert through the API).
- Every route in the application declares a permission — boot fails otherwise.
- The identity stub and its `server.ts` branch are deleted, and nothing in a
  production build refers to `DEV_AUTH_STUB`.

### Notes that will save time

**No default administrator account, ever.** Bootstrap is an interactive CLI that
creates the first `system_admin` with a generated password shown once and
`must_change_password = true`. A seeded default credential in a healthcare
system is a vulnerability with a long half-life.

**Effort:** 3–4 weeks.

---

## 12. Indicative schedule

| Phase     | Modules                                     | Weeks | Cumulative |
| --------- | ------------------------------------------- | ----- | ---------- |
| Section 1 | Foundation                                  | —     | complete   |
| Phase A   | M2, M3                                      | 9–11  | 11         |
| Phase B   | M4                                          | 4–5   | 16         |
| Phase C   | M6                                          | 6–7   | 23         |
| Phase D   | M5                                          | 4–5   | 28         |
| Phase E   | M7, M8                                      | 5–7   | 35         |
| Phase F   | M9                                          | 3–4   | 39         |
| Phase G   | M1                                          | 3–4   | 43         |
| Phase H   | Hardening, UAT, validation, training, pilot | 6–8   | 51         |

Roughly **12 months** to a validated pilot with a small team. The last phase is
not padding: a healthcare deployment needs documented validation, staff
training, a rehearsed paper fallback and a parallel-run period before paper
stops.

### Useful intermediate milestones

- **After M4** (reached 2026-11-29), the blood bank's
  _internal_ operation works end to end — donor to released, stored stock —
  with hospital requests still arriving by telephone and entered by staff. It runs only in development until M1
  ships, so this is the point to put it in front of the staff who will use it,
  not to pilot it.
- **After M6**, the full clinical pathway works, in development.
- **After M1**, it can run for real. Parallel running against paper begins here,
  and should run for at least one full cycle of the longest-lived component
  before paper is retired.

---

## 13. Per-module definition of done

A module is done when **all** of these hold:

1. Routes declare permissions; the deny-by-default assertion passes.
2. Domain rules are in `domain.ts` with no I/O, and unit-tested exhaustively.
3. Every safety invariant it touches has a test that _attempts the violation_.
4. Concurrency tests exist where two users can contend.
5. Audit entries are emitted in-transaction for every state change.
6. Ledger entries are written for every unit state change.
7. The privacy suite covers any new portal endpoint.
8. Error responses carry actionable `blockingReasons` and `requiredAction`.
9. OpenAPI is generated from the same schemas used for validation.
10. The UI works by keyboard and scanner alone where it is a bench workflow.
11. Status is never conveyed by colour alone.
12. Logs contain no PHI — asserted, not assumed.
13. Migrations are forward-only and backward-compatible.
14. An operator-facing note explains what changed and what to do differently.

---

## 14. Risks to manage during Section 2

| Risk                                        | Why it matters here                                                                                  | Mitigation                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Scope pressure on M3/M6                     | These are where the safety gates live; compressing them is compressing the product's reason to exist | Protect their estimates; cut M9 scope instead               |
| Invariant tests written after the feature   | A test written after the fact tends to assert what the code does, not what the rule is               | Write the violation-attempt test first                      |
| Permission drift                            | A new route without a permission, or a quietly widened portal envelope                               | Both already fail the build; keep those assertions          |
| The paper fallback going unrehearsed        | NFR-25 is the plan for total unavailability, and an unrehearsed plan is not a plan                   | Rehearse it during Phase H, with the staff who would use it |
| OD-10 (key custody) drifting                | Losing the PHI key is unrecoverable                                                                  | Resolve before M2 encrypts anything, not later              |
| Clinical parameters left at seeded defaults | Shelf lives and the test panel are seeded with a warning, and a warning is easy to ignore            | Gate M3's completion on OD-04 and OD-05 being signed off    |

---

## 15. Immediately next

M2, M3 and M4 are built (see their status notes). Next:

1. Resolve **OD-10** (PHI key custody) before any real donor is registered: M2
   now encrypts PHI, and the development key in `apps/api/.data` is not a
   production key.
2. Put the M2–M4 screens in front of the staff who will use them, driving the
   DEV IDENTITY band through each role. This is the "after M4" milestone.
3. Watch the first CI run of `exposure-contention.test.ts`: it tests 0014's
   device lock with two real connections, and has not yet run anywhere —
   PGlite runs one connection and no PostgreSQL server was available locally.
4. Decide the last M4 leftover (inter-facility transfers) before or after **M6**.
   Stock counts are built; their scan-versus-completion race serialises on the
   count row lock and, like 0014, deserves a two-connection test in CI.
5. Put **OD-01, OD-04, OD-05** in front of the medical director and laboratory
   manager if not already answered.
6. Stand up a real PostgreSQL instance and run
   `npm run db:migrate && npm run db:seed` against it, to confirm the migrations
   behave identically on a real server as on PGlite. (CI already does this on
   every push; doing it once locally is still worth the ten minutes.)
