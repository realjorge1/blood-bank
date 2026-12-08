# ADR-0009 — Unit provenance: one inventory, two origins

**Status:** Accepted
**Date:** 2026-11-22
**Related:** ADR-0003 (multi-facility isolation), ADR-0004 (identifiers), SI-1,
SI-9, FR-AUD-06, OD-06, OD-13, OD-14, migration `0011_unit_provenance.sql`

## Context

Section 1 modelled one kind of customer: a blood bank that collects. The schema
said so structurally — `blood_units.donation_id` was `NOT NULL` and immutable,
and `donations.donor_id` was `NOT NULL` — so **every unit had to descend from a
donor registered at that facility**.

That is correct for a regional or national transfusion centre. It cannot
represent a **hospital transfusion laboratory**, which holds stock it did not
collect: units arrive from a blood service, already tested and released, and the
laboratory's job is custody, compatibility testing, reservation and issue.

The product intends to serve both, on one platform, from the outset. Under the
previous model a hospital laboratory could not enter a single unit, so three of
the product's own headline modules — inventory and cold chain, request to issue,
reports — were unreachable for that customer no matter how complete they were.

The decision could not be deferred. Nothing has been built on top of the schema
yet, so the cost of getting provenance wrong is a migration today and a
rewrite of every inventory and issue query later.

## Decision

**A unit's provenance is an explicit, immutable, database-enforced variant on
`blood_units`, and both variants share one inventory, one issue path and one
release gate function.**

```
origin = 'in_house'   donation_id NOT NULL, unit_receipt_id NULL
                      Collected here. Full SI-1 gate: every mandatory assay
                      present, non-blocking, verified by a second person.

origin = 'external'   unit_receipt_id NOT NULL, donation_id NULL
                      Received from a registered supplier that performed and
                      released the testing. Gate: supplier active, release
                      documentation present, arrival cold chain acceptable,
                      and a confirmatory ABO/Rh group determined here.
```

A facility declares what it can do: `collects_donations` and
`receives_external_units`. A transfusion laboratory has the first false and the
second true; a collection centre the reverse; a collecting bank that also
imports stock has both. A facility with neither is refused — it could never
hold stock.

Supporting records:

- **`external_suppliers`** — the blood establishments a facility accepts stock
  from, with their ISBT 128 facility code where they have one.
- **`unit_receipts`** — one consignment: despatch note, the supplier's release
  documentation reference, who booked it in, and the arrival temperature.
  Append-only.

## Why one table and one gate, not two

The alternative was a separate `external_units` table, or a second issue path.
Both were rejected for the same reason: **the issue window is the most
safety-critical screen in the product, and a second code path through it is a
second place for SI-2, SI-4, SI-5 and SI-7 to be got wrong.** A hospital
laboratory issuing a received unit must pass through the identical expiry,
reservation, patient-match, crossmatch and two-person checks as a collecting
bank issuing its own. Divergence there is how a wrong unit reaches a patient.

So provenance branches at exactly one place — the release gate, where the
question genuinely differs — and nowhere else. `app.enforce_issue_gate()` was
not touched by migration 0011 and does not mention provenance.

## The hazard this decision had to close

Dropping `NOT NULL` from `donation_id` was not a neutral relaxation. The
release gate reached the infectious-disease checks _through_ the donation:

```sql
SELECT * INTO d FROM donations WHERE id = u.donation_id;
...
SELECT count(*) INTO missing
  FROM test_panel_members pm ...
 WHERE pm.facility_id = d.facility_id AND pm.donation_kind = d.kind ...
```

With a NULL `donation_id`, `d` is all NULLs, no panel member matches, and
`missing` comes back **zero**. The mandatory-testing half of SI-1 would have
been satisfied by the _absence of a donation_ rather than by any decision, and
`unit_release_status` would have shown an empty blocker list. An untested unit
would have been releasable, and the screen would have said it was fine.

This is the worst failure mode available to this product, and it is the kind
that passes every test that only checks the happy path. The mitigations:

1. The gate **branches on `origin` and returns early**. An external unit never
   reaches the donation checks.
2. The in-house branch **refuses when the donation row is missing**
   (`DONATION_RECORD_MISSING`) rather than treating no rows as nothing
   outstanding.
3. Probe **PROV-5** asserts that a freshly received unit is _not_ releasable
   and that the gate _names_ its blocker. An empty blocker list fails the
   build, with the detail text spelling out what it means.

## A second defect found and fixed

While rewriting the function, `text[] || 'SOME_BLOCKER'` turned out to be a
bug in the 0010 implementation. An untyped literal on the right of `||` makes
PostgreSQL choose array-to-array concatenation, parse the literal as an array
literal, and raise:

```
malformed array literal: "GROUP_DISCREPANCY_UNRESOLVED"
```

Five of the nine blocker conditions did that instead of returning a list. The
gate still held — an exception blocks the transition — but it refused without
saying why, and `unit_release_status` threw rather than answering, for exactly
the units whose problem a scientist most needs explained. Non-negotiable 10
exists to prevent precisely that.

