# Role-Based Access Control — Roles, Permissions and the Permission Matrix

**Version:** 1.0.0
**Last updated:** 2026-11-21
**Normative status:** This document is the single source of truth for the
permission catalogue. The code in
[`packages/contracts/src/permissions.ts`](../packages/contracts/src/permissions.ts)
is generated from it by hand and verified against it by test. If the two
disagree, this document wins and the code is a defect.

---

## 1. Design principles

### P1 — Least privilege

A role receives the minimum permission set required to perform its job. Where a
permission is needed only occasionally, it is granted as an explicit elevation
rather than permanently.

### P2 — Separation of duties

No single individual may both perform and verify a safety-critical step.
Enforcement is at the _record_ level — the system compares actor identities —
not at the role level, because one person may legitimately hold both roles.
Holding both roles is permitted; using both on the _same record_ is not.

### P3 — Administrative authority is not clinical authority

A system administrator keeps the platform running. A system administrator may
not release a unit, authorise an issue, perform a test, or read patient clinical
detail. This is deliberate and non-negotiable: the person with database access
must not also be the person who can authorise a transfusion.

### P4 — Server-side enforcement only

The UI hides controls the user cannot use. That is a courtesy, not a control.
Every permission is checked server-side on every request. A client that forges a
request reaches the same check.

### P5 — Facility scoping is orthogonal to permission

`unit:release` means "may release units". It never means "may release _any_
unit". Every permission is evaluated within the facility scope of the user's
active assignment. A user with `unit:release` at Facility A has no authority at
Facility B. Enforced twice: in the application's query scoping and in PostgreSQL
row-level security.

### P6 — Deny by default

An action with no permission mapping is denied. A new endpoint without a declared
permission fails a startup assertion rather than defaulting to open.

### P7 — Every grant is auditable and time-bounded

Role assignments carry `effective_from` / `effective_to`. Expiry is automatic.
Grants, revocations and elevations are audited.

### P8 — Reading identity is a privileged act

Reading a patient's or donor's identifying attributes requires its own
permission, separate from reading the operational record, and the read itself is
audited.

---

## 2. Permission naming

```
<resource>:<action>[:<qualifier>]
```

- `resource` — singular noun for the domain object (`unit`, `donation`, `request`).
- `action` — the verb (`read`, `create`, `update`, `delete`, `approve`, `release`,
  `issue`, `verify`, `export`, `manage`).
- `qualifier` — narrows scope. Two qualifiers are reserved and significant:
  - `:own` — restricted to records owned by the actor's own organisation
    (used throughout the hospital portal).
  - `:identity` — the identifying (PHI/PII) attributes of a record, as opposed
    to its operational fields.

`manage` is a convenience aggregate meaning create + read + update + deactivate
for a configuration resource. It is never used for clinical or inventory actions,
where each verb is granted explicitly.

---

## 3. Permission catalogue

### 3.1 System and platform

| Permission                  | Meaning                                               |
| --------------------------- | ----------------------------------------------------- |
| `system:config:read`        | View system-wide configuration                        |
| `system:config:update`      | Change system-wide configuration                      |
| `system:facility:create`    | Create a facility                                     |
| `system:facility:update`    | Update facility details                               |
| `system:facility:read`      | List and view facilities                              |
| `system:integration:manage` | Configure outbound integrations (SMTP, SMS, printers) |
| `system:job:read`           | View background job and queue state                   |
| `system:job:manage`         | Retry, cancel or requeue background jobs              |
| `system:health:read`        | View detailed health and diagnostics                  |

### 3.2 Users, roles and access

| Permission            | Meaning                                          |
| --------------------- | ------------------------------------------------ |
| `user:read`           | List and view staff users within scope           |
| `user:create`         | Create a staff user                              |
| `user:update`         | Update a staff user's profile                    |
| `user:deactivate`     | Deactivate a staff user and revoke sessions      |
| `user:role:assign`    | Assign or revoke a role for a user               |
| `user:mfa:reset`      | Reset a user's second factor (requires reason)   |
| `user:password:reset` | Trigger a password reset for a user              |
| `user:session:revoke` | Terminate another user's active sessions         |
| `role:read`           | View roles and their permission sets             |
| `role:manage`         | Create or modify custom roles (not system roles) |

