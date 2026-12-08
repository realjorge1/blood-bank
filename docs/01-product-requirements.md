# Product Requirements Document — Haemos

**Product:** Haemos — Smart Digital Blood Banking Management System
**Document status:** Baseline (Section 1 foundation)
**Version:** 1.0.0
**Last updated:** 2026-11-21
**Owner:** Product & Architecture

---

## 1. Executive summary

Haemos is a dedicated digital blood banking platform. It is not a laboratory
information system (LIS), not a hospital information system (HIS), and not a
general e-commerce or booking tool. It manages the full lifecycle of a blood
donation — from donor registration, through collection, component preparation,
infectious-disease screening, inventory custody, compatibility testing and
reservation, to issue, transfusion outcome and final disposal — and it exposes a
narrow, strictly-scoped external portal through which registered hospitals can
see what is available and ask for it.

The system has two faces over **one authoritative backend and one inventory
ledger**:

1. **Internal platform** — used by blood bank personnel. Full operational
   control, full traceability, full clinical authority.
2. **Hospital portal** — used by registered, approved hospitals. Read-restricted
   availability view plus request submission and status tracking. No clinical
   authority whatsoever.

### 1.1 The governing principle

> The blood bank keeps its existing physical and operational workflow. The
> software records, enforces and improves that workflow. It does not replace it,
> and it never makes a clinical decision.

Every design decision in this document is subordinate to that sentence. Where a
feature would force staff to change a safe physical practice in order to satisfy
the software, the software is wrong and must be changed.

### 1.2 What "smart" means here, and what it does not

"Smart" in this product means **operational intelligence**, not clinical
intelligence.

| In scope ("smart")                                        | Explicitly out of scope                         |
| --------------------------------------------------------- | ----------------------------------------------- |
| Expiry forecasting and FEFO issue suggestions             | Deciding whether a patient should be transfused |
| Demand pattern analytics by component, group and hospital | Selecting the unit to release to a patient      |
| Shortage and overstock early warning                      | Interpreting a crossmatch result                |
| Wastage and discard root-cause reporting                  | Approving or authorising an issue               |
| Donor return-eligibility reminders                        | Determining donor deferral on clinical grounds  |
| Temperature-excursion detection and escalation            | Overriding a quality hold                       |

**Non-negotiable:** no automated or AI-derived output may authorise, approve,
release or issue a blood unit, nor determine compatibility. Algorithms may
_rank, order, warn, remind and surface_. A licensed human being decides. This is
enforced architecturally — see [System Architecture §9](./03-system-architecture.md)
— not merely by policy.

---

## 2. Problem statement

Blood banks in the target operating environment run on paper registers, local
spreadsheets and telephone calls. The resulting failure modes are well
characterised:

| Failure mode                                   | Operational consequence                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| Availability is unknown outside the blood bank | Hospitals telephone repeatedly; staff interrupted during testing                |
| Stock position is a point-in-time guess        | Simultaneous verbal promises of the same unit; over- and under-issue            |
| Traceability is a chain of handwritten ledgers | A look-back investigation (donor → recipients, or recipient → donor) takes days |
| Expiry is tracked manually                     | Avoidable wastage, especially platelets (5–7 day shelf life)                    |
| Reservations are informal                      | Units "held" indefinitely; effectively invisible stock                          |
| Cold-chain records are paper charts            | Excursions discovered late or not at all                                        |
| Request priority is negotiated by phone        | Emergency cases compete with routine on equal footing                           |
| Audit evidence is reconstructed after the fact | Inspection findings; no defensible record of who did what                       |

Haemos targets each of these directly and measurably (see §9.3).

### 2.1 What we are deliberately _not_ solving

- Donor recruitment marketing and campaign management (future, low priority).
- Bedside transfusion administration and vital-sign monitoring — that is the
  hospital's clinical system; we capture the _outcome_ only.
- Billing, insurance claims and revenue cycle.
- Full LIS functionality for non-transfusion laboratory disciplines.
- Replacing the national haemovigilance body's systems — we **export to** them,
  we do not **become** them.

---

## 3. Product objectives

### 3.1 Primary objectives

| #   | Objective                                                                                                                                                                     | Measured by                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| O1  | **Single source of truth for inventory.** Every unit's location, status and custody is knowable in real time.                                                                 | Physical stock count vs. system count variance    |
| O2  | **End-to-end traceability.** Any unit resolves in both directions — donor→recipient and recipient→donor — within seconds.                                                     | Look-back query time; completeness of chain       |
| O3  | **Enforced safety gates.** It is structurally impossible to issue an untested, expired, quarantined or uncrossmatched unit except by an explicitly logged emergency override. | Count of gate violations (target: 0)              |
| O4  | **Reduce hospital friction.** Hospitals self-serve availability and submit structured requests.                                                                               | Inbound telephone enquiries; request turnaround   |
| O5  | **Reduce wastage.** Expiry visibility, FEFO prompting, redistribution signalling.                                                                                             | Expired-unit discard rate                         |
| O6  | **Defensible audit trail.** Who, when, what changed, from what to what, and why.                                                                                              | Audit completeness during inspection drill        |
| O7  | **Preserve existing workflow.** Staff recognise their own process in the software.                                                                                            | Training time to competence; workaround incidence |

### 3.2 Secondary objectives

- Cold-chain compliance evidence suitable for regulatory inspection.
- Operational analytics for planning (donation drives, stock targets).
- Multi-facility readiness without re-architecture.
- Graceful behaviour on unreliable connectivity.

### 3.3 Explicit anti-objectives

- The system **will not** rank or triage patients clinically.
- The system **will not** auto-approve requests.
- The system **will not** expose patient identity to any availability query.
- The system **will not** permit a single individual to both perform and verify
  a safety-critical step.

---

## 4. User categories

### 4.1 Internal — blood bank personnel

