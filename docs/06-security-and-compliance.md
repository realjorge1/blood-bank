# Security and Compliance

**Version:** 1.0.0
**Last updated:** 2026-11-21

---

## 1. What we are protecting, and from whom

| Asset                                    | Sensitivity                                | Realistic threat                                                                 |
| ---------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| Donor identity                           | High (PII, and health data by implication) | Curiosity, insurance or employment discrimination, stigma from a reactive marker |
| Patient identity and transfusion history | High (PHI)                                 | Curiosity, blackmail, insurance                                                  |
| Inventory state                          | Medium                                     | Diversion of stock; competitive pressure between hospitals                       |
| Test results                             | High                                       | A reactive marker disclosed is a life-altering disclosure                        |
| Audit log                                | High integrity need                        | Someone covering up an error                                                     |
| The release and issue gates              | **Safety-critical**                        | Pressure to bypass under time pressure                                           |

The threats that matter most here are not exotic. In order of likelihood:

1. **A curious insider** looking up a neighbour, a colleague or a public figure.
2. **Pressure to bypass a control** when a patient is bleeding and the second
   checker is on a break.
3. **A shared or borrowed login**, because the software made the correct path
   too slow.
4. **A lost or stolen laptop** with a live session.
5. **Credential stuffing** against the internet-facing portal.
6. **A backup tape or disk** leaving the building.

Each control below is aimed at one of those, not at an abstract attacker.

---

## 2. The insider problem

This is the hardest and most likely threat, and most of the design responds to
it.

| Control                                                 | Effect                                                         |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| Reading identity is its own permission (`:identity`)    | Operational work does not require seeing names                 |
| Identity reads are **audited** (FR-AUD-08)              | A lookup leaves a trace, which is the main deterrent           |
| `system_admin` cannot read patient or donor identity    | The person with database access has no application route to it |
| `system_admin` cannot read the audit log                | They cannot curate the record of their own actions             |
| Column-level encryption with keys outside the database  | Direct SQL access does not yield names                         |
| Break-glass elevation is time-boxed and raises a review | Emergency access exists but is never quiet                     |
| Facility and hospital isolation via RLS                 | Scope is narrow by default                                     |

The deliberate asymmetry: **the infrastructure administrator and the clinical
authority are different people, and neither can become the other through the
application.** A system administrator keeps the platform running; they cannot
release a unit, authorise an issue, read a patient's name, or read the audit
log. That is enforced in the role catalogue, asserted by test, and backed by
four separate database roles.

---

## 3. The bypass-under-pressure problem

A control that cannot be satisfied in practice gets bypassed, and then the
record is lost at exactly the moment it matters. The response is to make the
legitimate path fast and the bypass loud rather than impossible:

- `issuance:check` is granted widely, so the second checker can be _whoever
  qualified is there_. It is easy to satisfy legitimately and impossible to
  satisfy alone (`checked_by <> issued_by`).
- The emergency uncrossmatched pathway **exists**, because refusing to model it
  would push staff off-system when traceability matters most. It requires a
  named authoriser and a substantive reason, and it raises a quality review.
- `single_operator_mode` exists, is disabled by default, can never cover the
  release gate or the issue check, and raises a review on every use. See
  [OD-06](./11-open-architectural-decisions.md).
- Manual identifier entry is permitted for a damaged label, with a reason, and
  flagged for review.

---

## 4. Authentication

| Element                | Decision                                                          | Rationale                                                                             |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Hashing                | Argon2id, m=64 MiB, t=3, p=4                                      | Memory-hard; resists GPU attack                                                       |
| Policy                 | ≥12 characters, breach-list checked, 5-generation history         | Length over composition rules                                                         |
| **No forced rotation** | Deliberate                                                        | Forced rotation produces `Password1!`, `Password2!`. Rotate on evidence of compromise |
| Second factor          | TOTP, mandatory for every privileged role                         | WebAuthn later (FR-IAM-12)                                                            |
| TOTP replay            | `mfa_credentials.last_counter`                                    | A captured code cannot be reused                                                      |
| Access token           | JWT, Ed25519, 15 minutes, memory only                             | Short enough that theft has a small window                                            |
| Refresh token          | Opaque 256-bit, SHA-256 hashed at rest, rotating, httpOnly cookie | JavaScript cannot read it                                                             |
| Reuse detection        | A replayed refresh token revokes the whole family and alerts      | Detects theft rather than merely surviving it                                         |
| Session check          | Every request, against the database                               | Deactivation is immediate (FR-IAM-08)                                                 |
| Lockout                | 5 failures, 15-minute lock, exponential                           | Audited                                                                               |

### Why permissions are in the token

Embedding permissions avoids a lookup per request. The cost is up to 15 minutes
of staleness after a permission change. That is mitigated — not ignored — by
`users.permissions_version`: any role change bumps it, and a token minted with
the old value is rejected on its next use.

Sessions are **not** treated this way. The session row is checked on every
single request, so deactivating an account takes effect at once.

---

## 5. Authorisation — four independent layers

All four must fail for a bypass:

| Layer                  | Mechanism                                            | Fails how                                                         |
| ---------------------- | ---------------------------------------------------- | ----------------------------------------------------------------- |
| 1. Token audience      | `aud` claim checked before anything else             | Hospital token on an internal route is rejected pre-authorisation |
| 2. Route scope         | Disjoint Fastify plugin scopes                       | An internal handler is not registered under `/portal`             |
| 3. Declared permission | `authorize()` preHandler on every route              | A route with no declaration aborts boot                           |
| 4. Row-level security  | PostgreSQL policies on `facility_id` / `hospital_id` | A query missing its predicate returns nothing                     |

Layer 4 is the one that catches programmer error. A repository method that
forgets `WHERE facility_id = $1` returns an empty set rather than another
facility's data.

---

## 6. Data protection

### 6.1 At rest

| Layer        | Control                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| Volume       | Full-disk / volume encryption                                             |
| Column       | Donor and patient identifying attributes encrypted by the application     |
| Keys         | Held **outside** the database, injected at runtime                        |
| Search       | Deterministic blind indexes (HMAC), so lookup never puts plaintext in SQL |
| Backups      | AES-256, independent key custody, offsite copy                            |
| Object store | Server-side encryption, versioned, not publicly reachable                 |

Two keys, not one: `PHI_ENCRYPTION_KEY_B64` for confidentiality and
`PHI_BLIND_INDEX_KEY_B64` for the deterministic indexes. A blind index is
deterministic and therefore weaker; compromising it must not compromise the
encryption key.

**The key-loss risk is stated plainly in
[OD-10](./11-open-architectural-decisions.md): losing the encryption key makes
every donor and patient name permanently unreadable.** Escrow must exist before
go-live.

### 6.2 In transit

TLS 1.3 (1.2 floor). HSTS with preload in production. Plaintext HTTP is
redirected, never served. The data tier has no route from the internet.

### 6.3 In logs

NFR-12: **no PHI in logs.** A Pino redaction config removes a denylist of key
names at every depth, and `tests/logger.test.ts` asserts — against the _real_
production options — that each denylisted value is absent from the emitted JSON,
including nested and inside arrays. Identifiers in logs are opaque UUIDs:
resolvable by an authorised person through the application, meaningless in a log
aggregator.

`no-console` is a lint **error**, because `console` bypasses redaction entirely.

### 6.4 In notifications

FR-NTF-05: no patient-identifying content on any channel that leaves the trust
boundary. Enforced by a database trigger that allowlists the permitted payload
keys for `email` and `sms` and rejects anything else. An SMS says
"Request REQ-2026-000142 has been fulfilled. Sign in to view details." Probe
`PHI-1` asserts that a payload containing `patientName` is refused.

### 6.5 In the hospital portal

The privacy boundary is enforced four times over:

1. Hospital roles hold `availability:read:aggregate` and never
   `availability:read:detail`.
2. The `availability_aggregate` view has **no column** capable of carrying an
   identifier; probe `PRIV-1` reads its column list and fails if one appears.
3. RLS restrictive policies deny hospital principals **all** access to 26
   internal tables, including `blood_units`, `donors` and `test_results`.
4. The portal bundle contains no internal code, so there is no screen to reach.

---

## 7. Input and output

| Concern         | Control                                                                      |
| --------------- | ---------------------------------------------------------------------------- |
| Body validation | Zod on every input; unknown fields rejected, not stripped silently           |
| SQL             | Parameterised queries only; no string interpolation of user input            |
| File type       | Magic-byte sniffing, not the extension or the declared MIME type             |
| File size       | 10 MB                                                                        |
| Malware         | Queued ClamAV scan; `pending` documents are not downloadable                 |
| Storage keys    | Generated, never derived from the uploaded filename                          |
| Downloads       | Short-lived pre-signed URLs, issued only after a permission check, audited   |
| Output          | Response allowlisting — PHI fields are opt-in per endpoint, never by default |
| Barcode input   | Symbology and check-character validated before the value is sent             |

Output allowlisting is the important one. A response serialiser that returns
whatever the repository selected will eventually leak a column somebody added.

---

## 8. Database roles

| Role              | Can                        | Cannot                                                                           |
| ----------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `haemos_migrator` | DDL; owns the schema       | — (CI and deploy only)                                                           |
| `haemos_app`      | `SELECT`/`INSERT`/`UPDATE` | No DDL. No `UPDATE`/`DELETE` on audit or ledgers. No `DELETE` on clinical tables |
| `haemos_readonly` | `SELECT`                   | Anything else                                                                    |
| `haemos_backup`   | Read all data              | Write anything                                                                   |

An attacker holding the application's database password still cannot alter the
schema or rewrite the record of what they did. `FORCE ROW LEVEL SECURITY` means
even the owner is subject to the isolation policies.

---

## 9. Secrets

| Rule                             | Enforcement                                                              |
| -------------------------------- | ------------------------------------------------------------------------ |
| No secret in source control      | `.gitignore`, a pre-commit hook, and a CI check for tracked `.env` files |
| No secret in an image            | Runtime injection only                                                   |
| No secret in a log               | Redaction denylist includes credential field names                       |
| No secret in an error response   | Internal errors return a correlation id and nothing else                 |
| No default or placeholder secret | Startup rejects a short or placeholder-looking value                     |
| Rotation                         | Documented per secret; access and refresh tokens rotate by design        |