### 3.3 Facility configuration

| Permission                  | Meaning                                                |
| --------------------------- | ------------------------------------------------------ |
| `facility:read`             | View own facility's configuration                      |
| `facility:update`           | Update own facility's operational configuration        |
| `facility:location:manage`  | Manage storage locations and devices                   |
| `facility:product:manage`   | Manage the component/product catalogue and shelf lives |
| `facility:testpanel:manage` | Define the mandatory test panel and assays             |
| `facility:threshold:manage` | Set stock thresholds and reservation expiry windows    |

### 3.4 Hospitals

| Permission                 | Meaning                                                |
| -------------------------- | ------------------------------------------------------ |
| `hospital:read`            | View registered hospitals                              |
| `hospital:create`          | Register a hospital                                    |
| `hospital:update`          | Update hospital details                                |
| `hospital:approve`         | Approve a pending hospital registration                |
| `hospital:suspend`         | Suspend or reinstate a hospital                        |
| `hospital:user:read:own`   | View users of one's own hospital                       |
| `hospital:user:manage:own` | Create, update, deactivate users of one's own hospital |
| `hospital:user:manage`     | Manage any hospital's users (blood bank side, support) |

### 3.5 Donors

| Permission             | Meaning                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `donor:read`           | View donor operational records (no identifying attributes)         |
| `donor:read:identity`  | View donor name, contact and national identifier — **audited**     |
| `donor:create`         | Register a donor                                                   |
| `donor:update`         | Update donor details                                               |
| `donor:screen`         | Record pre-donation screening and vitals                           |
| `donor:defer`          | Apply a deferral                                                   |
| `donor:defer:override` | Proceed despite an active deferral — **reason mandatory, audited** |
| `donor:merge`          | Merge duplicate donor records — **dual authorisation**             |
| `donor:export`         | Export donor data — **audited**                                    |

### 3.6 Donations

| Permission                | Meaning                                               |
| ------------------------- | ----------------------------------------------------- |
| `donation:read`           | View donation records                                 |
| `donation:create`         | Create a donation and assign a DIN                    |
| `donation:update`         | Correct donation details before release — **audited** |
| `donation:discard`        | Record a donation as discarded at collection          |
| `donation:session:manage` | Manage collection/drive sessions                      |

### 3.7 Testing

| Permission        | Meaning                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `test:read`       | View test results                                                    |
| `test:record`     | Record a test result (grouping, screening, antibody)                 |
| `test:verify`     | Verify another user's recorded result — **must be a different user** |
| `test:amend`      | Amend a verified result — **reason mandatory, audited**              |
| `test:panel:read` | View the mandatory panel definition                                  |

### 3.8 Components and units

| Permission              | Meaning                                                               |
| ----------------------- | --------------------------------------------------------------------- |
| `unit:read`             | View blood units and their status                                     |
| `unit:create`           | Create units from a donation (component preparation)                  |
| `unit:update`           | Update unit attributes                                                |
| `unit:label:print`      | Print or reprint a unit label — reprints are audited                  |
| `unit:modify`           | Record irradiation, leucodepletion, washing, volume reduction         |
| `unit:split`            | Split a unit into aliquots                                            |
| `unit:pool`             | Pool units                                                            |
| `unit:release`          | **Release a unit to available stock** — the primary safety gate       |
| `unit:quarantine`       | Place a unit in quarantine                                            |
| `unit:unquarantine`     | Release a unit from quarantine back to its prior state                |
| `unit:discard:request`  | Request discard of a unit                                             |
| `unit:discard:approve`  | Approve a discard — **must differ from requester above threshold**    |
| `unit:recall`           | Raise a recall / look-back block on a unit or donation                |
| `unit:receive:external` | Enter units received from an external supplier — custody, not release |

### 3.8a External suppliers

Only meaningful at a facility with `receives_external_units` set: a hospital
transfusion laboratory, or a collecting bank that also imports stock. See
[ADR-0009](./adr/0009-unit-provenance.md).

| Permission        | Meaning                                         |
| ----------------- | ----------------------------------------------- |
| `supplier:read`   | View registered external blood suppliers        |
| `supplier:manage` | Register, amend or suspend an external supplier |

