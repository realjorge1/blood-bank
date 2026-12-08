# Unresolved Architectural Decisions

**Version:** 1.0.0
**Last updated:** 2026-11-28
**Status:** These are the decisions Section 1 could **not** legitimately settle.

---

## How to read this

The execution rule for Section 1 requires that unresolved architectural
decisions be identified and reported rather than quietly assumed. This is that
report.

Each item states what is undecided, why Section 1 could not decide it, what the
foundation does **in the meantime**, what it would cost to change later, and who
must decide. Nothing here blocks starting Section 2 except where explicitly
marked.

| Tag                 | Meaning                                               |
| ------------------- | ----------------------------------------------------- |
| **Blocks go-live**  | Must be resolved before the system touches real blood |
| **Blocks a module** | Must be resolved before that Section 2 module ships   |
| **Deferrable**      | Can be decided later at modest cost                   |

Priority is ordered by cost-of-delay, not by difficulty.

---

## OD-01 — The jurisdiction and its regulatory standard

**Status:** Blocks go-live. Highest priority.

**Undecided.** Which country the first facility operates in, and therefore which
blood transfusion service standard governs it, which regulator inspects it, and
what the statutory retention period actually is.

**Why Section 1 could not decide.** This is not an engineering question. It
determines the mandatory test panel, minimum inter-donation intervals, shelf
lives, labelling obligations, haemovigilance reporting format and data
protection regime. Guessing would produce a system that is confidently wrong.

**What the foundation does meanwhile.** Every jurisdiction-dependent value is
_configuration_, not code:

- Shelf lives and storage envelopes live in `blood_products` per facility.
- The mandatory panel lives in `test_definitions` + `test_panel_members`,
  effective-dated so a change does not retrospectively invalidate stock.
- Deferral periods live in `reason_codes.deferral_days`.
- Retention is a configured period, defaulting to 30 years.
- `facilities.country_code` and `timezone` exist and default to `KE`
  / `Africa/Nairobi` **as placeholders**, chosen only because a NOT NULL column
  needed a default.

**Cost of changing later.** Low for values, high for obligations. Changing a
shelf life is a configuration edit. Discovering that the regulator requires a
record we never captured is a schema migration plus a gap in the historical
record that cannot be filled retrospectively.

**Decision needed from:** the blood bank's medical director and quality manager,
with the national blood transfusion service standard in hand.

**What we need:** the standard document, the mandatory marker panel, the
retention schedule, the haemovigilance return format, and the applicable data
protection law.

---

## OD-02 — ISBT 128 registration and the identifier scheme

**Status:** Blocks go-live for labelling. Blocks module M4 for label printing.

**Undecided.** Whether the facility will register with ICCBBA for an ISBT 128
facility identification number, and when.

**Why Section 1 could not decide.** ISBT 128 is the international standard for
blood labelling and is required for any inter-facility or cross-border exchange.
Registration is an organisational and financial commitment with a lead time, and
the conformance test vectors needed to validate an implementation are available
only to registered facilities.

**What the foundation does meanwhile.** The structure is ISBT 128-shaped and the
migration path is already in the schema:

- `facilities.din_prefix char(5) NOT NULL` is the prefix actually used in DINs.
  Before registration it holds a locally assigned, centrally unique value.
- `facilities.isbt128_facility_code` is nullable and holds the registered code
  once issued.
- On registration, `din_prefix` changes for **new** donations;
  **historical DINs keep their original prefix.** No identifier is ever
  rewritten, so no existing label becomes wrong.
- The check character uses ISO/IEC 7064 MOD 37-2, the algorithm ISBT 128
  specifies, with 8-character product description codes modelled in
  `blood_products.isbt128_product_code`.

**The honest caveat.** The MOD 37-2 implementation in
`packages/contracts/src/identifiers.ts` is internally consistent and
round-trips, and its tests confirm it detects all single-character substitutions
and all adjacent transpositions. **It has not been validated against ICCBBA's
published test vectors**, because those are not public. The code says so at the
point of implementation. It must be validated before a label leaves the
building.