| Category                         | Who they are                                         | Primary need                                                                                     |
| -------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **System administrator**         | Platform/IT operator, often not a clinician          | Keep the platform running; manage facilities, accounts, integrations. **No clinical authority.** |
| **Blood bank administrator**     | Facility head / transfusion service manager          | Oversight of the facility; staff and configuration; escalation authority                         |
| **Laboratory scientist**         | Qualified biomedical / medical laboratory scientist  | Perform and record grouping, screening, antibody screen, crossmatch                              |
| **Blood bank officer**           | Technician / assistant; front desk and bench support | Donor registration, donation recording, request intake, preparation                              |
| **Quality officer**              | QA/QC lead                                           | Release authority, quarantine, deviation and non-conformance control, cold-chain review          |
| **Inventory officer**            | Stores / stock controller                            | Physical custody, locations, movements, stock counts, expiry sweeps, transfers                   |
| **Authorised issuing personnel** | Staff on the issue window                            | Final identity check and physical handover of units                                              |
| **Auditor (read-only)**          | Internal or external inspector                       | Read everything, change nothing                                                                  |

### 4.2 External — registered hospitals

| Category                   | Who they are                                             | Primary need                                                                                |
| -------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Hospital administrator** | Transfusion committee lead / lab manager at the hospital | Manage their own hospital's users; see their hospital's request history and performance     |
| **Hospital requester**     | Ward doctor, hospital lab staff, authorised nurse        | Check availability, submit a request for a named patient, track status, acknowledge receipt |

### 4.3 Indirect participants (no login in MVP)

| Category                            | Relationship                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Donor**                           | Subject of record. MVP: no self-service account. Future: appointments and result notification.  |
| **Patient / recipient**             | Subject of record only. Never has an account. PHI handled under strict minimisation.            |
| **Courier / transport**             | Receipt captured by the issuing officer on their behalf in MVP. Future: signed mobile handover. |
| **Regulator / haemovigilance body** | Consumes exported reports. Future: direct interface.                                            |

### 4.4 Facility profiles

The categories above describe people. A second axis describes the **facility**
they work in, because two quite different operations run the same software.

| Profile                             | Collects from donors | Receives units from a supplier | Where its stock comes from                       |
| ----------------------------------- | -------------------- | ------------------------------ | ------------------------------------------------ |
| **Collecting blood bank** (default) | Yes                  | Optionally                     | Its own donors; sometimes imported stock as well |
| **Hospital transfusion laboratory** | No                   | Yes                            | A regional or national blood service             |
| **Collection centre**               | Yes                  | No                             | Its own donors; components prepared elsewhere    |

A hospital transfusion laboratory does not recruit donors, collect, test or
prepare components. Units arrive already tested and released, and its work is
custody, cold chain, compatibility testing, reservation and issue — which is
most of the product's value, minus the first two modules.

Supporting both is a decision with real teeth in the data model: a unit's
**provenance** is an explicit variant, and the release gate differs by
provenance. See [ADR-0009](./adr/0009-unit-provenance.md) and `FR-RCV` below.

Note that this is distinct from the hospital _portal_. A portal hospital is an
external customer of a blood bank, with no login to the internal system. A
hospital transfusion laboratory is a Haemos **facility**, whose staff hold
internal roles — and which may itself serve wards and theatres that are portal
hospitals.

---

## 5. Functional requirements

Requirements are tagged `FR-<domain>-<n>`. Priority: **M** = MVP, **F** = future.
Every group traces to a module in [the Section 2 roadmap](./12-roadmap-section-2.md).

### 5.1 Identity, access and facilities (`FR-IAM`)

| ID        | Requirement                                                                                                                                                      | Pri |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-IAM-01 | The system shall support named individual user accounts. Shared or generic accounts shall not be creatable.                                                      | M   |
| FR-IAM-02 | The system shall authenticate users with a password meeting configured complexity and history rules, hashed with a memory-hard algorithm.                        | M   |
| FR-IAM-03 | The system shall require a second factor (TOTP) for every role holding release, approval, issue or administrative authority.                                     | M   |
| FR-IAM-04 | The system shall assign each user one or more roles, scoped to one or more facilities, with an effective-from/effective-to period.                               | M   |
| FR-IAM-05 | The system shall enforce permissions server-side on every request. Client-side hiding of controls is presentation only and shall never be the enforcement point. | M   |
| FR-IAM-06 | The system shall lock an account after a configured number of consecutive failed authentications and record the event.                                           | M   |
| FR-IAM-07 | The system shall terminate sessions after configured idle and absolute lifetimes, with shorter idle timeouts for shared-workstation roles.                       | M   |
| FR-IAM-08 | The system shall allow an administrator to suspend or deactivate an account immediately, invalidating all of that user's active sessions.                        | M   |
| FR-IAM-09 | The system shall record every authentication attempt, success or failure, with source address and user agent.                                                    | M   |
| FR-IAM-10 | The system shall support multiple facilities, with every operational record owned by exactly one facility and invisible across facility boundaries by default.   | M   |
| FR-IAM-11 | The system shall support federated identity (OIDC/SAML) for institutional single sign-on.                                                                        | F   |
| FR-IAM-12 | The system shall support hardware security keys (WebAuthn) as a second factor.                                                                                   | F   |

### 5.2 Donor management (`FR-DNR`)

| ID        | Requirement                                                                                                                                                                   | Pri |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-DNR-01 | The system shall register a donor with a unique, permanent donor identification number, and shall never reuse a retired number.                                               | M   |
| FR-DNR-02 | The system shall detect probable duplicate donor records on registration using identity attributes and warn the operator, without auto-merging.                               | M   |
| FR-DNR-03 | The system shall record donor demographics, contact details, consent record and consent version.                                                                              | M   |
| FR-DNR-04 | The system shall record the donor's historical ABO/Rh group, clearly distinguished from the group determined for the current donation.                                        | M   |
| FR-DNR-05 | The system shall record pre-donation screening: questionnaire responses, haemoglobin, blood pressure, pulse, temperature, weight.                                             | M   |
| FR-DNR-06 | The system shall record a deferral with reason, category (temporary/permanent), start date and end date, applied by an authorised user.                                       | M   |
| FR-DNR-07 | The system shall block creation of a donation for a donor with an active deferral, and shall require an explicit, reasoned, logged override by an authorised role to proceed. | M   |
| FR-DNR-08 | The system shall enforce the configured minimum inter-donation interval per donation type and warn when it is not met.                                                        | M   |
| FR-DNR-09 | The system shall compute and display donor return-eligibility date.                                                                                                           | M   |
| FR-DNR-10 | The system shall merge duplicate donor records under dual authorisation, preserving both original identifiers as aliases and retaining full history.                          | F   |
| FR-DNR-11 | The system shall provide a donor self-service portal for appointments and eligibility status.                                                                                 | F   |