Note what `unit:receive:external` is **not**. Booking a consignment in records
what physically arrived and in what condition; it does not put the units into
issuable stock. That remains `unit:release`, which is clinical and held by two
roles, and SOD-3 forbids one person doing both (migration `0011`).

### 3.9 Inventory and cold chain

| Permission                     | Meaning                                               |
| ------------------------------ | ----------------------------------------------------- |
| `inventory:read`               | View stock positions and movement history             |
| `inventory:move`               | Record a physical movement between locations          |
| `inventory:count`              | Perform a stock count                                 |
| `inventory:count:reconcile`    | Approve a stock count variance — **reason mandatory** |
| `inventory:transfer:create`    | Despatch a transfer to another facility               |
| `inventory:transfer:receive`   | Receive an inbound transfer                           |
| `temperature:read`             | View temperature records                              |
| `temperature:record`           | Record a temperature reading                          |
| `temperature:excursion:review` | Review and disposition a temperature excursion        |

### 3.10 Patients

| Permission              | Meaning                                                      |
| ----------------------- | ------------------------------------------------------------ |
| `patient:read`          | View patient operational records (no identifying attributes) |
| `patient:read:identity` | View patient name and identifiers — **audited**              |
| `patient:create`        | Create a transfusion-scoped patient record                   |
| `patient:update`        | Update patient details                                       |
| `patient:history:read`  | View a patient's transfusion history                         |

### 3.11 Requests

| Permission               | Meaning                                                         |
| ------------------------ | --------------------------------------------------------------- |
| `request:read`           | View all requests within facility scope                         |
| `request:read:own`       | View only one's own hospital's requests                         |
| `request:create`         | Create a request on behalf of a hospital (phone/walk-in intake) |
| `request:create:own`     | Create a request for one's own hospital (portal)                |
| `request:update`         | Update a request                                                |
| `request:update:own`     | Update one's own hospital's request before acceptance           |
| `request:accept`         | Accept a submitted request into the workflow                    |
| `request:reject`         | Reject a request — **reason mandatory**                         |
| `request:cancel`         | Cancel a request — **reason mandatory**                         |
| `request:cancel:own`     | Cancel one's own hospital's pre-issue request                   |
| `request:prioritise`     | Change the urgency of a request — **reason mandatory, audited** |
| `request:sample:receive` | Record receipt and acceptance/rejection of a patient sample     |

### 3.12 Compatibility testing and reservation

| Permission              | Meaning                                                   |
| ----------------------- | --------------------------------------------------------- |
| `compatibility:read`    | View compatibility test records                           |
| `compatibility:perform` | Perform and record a crossmatch                           |
| `compatibility:verify`  | Verify a crossmatch result — **must be a different user** |
| `reservation:read`      | View reservations                                         |
| `reservation:create`    | Reserve a unit against a request                          |
| `reservation:extend`    | Extend a reservation's expiry — **reason mandatory**      |
| `reservation:cancel`    | Release a reservation early                               |

### 3.13 Issue and outcome

| Permission                         | Meaning                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| `issuance:read`                    | View issue records                                                                  |
| `issuance:read:own`                | View issues to one's own hospital                                                   |
| `issuance:authorise`               | **Authorise that a request may be issued**                                          |
| `issuance:issue`                   | Perform the physical issue                                                          |
| `issuance:check`                   | Act as the independent second checker — **must differ from issuer**                 |
| `issuance:emergency`               | Authorise emergency uncrossmatched issue — **reason mandatory, flagged for review** |
| `issuance:receipt:confirm:own`     | Confirm receipt of units at one's own hospital                                      |
| `issuance:return:receive`          | Receive a returned unit and assess it                                               |
| `issuance:return:disposition`      | Decide back-to-stock or discard for a returned unit                                 |
| `transfusion:outcome:record`       | Record a transfusion outcome (blood bank side)                                      |
| `transfusion:outcome:record:own`   | Record a transfusion outcome for one's own hospital                                 |
| `transfusion:reaction:report`      | Report a suspected transfusion reaction                                             |
| `transfusion:reaction:investigate` | Investigate and close a reported reaction                                           |

### 3.14 Quality

