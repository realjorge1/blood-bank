# Haemos Documentation

**Smart Digital Blood Banking Management System**
Section 1 foundation — complete as of 2026-11-21

---

## Start here

| If you want to                             | Read                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------- |
| Understand what this product is and is not | [Product Requirements](./01-product-requirements.md)                 |
| Know who can do what                       | [Roles and Permissions](./02-roles-and-permissions.md)               |
| Understand how it is built                 | [System Architecture](./03-system-architecture.md)                   |
| Work with the database                     | [Data Model](./04-data-model.md)                                     |
| Build an endpoint                          | [API Conventions](./05-api-conventions.md)                           |
| Start contributing                         | [Development Standards](./07-development-standards.md)               |
| Know what is still undecided               | [Open Architectural Decisions](./11-open-architectural-decisions.md) |
| Plan the next phase                        | [Roadmap for Section 2](./12-roadmap-section-2.md)                   |

---

## Documents

| #   | Document                                                             | Covers                                                                                                                           |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 01  | [Product Requirements](./01-product-requirements.md)                 | Objectives, users, 120 functional and 38 non-functional requirements, workflows, the 12 safety invariants, boundaries, MVP scope |
| 02  | [Roles and Permissions](./02-roles-and-permissions.md)               | 133 permissions, 10 roles, the full matrix, separation of duties, break-glass, the portal envelope                               |
| 03  | [System Architecture](./03-system-architecture.md)                   | Stack and rationale, topology, request pipeline, transactions, auth, audit, storage, notifications, testing, risks               |
| 04  | [Data Model](./04-data-model.md)                                     | 65 tables, the traceability spine, unit provenance, the state machine, the gates, constraints, RLS, ledgers, read models         |
| 05  | [API Conventions](./05-api-conventions.md)                           | URLs, status codes, the error contract, pagination, idempotency, versioning                                                      |
| 06  | [Security and Compliance](./06-security-and-compliance.md)           | Threat model, the insider problem, authn/authz, data protection, retention, compliance posture                                   |
| 07  | [Development Standards](./07-development-standards.md)               | Setup, layering, module template, style, database changes, testing, git, review                                                  |
| 08  | [Backup and Recovery](./08-backup-and-recovery.md)                   | RPO/RTO, backup strategy, verification, recovery scenarios, the key-loss risk, paper fallback                                    |
| 09  | [Barcode and Labelling](./09-barcode-and-labelling.md)               | ISBT 128, identifier formats, the check character, scanning, label content                                                       |
| 10  | [Offline Strategy](./10-offline-strategy.md)                         | What works offline and what deliberately does not, the write queue, caching, paper fallback                                      |
| 11  | [Open Architectural Decisions](./11-open-architectural-decisions.md) | 12 unresolved decisions, what the foundation does meanwhile, who must decide                                                     |
| 12  | [Roadmap for Section 2](./12-roadmap-section-2.md)                   | 9 modules, sequencing, acceptance tests, schedule, definition of done                                                            |
| 13  | [The Web Application](./13-web-app.md)                               | `apps/web`: layout, the gates in the UI, why state is never colour alone, the demo store and the seam that replaces it           |

---

## Architecture decision records

| ADR                                                   | Decision                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| [0001](./adr/0001-record-architecture-decisions.md)   | Record architecture decisions                                        |
| [0002](./adr/0002-technology-stack.md)                | TypeScript, Fastify, PostgreSQL, Drizzle, React — and why not Prisma |
| [0003](./adr/0003-multi-facility-isolation.md)        | Shared schema with row-level security                                |
| [0004](./adr/0004-identifier-and-barcode-standard.md) | ISBT 128-shaped identifiers with an interim prefix                   |
| [0005](./adr/0005-auth-and-session-model.md)          | Short access tokens, rotating refresh tokens, server-side session    |
| [0006](./adr/0006-audit-log-integrity.md)             | Append-only, hash-chained audit inside the business transaction      |
| [0007](./adr/0007-invariants-in-the-database.md)      | Enforce safety invariants in the database as well as the application |
| [0008](./adr/0008-offline-posture.md)                 | No safety-critical writes offline                                    |
| [0009](./adr/0009-unit-provenance.md)                 | Unit provenance: one inventory, two origins                          |

---

## The parts worth reading even if you read nothing else

### The governing principle

> The blood bank keeps its existing physical and operational workflow. The
> software records, enforces and improves that workflow. It does not replace it,
> and it never makes a clinical decision.

### The twelve safety invariants

[PRD §7.5](./01-product-requirements.md#75-safety-invariants) — these are the
acceptance criteria for the whole product. Each is enforced in the application
_and_ in the database, and each has a probe that attempts to violate it.

### What "smart" means here

Operational intelligence, not clinical intelligence. Expiry forecasting, demand
analytics, shortage warnings, FEFO prompting — yes. Deciding whether to
transfuse, which unit to release, or whether a crossmatch is compatible — never.
[PRD §1.2](./01-product-requirements.md#12-what-smart-means-here-and-what-it-does-not),
and [architecture §9](./03-system-architecture.md) for how that is enforced
architecturally rather than by policy.

---

## Verifying the foundation

```bash
npm run db:verify   # 11 migrations + 80 safety-invariant probes, no server needed
npm run verify      # format, typecheck, lint, 167 tests
```

`db:verify` runs the migrations against PGlite — PostgreSQL compiled to
WebAssembly — then **attempts to violate** each safety invariant and requires
the database to refuse. A probe that succeeds is a bug report.