The placeholder check is there because the realistic failure is not a missing
secret — that is obvious the first time the process starts — but a development
placeholder reaching production.

---

## 10. Dependencies and supply chain

- Lockfile committed; `npm ci` in CI.
- `npm audit --audit-level=high` fails the build (NFR-14).
- Dependency updates reviewed, not auto-merged.
- A single Vite major is pinned across the workspace via `overrides`, so two
  copies of a build-critical dependency cannot coexist.
- Native modules avoided where a prebuilt alternative exists
  (`@node-rs/argon2` rather than a node-gyp build), to reduce both build
  fragility and the compiled-code surface.

---

## 11. Retention and the subject's rights

| Data                     | Retention                           | Note                                      |
| ------------------------ | ----------------------------------- | ----------------------------------------- |
| Traceability chain       | Statutory minimum, default 30 years | Cannot be shortened by a deletion request |
| Donor identity           | Per the retention schedule          | Contact details can be redacted earlier   |
| Patient identity         | Per the retention schedule          | —                                         |
| Audit log                | 30 years, monthly partitions        | Append-only                               |
| Temperature records      | 5 years                             | —                                         |
| Session and auth records | 2 years                             | —                                         |
| Idempotency keys         | 24 hours                            | —                                         |

**Erasure versus traceability.** A donor asking for erasure cannot have the
traceability chain deleted: a recipient's safety depends on it, and the
obligation is statutory. The resolution is _redaction_ — identifying attributes
are overwritten while the operational record, the DIN and the chain survive. The
donor becomes unidentifiable; the blood remains traceable. This needs a legal
sign-off under OD-01 before it is implemented.

---

## 12. Compliance posture

Section 1 provides the technical controls. The organisational half —
qualification, validation, SOPs, training records, change control — is the
facility's quality system and is out of scope for the software.

| Requirement typical of a transfusion standard | Where it is met                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| Unique donation identification, never reused  | `donations.din` unique; sequence allocator leaves gaps rather than reusing |
| Traceability donor↔recipient, 30 years        | Immutable spine; `unit_traceability`; partitioned audit                    |
| Mandatory testing before release              | `app.unit_release_blockers`, trigger-enforced                              |
| Two-person verification of critical steps     | SOD-1/2/4/6 as CHECK constraints                                           |
| Cold-chain records and excursion management   | `temperature_readings`, `temperature_excursions`                           |
| Labelling standard                            | ISBT 128-shaped, MOD 37-2 check character (OD-02)                          |
| Audit trail: who, when, what, why             | `audit_logs`, append-only, hash-chained                                    |
| Deviation and non-conformance control         | `deviations`, `quality_reviews`                                            |
| Haemovigilance reporting                      | `transfusion_reactions` with imputability (export in M9)                   |
| Controlled access                             | RBAC with least privilege, four enforcement layers                         |

**Not claimed:** this foundation is not certified against any standard, and no
such claim should be made on its behalf. Certification is an organisational
process requiring the jurisdiction to be known (OD-01).

---

## 13. Incident response

| Signal                                                  | Response                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Audit chain verification fails                          | Treat as potential tampering: preserve, investigate, notify governance                |
| Refresh token reuse detected                            | Revoke the family, alert, require re-authentication                                   |
| Repeated 422 on the same gate by one user               | Possible training gap, or possible pressure to bypass. Review                         |
| An invariant violation that should have been impossible | Treat as a defect; preserve the correlation id and the ledger rows                    |
| Temperature excursion unreviewed past threshold         | Escalate to the quality officer and management                                        |
| Expiry sweep did not complete                           | **Page someone.** Expired units showing as available is a patient-safety issue        |
| Suspected credential compromise                         | Revoke sessions, force reset, review `login_attempts` and identity-read audit entries |

The correlation id is the thread through all of this: it links the operator's
screen, the API log, the audit entry and the ledger row.

---

## 14. Security testing

| Test                          | Covers                                                             |
| ----------------------------- | ------------------------------------------------------------------ |
| Permission matrix conformance | The role matrix matches the documented matrix                      |
| Portal envelope               | The union of hospital permissions equals `PORTAL_ENVELOPE` exactly |
| RLS isolation                 | Facility A cannot see facility B, by list or by direct id          |
| Portal denial                 | A hospital principal reads zero rows from 26 internal tables       |
| Aggregate view projection     | No identifier-shaped column exists on the view                     |
| PHI in logs                   | Every denylisted key is redacted, including nested                 |
| PHI in notifications          | External channels reject non-allowlisted payload keys              |
| Clinical permissions          | No service principal can hold one; none is elevatable              |
| Invariant suite               | 53 probes attempting to violate each safety invariant              |
| Dependency audit              | High and critical vulnerabilities fail the build                   |

All of these run in CI on every push. The invariant and privacy suites are
release blockers in their own right.