| Permission                 | Meaning                                                           |
| -------------------------- | ----------------------------------------------------------------- |
| `quality:deviation:read`   | View deviations and non-conformances                              |
| `quality:deviation:create` | Raise a deviation                                                 |
| `quality:deviation:close`  | Close a deviation with root cause                                 |
| `quality:review:read`      | View the retrospective review queue (emergency issues, overrides) |
| `quality:review:close`     | Close a retrospective review item                                 |
| `quality:document:manage`  | Manage SOP and quality documents                                  |

### 3.15 Availability (the hospital-facing read surface)

| Permission                    | Meaning                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `availability:read:aggregate` | Read **counts only** by component and group. Returns no unit identifiers and no PHI, ever. |
| `availability:read:detail`    | Read unit-level availability including identifiers (internal only)                         |

### 3.16 Audit, reporting and notifications

| Permission                     | Meaning                                                                     |
| ------------------------------ | --------------------------------------------------------------------------- |
| `audit:read`                   | Read the audit log within facility scope                                    |
| `audit:read:all`               | Read the audit log across all facilities                                    |
| `audit:export`                 | Export a tamper-evident audit package — **audited**                         |
| `audit:verify`                 | Run the audit hash-chain integrity check                                    |
| `trace:read`                   | Run forward and reverse traceability queries                                |
| `report:read`                  | Run standard operational reports                                            |
| `report:export`                | Export report output — **audited**                                          |
| `report:export:identified`     | Export reports containing patient or donor identity — **elevated, audited** |
| `notification:read:own`        | Read one's own notifications                                                |
| `notification:template:manage` | Manage notification templates                                               |
| `notification:broadcast`       | Send a broadcast notification                                               |

---

## 4. Roles

### 4.1 Role properties

| Role key             | Name                         | Audience | Scope              | MFA      | Session idle |
| -------------------- | ---------------------------- | -------- | ------------------ | -------- | ------------ |
| `system_admin`       | System administrator         | internal | global             | Required | 15 min       |
| `bb_admin`           | Blood bank administrator     | internal | facility           | Required | 20 min       |
| `quality_officer`    | Quality officer              | internal | facility           | Required | 20 min       |
| `lab_scientist`      | Laboratory scientist         | internal | facility           | Required | 30 min       |
| `bb_officer`         | Blood bank officer           | internal | facility           | Optional | 30 min       |
| `inventory_officer`  | Inventory officer            | internal | facility           | Optional | 30 min       |
| `issuing_officer`    | Authorised issuing personnel | internal | facility           | Required | 10 min       |
| `auditor`            | Auditor (read-only)          | internal | facility or global | Required | 20 min       |
| `hospital_admin`     | Hospital administrator       | hospital | own hospital       | Required | 20 min       |
| `hospital_requester` | Hospital requester           | hospital | own hospital       | Optional | 30 min       |

`issuing_officer` has the shortest idle timeout because the issue window is a
shared workstation in a busy area; an unattended authenticated session there is
the highest-risk unattended session in the building.

### 4.2 Role intent, in one sentence each

- **`system_admin`** — keeps the platform running; has no clinical authority and
  cannot read patient or donor identity.
- **`bb_admin`** — accountable for everything that happens in one facility;
  broad authority including release and issue authorisation.
- **`quality_officer`** — guards the release gate and the quality system; can
  release, quarantine, approve discards and close deviations, but cannot perform
  the laboratory tests they then approve.
- **`lab_scientist`** — performs and records the laboratory work; can verify
  _other people's_ results and reserve units after crossmatch, but cannot
  release units to stock.
- **`bb_officer`** — the generalist: donors, donations, request intake, component
  preparation; no release, no issue, no approval.
- **`inventory_officer`** — physical custody and the cold chain; moves and counts
  stock but never releases or issues it.
- **`issuing_officer`** — performs the final identity check and handover; a
  narrow, deep role that can issue but cannot authorise its own issues.
- **`auditor`** — reads everything, writes nothing.
- **`hospital_admin`** — manages their own hospital's users and sees their own
  hospital's full history.
- **`hospital_requester`** — checks aggregate availability and submits and tracks
  their own hospital's requests.

---

## 5. The permission matrix