**Cost of changing later.** Moderate and bounded, by design. Because historical
prefixes are preserved rather than migrated, the change is additive. The real
cost is relabelling any physical stock in hand at cutover, which argues for
timing registration to a low-stock period.

**Decision needed from:** blood bank management (budget and timing), with the
quality officer validating the check-character implementation against the
official vectors on receipt.

---

## OD-03 — Deployment model and data residency

**Status:** Blocks go-live. Affects the operations plan, not the code.

**Undecided.** On-premises at each facility, a regional data centre, or a public
cloud — and whether data protection law permits clinical data to leave the
country.

**Why Section 1 could not decide.** It depends on the law (OD-01), on the
facility's power and connectivity reliability, and on whether IT staff exist on
site. These are facts about the organisation, not preferences.

**What the foundation does meanwhile.** The application is stateless and
12-factor: configuration by environment, no local disk state (the filesystem
storage driver is development-only and the production guard rejects it), and
`docker-compose.yml` for a single host. Nothing in the code assumes a cloud
service. Object storage is S3-compatible, so MinIO on-premises and a cloud
bucket are the same interface.

**The genuine trade-off.** On-premises is better for connectivity-independence —
a blood bank must work when the internet does not — and is often what residency
rules require. It is worse for backup discipline, patching and physical
security, which in practice is where on-premises healthcare deployments fail.
A regional data centre with a local read cache may be the right compromise, but
that is a judgement about the specific organisation.

**Cost of changing later.** Low for the application. High operationally:
migrating a live clinical system between hosting models is a planned outage with
a rehearsed rollback.

**Decision needed from:** blood bank management with legal advice on residency,
plus an honest assessment of on-site IT capability.

---

## OD-04 — The mandatory test panel

**Status:** Blocks go-live. Blocks module M3.

**Undecided.** The exact set of infectious-disease markers that gate release,
the assay technology (rapid test, ELISA, chemiluminescence, NAT), and whether
confirmatory testing is in scope.

**Why Section 1 could not decide.** Clinical and regulatory. The panel follows
from OD-01 and from local epidemiology — malaria screening is mandatory in some
jurisdictions and absent in others.

**What the foundation does meanwhile.** The panel is data, and the release gate
reads it:

- `test_definitions.is_mandatory_for_release` makes a test a gate.
- `blocking_outcomes` lists the results that block, defaulting to
  `{reactive, indeterminate, invalid, pending}` — note that **a missing result
  blocks exactly as a reactive one does**.
- `test_panel_members` maps assays to donation types, effective-dated.
- The seed loads a defensible minimum — HIV, HBsAg, HCV, syphilis, malaria —
  and prints a warning that these are clinical safety parameters requiring
  confirmation.

**Cost of changing later.** Low to add a marker (configuration, effective-dated
so history stays valid). Moderate if confirmatory algorithms are needed, because
a reactive-then-confirmed workflow is more than a single result per assay.

**Decision needed from:** the laboratory manager and medical director, against
the national standard.

---

## OD-05 — Shelf lives and storage envelopes

**Status:** Blocks go-live. Verification task, not a design question.

**Undecided.** Confirmation of the shelf life and storage temperature for every
component the facility produces, against its own validated SOPs.

**Why Section 1 could not decide.** These are clinical safety parameters. They
vary with the anticoagulant and additive solution in use, the collection set,
and local practice.

**What the foundation does meanwhile.** The seed loads conventional values and
labels them as requiring confirmation. The ones most worth checking first,
because getting them wrong is most consequential:

| Product               | Seeded       | Anchor          | Note                                                      |
| --------------------- | ------------ | --------------- | --------------------------------------------------------- |
| Red cells             | 35 days      | collection      | Depends on additive solution (CPDA-1 vs SAGM)             |
| Red cells, irradiated | 14 days      | **irradiation** | Irradiation _shortens_ shelf life and re-anchors the date |
| Platelets             | **5 days**   | collection      | Shortest in the inventory; the main driver of wastage     |
| Fresh frozen plasma   | 1 year       | collection      | At −25 °C or below                                        |
| Plasma, thawed        | **24 hours** | **processing**  | Anchored at thaw, not collection                          |