Worse, probe SI-1d had been passing on a coincidence: it matched the error text
for the fragment `group_discrepancy_unresolved`, and the PostgreSQL error
message happens to contain the blocker's name.

Migration 0011 casts every blocker literal to `text`, and probe **SI-1g** now
asserts the blocker list by reading `unit_release_status` directly, so the
screen's actual behaviour is what is tested.

## How an external unit satisfies a release decision

An external unit must not get a _weaker_ release than an in-house one — it must
get an **honest** one. We cannot assert that we verified an HIV result we never
performed, and we will not write test results we did not produce
(non-negotiable 7). What we can assert is what we actually checked:

| In-house                                   | External                                           |
| ------------------------------------------ | -------------------------------------------------- |
| Every mandatory assay has a result         | The supplier's release documentation is on file    |
| No result is reactive or indeterminate     | The supplier is a registered, active establishment |
| Every gating result independently verified | The ABO/Rh group is confirmed here and verified    |
| Label verified against the record          | Label verified against the despatch note           |
| —                                          | The consignment arrived within temperature         |

Both end in a row in `unit_releases` written by a named person who is not the
person who produced the evidence, and both record what was true at the moment
of release in `release_checks`.

The confirmatory group is the clinically substantive one. A received unit's
group is otherwise a claim on a label, and `GROUP_CONFIRMATION_DISCREPANT`
blocks release whenever a group determined here contradicts it — regardless of
whether confirmation was configured as required, because two disagreeing
statements of a unit's ABO group is a wrong-blood-in-patient event in waiting.
It is resolved by investigation, never by preferring one of the two readings.

## Separation of duties on the external path

SOD-3 said the releaser must not have recorded a gating result. For an external
unit there are no donation results, so that clause is vacuous and two rules
replace it:

- whoever determined the confirmatory group may not release the unit;
- whoever booked the consignment in may not release its units, so the physical
  hand-over and the decision to trust it are two people.

A single-operator site cannot satisfy the second. That is deliberate: operating
with one person is **OD-06**, which the medical director signs in writing, and
the exception belongs in that decision rather than as a quiet default here.

## Consequences

**Good.**

- A hospital transfusion laboratory is a supported deployment, so the three
  modules the product leads with are reachable for that customer.
- Inter-facility transfer and external receipt are now distinguishable:
  a transfer moves a unit between Haemos facilities and keeps its original
  provenance; a receipt brings in a unit from outside the system entirely.
- `unit_traceability` now terminates honestly for every unit: at a donor for
  in-house stock, at a supplier and despatch note for received stock. It
  previously inner-joined `donations` and would have **omitted external units
  from the look-back view altogether** — silent absence, the worst possible
  answer from a traceability view. Probe PROV-18 asserts every unit appears.
- Supplier performance and consignment reconciliation become reportable
  (`external_stock_position`), which is a real operational need for a hospital
  laboratory and was previously unexpressible.

**Costs and risks.**

- `blood_units.donation_id` is now nullable. Every future query that walks from
  a unit to a donor must handle its absence, and anything that _branches_ on
  it must branch on `origin` instead. This is stated as a non-negotiable in
  `CLAUDE.md` because the failure is silent.
- Two release checklists exist in the user interface. The release panel must
  label which one it is showing; `unit_release_status.origin` exists for that.
- A supplier's unit numbers enter our identifier namespace. Uniqueness is still
  global on `unit_number`, so a collision is a hard failure rather than a
  silent mix-up, but the namespace question is **OD-14**.
- External units are not ISBT-128-shaped unless the supplier is registered, so
  the strict identifier format applies only to in-house units. The external
  pattern is still scannable and unambiguous, but weaker.

## Alternatives rejected

| Alternative                                                             | Why not                                                                                                                          |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic donation and donor rows per unit                              | Fabricates clinical records (non-negotiable 7), invents a donor the facility never saw, and makes the look-back lie              |
| A separate `external_units` table                                       | Duplicates the issue path, the most safety-critical code in the product. Two paths, two sets of gate bugs                        |
| Keep `donation_id NOT NULL`, ship collecting banks only                 | Abandons the hospital-laboratory market, which is most of the addressable one, and forces the rewrite later with live data       |
| Model the supplier as a Haemos facility and use inter-facility transfer | A supplier is not on our platform; we cannot hold its donors, donations or results, and the transfer path assumes both sides are |
| Treat external units as always-released on receipt                      | No named release decision, no cold-chain gate, no confirmatory group. Removes the only controls we actually have                 |

## Open decisions this creates

- **OD-13** — is a confirmatory ABO/Rh group on a received unit mandatory?
  Defaulted to true (fail-safe) and configurable per facility. Needs the
  medical director and the jurisdiction's standard.
- **OD-14** — the identifier namespace for suppliers that are not ISBT 128
  registered, and what a collision means operationally.