### 5.3 Donation and collection (`FR-DON`)

| ID        | Requirement                                                                                                                                                                              | Pri |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-DON-01 | The system shall create a donation record with a unique Donation Identification Number (DIN) conforming to the configured labelling standard.                                            | M   |
| FR-DON-02 | The system shall record donation type (whole blood, apheresis platelet, apheresis plasma, double red cell), bag lot, collection start and end times, volume collected, collecting staff. | M   |
| FR-DON-03 | The system shall record adverse donor reactions with severity and management.                                                                                                            | M   |
| FR-DON-04 | The system shall place every new donation in quarantine status by default. Quarantine shall be the only valid initial state.                                                             | M   |
| FR-DON-05 | The system shall link every donation permanently to exactly one donor; this link shall be immutable after creation.                                                                      | M   |
| FR-DON-06 | The system shall support recording a donation as discarded at collection (short draw, clotted, failed venepuncture) with reason.                                                         | M   |
| FR-DON-07 | The system shall support mobile/outreach drive sessions grouping multiple donations under one session record.                                                                            | M   |
| FR-DON-08 | The system shall support offline capture of donation records at a drive, queued for synchronisation on reconnection.                                                                     | F   |

### 5.4 Testing and screening (`FR-TST`)

| ID        | Requirement                                                                                                                                                                                | Pri |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- |
| FR-TST-01 | The system shall record ABO/Rh grouping for every donation, including forward and reverse grouping results.                                                                                | M   |
| FR-TST-02 | The system shall compare the determined group against the donor's historical group and raise a blocking discrepancy requiring resolution before release.                                   | M   |
| FR-TST-03 | The system shall record the configured mandatory infectious-disease marker panel (minimum HIV, HBsAg, HCV, syphilis; malaria where locally mandated) with assay, lot, result and operator. | M   |
| FR-TST-04 | The system shall treat any reactive or indeterminate mandatory marker as a hard block on release, resolvable only by confirmed discard or an authorised, reasoned quality decision.        | M   |
| FR-TST-05 | The system shall record antibody screening results where performed.                                                                                                                        | M   |
| FR-TST-06 | The system shall require that the user who records a test result and the user who verifies it are different individuals, for every result that gates release.                              | M   |
| FR-TST-07 | The system shall prevent any unit from reaching available status while any mandatory test is missing, pending, reactive or indeterminate.                                                  | M   |
| FR-TST-08 | The system shall record the transfusion-transmissible-infection look-back obligations triggered by a newly reactive donor.                                                                 | M   |
| FR-TST-09 | The system shall interface with analyser middleware to import results automatically, retaining manual verification.                                                                        | F   |

### 5.5 Component preparation (`FR-CMP`)

| ID        | Requirement                                                                                                                                                                           | Pri |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-CMP-01 | The system shall create one or more blood units (physical bags) from a donation, each with its own unique bag identifier and product code.                                            | M   |
| FR-CMP-02 | Every unit shall retain an immutable link to its parent donation; a split or pooled unit shall additionally retain a link to its parent unit(s).                                      | M   |
| FR-CMP-03 | The system shall derive each unit's expiry from the product's configured shelf life and the correct anchor date (collection date, or processing date where the standard requires it). | M   |
| FR-CMP-04 | The system shall prevent preparation of a component from a donation that has been discarded or whose mandatory screening is reactive.                                                 | M   |
| FR-CMP-05 | The system shall record processing method, operator, equipment and processing timestamps.                                                                                             | M   |
| FR-CMP-06 | The system shall record irradiation, leucodepletion, washing and volume reduction as modifications that update product code and may shorten expiry.                                   | M   |
| FR-CMP-07 | The system shall support splitting a unit into paediatric aliquots, each with a derived, traceable identifier.                                                                        | M   |
| FR-CMP-08 | The system shall support pooling (pooled platelets, cryoprecipitate) with every contributing donation recorded in the resulting unit's lineage.                                       | F   |

### 5.6 Inventory and cold chain (`FR-INV`)

| ID        | Requirement                                                                                                                                       | Pri |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-INV-01 | The system shall maintain an append-only inventory movement ledger; the current state of a unit shall be reconcilable from that ledger.           | M   |
| FR-INV-02 | The system shall record a storage location for every unit, to the configured granularity (site → room → device → shelf → position).               | M   |
| FR-INV-03 | The system shall support unit status transitions through an explicitly defined state machine and reject any transition not defined in it.         | M   |
| FR-INV-04 | The system shall treat units as expired at the moment of expiry and exclude them from availability.                                               | M   |
| FR-INV-05 | The system shall provide expiry horizon views (expiring today / 3 / 7 / 14 days) per component.                                                   | M   |
| FR-INV-06 | The system shall record temperature readings per storage device, manual or automated, with device identity and timestamp.                         | M   |
| FR-INV-07 | The system shall detect readings outside the device's configured range, raise an excursion, and require review and disposition of affected units. | M   |
| FR-INV-08 | The system shall support stock counts with variance reporting and reasoned reconciliation.                                                        | M   |
| FR-INV-09 | The system shall support quarantine, release from quarantine, and discard with mandatory categorised reason.                                      | M   |
| FR-INV-10 | The system shall require that discard is requested and approved by different users where the configured threshold is exceeded.                    | M   |
| FR-INV-11 | The system shall support inter-facility transfer with despatch and receipt confirmation, where in-transit units are owned by neither facility.    | M   |
| FR-INV-12 | The system shall ingest readings from networked temperature probes/dataloggers automatically.                                                     | F   |