The `expiry_anchor` column exists precisely because getting the anchor wrong
produces a plausible-looking but wrong expiry date — the most dangerous kind of
error in this table.

**Cost of changing later.** Low for future units (configuration). **Non-trivial
for units already in stock**, whose `expires_at` was computed from the old
value. A correction requires a reasoned, audited recomputation, which is why
this should be verified before the first donation is recorded.

**Decision needed from:** the laboratory manager, from the facility's validated
SOPs.

---

## OD-06 — Whether a facility may operate in single-operator mode

**Status:** Blocks go-live. Policy decision with a safety trade-off.

**Undecided.** Whether, and for which rules, a facility may run with
separation-of-duties relaxed — and if so, how that is governed.

**Why Section 1 could not decide.** This is the sharpest genuine tension in the
whole product, and it is a management decision, not an engineering one.

**The tension.** Separation of duties (SOD-1 … SOD-10) assumes two qualified
people are available. A small facility on a night shift may have one. Two bad
outcomes are possible:

- If the software refuses absolutely, staff work around it — a shared login, a
  colleague's password, or paper. The record is then lost at exactly the moment
  it matters most.
- If the software permits it silently, the control is decorative.

**What the foundation does meanwhile.** A middle path, implemented but
**disabled by default**:

- `evaluateSingleOperatorMode()` consults a per-facility, per-rule allowlist.
- Default is refusal. A facility that has not opted in gets no bypass.
- When permitted, use is never silent: it raises a `quality_review` with
  `trigger_type = 'single_operator_mode'`, notifies management, and records the
  named individual.
- A quality review cannot be closed by the person who triggered it
  (`quality_reviews_distinct_reviewer`).
- **`unit:release`, `issuance:authorise`, `issuance:issue`, `test:record` and
  `compatibility:perform` can never be relaxed this way** — enforced by
  database trigger. If the authorised person is unavailable, the answer is to
  call them, not to escalate around them.

**My recommendation, stated plainly.** Do not enable it for the release gate or
the issue check under any staffing pressure. If it must be enabled anywhere,
enable it for `SOD-1` (test verification) only, with a mandatory next-working-day
review. Then fix the rostering, because this is a staffing problem wearing a
software costume.

**Cost of changing later.** Low — it is configuration. The cost of getting the
_policy_ wrong is a patient.

**Decision needed from:** the medical director and quality manager, in writing,
per facility, per rule.

---

## OD-07 — Offline capability: how far to go

**Status:** Blocks module M2's drive workflow. Deferrable otherwise.

**Undecided.** Whether mobile collection drives need genuinely offline-capable
donation capture, or whether tethered/deferred entry is acceptable.

**Why Section 1 could not decide.** It depends on how many drives run, how far
from connectivity, and whether staff will tolerate re-entering records.

**What the foundation does meanwhile.** A deliberate line is drawn
(NFR-26/NFR-27):

| Operation                              | Offline                              |
| -------------------------------------- | ------------------------------------ |
| Read cached stock, catalogues, SOPs    | Yes, with a visible staleness banner |
| Draft a donor registration or donation | Yes, queued                          |
| Record a temperature reading           | Yes, queued                          |
| **Release a unit**                     | **No**                               |
| **Create a reservation**               | **No**                               |
| **Issue a unit**                       | **No**                               |

Queued writes carry a client-generated UUID used as the idempotency key, so a
retried sync cannot duplicate records.

**Why the line is there.** Releasing, reserving and issuing require the
_authoritative, current_ state of a unit. An offline client cannot know whether
the unit was recalled thirty seconds ago. Permitting an offline issue would trade
a safety guarantee for convenience. When the network is down, the documented
paper fallback (NFR-25) applies, and records are reconciled afterwards through a
back-entry workflow that marks them as retrospectively entered.

