# Data Model

**Version:** 1.0.0
**Last updated:** 2026-11-21
**Target:** PostgreSQL 16
**Implementation:** [`apps/api/src/db/migrations/`](../apps/api/src/db/migrations/)
**Verification:** `npm run db:verify` — applies all migrations to a real
PostgreSQL engine and attempts to violate every safety invariant. 65 tables,
612 constraints, 287 indexes, 59 triggers, 222 row-level-security policies,
80 invariant probes.

---

## 1. How to read this document

The schema is large because the domain is. Three ideas carry most of the weight:

1. **The traceability spine is immutable.** `donor → donation → blood_unit →
issuance → patient` is the chain every look-back walks. The foreign keys
   along it cannot be repointed after insert — enforced by trigger, not
   convention. Break that chain and the product's central promise is gone.

2. **State lives in two places on purpose.** `blood_units.status` is the current
   state, for fast queries. `inventory_movements` is the append-only history of
   how it got there. The ledger is authoritative; the column is a materialised
   convenience, reconciled by a scheduled integrity check.

3. **The database is the last line of defence, not the first.** The application
   enforces every rule first, with messages an operator can act on. The database
   enforces them again, because a rule that lives only in application code is
   one refactor away from being gone (NFR-01).

### 1.1 Conventions

| Convention         | Rule                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------- |
| Naming             | `snake_case`, plural tables, singular columns                                         |
| Primary key        | `id uuid DEFAULT gen_random_uuid()`                                                   |
| Facility ownership | `facility_id uuid NOT NULL` on every operational table                                |
| Timestamps         | `timestamptz` always, UTC; never `timestamp`                                          |
| Money / volume     | integers in base units (mL); never floats                                             |
| Measurements       | `numeric(p,s)` fixed point; never floats                                              |
| Optimistic locking | `version integer`, advanced by trigger                                                |
| Audit columns      | `created_at`, `updated_at`, `created_by`, `updated_by`                                |
| Soft state         | records reach terminal states; they are not deleted                                   |
| Enums              | PostgreSQL `ENUM` for state machines; reference tables for site-extensible catalogues |

**Why no `DELETE`:** the application's database role has `DELETE` revoked on
every clinical table (migration 0009). Records reach terminal states
(`discarded`, `cancelled`, `deactivated`). Retention is handled by an archival
job running as the migrator role. A deleted row is a hole in a 30-year
traceability obligation.

**Enum versus reference table.** An `ENUM` is used where the value set is a
state machine or a clinical constant: small, stable, and an unexpected value
must be a hard error. A reference _table_ is used where a site must be able to
add a value without a code deployment — discard reasons, assay codes, products.
That distinction is why `unit_status` is an enum and `reason_codes` is a table.

---

## 2. Entity-relationship overview

```mermaid
erDiagram
    FACILITIES ||--o{ HOSPITALS : "supplies"
    FACILITIES ||--o{ USERS : "primary site"
    FACILITIES ||--o{ DONORS : owns
    FACILITIES ||--o{ BLOOD_PRODUCTS : "catalogue"
    FACILITIES ||--o{ STORAGE_LOCATIONS : "contains"
    FACILITIES ||--o{ TEST_DEFINITIONS : "assay catalogue"

    USERS ||--o{ USER_ROLE_ASSIGNMENTS : holds
    ROLES ||--o{ USER_ROLE_ASSIGNMENTS : "granted via"
    ROLES ||--o{ ROLE_PERMISSIONS : grants
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "granted by"
    USERS ||--o{ SESSIONS : has
    SESSIONS ||--o{ REFRESH_TOKENS : rotates

    DONORS ||--o{ DONOR_DEFERRALS : "deferred by"
    DONORS ||--o{ DONOR_SCREENINGS : screened
    DONORS ||--o{ DONATIONS : gives
    COLLECTION_SESSIONS ||--o{ DONATIONS : groups

    DONATIONS ||--o{ TEST_RESULTS : "screened by"
    DONATIONS ||--o{ BLOOD_UNITS : "separated into"
    DONATIONS ||--o{ DONATION_ADVERSE_REACTIONS : "caused"
    TEST_DEFINITIONS ||--o{ TEST_RESULTS : defines
    TEST_DEFINITIONS ||--o{ TEST_PANEL_MEMBERS : "member of"

    BLOOD_PRODUCTS ||--o{ BLOOD_UNITS : types
    BLOOD_UNITS ||--o{ BLOOD_UNITS : "split into"
    BLOOD_UNITS ||--o{ UNIT_PARENTS : "pooled from"
    BLOOD_UNITS ||--o{ UNIT_MODIFICATIONS : modified
    BLOOD_UNITS ||--o{ UNIT_RELEASES : released
    BLOOD_UNITS ||--o{ UNIT_DISCARDS : discarded
    BLOOD_UNITS ||--o{ INVENTORY_MOVEMENTS : "ledger of"
    STORAGE_LOCATIONS ||--o{ BLOOD_UNITS : stores
    STORAGE_LOCATIONS ||--o{ STORAGE_LOCATIONS : "contains"
    STORAGE_LOCATIONS ||--o{ TEMPERATURE_READINGS : monitored
    TEMPERATURE_EXCURSIONS ||--o{ EXCURSION_AFFECTED_UNITS : affects
    BLOOD_UNITS ||--o{ EXCURSION_AFFECTED_UNITS : "exposed in"

    HOSPITALS ||--o{ PATIENTS : "records for"
    HOSPITALS ||--o{ BLOOD_REQUESTS : raises
    PATIENTS ||--o{ BLOOD_REQUESTS : "subject of"
    PATIENTS ||--o{ PATIENT_SAMPLES : provides
    PATIENTS ||--o{ TEST_RESULTS : "grouped by"
    BLOOD_REQUESTS ||--o{ BLOOD_REQUEST_ITEMS : "asks for"
    BLOOD_REQUESTS ||--o{ REQUEST_STATUS_HISTORY : timeline
    BLOOD_PRODUCTS ||--o{ BLOOD_REQUEST_ITEMS : "type requested"

    PATIENTS ||--o{ COMPATIBILITY_TESTS : crossmatched
    BLOOD_UNITS ||--o{ COMPATIBILITY_TESTS : "tested against"
    COMPATIBILITY_TESTS ||--o| RESERVATIONS : justifies
    BLOOD_UNITS ||--o{ RESERVATIONS : "held by"
    BLOOD_REQUESTS ||--o{ RESERVATIONS : "holds for"

    BLOOD_REQUESTS ||--o{ ISSUANCES : fulfilled
    ISSUANCES ||--o{ ISSUANCE_UNITS : "hands over"
    BLOOD_UNITS ||--o{ ISSUANCE_UNITS : "issued as"
    ISSUANCES ||--o{ UNIT_RETURNS : returned
    ISSUANCES ||--o{ TRANSFUSION_OUTCOMES : "resulted in"
    PATIENTS ||--o{ TRANSFUSION_REACTIONS : suffered

    FACILITIES ||--o{ TRANSFERS : "despatches"
    TRANSFERS ||--o{ TRANSFER_UNITS : carries
    FACILITIES ||--o{ STOCK_COUNTS : counts
    STOCK_COUNTS ||--o{ STOCK_COUNT_LINES : lines

    FACILITIES ||--o{ AUDIT_LOGS : "records in"
    FACILITIES ||--o{ QUALITY_REVIEWS : raises
    FACILITIES ||--o{ DEVIATIONS : records
    FACILITIES ||--o{ DOCUMENTS : holds
```