### 5.6a Receipt of external units (`FR-RCV`)

Applies to any facility configured to receive units it did not collect — a
hospital transfusion laboratory always, a collecting blood bank when it imports
stock. See [ADR-0009](./adr/0009-unit-provenance.md).

| ID        | Requirement                                                                                                                                                                                            | Pri |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- |
| FR-RCV-01 | The system shall maintain a register of external blood suppliers, each with a status, and shall record the supplier's ISBT 128 facility code where one exists.                                         | M   |
| FR-RCV-02 | The system shall record each arriving consignment as a receipt carrying the supplier, the despatch reference, the supplier's release documentation reference, and who received it.                     | M   |
| FR-RCV-03 | The system shall record the transport temperature on arrival and an explicit accept/reject assessment of the cold chain; rejection shall require a reason.                                             | M   |
| FR-RCV-04 | The system shall record each received unit against its consignment, retaining the supplier's unit number and product code exactly as printed on the label.                                             | M   |
| FR-RCV-05 | A received unit shall enter the system quarantined, exactly as a unit prepared in house does. No unit shall be created directly into issuable stock.                                                   | M   |
| FR-RCV-06 | The system shall not permit release of a received unit unless its supplier is active, its release documentation is recorded, and its consignment's cold chain was accepted.                            | M   |
| FR-RCV-07 | The system shall support recording a confirmatory ABO/Rh group determined on the unit itself, independently verified, and shall require it before release where the facility is so configured (OD-13). | M   |
| FR-RCV-08 | The system shall block release of any unit whose confirmatory group contradicts its label, regardless of configuration, and shall require investigation.                                               | M   |
| FR-RCV-09 | The person who received a consignment shall not be the person who releases its units.                                                                                                                  | M   |
| FR-RCV-10 | A received unit's provenance shall be immutable, and the reverse trace shall terminate at the supplier, consignment and documentation reference.                                                       | M   |
| FR-RCV-11 | The system shall report received stock and consignment reconciliation by supplier, including declared versus entered unit counts.                                                                      | M   |
| FR-RCV-12 | The system shall exchange consignment data with a supplier's system directly.                                                                                                                          | F   |

### 5.7 Hospital registration and the portal (`FR-HSP`)

| ID        | Requirement                                                                                                                                                  | Pri |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- |
| FR-HSP-01 | The system shall register a hospital with a unique code, licence details, delivery address, contacts and an approval state.                                  | M   |
| FR-HSP-02 | Only a hospital in approved state shall be able to authenticate or transact.                                                                                 | M   |
| FR-HSP-03 | The system shall allow a blood bank administrator to suspend a hospital, immediately blocking new requests while preserving history.                         | M   |
| FR-HSP-04 | The hospital portal shall display **aggregate** availability only: counts by component type and ABO/Rh group, per facility.                                  | M   |
| FR-HSP-05 | The hospital portal shall **never** expose unit identifiers, donor identity, donor demographics, donation dates, test results, or any other hospital's data. | M   |
| FR-HSP-06 | Availability counts shown to hospitals shall exclude quarantined, reserved, expired, in-transit and otherwise non-issuable units.                            | M   |
| FR-HSP-07 | Availability shall be presented as indicative, with a visible freshness timestamp, and shall not constitute a reservation or guarantee.                      | M   |
| FR-HSP-08 | The portal shall allow submission of a request for a named patient, with component, group, quantity, clinical indication, urgency and required-by time.      | M   |
| FR-HSP-09 | The portal shall allow upload of supporting documents (request form, sample label photo, consent) with type and size validation and malware scanning.        | M   |
| FR-HSP-10 | The portal shall show the requesting hospital the status of its own requests only, with a status history timeline.                                           | M   |
| FR-HSP-11 | The portal shall allow the hospital to acknowledge receipt of issued units.                                                                                  | M   |
| FR-HSP-12 | The portal shall allow the hospital to record the transfusion outcome, including any suspected transfusion reaction.                                         | M   |
| FR-HSP-13 | The portal shall allow a hospital administrator to manage their own hospital's users, within a limit set by the blood bank.                                  | M   |
| FR-HSP-14 | The portal shall support a machine-to-machine API for hospital information systems to submit requests directly.                                              | F   |

### 5.8 Requests, reservation and issue (`FR-REQ`)

This is the safety-critical core. Every requirement here is **M**.

| ID        | Requirement                                                                                                                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-REQ-01 | The system shall create a blood request with a unique, human-readable request number, naming the patient, requesting hospital, requesting clinician and one or more requested items.                     |
| FR-REQ-02 | Each request item shall specify component type, ABO/Rh group, quantity and special attributes (irradiated, leucodepleted, CMV-negative, phenotype-matched).                                              |
| FR-REQ-03 | The system shall support urgency levels — routine, urgent, emergency, massive transfusion protocol — each with a configured target response time.                                                        |
| FR-REQ-04 | A request shall progress only through the defined request state machine; invalid transitions shall be rejected.                                                                                          |
| FR-REQ-05 | **Only blood bank personnel shall select the specific unit(s) that fulfil a request.** The hospital shall never select, name or influence the choice of a specific unit.                                 |
| FR-REQ-06 | The system shall record patient sample receipt: sample identifier, collection time, receipt time, acceptance or rejection with reason.                                                                   |
| FR-REQ-07 | The system shall record patient ABO/Rh grouping performed at the blood bank, independent of any group stated by the hospital. A hospital-stated group shall never be treated as authoritative.           |
| FR-REQ-08 | The system shall record compatibility testing (crossmatch) per candidate unit per patient, with method, phases, result and interpretation.                                                               |
| FR-REQ-09 | A compatibility test result shall be recorded by one user and verified by a different user before it can support a reservation.                                                                          |
| FR-REQ-10 | The system shall reserve a specific unit to a specific request and patient, with a configurable expiry; a unit shall hold at most one active reservation at any instant.                                 |
| FR-REQ-11 | The system shall release a reservation on expiry, returning the unit to available, and shall record that release in the ledger.                                                                          |
| FR-REQ-12 | The system shall require authorisation by a user holding issue-authorisation permission before any unit can be issued.                                                                                   |
| FR-REQ-13 | The system shall block issue of any unit that is expired, quarantined, not released, already issued, not reserved to this request, or failing compatibility.                                             |
| FR-REQ-14 | The system shall require a two-person identity check at issue, recorded as two distinct authenticated users.                                                                                             |
| FR-REQ-15 | The system shall support an emergency pathway for uncrossmatched group O units, requiring explicit emergency authorisation, a mandatory reason, and automatic flagging for retrospective quality review. |
| FR-REQ-16 | The system shall record issue details: units, recipient patient, collecting person, destination, transport container, departure time, expected transfusion time.                                         |
| FR-REQ-17 | The system shall support return of an unused issued unit, with assessment against cold-chain criteria, and disposition to either back-to-stock or discard.                                               |
| FR-REQ-18 | The system shall record transfusion outcome and any suspected transfusion reaction, linked to the specific unit(s).                                                                                      |
| FR-REQ-19 | The system shall support cancellation of a request at any pre-issue stage, automatically releasing all associated reservations.                                                                          |
| FR-REQ-20 | The system shall prevent the same user from being both the issuing officer and the independent checker on the same issue.                                                                                |