**Cost of changing later.** Moderate. Full offline donation capture needs a
conflict model and a sync protocol; it is additive but not trivial, which is why
it is scoped as a Section 2 M2 extension rather than retrofitted into the core.

**Decision needed from:** operations, from actual drive logistics.

---

## OD-08 — Hospital identity federation

**Status:** Deferrable.

**Undecided.** Whether hospital users get Haemos-managed accounts or federate
from the hospital's own identity provider.

**Why Section 1 could not decide.** It depends on how many hospitals there are
and whether they have identity providers worth federating with. Realistically
most will not, initially.

**What the foundation does meanwhile.** Haemos-managed accounts, with the
hospital administrator managing their own users up to a blood-bank-set limit
(`hospitals.max_portal_users`). Access tokens carry `aud: "hospital"`, so an
OIDC flow can be added as an additional authentication method without changing
the authorisation model at all.

**The trade-off worth naming.** Federation means Haemos stops being able to
guarantee that a transacting account belongs to a current employee — it inherits
whatever the hospital's joiner/leaver discipline actually is. For a system where
requests carry patient identity, that is a real risk transfer. Managed accounts
are more administrative work for the blood bank and more trustworthy.

**Cost of changing later.** Low. Additive.

**Decision needed from:** blood bank management, once the hospital count is known.

---

## OD-09 — Analyser and datalogger integration

**Status:** Deferrable. Future modules.

**Undecided.** Which laboratory analysers and temperature dataloggers are in
use, and whether they expose an interface worth integrating.

**Why Section 1 could not decide.** It is site-specific hardware. Integration is
worth building against a real reference installation, not a specification.

**What the foundation does meanwhile.** `test_results` records `analyser_id`,
`assay_name` and `assay_lot`, so manual entry today and automated import later
populate the same columns. `temperature_readings.source` already distinguishes
`manual` / `datalogger` / `probe`. Imported results would still require manual
verification (FR-TST-09): automation may deliver a result, but a human verifies
it.

**Cost of changing later.** Low. The schema already accommodates it.

**Decision needed from:** laboratory manager, with the equipment inventory.

---

## OD-10 — Who owns the PHI encryption keys

**Status:** Blocks go-live. Operational, and the most dangerous item on this
list if mishandled.

**Undecided.** Where `PHI_ENCRYPTION_KEY_B64` and `PHI_BLIND_INDEX_KEY_B64` are
held, who can access them, how they are escrowed, and how they are rotated.

**Why Section 1 could not decide.** It is a key-management and governance
question that depends on OD-03 (deployment model) and on the organisation's
custody arrangements.

**What the foundation does meanwhile.** Two separate keys, injected at runtime,
never in source control or an image. The application refuses to start on a
missing or placeholder-looking key. `.env.example` states the escrow requirement
explicitly.

**The risk, stated bluntly.** **Losing `PHI_ENCRYPTION_KEY_B64` makes every
donor and patient name permanently unreadable.** The operational records survive
— units, donations, movements, audit — but identity does not. Backups do not
help, because the key is deliberately held outside the database. This is the
single worst recoverable-looking-but-unrecoverable failure available in this
system.

**What must exist before go-live:**

1. A written escrow arrangement with at least two independent custodians.
2. A documented, rehearsed recovery procedure.
3. A rotation plan, with a re-encryption migration written and tested.
4. An explicit decision on whether to adopt a KMS/HSM (recommended if OD-03
   lands on a cloud or regional data centre).

**Cost of changing later.** Low to adopt a KMS. **Catastrophic and
irrecoverable** if the key is lost before escrow exists.

**Decision needed from:** blood bank management and whoever is accountable for
information governance. This one should not wait.

---

## OD-11 — SMS gateway

**Status:** Blocks module M8's SMS channel. Deferrable.

**Undecided.** Which SMS provider, and the cost per message.