Legend: **✔** granted · **·** not granted · **E** granted as a logged elevation
(break-glass; requires reason, raises a quality review item) · **2** granted but
subject to a different-actor check on the same record.

### 5.1 System and platform

| Permission                  | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| --------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `system:config:read`        |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `system:config:update`      |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `system:facility:create`    |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `system:facility:update`    |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `system:facility:read`      |     ✔     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `system:integration:manage` |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `system:job:read`           |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `system:job:manage`         |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `system:health:read`        |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |

### 5.2 Users, roles and access

| Permission            | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| --------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `user:read`           |     ✔     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `user:create`         |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:update`         |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:deactivate`     |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:role:assign`    |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:mfa:reset`      |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:password:reset` |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `user:session:revoke` |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `role:read`           |     ✔     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `role:manage`         |     ✔     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

`bb_admin` can manage users only within their assigned facilities, and cannot
grant a permission they do not themselves hold — enforced as a privilege-
escalation guard in the role assignment service.

### 5.3 Facility configuration

| Permission                  | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| --------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `facility:read`             |     ✔     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `facility:update`           |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `facility:location:manage`  |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `facility:product:manage`   |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `facility:testpanel:manage` |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `facility:threshold:manage` |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ✔     |    ·    |    ·    |     ·      |    ·     |

`system_admin` deliberately lacks `facility:product:manage` and
`facility:testpanel:manage`: shelf lives and the mandatory test panel are
clinical safety parameters, not IT configuration.

### 5.4 Hospitals

| Permission                 | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| -------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `hospital:read`            |     ✔     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ✔    |    ✔    |     ·      |    ·     |
| `hospital:create`          |     ·     |    ✔     |    ·    |    ·    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `hospital:update`          |     ·     |    ✔     |    ·    |    ·    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `hospital:approve`         |     ·     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `hospital:suspend`         |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `hospital:user:read:own`   |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ·     |
| `hospital:user:manage:own` |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ·     |
| `hospital:user:manage`     |     ·     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

A `bb_officer` may _register_ a hospital (data entry) but only `bb_admin` may
_approve_ it. Registration is clerical; approval is a trust decision.

### 5.5 Donors

| Permission             | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ---------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `donor:read`           |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `donor:read:identity`  |     E     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    E    |     ·      |    ·     |
| `donor:create`         |     ·     |    ✔     |    ·    |    ·    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:update`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:screen`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:defer`          |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:defer:override` |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:merge`          |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donor:export`         |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |

**No hospital role has any donor permission at all.** Donor identity is never
reachable from the portal, by any path.

### 5.6 Donations

| Permission                | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `donation:read`           |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ·    |    ✔    |     ·      |    ·     |
| `donation:create`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donation:update`         |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donation:discard`        |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `donation:session:manage` |     ·     |    ✔     |    ·    |    ·    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |

### 5.7 Testing

| Permission        | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ----------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `test:read`       |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `test:record`     |     ·     |    ·     |    ·    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `test:verify`     |     ·     |   ✔ 2    |    ·    |   ✔ 2   |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `test:amend`      |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `test:panel:read` |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ✔    |     ·      |    ·     |

`test:record` is held **only** by `lab_scientist`. `bb_admin` can verify but
cannot record — an administrator should not be generating laboratory results.
`quality_officer` holds neither `test:record` nor `test:verify`: they approve the
_release_ downstream of testing, and must not be in the testing chain they
approve (P2).

### 5.8 Components and units

| Permission              | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ----------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `unit:read`             |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `unit:create`           |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:update`           |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:label:print`      |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `unit:modify`           |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:split`            |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:pool`             |     ·     |    ✔     |    ·    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| **`unit:release`**      |     ·     |   ✔ 2    |   ✔ 2   |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:quarantine`       |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ·    |     ·      |    ·     |
| `unit:unquarantine`     |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:discard:request`  |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `unit:discard:approve`  |     ·     |   ✔ 2    |   ✔ 2   |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:recall`           |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `unit:receive:external` |     ·     |    ✔     |    ·    |    ·    |     ✔      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `supplier:read`         |     ·     |    ✔     |    ✔    |    ·    |     ✔      |     ✔     |    ·    |    ✔    |     ·      |    ·     |
| `supplier:manage`       |     ·     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