### 5.9 Traceability and audit (`FR-AUD`)

| ID         | Requirement                                                                                                                                                                                                                                    | Pri |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-AUD-01  | The system shall record an audit entry for every create, update, delete, state transition, authorisation, override, export and authentication event.                                                                                           | M   |
| FR-AUD-02  | Each audit entry shall record actor, role used, facility context, timestamp, action, entity type and identifier, before state, after state, source address and correlation identifier.                                                         | M   |
| FR-AUD-03  | The system shall require a free-text reason for overrides, cancellations, discards, deferral overrides and emergency issues, stored in the audit entry.                                                                                        | M   |
| FR-AUD-04  | Audit entries shall be append-only. No application role, including system administrator, shall be able to update or delete an audit entry through the application.                                                                             | M   |
| FR-AUD-05  | Audit entries shall be tamper-evident by cryptographic chaining, so that removal or alteration of any entry is detectable.                                                                                                                     | M   |
| FR-AUD-06  | The system shall produce a forward trace (donation → every component → every recipient) and a reverse trace (recipient → unit → donation → donor) on demand.                                                                                   | M   |
| FR-AUD-06a | For a unit received from an external supplier, the reverse trace shall terminate at the supplier, consignment and release documentation. Every unit shall appear in the trace regardless of provenance; a unit shall never be silently absent. | M   |
| FR-AUD-07  | The system shall produce a complete, time-ordered lifecycle history for any unit.                                                                                                                                                              | M   |
| FR-AUD-08  | Read access to patient and donor identity shall itself be audited.                                                                                                                                                                             | M   |
| FR-AUD-09  | The system shall export audit records in a tamper-evident package for inspection.                                                                                                                                                              | M   |
| FR-AUD-10  | The system shall support write-once off-host audit replication.                                                                                                                                                                                | F   |

### 5.10 Barcode and labelling (`FR-BAR`)

| ID        | Requirement                                                                                                                                                                       | Pri |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-BAR-01 | Every donor, donation, unit, patient sample, request and storage location shall carry a scannable identifier.                                                                     | M   |
| FR-BAR-02 | The system shall accept input from HID keyboard-wedge scanners with no client installation.                                                                                       | M   |
| FR-BAR-03 | The system shall accept camera-based scanning on mobile devices.                                                                                                                  | M   |
| FR-BAR-04 | The system shall validate every scan against its expected symbology and check digit, and reject a scan of the wrong type for the field in focus.                                  | M   |
| FR-BAR-05 | The system shall require a scan — not typing — to confirm unit identity at issue, with a reasoned, logged manual-entry fallback for damaged labels.                               | M   |
| FR-BAR-06 | The system shall generate printable labels for units, samples and locations.                                                                                                      | M   |
| FR-BAR-07 | The system shall be capable of parsing and producing ISBT 128 structured data, and shall operate on a documented internal scheme where ISBT 128 registration is not yet in place. | M   |
| FR-BAR-08 | The system shall support direct label printing to network thermal printers.                                                                                                       | F   |

### 5.11 Notifications (`FR-NTF`)

| ID        | Requirement                                                                                                                                        | Pri |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| FR-NTF-01 | The system shall notify blood bank staff of new requests, with escalation by urgency.                                                              | M   |
| FR-NTF-02 | The system shall notify a hospital when its request changes state.                                                                                 | M   |
| FR-NTF-03 | The system shall alert on temperature excursions, low-stock thresholds, imminent expiry and reservation expiry.                                    | M   |
| FR-NTF-04 | Notification delivery shall be asynchronous and retried with backoff; delivery failure shall never block or roll back the operational transaction. | M   |
| FR-NTF-05 | Notification content shall contain no patient-identifying information in any channel that leaves the platform's trust boundary (email, SMS).       | M   |
| FR-NTF-06 | The system shall support in-app, email and SMS channels with per-user, per-event-type preferences.                                                 | M   |
| FR-NTF-07 | The system shall escalate unacknowledged emergency notifications to a configured secondary recipient.                                              | F   |

### 5.12 Reporting and analytics (`FR-RPT`)

| ID        | Requirement                                                                                   | Pri |
| --------- | --------------------------------------------------------------------------------------------- | --- |
| FR-RPT-01 | The system shall report current stock by component, group, status and expiry horizon.         | M   |
| FR-RPT-02 | The system shall report donation volume by period, type, site and donor demographic band.     | M   |
| FR-RPT-03 | The system shall report issue volume by hospital, component and urgency.                      | M   |
| FR-RPT-04 | The system shall report wastage by cause, with discard reason breakdown.                      | M   |
| FR-RPT-05 | The system shall report request turnaround time against urgency targets.                      | M   |
| FR-RPT-06 | The system shall report cold-chain compliance and excursion history.                          | M   |
| FR-RPT-07 | The system shall report the crossmatch-to-transfusion ratio.                                  | M   |
| FR-RPT-08 | Every export shall be audited; patient-identifying exports shall require elevated permission. | M   |
| FR-RPT-09 | The system shall forecast shortage risk from historical demand.                               | F   |
| FR-RPT-10 | The system shall produce the statutory haemovigilance return in the required format.          | F   |