---

## 3. The traceability spine

This is the part of the model everything else serves.

A unit reaches us one of two ways, and the spine has two heads
([ADR-0009](./adr/0009-unit-provenance.md)). `blood_units.origin` says which,
and it is immutable.

```
COLLECTED HERE  (origin = 'in_house')
donors
  └─(1:n, IMMUTABLE)──> donations            one donor, one DIN
                           └─(1:n, IMMUTABLE)──> blood_units      the physical bags
                                                   │
RECEIVED        (origin = 'external')              │
external_suppliers                                 │
  └─(1:n)──> unit_receipts    one consignment      │
               └─(1:n, IMMUTABLE)─────────────────>┤
                                                   │
                                                   ├─(self, IMMUTABLE)──> blood_units  splits
                                                   ├─(n:m)──> unit_parents              pools
                                                   └─(1:n)──> issuance_units
                                                                 └──> issuances ──> patients
```

The two heads meet at `blood_units` and never diverge again: one inventory, one
issue path, one set of issue-gate checks. Only the **release** gate branches,
because that is the only question whose answer genuinely differs.

### 3.1 Terminology, fixed

The PRD speaks of "blood units" and "blood components". The model splits that
into three, because conflating them is the usual source of confusion:

| Concept                | Table            | What it is                                                                               |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| The collection event   | `donations`      | One donor, one needle, one DIN                                                           |
| The component **type** | `blood_products` | Catalogue entry: product code, shelf life, storage envelope                              |
| The physical **bag**   | `blood_units`    | An instance: a specific bag with its own identifier, volume, expiry, location and status |

One donation yields 1..n units. A unit has exactly one product type, and
exactly one **provenance**: either one parent donation (collected here) or one
consignment receipt (received from a supplier).

| Concept           | Table                | What it is                                                        |
| ----------------- | -------------------- | ----------------------------------------------------------------- |
| The supplier      | `external_suppliers` | A blood establishment this facility accepts stock from            |
| The arrival event | `unit_receipts`      | One consignment: despatch note, release documentation, cold chain |

### 3.2 Immutability (SI-8, SI-9)

```sql
CREATE TRIGGER donations_donor_immutable
  BEFORE UPDATE ON donations
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change('donor_id', 'din');

CREATE TRIGGER blood_units_lineage_immutable
  BEFORE UPDATE ON blood_units
  FOR EACH ROW EXECUTE FUNCTION app.forbid_column_change(
    'donation_id', 'unit_number', 'din', 'parent_unit_id', 'collected_at',
    'origin', 'unit_receipt_id');
```

`origin` is on that list because it selects which release gate applies. A unit
whose provenance could be edited is a unit whose gate could be swapped after
the fact.

A correction to a mis-keyed donor is not an `UPDATE`. It is: discard the
donation with a reason, re-enter it against the right donor, and let the audit
log hold both. That is slower and it is correct — an `UPDATE` here would
silently rewrite history that a look-back investigation depends on.

### 3.3 Pooling

`parent_unit_id` handles splits (one parent). `unit_parents` handles pools (many
parents), and is append-only: a pool's composition is a historical fact. A pool
of five platelet concentrates has five contributing donations, and a look-back on
any one of them must reach the pool and therefore its recipient.

---

## 4. Blood units — the central entity

Selected columns from `blood_units`, with the reasoning:

| Column                        | Type                   | Why                                                                                                                               |
| ----------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `unit_number`                 | `text UNIQUE`          | The scannable bag identifier: `DIN-PRODUCT[-DIV]`. Globally unique, never reused                                                  |
| `din`                         | `text NOT NULL`        | Denormalised parent DIN, so a look-back and a label reprint need no join. Immutable, like the FK it mirrors                       |
| `origin`                      | `unit_origin NOT NULL` | **Immutable.** `in_house` or `external`. Selects the release gate; never infer it from a NULL `donation_id`                       |
| `donation_id`                 | `uuid NULL`            | **Immutable.** The traceability anchor for an in-house unit. `NULL` exactly when `origin = 'external'`                            |
| `unit_receipt_id`             | `uuid NULL`            | **Immutable.** The consignment an external unit arrived on. `NOT NULL` exactly when `origin = 'external'`                         |
| `supplier_product_code`       | `text NULL`            | The product code as printed on the supplier's label, kept verbatim beside the local `blood_products` row a human mapped it to     |
| `parent_unit_id`              | `uuid NULL`            | Split lineage; `NULL` for a primary component                                                                                     |
| `status`                      | `unit_status`          | The state machine. Transitions validated against `unit_status_transitions`                                                        |
| `expires_at`                  | `timestamptz NOT NULL` | Computed once from the product's shelf life and anchor date. The single value every expiry check reads                            |
| `location_id`                 | `uuid NULL`            | Current shelf. `NULL` when in transit or issued — a unit in transit is on nobody's shelf                                          |
| `released_at` / `released_by` |                        | The release gate's evidence                                                                                                       |
| `release_checks`              | `jsonb`                | Immutable snapshot of the gate evaluation, so the decision is reproducible at inspection without re-deriving it from current data |
| `issue_count`                 | `integer`              | Distinguishes a re-issue (after a documented return) from a first issue                                                           |
| `minutes_out_of_storage`      | `integer`              | Accrues across issues and returns; compared against the product's `max_time_out_minutes` when assessing a return                  |

### 4.1 The state machine

