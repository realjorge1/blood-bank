# Backup and Recovery

**Version:** 1.0.0
**Last updated:** 2026-11-21

---

## 1. Targets

| Target                 | Value                    | Meaning in practice                                       |
| ---------------------- | ------------------------ | --------------------------------------------------------- |
| **RPO**                | ≤ 5 minutes              | At most five minutes of recorded work can be lost         |
| **RTO**                | ≤ 4 hours                | Service restored within four hours of a declared disaster |
| Availability           | 99.5% monthly            | ~3.6 hours unplanned downtime per month                   |
| Verification           | Weekly automated restore | Plus a quarterly full drill                               |
| Traceability retention | 30 years (configurable)  | Statutory                                                 |

RPO is 5 minutes rather than zero because synchronous replication across sites
needs a link quality this deployment environment cannot assume. The gap is
covered operationally: during an outage staff use the documented paper
procedure, and those records are re-entered afterwards through a back-entry
workflow that marks them as retrospectively entered.

---

## 2. What is backed up

| Asset               | Mechanism                             | Frequency              | Retention                      |
| ------------------- | ------------------------------------- | ---------------------- | ------------------------------ |
| PostgreSQL          | WAL archiving (continuous)            | ≈ every 5 min or 16 MB | 35 days of PITR                |
| PostgreSQL          | Full base backup (pgBackRest)         | Nightly 01:00          | 30 daily, 12 monthly, 7 annual |
| PostgreSQL          | Differential                          | Every 6 hours          | 7 days                         |
| Object storage      | MinIO bucket replication + versioning | Continuous             | 90 days of versions            |
| Audit archive       | Closed monthly partitions, compressed | Monthly                | 30 years, write-once           |
| Configuration       | Git                                   | Per commit             | Indefinite                     |
| **Encryption keys** | **Out-of-band escrow**                | On change              | See §7                         |

### Why the audit archive is separate

`audit_logs` is partitioned monthly. A closed partition is exported, compressed,
checksummed and moved to write-once storage **with its hash chain intact**, so
the chain remains verifiable across the boundary. That keeps the live table small
while satisfying a 30-year obligation, and it means an inspection can verify
integrity of a period that is no longer in the primary database.

---

## 3. Replication

```
                    ┌──────────────────────┐
                    │  primary (read/write)│
                    └──────┬───────┬───────┘
         streaming         │       │        WAL archive
    ┌───────────────────── ┘       └────────────────────┐
    ▼                                                   ▼
┌──────────────┐                              ┌──────────────────┐
│ hot standby  │                              │   pgBackRest     │
│ (same site)  │                              │   repository     │
│ lag monitored│                              └────────┬─────────┘
└──────────────┘                                       │ encrypted
                                                       ▼
                                              ┌──────────────────┐
                                              │ offsite / offline│
                                              └──────────────────┘
```

The standby exists for fast recovery from a host failure, which is the common
case. The offsite encrypted copy exists for the uncommon case — fire, theft,
ransomware — and must be genuinely offline or immutable, because an online
backup an attacker can reach is not a ransomware backup.

**Monitored:** replication lag, WAL archive success, backup completion, and
restore-test outcome. A backup that silently stopped three weeks ago is the
classic failure, so the _absence_ of a successful backup must alert, not just a
failure.

---

## 4. Verification

> A backup that has never been restored is not a backup.

| Test                 | Frequency         | Checks                                                                 |
| -------------------- | ----------------- | ---------------------------------------------------------------------- |
| Automated restore    | Weekly            | Restore the latest full to a scratch instance; run integrity checks    |
| Integrity checks     | With each restore | Row counts, FK integrity, audit chain verification, invariant probes   |
| PITR spot-check      | Monthly           | Restore to a random point in the last 7 days                           |
| **Full DR drill**    | Quarterly         | Rehearse §6 end to end, timed, with the staff who would actually do it |
| Paper fallback drill | Quarterly         | Rehearse NFR-25 with bench staff                                       |

The weekly restore test runs the same invariant probe suite as
`npm run db:verify` against the restored database. That answers the question
that matters: not "did the files copy?" but "would the restored system still
refuse to issue an expired unit?"

---

## 5. Recovery scenarios

### 5.1 A single row or table corrupted by application error

**RTO: minutes.** Do **not** restore the database.

The ledgers are append-only and the audit log holds before/after state. Correct
forward: a new, reasoned, audited correction, with the original preserved.
Restoring would discard everyone else's work since the error.

### 5.2 Primary host failure

**RTO: ~15 minutes. RPO: ~0.**

1. Confirm the primary is genuinely down (avoid split brain).
2. Promote the standby.
3. Repoint the application; it is stateless.
4. Rebuild a new standby from the promoted primary.

### 5.3 Data loss needing point-in-time recovery

**RTO: 1–3 hours depending on size. RPO: ≤ 5 minutes.**

1. Identify the target time from the audit log — this is what it is for.
2. Restore the most recent base backup to a **new** instance.
3. Replay WAL to just before the target time.
4. **Verify on the new instance before cutting over**: row counts, audit chain,
   invariant probes.
5. Cut over. Record the exact RPO gap.
6. Reconcile the gap from paper records through the back-entry workflow.

### 5.4 Total site loss

**RTO: ≤ 4 hours.**

