# ADR-0006 — Append-only, hash-chained audit written inside the business transaction

**Status:** Accepted
**Date:** 2026-11-21
**Related:** FR-AUD-01 … FR-AUD-10, NFR-15

## Context

The audit trail is the evidence that the blood bank did what it says it did. It
is read by inspectors, by internal investigations after a transfusion reaction,
and by whoever has to explain a near-miss.

Three properties are needed, and each is routinely absent in real systems:

1. **Completeness.** A change must not be able to commit without its audit
   entry.
2. **Integrity.** Alteration or deletion must be _detectable_, not merely
   forbidden by policy.
3. **Longevity.** Retention is measured in decades, so the mechanism must
   survive the table growing to hundreds of millions of rows.

The threat here is not an external attacker. It is someone inside the
organisation who made a mistake and would prefer the record said otherwise.

## Decision

### 1. Written inside the same transaction

The service layer's transaction helper emits the audit entry in the same
transaction as the change:

```ts
await withAudit(ctx, { action: 'unit.release', entity: 'blood_unit', entityId }, async (tx) => {
  /* the change */
});
```

Because they share the transaction, **a change cannot commit without its audit
entry.** They commit together or roll back together.

No fire-and-forget. No message queue. No eventual consistency on the record of
who did what.

### 2. Append-only, with two independent barriers

| Barrier | Mechanism                                                           |
| ------- | ------------------------------------------------------------------- |
| Trigger | `BEFORE UPDATE OR DELETE` raises an exception with SQLSTATE `42501` |
| Grant   | `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM haemos_app`     |

The trigger gives a clear error. The revoke holds even if someone drops the
trigger. Two barriers, because one barrier is a barrier you can remove.

### 3. Hash-chained

```
entry_hash = SHA256(prev_hash || canonical_json(entry))
```

Chained per facility, with `chain_position` allocated under a per-facility
advisory lock so the chain has no gaps and no two entries share a position.
Removing or altering any entry breaks the chain at that point.

Verified by a scheduled job and on demand via `audit:verify`.

### 4. Read-restricted from infrastructure

**`system_admin` cannot read this table.** They hold `audit:verify`, which
returns a pass/fail and a chain position — not content.

This is the decision most likely to be questioned, so: the party with
infrastructure access must not be able to read, and therefore curate, the record
of their own actions. An administrator who can read the audit log knows exactly
which entries would incriminate them.

### 5. PHI-free diffs

`changes` records _that_ a field changed, with a redaction marker for
PHI-bearing fields — never the value. The audit log is read by more people, in
more contexts, than the clinical record is.

### 6. Partitioned monthly

Retention is 30 years. Closed partitions are exported, compressed, checksummed
and moved to write-once storage **with the hash chain intact**, so integrity
remains verifiable for a period no longer in the primary database.

A `DEFAULT` partition exists as a safety net: a missing partition must never
cause an audit write to fail, because losing an entry is worse than misfiling
one.

## Consequences

**Good.** Completeness is structural rather than aspirational. Tampering is
detectable. The administrator/auditor separation is real. The table stays
operable at decade scale. An inspection can be satisfied from the system itself.

**Bad, and accepted:**

- **Write amplification.** Every change writes an audit row. Measured and
  acceptable; the audit insert is a single append to a partition with no updates.
- **A corrective entry rather than an edit.** A mis-keyed audit reason cannot be
  fixed; a new entry explains it. Correct, and occasionally frustrating.
- **Chain position allocation is a serialisation point** per facility, via an
  advisory lock. Acceptable at this write volume; if it ever matters, the chain
  can be partitioned more finely.
- **Hashing is in the application, not the database.** Deliberate: it avoids
  requiring `pgcrypto` and keeps the canonical serialisation in one testable
  place. The cost is that the database cannot verify the chain alone, so
  verification runs as an application job.
- **`system_admin` being unable to read audit will surprise someone.** It will
  be reported as a bug. It is not.

## Alternatives considered

- **Audit after commit, asynchronously.** Rejected: the window between commit
  and audit is a window in which a change exists with no record. In a 30-year
  traceability obligation, that is unacceptable — and it fails silently, which
  is worse.
- **Database triggers writing audit automatically.** Tempting, and rejected: a
  trigger cannot know the _business_ action (`unit.release` versus a plain
  `UPDATE`), the correlation id, the role in use, or the reason. It would
  produce a technically complete log that is operationally useless.
- **An external append-only log service.** Rejected for MVP: a second system to
  operate and keep consistent, and a network partition between the two
  reintroduces the completeness gap. The partition-and-archive approach gets
  most of the benefit. Off-host write-once replication remains as FR-AUD-10.
- **Signing each entry with a key.** Stronger than hashing against an attacker
  who can rewrite the whole chain. Rejected for now because it needs key
  management (OD-10) and the chain plus write-once archival addresses the
  realistic insider threat. Revisit once a KMS exists.