Two design notes:

- **`unit:release` is held by exactly two roles.** It is the narrowest grant in
  the system and carries a different-actor check against whoever recorded the
  gating test results.
- **`unit:quarantine` is held by almost everyone.** Anyone who sees something
  wrong with a bag must be able to stop it immediately. Stopping is cheap and
  safe; un-stopping is restricted to `bb_admin` and `quality_officer`. Making a
  safety stop easy and its reversal hard is the correct asymmetry.

### 5.9 Inventory and cold chain

| Permission                     | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ------------------------------ | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `inventory:read`               |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `inventory:move`               |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ✔     |    ✔    |    ·    |     ·      |    ·     |
| `inventory:count`              |     ·     |    ✔     |    ✔    |    ·    |     ✔      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `inventory:count:reconcile`    |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `inventory:transfer:create`    |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `inventory:transfer:receive`   |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ✔     |    ·    |    ·    |     ·      |    ·     |
| `temperature:read`             |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `temperature:record`           |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ·    |     ·      |    ·     |
| `temperature:excursion:review` |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

### 5.10 Patients

| Permission              | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ----------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `patient:read`          |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ✔    |    ✔    |   ✔ own    |  ✔ own   |
| `patient:read:identity` |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ✔    |    E    |   ✔ own    |  ✔ own   |
| `patient:create`        |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |  ✔ own   |
| `patient:update`        |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |  ✔ own   |
| `patient:history:read`  |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ✔    |   ✔ own    |  ✔ own   |

`issuing_officer` holds `patient:read:identity` because the final bedside-style
identity check at the issue window requires reading the patient's name against
the request — that is the entire purpose of the check. `inventory_officer` and
`system_admin` hold no patient permission at all.

Hospital roles are limited to patients attached to their own hospital's
requests, enforced by `:own` scoping plus row-level security on
`hospital_id`.

### 5.11 Requests