1. Declare the disaster; start the paper procedure at the bench immediately.
2. Provision infrastructure at the recovery site.
3. Retrieve the offsite backup and the escrowed encryption keys (§7).
4. Restore, replay WAL, verify.
5. Restore the object store from replication.
6. Verify: counts, FK integrity, audit chain, invariant probes.
7. Cut over DNS.
8. Reconcile the paper period.

### 5.5 Ransomware

1. Isolate. Do not restore into a compromised network.
2. Use the **offline/immutable** copy, not the online repository.
3. Restore to clean infrastructure.
4. Rotate every credential and every key.
5. Verify the audit chain across the whole period — this is the mechanism for
   detecting whether records were altered before encryption.
6. Report per the data protection obligations of OD-01.

### 5.6 A failed migration

**RTO: minutes.** Each migration runs in one transaction, so a failing migration
rolls itself back. If a _successful_ migration turns out to be wrong:

- Prefer a corrective forward migration (migrations are forward-only).
- Only if data is irrecoverably wrong, restore the pre-migration snapshot taken
  by the deployment process, accepting the loss of work since.

---

## 6. The disaster recovery runbook

Kept current, printed, and stored **physically at the facility** — a runbook
only available in the system it is recovering is not a runbook.

1. **Declare.** Who can declare; who to notify; start the paper procedure.
2. **Assess.** What is lost; what is the last good backup; what is the RPO gap.
3. **Decide.** Promote the standby, or PITR, or full site recovery.
4. **Retrieve.** Backup _and_ escrowed keys. Both custodians contactable.
5. **Restore.** Follow the matching scenario above.
6. **Verify.** Counts, FK integrity, audit chain, invariant probes. **Before**
   cutover, not after.
7. **Cut over.** Repoint, smoke test, confirm with a bench user.
8. **Reconcile.** Re-enter the paper period, flagged as retrospective.
9. **Review.** Written post-incident report; actual RTO/RPO against target.

### Contacts the runbook must carry

Database administrator; infrastructure owner; **both key custodians**; the blood
bank medical director; the quality manager; the regulator's notification contact.

---

## 7. Encryption key recovery — the most dangerous gap

Donor and patient identifying attributes are encrypted with keys held
**outside** the database (NFR-08). That is deliberate: a stolen backup does not
disclose identities.

The consequence must be stated plainly:

> **Restoring the database without `PHI_ENCRYPTION_KEY_B64` recovers every
> operational record — units, donations, movements, the audit trail — but every
> donor and patient name is permanently unreadable.**

This is the only recoverable-looking-but-unrecoverable failure in the system.

### Required before go-live

1. Keys escrowed with **at least two independent custodians**.
2. Escrow stored separately from the backups. Keys in the same vault as the
   encrypted data defeat the purpose.
3. A written, **rehearsed** retrieval procedure, exercised in the quarterly
   drill.
4. A rotation plan with a tested re-encryption migration.
5. Custodian contact details in the printed runbook.

Tracked as [OD-10](./11-open-architectural-decisions.md), flagged as the item
that should not wait.

---

## 8. The paper fallback (NFR-25)

The system will be unavailable at some point. Blood banking cannot stop.

| Element              | Requirement                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Pre-printed forms    | Donation, issue, temperature log. Stocked at the bench, not in a drawer somewhere              |
| Issue log            | Unit number, patient, date/time, issuer, checker — the two-person check still applies on paper |
| Temperature log      | Manual readings at the configured interval                                                     |
| Crossmatch worksheet | Full manual record                                                                             |
| Re-entry             | A back-entry workflow marking records as retrospectively entered, with the paper reference     |
| Reconciliation       | Every paper record accounted for before the fallback is closed                                 |
| Rehearsal            | Quarterly, with the staff who would use it                                                     |

The back-entry workflow is a real feature, not an afterthought: records entered
retrospectively are flagged as such, carry the paper reference, and are
distinguishable in the audit trail from records captured live. An inspector will
ask.

---

## 9. Pre-deployment snapshot

Every deployment that includes a migration takes a snapshot first, automatically,
and refuses to proceed if the snapshot fails. That snapshot is the rollback path
for §5.6, and it is the reason forward-only migrations are acceptable.

---

## 10. Responsibilities

| Task                       | Frequency         | Owner                                 |
| -------------------------- | ----------------- | ------------------------------------- |
| Confirm backup success     | Daily             | Infrastructure                        |
| Check replication lag      | Daily (monitored) | Infrastructure                        |
| Automated restore test     | Weekly            | Automated; reviewed by infrastructure |
| PITR spot-check            | Monthly           | Database administrator                |
| Full DR drill              | Quarterly         | Infrastructure + quality              |
| Paper fallback drill       | Quarterly         | Quality + bench staff                 |
| Key escrow review          | Quarterly         | Information governance                |
| Runbook review and reprint | Twice yearly      | Quality                               |
| Retention policy review    | Annually          | Quality + legal                       |

---

## 11. What is explicitly not covered yet

| Gap                                                 | Depends on                                    |
| --------------------------------------------------- | --------------------------------------------- |
| Concrete hosting, hardware and replication topology | [OD-03](./11-open-architectural-decisions.md) |
| Statutory retention period                          | [OD-01](./11-open-architectural-decisions.md) |
| Whether a KMS/HSM is adopted                        | [OD-10](./11-open-architectural-decisions.md) |
| Regulator notification thresholds                   | [OD-01](./11-open-architectural-decisions.md) |

The procedures above are correct in structure and will not need redesigning once
those are settled; they need concrete hostnames, schedules and contacts.