---

## 6. Non-functional requirements

### 6.1 Safety and correctness

| ID     | Requirement                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-01 | Safety invariants (§7.5) shall be enforced at the database layer, not only in application code, so that no code path, migration or direct query can violate them.       |
| NFR-02 | All state-changing operations shall be transactional and atomic. No partial state transition shall be observable.                                                       |
| NFR-03 | Concurrent attempts to reserve or issue the same unit shall be serialised; exactly one shall succeed and the others shall fail with a clear, actionable conflict error. |
| NFR-04 | All state-changing endpoints shall be idempotent under client retry, keyed by a client-supplied idempotency key.                                                        |
| NFR-05 | The system shall never silently discard a write. Every rejection shall carry a specific machine-readable error code and a human-readable, actionable message.           |
| NFR-06 | Time shall be stored in UTC with full timezone fidelity and rendered in facility-local time. Expiry comparisons shall use server time, never client time.               |

### 6.2 Security and privacy

| ID     | Requirement                                                                                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-07 | All transport shall be TLS 1.3 (1.2 minimum). Plaintext HTTP shall be redirected, never served.                                                                                                 |
| NFR-08 | Data shall be encrypted at rest at the volume level; directly identifying donor and patient attributes shall additionally be encrypted at the column level with keys held outside the database. |
| NFR-09 | No secret shall appear in source control, container images, logs or error responses. Secrets shall be injected at runtime.                                                                      |
| NFR-10 | Least privilege shall apply to users, service accounts and database roles alike.                                                                                                                |
| NFR-11 | Patient and donor identity shall never be exposed through any unauthenticated or availability-scoped endpoint.                                                                                  |
| NFR-12 | Logs shall be free of PHI. Identifiers in logs shall be surrogate keys, never names, national identifiers or contact details.                                                                   |
| NFR-13 | Facility isolation shall be enforced by database row-level security in addition to application scoping.                                                                                         |
| NFR-14 | Dependencies shall be scanned on every build; builds shall fail on known high or critical vulnerabilities.                                                                                      |
| NFR-15 | Personal data shall be retained per the configured retention schedule; traceability records shall be retained for the statutory minimum (default 30 years, configurable).                       |

### 6.3 Performance

| ID     | Requirement                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------ |
| NFR-16 | Availability queries shall return within 300 ms at p95 under normal load.                                                |
| NFR-17 | Unit lookup by barcode scan shall return within 200 ms at p95 — it is performed at the issue window under time pressure. |
| NFR-18 | Write operations shall complete within 500 ms at p95.                                                                    |
| NFR-19 | A single facility shall support at least 200 concurrent interactive users without degradation.                           |
| NFR-20 | The system shall remain within performance targets at 500,000 units and 5,000,000 inventory movements per facility.      |
| NFR-21 | Report generation exceeding 5 seconds shall run asynchronously with progress indication and notification on completion.  |

### 6.4 Availability and resilience

| ID     | Requirement                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-22 | Target availability 99.5% monthly for internal operations, excluding scheduled maintenance.                                                                            |
| NFR-23 | RPO ≤ 5 minutes. RTO ≤ 4 hours.                                                                                                                                        |
| NFR-24 | Backups shall be verified by automated restore test at least weekly, and by a full documented disaster-recovery drill at least quarterly.                              |
| NFR-25 | A documented, rehearsed paper fallback procedure shall exist for total system unavailability, including the reconciliation process for re-entering records afterwards. |
| NFR-26 | Degraded connectivity shall not block read-only reference work; critical read views shall be cached client-side with an explicit staleness indicator.                  |
| NFR-27 | No safety-critical write (release, reservation, issue) shall be permitted offline in the MVP. The authoritative check requires the server.                             |

### 6.5 Usability and operations

| ID     | Requirement                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-28 | High-frequency workflows (scan unit, confirm issue) shall be completable by keyboard and scanner alone, without a mouse.                                               |
| NFR-29 | The interface shall be legible in cold-room and low-light conditions: minimum 16 px body text, WCAG 2.2 AA contrast, and no reliance on colour alone to convey status. |
| NFR-30 | Destructive and irreversible actions shall require explicit confirmation naming the specific entity affected.                                                          |
| NFR-31 | The system shall be navigable by keyboard and compatible with screen readers to WCAG 2.2 AA.                                                                           |
| NFR-32 | The interface shall support localisation, including date, number and name-order conventions.                                                                           |
| NFR-33 | Every deployment shall be reversible, with forward-only, backward-compatible database migrations.                                                                      |
| NFR-34 | The system shall emit structured logs, metrics and traces sufficient to diagnose a failed issue attempt without reproducing it.                                        |

### 6.6 Maintainability

| ID     | Requirement                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| NFR-35 | Business rules shall reside in a testable domain layer, not in HTTP handlers, database triggers alone, or UI components.             |
| NFR-36 | Every safety invariant shall have an automated test proving it cannot be violated, including under concurrency.                      |
| NFR-37 | The API contract shall be published as OpenAPI generated from the same schemas used for runtime validation, so the two cannot drift. |
| NFR-38 | Shared types shall be defined once and consumed by both server and clients.                                                          |

---

## 7. Core workflows

### 7.1 Donation to available stock