**What the foundation does meanwhile.** `SMS_PROVIDER` is an enum
(`none | africastalking | twilio`) defaulting to `none`, behind a driver
interface. Crucially, **no patient-identifying content can reach the SMS channel
at all**: a database trigger allowlists the permitted payload keys and rejects
anything else (FR-NTF-05, probe `PHI-1`). An SMS says "Request REQ-2026-000142
has been fulfilled. Sign in to view details." That constraint holds regardless
of which provider is chosen, so the choice is purely commercial.

**Decision needed from:** operations.

---

## OD-12 — Multi-facility governance

**Status:** Deferrable until a second facility exists.

**Undecided.** When there is more than one facility: who may see across
facilities, who approves an inter-facility transfer, and whether stock is
centrally allocated or locally held.

**What the foundation does meanwhile.** The mechanics are built and tested;
only the policy is open. Shared schema with `facility_id` everywhere, RLS
isolation, a cross-facility read that is explicit, permissioned and audited
(`app.is_cross_facility()`), and a despatch/receive transfer protocol in which an
in-transit unit is owned by neither side (SI-11).

**Cost of changing later.** Low for policy. The expensive alternative —
database-per-facility — was rejected in Section 1 and would be costly to adopt
later; see [ADR-0003](./adr/0003-multi-facility-isolation.md) for why shared
schema with RLS was chosen.

**Decision needed from:** the blood service, when a network exists.

---

## OD-13 — Is a confirmatory ABO/Rh group required on a received unit?

**Status:** Blocks go-live at any facility that receives external units.
Blocks M4 completion for that facility profile.

**Undecided.** When a unit arrives from a blood service, already tested and
released, must this laboratory determine its ABO/Rh group again, on a sample
from the unit, before the unit may go into issuable stock?

Practice differs. Some standards require a confirmatory group on every received
unit; some require it on a sample of each consignment; some accept the
supplier's label. The question is clinical and jurisdictional, and the software
must not answer it.

**What the foundation does meanwhile.**
`facilities.external_group_confirmation_required` is a real column, it defaults
to **true**, and the release gate reads it
([ADR-0009](./adr/0009-unit-provenance.md), migration `0011`). True is the
fail-safe reading: requiring a confirmatory group wastes a little reagent,
while not requiring one accepts a printed label as the sole statement of a
unit's group.

One part is **not** configurable and will not become so: if a group determined
here contradicts the label, release is blocked
(`GROUP_CONFIRMATION_DISCREPANT`) whether or not confirmation was required.
Two disagreeing statements of a unit's ABO group is a wrong-blood-in-patient
event in waiting; it is resolved by investigation, never by preferring one
reading. Probe PROV-8 asserts this.

**Cost of changing later.** Low. A facility-level flag, already read by the
gate and already probed in both positions.

**Decision needed from:** the medical director and the laboratory manager,
against the standard settled in OD-01.

---

## OD-14 — The identifier namespace for non-ISBT-128 suppliers

**Status:** Blocks go-live at a facility whose supplier is not ISBT 128
registered. Deferrable otherwise.

**Undecided.** A received unit keeps the number printed on its bag, because the
issuing officer scans the bag and the system has to find it. If the supplier is
ISBT 128 registered, their number carries their own five-character facility
code and is globally unique by construction. If they are not, their numbering
is local to them, and two suppliers — or a supplier and this facility — could
in principle print the same string.

Open: whether to require ISBT 128 registration of suppliers as a condition of
onboarding them, to prefix non-registered suppliers' numbers with a local
supplier code (which would mean the stored number is no longer exactly what is
on the bag — a safety trade, not a cosmetic one), or to accept the risk and
rely on detection.

**What the foundation does meanwhile.** `unit_number` remains globally unique,
so a collision is a hard insert failure at the point of receipt rather than a
silent mix-up of two units. `external_suppliers.isbt128_facility_code` records
the supplier's code when they have one, and the strict ISBT format constraint
applies to in-house units only — an external number must still be a scannable,
unambiguous, whitespace-free uppercase token.