| Permission               | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ------------------------ | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `request:read`           |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `request:read:own`       |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `request:create`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:create:own`     |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `request:update`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:update:own`     |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `request:accept`         |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:reject`         |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:cancel`         |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:cancel:own`     |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `request:prioritise`     |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `request:sample:receive` |     ·     |    ✔     |    ·    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |

A hospital may raise and cancel its own requests but **cannot change urgency**.
Urgency drives resource allocation across hospitals; letting a requester
self-declare an emergency would make the field meaningless. Hospitals state a
clinical indication and a required-by time; the blood bank sets urgency.

### 5.12 Compatibility and reservation

| Permission              | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ----------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `compatibility:read`    |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ✔    |    ✔    |     ·      |    ·     |
| `compatibility:perform` |     ·     |    ·     |    ·    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `compatibility:verify`  |     ·     |   ✔ 2    |    ·    |   ✔ 2   |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `reservation:read`      |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `reservation:create`    |     ·     |    ✔     |    ·    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `reservation:extend`    |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `reservation:cancel`    |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

**No hospital role can create a reservation or see compatibility data.** This is
the structural implementation of FR-REQ-05: unit selection is a blood bank
decision and the portal has no vocabulary for expressing a unit choice.

`reservation:create` is withheld from `bb_officer`: reserving a unit is the act
that follows a crossmatch interpretation, and belongs with the scientist who
made it.

### 5.13 Issue and outcome

| Permission                         | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ---------------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `issuance:read`                    |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `issuance:read:own`                |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| **`issuance:authorise`**           |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| **`issuance:issue`**               |     ·     |   ✔ 2    |    ·    |    ·    |     ·      |     ·     |   ✔ 2   |    ·    |     ·      |    ·     |
| **`issuance:check`**               |     ·     |   ✔ 2    |   ✔ 2   |   ✔ 2   |    ✔ 2     |     ·     |   ✔ 2   |    ·    |     ·      |    ·     |
| **`issuance:emergency`**           |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `issuance:receipt:confirm:own`     |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `issuance:return:receive`          |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ·    |     ·      |    ·     |
| `issuance:return:disposition`      |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `transfusion:outcome:record`       |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `transfusion:outcome:record:own`   |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ✔      |    ✔     |
| `transfusion:reaction:report`      |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ✔    |    ·    |   ✔ own    |  ✔ own   |
| `transfusion:reaction:investigate` |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

The three-way split is deliberate:

- `issuance:authorise` — "this request may now be fulfilled" (management/quality)
- `issuance:issue` — "I have physically handed these units over" (issue window)
- `issuance:check` — "I independently verified the identity match" (any other
  qualified person present)

`issuance:check` is widely granted because the second checker must be _someone
else who is there_. A control that cannot be satisfied in practice gets bypassed,
so it is deliberately easy to satisfy legitimately and impossible to satisfy
alone — the different-actor check is enforced on the record.

`issuance:issue` excludes `lab_scientist` and `bb_officer`: the physical handover
is a controlled act at a controlled point.

### 5.14 Quality

| Permission                 | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| -------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `quality:deviation:read`   |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |
| `quality:deviation:create` |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ·    |     ·      |    ·     |
| `quality:deviation:close`  |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `quality:review:read`      |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `quality:review:close`     |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `quality:document:manage`  |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

Anyone can raise a deviation. Only management and quality can close one.

### 5.15 Availability

| Permission                    | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ----------------------------- | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `availability:read:aggregate` |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ✔      |    ✔     |
| `availability:read:detail`    |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ·      |    ·     |

This two-row table is the privacy boundary of the hospital portal. Hospital roles
hold the aggregate permission and **never** the detail permission. The aggregate
endpoint is implemented over a dedicated read model that physically cannot
project a unit identifier or a person's name — see
[Data Model §10](./04-data-model.md).

### 5.16 Audit, reporting, notifications

| Permission                     | sys_admin | bb_admin | quality | lab_sci | bb_officer | inventory | issuing | auditor | hosp_admin | hosp_req |
| ------------------------------ | :-------: | :------: | :-----: | :-----: | :--------: | :-------: | :-----: | :-----: | :--------: | :------: |
| `audit:read`                   |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `audit:read:all`               |     ·     |    ·     |    ·    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `audit:export`                 |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `audit:verify`                 |     ✔     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `trace:read`                   |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ·     |    ·    |    ✔    |     ·      |    ·     |
| `report:read`                  |     ·     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ·    |    ✔    |   ✔ own    |    ·     |
| `report:export`                |     ·     |    ✔     |    ✔    |    ✔    |     ·      |     ✔     |    ·    |    ✔    |   ✔ own    |    ·     |
| `report:export:identified`     |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `notification:read:own`        |     ✔     |    ✔     |    ✔    |    ✔    |     ✔      |     ✔     |    ✔    |    ✔    |     ✔      |    ✔     |
| `notification:template:manage` |     ✔     |    ✔     |    ·    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |
| `notification:broadcast`       |     ·     |    ✔     |    ✔    |    ·    |     ·      |     ·     |    ·    |    ·    |     ·      |    ·     |

**`system_admin` cannot read the audit log.** They can run the integrity
verification (`audit:verify`, which returns a pass/fail and a chain position, not
content) but cannot read entries. The party with infrastructure access must not
be able to read, and therefore curate, the record of their own actions.

---

## 6. Separation-of-duties rules

Role grants alone cannot express "not the same person". These rules are enforced
on the record, in the domain layer, and backed by database constraints.

| Rule   | Constraint                                                                               | Enforcement                     |
| ------ | ---------------------------------------------------------------------------------------- | ------------------------------- |
| SOD-1  | `test_results.verified_by <> test_results.recorded_by`                                   | CHECK constraint + domain guard |
| SOD-2  | `compatibility_tests.verified_by <> compatibility_tests.performed_by`                    | CHECK constraint + domain guard |
| SOD-3  | `unit_releases.released_by <>` any user who recorded a gating result for that unit       | Domain guard + trigger          |
| SOD-4  | `issuances.checked_by <> issuances.issued_by`                                            | CHECK constraint + domain guard |
| SOD-5  | `issuances.authorised_by <> issuances.issued_by` where facility policy requires it       | Config-driven domain guard      |
| SOD-6  | `unit_discards.approved_by <> unit_discards.requested_by` above the configured threshold | Domain guard                    |
| SOD-7  | `donor_merges` requires two distinct approvers                                           | Domain guard                    |
| SOD-8  | A user cannot assign themselves a role they do not already hold                          | Domain guard in role assignment |
| SOD-9  | `quality_reviews.reviewed_by <> quality_reviews.triggered_by`                            | CHECK constraint                |
| SOD-10 | `stock_counts.reconciled_by` ≠ its starter, its completer, or anyone who scanned a line  | Domain guard + trigger (0016)   |

SOD-10 was added with stock counts (migration 0016; that migration's comments call it SOD-9, a numbering slip that a forward-only migration cannot take back — SOD-9 is the quality-review rule). Reconciling accepts a
variance report with a reason; if the person who scanned the shelf could also
sign off what the scan found, a miscount would be accepted by the one person
least placed to see it. In a facility with one inventory officer and one
quality officer, the quality officer reconciles the officer's counts, and an
administrator reconciles the quality officer's.

Where a facility is too small to satisfy a rule (a single-scientist night shift,
for example), the resolution is an explicit, configured, logged
`single_operator_mode` exception per facility and per rule, which raises a
quality review item on every use. It is never a silent bypass, and it is never
the default.

---

## 7. Elevation (break-glass)

Marked **E** in the matrix. Properties:

1. Requires a structured reason from a fixed list plus free text.
2. Grants a single permission for a single time-boxed window (default 15 minutes).
3. Is audited on grant, on each use, and on expiry.
4. Raises a `quality_review` item that must be closed by someone else.
5. Notifies the facility's `bb_admin` and `quality_officer` immediately.
6. Is never available for `unit:release`, `issuance:authorise`, `issuance:issue`,
   `test:record` or `compatibility:perform`. Clinical authority is never granted
   by elevation — if the authorised person is unavailable, the answer is to call
   them, not to escalate around them.

---

## 8. Hospital portal permission envelope

Stated positively — the complete set of permissions any hospital user can hold:

```
availability:read:aggregate
request:create:own    request:read:own    request:update:own    request:cancel:own
patient:read:own      patient:read:identity:own
patient:create:own    patient:update:own  patient:history:read:own
issuance:read:own     issuance:receipt:confirm:own
transfusion:outcome:record:own
transfusion:reaction:report:own
hospital:user:read:own    hospital:user:manage:own   (hospital_admin only)
report:read:own           report:export:own          (hospital_admin only)
notification:read:own
```

Everything else is unreachable. Enforced in four independent layers:

1. **Token audience.** Hospital tokens carry `aud: "hospital"`. Internal routes
   require `aud: "internal"` and reject before authorisation runs.
2. **Route separation.** Portal routes live under `/api/v1/portal/*` and are
   mounted in a plugin scope that has no internal handlers registered in it.
3. **Permission check.** Every handler declares its required permission.
4. **Row-level security.** `hospital_id` is set as a session variable from the
   token and enforced by PostgreSQL policy, so even a flawed query cannot return
   another hospital's rows.

A test asserts that the union of all hospital-role permissions equals exactly the
set above — so adding a permission to a hospital role fails the build unless the
envelope is updated deliberately.

---

## 9. Implementation mapping

| Concern                     | Where                                                    |
| --------------------------- | -------------------------------------------------------- |
| Permission constants        | `packages/contracts/src/permissions.ts`                  |
| Role definitions and grants | `packages/contracts/src/roles.ts`                        |
| Route-level enforcement     | `apps/api/src/plugins/authorization.ts`                  |
| Facility scoping            | `apps/api/src/plugins/request-context.ts`                |
| RLS policies                | `apps/api/src/db/migrations/0002_row_level_security.sql` |
| Separation-of-duties guards | `apps/api/src/core/separation-of-duties.ts`              |
| Seeded system roles         | `apps/api/src/db/seed/roles.ts`                          |
| Matrix conformance test     | `apps/api/tests/rbac.test.ts`                            |

### 9.1 Declaring a permission on a route

```ts
app.post(
  '/units/:id/release',
  {
    preHandler: [app.authenticate, app.authorize('unit:release')],
    schema: { body: ReleaseUnitBody, response: { 200: UnitResponse } },
  },
  releaseUnitHandler,
);
```

A route registered without an `authorize(...)` or an explicit
`authorize.public()` fails a startup assertion (P6). The application will not
boot with an unprotected route.