```
Donor arrives
  → identity verified (scan donor card / search)
  → eligibility checked (deferrals, interval, questionnaire, vitals)
      ↳ deferred → deferral recorded → donor informed → END
  → consent captured (version recorded)
  → donation created, DIN assigned, label printed and scanned back to confirm
  → collection performed; volume, times, staff, adverse reaction recorded
  → donation enters QUARANTINE (mandatory initial state)
  → component preparation: 1..n units created, each labelled and linked to donation
  → laboratory testing: ABO/Rh (forward + reverse), mandatory marker panel, antibody screen
      ↳ any reactive / indeterminate / discrepant → BLOCKED
            → quality review → discard (with reason) or documented resolution
  → results recorded by scientist, verified by a DIFFERENT user
  → quality officer reviews and RELEASES the unit
  → unit status AVAILABLE, placed in storage location (scanned)
```

**Gate.** The transition to `available` is the single most important gate in the
product. It requires: all mandatory tests present, none reactive or
indeterminate, no group discrepancy, label verified, not expired, and an explicit
release action by a user holding `unit:release` who is not the user who recorded
the results.

### 7.2 Hospital request to issue

```
Hospital requester logs in
  → views AGGREGATE availability (counts only; no unit identity, no PHI)
  → submits request: patient, component, group, quantity, indication, urgency, required-by
  → documents uploaded if required
  → request = SUBMITTED; staff notified (escalated by urgency)

Blood bank officer
  → reviews and accepts, or rejects with reason, or queries
  → patient sample received and checked against the request (scan)
      ↳ sample mismatch / unlabelled / inadequate → REJECTED with reason → hospital notified
  → patient ABO/Rh determined AT THE BLOOD BANK (hospital-stated group never authoritative)

Laboratory scientist
  → selects candidate units  ← BLOOD BANK DECISION ONLY
  → performs crossmatch per candidate unit
  → records result; a DIFFERENT user verifies it
      ↳ incompatible → select alternative units → repeat
  → compatible units RESERVED to this request (time-limited, one active reservation per unit)

Authorised approver (bb_admin / quality_officer)
  → authorises issue

Issuing officer + independent checker (two distinct users)
  → scan each unit; system re-validates EVERY gate at the moment of issue
  → identity check against patient and request
  → units ISSUED; transport details recorded
  → hospital notified

Hospital
  → acknowledges receipt
  → records transfusion outcome, or returns unused units, or reports a reaction
```

**Gate.** At the moment of issue the system re-validates every precondition from
scratch. It does not trust an earlier check, because time has passed and the
world may have changed — expiry crossed, recall raised, excursion detected.

### 7.3 Emergency / massive transfusion

```
Hospital declares EMERGENCY or MTP
  → request flagged; highest-priority notification to on-call staff
  → emergency-authorised user may release group O units UNCROSSMATCHED
      - mandatory structured reason
      - emergency authorisation recorded against a named individual
      - automatically flagged for retrospective quality review
  → crossmatch performed retrospectively on the sample
  → if retrospective crossmatch is incompatible → immediate alert to the hospital
      and to quality; incident opened
```

This pathway exists because refusing to model it would push staff off-system at
the exact moment traceability matters most.

### 7.4 Cold chain

```
Temperature recorded (manual entry or device feed)
  → compared to the device's configured acceptable range
  → within range → logged → END
  → out of range → EXCURSION raised
      → affected units identified by storage location and dwell time
      → units auto-quarantined pending disposition
      → quality officer reviews: return to stock, or discard with reason
      → disposition recorded against each affected unit
      → excursion closed with root cause
```

### 7.5 Safety invariants

These hold at all times and are enforced in the database as well as the
application. They are the acceptance criteria for the whole product.

| #     | Invariant                                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| SI-1  | A unit cannot be `available` unless every mandatory test is complete, non-reactive and non-discrepant, and an explicit release has been recorded. |
| SI-2  | A unit cannot be issued if expired at the instant of issue.                                                                                       |
| SI-3  | A unit cannot hold more than one active reservation.                                                                                              |
| SI-4  | A unit cannot be issued to a patient other than the one it is reserved for, except through the emergency pathway.                                 |
| SI-5  | A unit cannot be issued more than once unless it was first returned to stock through the documented return process.                               |
| SI-6  | A test result recorder and its verifier must be different users.                                                                                  |
| SI-7  | An issuing officer and the independent checker must be different users.                                                                           |
| SI-8  | A donation always has exactly one donor, and the link is immutable.                                                                               |
| SI-9  | A component always has exactly one parent donation, and the link is immutable.                                                                    |
| SI-10 | Every status change appears in the append-only movement ledger and the audit log.                                                                 |
| SI-11 | A unit belongs to exactly one facility at a time; in transit it is owned by neither sender nor receiver.                                          |
| SI-12 | No availability-scoped response ever contains patient or donor identity.                                                                          |

---

## 8. System boundaries

### 8.1 Inside the boundary

Donor and donation records; component preparation and labelling; transfusion-
service testing records; unit inventory, custody and cold chain; hospital
registration; requests, compatibility testing, reservation and issue;
traceability and audit; operational analytics; internal notifications.

### 8.2 Outside the boundary

| Outside                                                        | Rationale                                                                                           |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Hospital EMR / patient clinical record                         | Different custodian, different regulatory regime. We hold a transfusion-scoped patient record only. |
| Bedside transfusion administration                             | Hospital's clinical responsibility. We record the reported outcome.                                 |
| Billing, claims, revenue cycle                                 | Separate domain; integrate later if required.                                                       |
| General laboratory LIS (chemistry, haematology, microbiology)  | Different domain. We hold transfusion-relevant testing only.                                        |
| Donor recruitment marketing                                    | Not clinical. Future, low priority.                                                                 |
| Statutory haemovigilance submission system                     | We export to it; we do not replace it.                                                              |
| Clinical decision support / transfusion-appropriateness advice | Deliberately excluded. See §1.2.                                                                    |

### 8.3 Interfaces at the boundary

| Interface                             | Direction | MVP                                                    |
| ------------------------------------- | --------- | ------------------------------------------------------ |
| Hospital portal (web)                 | In        | Yes                                                    |
| Hospital HIS API (machine-to-machine) | In        | No                                                     |
| Analyser / middleware result import   | In        | No                                                     |
| Networked temperature dataloggers     | In        | No                                                     |
| Email (SMTP)                          | Out       | Yes                                                    |
| SMS gateway                           | Out       | Yes                                                    |
| Label printers                        | Out       | Yes (client-side print; direct network printing later) |
| Regulatory export                     | Out       | Yes (file export)                                      |
| National donor deferral registry      | Both      | No                                                     |