**Cost of changing later.** Moderate and rising with volume. Rewriting stored
unit numbers is not an option (identifiers are immutable, ADR-0004), so a
change in scheme applies to new receipts only and the two conventions coexist
for the retention period.

**Decision needed from:** quality management, with the supplier, during
supplier onboarding.

---

## Resolved in Section 1, recorded here so they are not re-opened casually

| Decision                  | Outcome                                                                         | ADR                                                   |
| ------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Technology stack          | TypeScript, Fastify, PostgreSQL 16, Drizzle, React                              | [0002](./adr/0002-technology-stack.md)                |
| Monolith or microservices | Modular monolith — one writer, ACID transactions                                | [0002](./adr/0002-technology-stack.md)                |
| Tenancy model             | Shared schema + row-level security                                              | [0003](./adr/0003-multi-facility-isolation.md)        |
| ORM                       | Drizzle over Prisma, because the schema needs triggers, RLS and partial indexes | [0002](./adr/0002-technology-stack.md)                |
| Identifier scheme         | ISBT 128-shaped with a documented interim prefix                                | [0004](./adr/0004-identifier-and-barcode-standard.md) |
| Session model             | Short JWT + rotating opaque refresh token in an httpOnly cookie                 | [0005](./adr/0005-auth-and-session-model.md)          |
| Audit integrity           | Append-only, hash-chained, written in-transaction                               | [0006](./adr/0006-audit-log-integrity.md)             |
| Where invariants live     | Application **and** database, both                                              | [0007](./adr/0007-invariants-in-the-database.md)      |
| One frontend or two       | Two — the portal ships no internal code                                         | [0002](./adr/0002-technology-stack.md)                |
| Offline writes            | No safety-critical writes offline                                               | [0008](./adr/0008-offline-posture.md)                 |

---

## Summary

| ID    | Decision                             | Status                                  | Who decides                          |
| ----- | ------------------------------------ | --------------------------------------- | ------------------------------------ |
| OD-01 | Jurisdiction and standard            | Blocks go-live                          | Medical director, quality manager    |
| OD-02 | ISBT 128 registration                | Blocks go-live (labelling)              | Management + quality                 |
| OD-03 | Deployment and residency             | Blocks go-live                          | Management + legal                   |
| OD-04 | Mandatory test panel                 | Blocks go-live, blocks M3               | Laboratory manager                   |
| OD-05 | Shelf lives                          | Blocks go-live                          | Laboratory manager                   |
| OD-06 | Single-operator mode                 | Blocks go-live                          | Medical director, in writing         |
| OD-07 | Offline depth                        | Blocks M2 drives                        | Operations                           |
| OD-08 | Hospital federation                  | Deferrable                              | Management                           |
| OD-09 | Analyser integration                 | Deferrable                              | Laboratory manager                   |
| OD-10 | PHI key custody                      | **Blocks go-live — do not delay**       | Information governance               |
| OD-11 | SMS gateway                          | Blocks M8 SMS                           | Operations                           |
| OD-12 | Multi-facility governance            | Deferrable                              | Blood service                        |
| OD-13 | Confirmatory group on received units | Blocks go-live where units are received | Medical director, laboratory manager |
| OD-14 | Non-ISBT supplier identifiers        | Blocks go-live for such a supplier      | Quality management                   |

**None of these blocks the start of Section 2.** M2 (Donor & Donation), the
first module now that login is built last, can start without any of them; OD-07
gates only its mobile drives. OD-04 and OD-05 are needed before M3 ships. OD-10
should be settled before M2 encrypts the first PHI, because it is the only item
here whose mishandling is unrecoverable.

OD-13 and OD-14 arrived with [ADR-0009](./adr/0009-unit-provenance.md) and are
needed before M4 ships to a facility that receives external units. Both default
to the fail-safe position in the meantime, so neither blocks building.

**Resolved in Section 1 and recorded above:** which facility profiles the
product supports. Both — a collecting blood bank and a hospital transfusion
laboratory, on one schema, with unit provenance as a database-enforced variant
([ADR-0009](./adr/0009-unit-provenance.md)).