Declared as **data**, in `unit_status_transitions`, rather than a `CASE`
expression. That makes it inspectable ("what can happen to a quarantined
unit?"), keeps this diagram verifiably in step with the code, and lets the
permission required for each transition live beside it.

```mermaid
stateDiagram-v2
    [*] --> in_preparation
    [*] --> quarantined

    in_preparation --> quarantined : create
    in_preparation --> discarded : discard

    quarantined --> available : release ⟵ THE SAFETY GATE
    quarantined --> in_transit : transfer_out
    quarantined --> expired : expire
    quarantined --> recalled : recall
    quarantined --> discarded : discard

    available --> reserved : reserve
    available --> quarantined : quarantine
    available --> in_transit : transfer_out
    available --> expired : expire
    available --> recalled : recall
    available --> discarded : discard

    reserved --> available : unreserve
    reserved --> issued : issue
    reserved --> quarantined : quarantine
    reserved --> expired : expire
    reserved --> recalled : recall

    issued --> transfused : outcome recorded
    issued --> returned : return

    returned --> available : passed assessment
    returned --> quarantined : held
    returned --> discarded : failed assessment

    in_transit --> available : transfer_in
    in_transit --> quarantined : transfer_in
    in_transit --> discarded : lost

    expired --> discarded : discard
    recalled --> available : recall lifted
    recalled --> quarantined : quarantine
    recalled --> discarded : discard

    transfused --> [*]
    discarded --> [*]
```

A transition absent from the table is rejected:

```
ERROR:  illegal unit status transition available -> transfused for unit K0001260000019-RBCLR
HINT:   See unit_status_transitions for the permitted transitions.
```

Note the asymmetry: **almost every state can go to `quarantined`, and only two
roles can bring a unit back out.** Anyone who sees something wrong with a bag
must be able to stop it immediately; un-stopping is restricted. Making a safety
stop easy and its reversal hard is the correct direction for that asymmetry.

### 4.2 The release gate (SI-1)

The single most important check in the product, implemented once, in
`app.unit_release_blockers(unit_id)`, and used in three places so they cannot
disagree:

- the trigger that refuses the transition to `available`;
- the `unit_release_status` view, which drives the "why can't I release this?"
  panel in the UI;
- the API, which returns the blockers in its error response.

It returns an empty array when the unit may be released, otherwise the reasons:

| Blocker                         | Meaning                                                         |
| ------------------------------- | --------------------------------------------------------------- |
| `DONATION_DISCARDED`            | The parent donation was discarded                               |
| `DONATION_GROUP_NOT_DETERMINED` | No ABO/Rh determined for the donation                           |
| `GROUP_DISCREPANCY_UNRESOLVED`  | Determined group disagrees with the donor's history (FR-TST-02) |
| `UNIT_GROUP_NOT_SET`            | The bag itself has no group                                     |
| `LABEL_NOT_VERIFIED`            | The printed label was never scanned back to confirm             |
| `UNIT_EXPIRED`                  | Expiry already passed                                           |
| `MANDATORY_TESTS_MISSING:n`     | `n` panel members have no result at all                         |
| `BLOCKING_TEST_RESULTS:n`       | `n` results are reactive, indeterminate or invalid              |
| `TESTS_AWAITING_VERIFICATION:n` | `n` results have not been verified by a second person           |

#### The gate branches on provenance

The blockers above are the **in-house** gate. A unit received from a supplier
has no donation and no local test results, so it is evaluated on what we can
actually assert ([ADR-0009](./adr/0009-unit-provenance.md)):

| Blocker                                    | Meaning                                                              |
| ------------------------------------------ | -------------------------------------------------------------------- |
| `SUPPLIER_NOT_ACTIVE:status`               | The supplying establishment is suspended or closed                   |
| `SUPPLIER_DOCUMENTATION_MISSING`           | No release/test certificate reference on the consignment             |
| `RECEIPT_COLD_CHAIN_UNACCEPTABLE`          | The consignment arrived out of temperature and is not dispositioned  |
| `GROUP_CONFIRMATION_MISSING`               | No confirmatory ABO/Rh group determined here (where required, OD-13) |
| `GROUP_CONFIRMATION_AWAITING_VERIFICATION` | A confirmatory group is recorded but not independently verified      |
| `GROUP_CONFIRMATION_DISCREPANT`            | A group determined here **contradicts the label** — always blocking  |

Plus `UNIT_GROUP_NOT_SET`, `LABEL_NOT_VERIFIED` and `UNIT_EXPIRED`, which are
statements about the bag in front of the operator and apply to both.

**Why the branch is written as an early `RETURN`.** The in-house gate proves
"nothing outstanding" by counting panel members that have no result, reached
_through_ the donation. For a unit with no donation, no panel member matches
and that count is zero — so an external unit allowed to fall into the in-house
branch would come back with an **empty blocker list**, satisfied by the absence
of data rather than by any decision. The branch returns early, the in-house
branch refuses outright if the donation row is missing
(`DONATION_RECORD_MISSING`), and probe **PROV-5** asserts that a freshly
received unit is not releasable and that the gate names its blocker.

Two details worth noticing:

- **A missing result blocks exactly as a reactive one does.** The default
  `blocking_outcomes` on a test definition includes `pending`. "We have not
  tested it yet" and "it tested positive" are both reasons not to issue blood.
- **The panel is effective-dated.** A historical donation is evaluated against
  the panel that was in force when it was collected, not today's panel. Adding a
  new mandatory assay must not retrospectively invalidate every unit in stock.

### 4.3 The issue gate

At the moment of issue, `app.enforce_issue_gate()` re-validates **everything**
from scratch and trusts nothing checked earlier — because time has passed and
expiry may have been crossed, a recall raised, or a temperature excursion
detected since the unit was reserved.

| Check                                                       | Invariant    |
| ----------------------------------------------------------- | ------------ |
| Not expired, at this instant                                | SI-2         |
| Released to stock                                           | SI-1         |
| Not quarantined, recalled, discarded, expired or in transit | —            |
| Not already issued                                          | SI-5         |
| Actively reserved, reservation not expired                  | SI-3         |
| Reserved to **this** patient and **this** request           | SI-4         |
| Crossmatch `compatible` **and** `verified`                  | FR-REQ-09/13 |

The emergency pathway (`basis = 'emergency_uncrossmatched'`) skips the
crossmatch requirement and nothing else. Its reason and authoriser are mandated
by constraint, and it raises a quality review.

---

## 5. Keys, constraints and relationships

### 5.1 Unique constraints that carry meaning

| Index                                   | Enforces                                                 |
| --------------------------------------- | -------------------------------------------------------- |
| `donations_din_key`                     | A DIN is globally unique and never reused (FR-DON-01)    |
| `blood_units_number_key`                | A bag identifier is globally unique                      |
| `donors_number_key`                     | A donor number is permanent and never reused (FR-DNR-01) |
| `donors_national_id_key`                | One donor per national identifier **per facility**       |
| `reservations_one_active_per_unit`      | **SI-3** — see below                                     |
| `transfer_units_one_in_flight_per_unit` | A unit is on at most one in-flight transfer              |
| `unit_discards_open_per_unit`           | At most one open discard request per unit                |
| `test_results_live_donation_key`        | One live result per assay per donation                   |
| `compatibility_live_key`                | One live crossmatch per (unit, patient, request)         |
| `ura_live_unique`                       | One live assignment of a role at a facility per user     |
| `audit_logs_chain_key`                  | One audit entry per chain position per facility          |

### 5.2 The most important index in the schema

```sql
CREATE UNIQUE INDEX reservations_one_active_per_unit
  ON reservations (blood_unit_id) WHERE status = 'active';
```

This is SI-3. Two scientists reserving the same unit at the same instant is the
canonical concurrency hazard in this domain, and the application guards it with
a row lock (`SELECT … FOR UPDATE`) plus an in-lock re-validation. But locks
depend on every future code path remembering to take them. This index does not.
A concurrent double reservation fails with a unique violation, which the API
maps to `RESERVATION_CONFLICT`.

**Correctness does not depend on every future developer remembering the lock** —
which is the only kind of correctness worth having here.

A partial index (`WHERE status = 'active'`) rather than a plain unique index,
because a unit legitimately accumulates many _historical_ reservations:
consumed, expired, cancelled. Only one may be live.

### 5.3 Separation of duties, as constraints

Role grants cannot express "not the same person". These are `CHECK` constraints,
so they hold against direct SQL as well as the application:

| Constraint                                   | Rule                                                    |
| -------------------------------------------- | ------------------------------------------------------- |
| `test_results_distinct_verifier`             | SOD-1 — `verified_by <> recorded_by`                    |
| `compatibility_distinct_verifier`            | SOD-2 — `verified_by <> performed_by`                   |
| `issuances_distinct_checker`                 | SOD-4 — `checked_by <> issued_by`                       |
| `unit_discards_distinct_approver`            | SOD-6 — `approved_by <> requested_by`                   |
| `quality_reviews_distinct_reviewer`          | SOD-9 — a bypass is not reviewed by whoever bypassed it |
| `unit_releases_enforce_separation` (trigger) | SOD-3 — the releaser recorded no gating result          |

SOD-3 needs a trigger rather than a `CHECK` because it requires a query: the
releaser must not appear as `recorded_by` on any gating test result for that
unit's donation.

### 5.4 Constraints that encode a clinical rule

A sample of the ones that are not merely type hygiene:

| Constraint                                   | What it refuses, and why                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `blood_units_issuable_requires_release`      | An issuable status without a recorded release. The structural half of SI-1                                                            |
| `blood_units_released_has_group`             | Releasing a bag whose ABO/Rh is unknown                                                                                               |
| `blood_units_released_has_label`             | Releasing a bag whose label was never verified                                                                                        |
| `blood_units_location_presence`              | A unit in transit claiming a shelf, or a shelved unit with no location                                                                |
| `unit_modifications_no_expiry_extension`     | Processing that appears to _extend_ shelf life. Irradiation shortens it; the reverse is a data-entry error or a misconfigured product |
| `unit_returns_back_to_stock_requires_checks` | A returned bag rejoining stock on an incomplete assessment. An unchecked return is discarded, not re-shelved                          |
| `issuances_emergency_complete`               | An emergency uncrossmatched issue with no authoriser or no substantive reason                                                         |
| `reservations_basis_present`                 | A reservation resting on neither a crossmatch nor an explicit emergency flag                                                          |
| `temperature_excursions_closure_complete`    | Quietly closing an excursion without a root cause and a corrective action                                                             |
| `hospitals_approval_complete`                | An "approved" hospital with no record of who approved it                                                                              |
| `donations_override_detail`                  | A deferral override with a one-word reason                                                                                            |
| `reason_codes_deferral_duration`             | A temporary deferral with no end date, or a permanent one with one                                                                    |

### 5.5 Deliberate design choices

**`CHECK` constraints contain no `now()` or `CURRENT_DATE`.** This is not an
oversight. A time-dependent `CHECK` is not `IMMUTABLE`, and worse: a row that
was valid when inserted could fail validation during a later `pg_restore`,
blocking the recovery exactly when it is needed. "Not in the future" and
"minimum donor age" are therefore validated in the application; the database
carries fixed bounds only. The same reasoning removed a `WHERE expires_at >
now()` predicate from an index.

**Column-level encryption with blind indexes.** Directly identifying donor and
patient attributes are stored as application-encrypted `bytea`. Exact-match
search uses a deterministic blind index — an HMAC of the normalised value —
so a lookup by national identifier never puts plaintext into SQL, a query log or
a database backup. `donors.identity_bidx` is deliberately _lossy_ (family-name
soundex + initial + birth year) for duplicate detection: it collides on purpose,
which is what makes it useful for surfacing "possible duplicate" candidates to
an operator. Records are never auto-merged.

**Two encryption keys, not one.** `PHI_ENCRYPTION_KEY_B64` and
`PHI_BLIND_INDEX_KEY_B64` are separate because a blind index is deterministic
and therefore cryptographically weaker. Compromising it must not compromise the
encryption key.

---

## 6. Facility isolation

Every operational table carries `facility_id NOT NULL`, and isolation is
enforced **twice**:

1. **Application scoping** — repositories take a `RequestContext`;
   `requireFacility(ctx)` throws rather than letting a null reach SQL.
2. **Row-level security** — PostgreSQL policies keyed on session variables set
   at the start of every transaction.

```sql
-- Set per transaction, from the access token, with set_config(..., true) so a
-- pooled connection cannot carry one request's scope into the next.
SELECT set_config('app.current_facility_id', $1, true);
SELECT set_config('app.current_audience',    $2, true);
SELECT set_config('app.current_hospital_id', $3, true);
```

`FORCE ROW LEVEL SECURITY` is set on every policied table, so owning the schema
is not a bypass.

### 6.1 Three layers of policy

| Layer              | Shape           | Effect                                                              |
| ------------------ | --------------- | ------------------------------------------------------------------- |
| Facility           | permissive      | A row is visible when its `facility_id` matches the active facility |
| Hospital isolation | **restrictive** | A hospital principal sees only rows whose `hospital_id` is theirs   |
| Hospital denial    | **restrictive** | A hospital principal sees _nothing at all_ in 28 internal tables    |

The hospital layers are **restrictive** rather than permissive, and that detail
is load-bearing: PostgreSQL combines permissive policies with `OR`, which would
_widen_ access. A restrictive policy is `AND`ed, so it can only narrow.

### 6.2 The portal denial list

`donors`, `donations`, `blood_units`, `test_results`, `compatibility_tests`,
`reservations`, `inventory_movements`, `temperature_readings`, `unit_releases`,
`quality_reviews`, `external_suppliers`, `unit_receipts` and 16 others carry:

```sql
CREATE POLICY <t>_no_hospital_access ON <t> AS RESTRICTIVE FOR ALL
  USING (app.current_audience() <> 'hospital')
  WITH CHECK (app.current_audience() <> 'hospital');
```

So FR-HSP-05 — _never expose unit identifiers, donor identity, donation dates or
test results_ — is enforced in the database as well as the API. Even a defective
internal query executed in a hospital request context returns nothing. Verified
by probes RLS-6 through RLS-13.

`external_suppliers` and `unit_receipts` are on the list for a specific reason:
a consignment row is one join from a unit identifier, and which blood services
a facility buys from is commercially internal. Probes RLS-12 and RLS-13 assert
a hospital principal reads neither.

Child tables reached only through a parent (`issuance_units`,
`blood_request_items`, `stock_count_lines`) rely on the parent's policies inside
an `EXISTS` sub-select, so isolation **composes** rather than needing to be
restated per table.

---

## 7. The append-only ledgers

Ten tables are append-only. Each has **two** independent barriers: a
`BEFORE UPDATE OR DELETE` trigger that raises, and a `REVOKE UPDATE, DELETE` on
the application's database role. The trigger gives a clear error; the revoke
holds even if someone drops the trigger.

| Table                    | Holds                                                |
| ------------------------ | ---------------------------------------------------- |
| `audit_logs`             | Who did what, when, from what to what, and why       |
| `inventory_movements`    | Every unit state change (SI-10)                      |
| `issuance_units`         | The gate snapshot at the instant of issue            |
| `unit_releases`          | Release decisions and their evidence                 |
| `unit_modifications`     | Processing history                                   |
| `unit_parents`           | Pool composition                                     |
| `request_status_history` | The timeline shown to the hospital                   |
| `temperature_readings`   | Cold-chain record                                    |
| `login_attempts`         | Authentication attempts, successful or not           |
| `unit_receipts`          | Consignment arrivals and their cold-chain assessment |

### 7.1 Audit log

```sql
CREATE TABLE audit_logs (
  id uuid, occurred_at timestamptz,
  chain_position bigint NOT NULL,      -- monotonic per facility
  facility_id uuid,
  actor_user_id uuid, actor_role_key text, actor_audience user_audience,
  action audit_action_kind, action_name text,       -- 'unit.release'
  entity_type text, entity_id uuid, entity_label text,
  changes jsonb,                       -- field-level diff, PHI redacted
  state_before text, state_after text,
  reason text, reason_code text,       -- mandatory for overrides
  correlation_id text, session_id uuid, ip_address inet,
  prev_hash bytea, entry_hash bytea NOT NULL,       -- the chain
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
```

Four things about this table:

- **Written inside the business transaction.** The service layer's `withAudit`
  helper emits the entry in the same transaction as the change, so a change
  cannot commit without its audit entry. They commit or roll back together.
- **Hash-chained.** `entry_hash = SHA256(prev_hash || canonical_json(entry))`,
  per facility. Removing or altering any entry breaks the chain at that point.
  A scheduled job verifies it; `audit:verify` exposes it on demand.
- **PHI-free diffs.** `changes` records _that_ a name changed, never what it
  was. The audit log is read by more people than the clinical record is.
- **Partitioned monthly.** Retention is measured in decades (NFR-15). Closed
  partitions compress and move to cold storage without touching the live table,
  and the hash chain remains verifiable across the boundary. A `DEFAULT`
  partition exists as a safety net: losing an audit entry is worse than
  misfiling one.

**`system_admin` cannot read this table.** They can run `audit:verify`, which
returns pass/fail and a chain position, not content. The party with
infrastructure access must not be able to read, and therefore curate, the record
of their own actions.

### 7.2 Movement ledger

`inventory_movements` records `status_before → status_after` and
`location_before → location_after` explicitly on both sides, so the ledger reads
without reconstructing prior rows.

`performed_by` is nullable **only** when `is_system_generated` is true — the
expiry sweep and the reservation-expiry sweep. Those transitions are
safety-conservative by construction: they can only ever make a unit _less_
available, never grant availability. Every clinically meaningful movement names
a person, enforced by `inventory_movements_actor_present`.

---

## 8. Requests, reservations and issue

### 8.1 Where unit selection is structurally impossible for a hospital

FR-REQ-05 says only blood bank personnel select the specific units that fulfil a
request. That is enforced in the _shape of the schema_, not only by permissions:

- `blood_request_items` expresses a **product type**, an ABO/Rh group, a quantity
  and special attributes. There is no column in which a requester could name a
  specific unit.
- `reservations` is the only table linking a unit to a request, and no hospital
  role holds `reservation:create`. The RLS denial list makes `reservations`
  unreadable to a hospital principal entirely.
- The portal therefore has no vocabulary for expressing a unit choice.

### 8.2 Urgency is a blood bank decision

A hospital can raise and cancel its own requests but **cannot change urgency**
(no `request:prioritise`). Urgency allocates resources across hospitals; letting
a requester self-declare an emergency would make the field meaningless. The
hospital states a clinical indication and a required-by time; the blood bank sets
urgency, and `blood_requests_urgency_change_complete` requires a reason and an
attributed actor when it does.

### 8.3 The hospital-stated group is never authoritative

`patients` carries both:

| Column pair                        | Status                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `determined_abo` / `determined_rh` | Determined **by the blood bank**, with `group_determined_at` and `group_determined_by` required alongside |
| `stated_abo` / `stated_rh`         | What the hospital reported. **Advisory only**                                                             |

Keeping both lets the system flag a discrepancy, which is clinically useful
information, without ever treating the hospital's claim as fact (FR-REQ-07).

### 8.4 The issue record

`issuances` separates three distinct human acts, each with its own column and
its own permission:

| Act                                           | Columns                          | Permission           |
| --------------------------------------------- | -------------------------------- | -------------------- |
| "This request may now be fulfilled"           | `authorised_at`, `authorised_by` | `issuance:authorise` |
| "I handed these units over"                   | `issued_at`, `issued_by`         | `issuance:issue`     |
| "I independently verified the identity match" | `checked_by`                     | `issuance:check`     |

`issuances_distinct_checker` (`checked_by <> issued_by`) is SI-7. The independent
check is the last barrier before a bag leaves the building, and one person
cannot perform both halves of it.

`issuance:check` is granted widely on purpose: the second checker must be
_someone else who is there_. A control that cannot be satisfied in practice gets
bypassed, so it is deliberately easy to satisfy legitimately and impossible to
satisfy alone.

`issuance_units.gate_checks` stores the full gate evaluation at the instant of
issue, so an investigation can answer "what did the system believe when this bag
went out?" without re-deriving it from data that has since changed.

---

## 9. Cold chain

```
temperature_readings  (append-only, per device)
        │ reading outside the device's configured range
        ▼
temperature_excursions
        │
        ▼
excursion_affected_units   one row per exposed unit, each with its own disposition
```

`temperature_readings` copies the acceptable range _in force at the time_
(`range_min_c`, `range_max_c`) onto each row. A later recalibration therefore
cannot rewrite compliance history.

An excursion cannot be closed until every `excursion_affected_units` row has a
disposition, and `temperature_excursions_closure_complete` additionally requires
a reviewer, a root cause and a corrective action.

**Quarantine location consistency.** A trigger requires that a unit in
`quarantined` status physically sits in a location flagged
`is_quarantine_store` (or inside one, by path prefix). The digital state and the
shelf must agree, because a quarantined bag sitting in the issue fridge is
exactly the condition that causes it to be picked by mistake.

---

## 10. Read models

| View                     | Purpose                                                   |
| ------------------------ | --------------------------------------------------------- |
| `availability_aggregate` | The hospital portal's **only** window onto inventory      |
| `unit_traceability`      | Forward and reverse trace in one row per unit (FR-AUD-06) |
| `unit_release_status`    | Drives the "why can't I release this?" panel              |
| `stock_position`         | Internal dashboards                                       |

### 10.1 `availability_aggregate` — privacy by construction

```sql
CREATE VIEW availability_aggregate WITH (security_barrier = true) AS
  SELECT bu.facility_id, bp.id AS blood_product_id, bp.code, bp.name, bp.component,
         bu.abo_group, bu.rh_factor,
         count(*) AS available_count,
         count(*) FILTER (WHERE bu.expires_at <= now() + interval '3 days') AS expiring_3d,
         ...
         now() AS as_of
    FROM blood_units bu JOIN blood_products bp ON bp.id = bu.blood_product_id
   WHERE bu.status = 'available'
     AND bu.expires_at > now()
     AND bu.released_at IS NOT NULL
     AND bu.facility_id = app.current_facility_id()
   GROUP BY ...;
```

The view projects **counts and nothing else**. There is no `unit_number`, no
`din`, no `donation_id`, no `donor_id`, no `patient_id` and no `id` in its
column list, so no portal response built from it can leak one. Probe `PRIV-1`
asserts exactly that, by reading the view's columns from
`information_schema` and failing if any identifier-shaped column appears — so a
future `SELECT bu.id` added to this view fails CI.

`FILTER (WHERE bu.status = 'available' AND expires_at > now())` implements
FR-HSP-06: quarantined, reserved, expired and in-transit units are excluded.
`as_of` is the freshness timestamp FR-HSP-07 requires.

**One thing to be careful about.** The view is not `security_invoker`, so it
reads `blood_units` as the schema owner and is _not_ blocked by the hospital
denial policy — that is what makes it usable from the portal at all. The
`facility_id = app.current_facility_id()` predicate is therefore load-bearing,
and it carries its own probe.

---

## 11. Identifiers

One implementation, in
[`packages/contracts/src/identifiers.ts`](../packages/contracts/src/identifiers.ts),
shared by the API and both frontends, so a label printed by the server and a
scan validated in the browser cannot disagree. The database regex constraints
mirror the same patterns and are kept in step by test.

| Entity             | Format                          | Example                   |
| ------------------ | ------------------------------- | ------------------------- |
| Donor              | `{FACILITY}-D-{serial}`         | `KBB01-D-000001`          |
| Patient            | `{FACILITY}-P-{serial}`         | `KBB01-P-000001`          |
| Sample             | `{FACILITY}-S-{serial}`         | `KBB01-S-000001`          |
| **Donation (DIN)** | `{PREFIX5}{YY}{serial6}{check}` | `K0001260000019`          |
| **Unit**           | `{DIN}-{PRODUCT}[-{DIV}]`       | `K0001260000019-RBCLR-A1` |
| Request            | `REQ-{YYYY}-{serial}`           | `REQ-2026-000142`         |
| Issuance           | `ISS-{YYYY}-{serial}`           | `ISS-2026-000007`         |
| Location           | `LOC-{CODE}`                    | `LOC-FRIDGE1`             |

Three design points:

- **A check character on the DIN** (ISO/IEC 7064 MOD 37-2, the algorithm ISBT 128
  specifies). Tests confirm it detects _all_ single-character substitutions and
  all adjacent transpositions. A misread barcode fails closed rather than
  resolving to a different real record — which is the failure mode that matters.
- **Product codes are alphanumeric only.** Deliberately: `-` is the field
  separator in a unit identifier, so permitting a hyphen in a product code would
  make `DIN-RBC-LR` ambiguous between product `RBC-LR` and product `RBC`
  division `LR`. Enforced by `blood_products_code_format`.
- **`din_prefix` is separate from `isbt128_facility_code`.** Before ISBT 128
  registration a facility uses a locally assigned 5-character prefix; after
  registration the prefix changes but **historical DINs keep theirs**, so no
  identifier is ever rewritten. See [OD-02](./11-open-architectural-decisions.md).

Numbers come from `identifier_sequences`, incremented per
`(facility, kind, period)` under a row lock. A rolled-back transaction leaves a
**gap**, which is correct: a gap is harmless, reuse is not (FR-DNR-01).

---

## 12. Concurrency

| Hazard               | Mitigation                                                             |
| -------------------- | ---------------------------------------------------------------------- |
| Double reservation   | Row lock + in-lock re-validation + `reservations_one_active_per_unit`  |
| Double issue         | Issue-gate trigger reads `FOR UPDATE`; `SI-5` checks `issue_count`     |
| Lost update          | `version` column; `app.bump_version()` raises `40001` on a stale write |
| Stock count race     | Every scan and the completion lock the count row (`FOR UPDATE`)        |
| Identifier collision | Row-locked sequence allocator + unique index                           |
| Audit chain gap      | Per-facility advisory lock around position allocation                  |
| Retry duplication    | `idempotency_keys`, keyed `(key, user_id)`, 24-hour expiry             |

`app.bump_version()` is worth a note: it raises on _any_ `UPDATE` that does not
advance `version` by exactly one, with SQLSTATE `40001`, which the error mapper
turns into a retryable `OPTIMISTIC_LOCK_FAILED`. A lost update cannot pass
silently.

---

## 13. Retention and growth

| Table                  | Growth per facility per year | Retention                            |
| ---------------------- | ---------------------------- | ------------------------------------ |
| `donors`               | ~10k                         | Statutory minimum (default 30 years) |
| `donations`            | ~25k                         | 30 years                             |
| `blood_units`          | ~60k                         | 30 years                             |
| `inventory_movements`  | ~600k                        | 30 years                             |
| `temperature_readings` | ~500k                        | 5 years                              |
| `audit_logs`           | ~2M                          | 30 years, monthly partitions         |
| `login_attempts`       | ~200k                        | 2 years                              |
| `notification_outbox`  | ~300k                        | 90 days after send                   |
| `idempotency_keys`     | high churn                   | 24 hours                             |

At NFR-20's target of 500k units and 5M movements per facility, the hot indexes
are:

- `blood_units_available_idx` — the availability and FEFO path: `(facility_id,
blood_product_id, abo_group, rh_factor, expires_at) WHERE status = 'available'`
- `blood_units_number_key` — the barcode scan at the issue window (NFR-17,
  200 ms p95)
- `inventory_movements_unit_idx` — unit lifecycle history
- `blood_requests_queue_idx` — the staff work queue, ordered by urgency then
  due time

Several indexes are deliberately _partial_, scoped to the work queue they
serve — `blood_units_pending_release_idx`, `test_results_awaiting_verification_idx`,
`reservations_expiry_sweep_idx`, `documents_scan_pending_idx`. A partial index
over the open items stays small as the closed ones accumulate, which is what
keeps a work queue fast at year five.

---

## 14. Migration inventory

| File                                | Contents                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| `0001_foundation.sql`               | Extensions, `app` schema, session accessors, helper triggers, 40+ enums                     |
| `0002_identity_and_facilities.sql`  | Facilities, hospitals, users, roles, permissions, sessions, tokens, elevations, sequences   |
| `0003_reference_data.sql`           | Products, storage hierarchy, assays, panels, reason codes                                   |
| `0004_donors_and_donations.sql`     | Donors, deferrals, screenings, sessions, donations, adverse reactions                       |
| `0005_testing_and_units.sql`        | Test results, blood units, lineage, modifications, releases, discards                       |
| `0006_inventory_and_cold_chain.sql` | Movement ledger, temperature, excursions, stock counts, transfers                           |
| `0007_requests_and_issuance.sql`    | Patients, requests, samples, crossmatch, reservations, issue, returns, outcomes, reactions  |
| `0008_audit_and_crosscutting.sql`   | Audit log (partitioned), documents, outbox, notifications, idempotency, quality, deviations |
| `0009_row_level_security.sql`       | Four database roles, grants, revokes, 212 RLS policies                                      |
| `0010_safety_invariants.sql`        | State machine table, release gate, issue gate, SOD triggers, PHI guard, read models         |
| `0011_unit_provenance.sql`          | Unit provenance variant, suppliers, consignment receipts, provenance-branched release gate  |

Migrations are **forward-only** (NFR-33). There are no `down` migrations: a
mistake is corrected by a new, additive migration, because a `down` migration
against production data is a data-loss event waiting for a bad afternoon.
Recovery from a broken deployment is the pre-migration snapshot.

Each migration runs in **one transaction**, so it applies completely or not at
all. The runner holds a PostgreSQL advisory lock, so two deploying replicas
cannot interleave DDL, and it refuses to proceed if an already-applied
migration's file has changed — that divergence between repository and database is
the dangerous kind in a system whose safety rests on database-level enforcement.

---

## 15. Verification

```
$ npm run db:verify

Applying migrations
  ok   0001_foundation (26 ms)
  ...
  ok   0010_safety_invariants (74 ms)

Running safety-invariant probes
  PASS SI-1a     A unit with no test results cannot become available
  PASS SI-1b     A unit whose results are unverified cannot become available
  PASS SI-1c     A reactive mandatory marker blocks release
  PASS SI-1d     An unresolved ABO/Rh discrepancy blocks release
  PASS SI-2      An expired unit cannot become available
  PASS SI-3b     A second ACTIVE reservation on the same unit is impossible
  PASS SI-4      A unit reserved for one patient cannot be issued to another
  PASS SI-5      An already-issued unit cannot be issued again
  PASS SI-7      The issuing officer cannot also be the independent checker
  PASS SI-8      A donation cannot be repointed to a different donor
  PASS SI-9      A unit cannot be repointed to a different donation
  PASS SOD-1     A test result cannot be verified by the person who recorded it
  PASS SOD-3     A unit cannot be released by the person who recorded its gating results
  PASS AUDIT-1   An audit entry cannot be updated
  PASS PHI-1     A patient name cannot be placed in an SMS payload
  PASS AI-1      A service principal cannot be granted a clinical permission
  PASS AI-2      A clinical permission cannot be granted by break-glass elevation
  PASS RLS-3     Facility B cannot see a facility A donor, even by exact identifier
  PASS RLS-6     A hospital principal can read NO blood units at all (FR-HSP-05)
  PASS PRIV-1    availability_aggregate exposes no identifier column
  ... 80 probes total

Schema: 65 tables, 612 constraints, 287 indexes, 59 triggers, 222 RLS policies
Probes: 80 passed, 0 failed
```

Each probe **attempts the violation** and requires the database to refuse. A
probe that succeeds is a bug report. The RLS probes run as `haemos_app` rather
than as a superuser, because a superuser bypasses row-level security entirely and
would make them pass for the wrong reason.

This runs in CI as `apps/api/tests/schema.test.ts` and is a release blocker.