### 8.4 Trust boundaries

```
┌─ Public internet ───────────────────────────────────────────────┐
│                                                                  │
│  ┌─ Hospital portal (browser) ─┐   ┌─ Internal app (browser) ─┐  │
│  │ UNTRUSTED                   │   │ UNTRUSTED                │  │
│  └──────────────┬──────────────┘   └─────────────┬────────────┘  │
└─────────────────┼────────────────────────────────┼───────────────┘
                  │  TLS 1.3                       │  TLS 1.3
┌─────────────────▼────────────────────────────────▼───────────────┐
│ Edge: TLS termination, WAF, rate limiting                         │
├───────────────────────────────────────────────────────────────────┤
│ API — the ONLY writer to the database                             │
│   authn → authz → facility scoping → validation → domain → audit  │
├───────────────────────────────────────────────────────────────────┤
│ PostgreSQL (RLS)   Object store   Redis/queue   Outbox worker     │
│ TRUSTED — never reachable from the internet                       │
└───────────────────────────────────────────────────────────────────┘
```

Hospital traffic and internal traffic terminate at the same API but are separated
by distinct audiences in the access token, distinct permission sets, distinct
rate limits and distinct route groups. A hospital token presented to an internal
route is rejected on audience before any authorisation logic runs.

---

## 9. MVP versus future

### 9.1 MVP (Sections 1–8)

- Facilities, users, roles, permissions, authentication with MFA, audit.
- Donor registration, deferrals, eligibility.
- Donation recording and quarantine.
- Mandatory testing and release gating.
- Component preparation, labelling, expiry.
- Inventory, locations, movements, stock counts, cold chain, discard.
- Receipt of units from external suppliers: supplier register, consignment
  cold chain, confirmatory grouping, provenance-aware release.
- Hospital registration and approval.
- Hospital portal: aggregate availability, request submission, status, receipt acknowledgement.
- Request lifecycle, patient grouping, crossmatch, reservation, authorisation, issue, return.
- Emergency issue pathway.
- Barcode scan and label generation.
- Core operational reports.
- Notifications (in-app, email, SMS).
- Full traceability in both directions.

### 9.2 Deferred

| Capability                               | Why deferred                                  |
| ---------------------------------------- | --------------------------------------------- |
| Donor self-service portal                | Not on the critical path to safe issue        |
| Hospital HIS machine-to-machine API      | Needs a stable public contract first          |
| Analyser middleware integration          | Site-specific; needs a reference installation |
| Automated temperature probe ingestion    | Hardware procurement dependency               |
| Offline-capable mobile drive capture     | Needs the sync/conflict model proven first    |
| Native mobile applications               | PWA is sufficient for MVP                     |
| Predictive demand forecasting            | Needs ≥12 months of real data                 |
| Inter-facility network optimisation      | Needs more than one live facility             |
| Statutory haemovigilance auto-submission | Needs the regulator's current spec            |
| Pooled component production              | Lower volume; modelled but not implemented    |
| Donor record merge                       | Needs the dual-authorisation workflow built   |

### 9.3 Success metrics

| Metric                               | Baseline (paper) | 6-month target |
| ------------------------------------ | ---------------- | -------------- |
| Time to locate a specific unit       | 5–15 min         | < 10 s         |
| Full look-back trace                 | 1–3 days         | < 1 min        |
| Inbound availability telephone calls | ~40/day          | < 10/day       |
| Expired-unit wastage                 | 8–12%            | < 5%           |
| Request turnaround (routine)         | 2–4 h            | < 90 min       |
| Stock count variance                 | 3–7%             | < 1%           |
| Safety-gate violations               | unmeasurable     | 0              |
| Audit completeness at inspection     | partial          | 100%           |

---

## 10. Assumptions, constraints and dependencies

### 10.1 Assumptions

1. Each facility has at least intermittent internet connectivity; the LAN is reliable.
2. Staff have individual accounts and will not share credentials — enforced by
   policy, MFA and audit, not merely assumed.
3. Hospitals can provide a correctly labelled patient sample for crossmatch.
4. Thermal label printers and handheld scanners are available at each facility.
5. The facility's existing SOPs are documented and can be mapped to the system.

### 10.2 Constraints

1. Existing physical workflow is authoritative; the software adapts to it.
2. Regulatory record retention is long (default 30 years) — the data model and
   archival strategy must assume decades, not years.
3. Power and network interruptions are expected; the system must fail safe and
   never leave a unit in an indeterminate state.
4. On-premises or regional deployment may be mandated by data residency rules.
5. No clinical decision-making may be automated.

### 10.3 Dependencies

1. ISBT 128 registration (ICCBBA facility code) — see
   [open decision OD-02](./11-open-architectural-decisions.md).
2. The applicable national blood transfusion service standards.
3. SMS gateway contract.
4. Confirmation of the mandatory infectious-disease marker panel for the jurisdiction.

---

## 11. Traceability of requirements to roadmap

| Requirement group | Section 2 module                                            |
| ----------------- | ----------------------------------------------------------- |
| FR-IAM            | M1 Identity & Access                                        |
| FR-DNR, FR-DON    | M2 Donor & Donation                                         |
| FR-TST, FR-CMP    | M3 Testing & Components                                     |
| FR-INV, FR-BAR    | M4 Inventory & Cold Chain                                   |
| FR-RCV            | M4 Inventory & Cold Chain (external receipt)                |
| FR-HSP            | M5 Hospital Portal                                          |
| FR-REQ            | M6 Request → Issue                                          |
| FR-AUD            | M7 Traceability & Audit (cross-cutting, built in Section 1) |
| FR-NTF            | M8 Notifications                                            |
| FR-RPT            | M9 Reporting                                                |
