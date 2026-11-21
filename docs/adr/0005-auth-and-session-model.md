# ADR-0005 — Short access tokens with rotating refresh tokens, and a server-side session

**Status:** Accepted
**Date:** 2026-11-21
**Related:** FR-IAM-02 … FR-IAM-09, NFR-07

## Context

Users sign in at shared cold-room workstations, at an issue window used by
several people in a shift, and from hospital premises over the internet. Some of
them can authorise a transfusion. Some of them cannot be trusted to lock a
screen.

The authentication model must satisfy, simultaneously:

- **Immediate revocation.** Deactivating an account must take effect at once,
  not when a token happens to expire (FR-IAM-08).
- **No long-lived credential reachable by JavaScript**, because an XSS bug must
  not yield a durable session.
- **No permission lookup on every request**, because the issue window has a
  200 ms p95 budget (NFR-17).
- **Theft detection**, not merely theft survival.

Those pull in different directions. Stateless JWTs give speed and no revocation;
server-side sessions give revocation and a lookup per request.

## Decision

A hybrid, with the split chosen deliberately per concern.

| Element           | Decision                                                           |
| ----------------- | ------------------------------------------------------------------ |
| Access token      | JWT, Ed25519, **15 minutes**, held **in memory only**              |
| Permissions       | Embedded in the access token                                       |
| Refresh token     | Opaque 256-bit random, SHA-256 hashed at rest, **rotating**        |
| Refresh transport | httpOnly, `Secure`, `SameSite=Strict` cookie                       |
| Session           | A server-side row, **checked on every request**                    |
| Reuse detection   | A replayed refresh token revokes the whole token family and alerts |
| Audience          | `internal` or `hospital`, checked before anything else             |

### The split that resolves the tension

- **Sessions are stateful.** The session row is read on every request
  (pipeline step 6), so revoking an account or a session takes effect
  immediately. This is the expensive part, and it is the part worth paying for.
- **Permissions are stateless**, carried in the token for up to 15 minutes. This
  is the cheap part. The staleness is bounded and mitigated: any role change
  bumps `users.permissions_version`, and a token minted with the old value is
  rejected on its next use.

So a revoked _session_ dies instantly, and a revoked _permission_ dies on the
next request. Both are prompt; neither requires a permission query per request.

### Asymmetric signing

Ed25519 rather than HMAC, so that a future verifier-only service (a reporting
API, an edge gateway) can validate tokens without holding the signing key.

### Rotation and reuse detection

Each refresh issues a child token and consumes its parent, all within one
`family_id`. Presenting an already-consumed token means two parties hold it, so
the whole family is revoked and a security alert is raised.

This detects theft rather than merely limiting its duration — which is the
difference between knowing you were attacked and not knowing.

## Why the access token is in memory only

`localStorage` and `sessionStorage` are readable by any script on the origin. A
single XSS bug would yield a token. In memory, the token dies with the tab, and
the refresh token — the durable credential — is in an httpOnly cookie that
JavaScript cannot read at all.

The cost is that a page refresh needs a refresh round-trip. That is one request,
and it is worth it.

A lint rule blocks `localStorage.setItem` with an explanation, because this is
exactly the kind of decision a future developer would undo for convenience
without realising what it buys.

## Why role-dependent session timeouts

| Role                                               | Idle timeout | Reason                                                                                                        |
| -------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------- |
| `issuing_officer`                                  | **10 min**   | The issue window is a shared workstation in a busy area — the highest-risk unattended session in the building |
| `system_admin`                                     | 15 min       | High privilege                                                                                                |
| `bb_admin`, `quality_officer`, `auditor`           | 20 min       | Approval authority                                                                                            |
| `lab_scientist`, `bb_officer`, `inventory_officer` | 30 min       | Bench work with gloves; frequent re-authentication is itself a hazard because it encourages shared logins     |

The 30-minute bench timeout is a judgement, not laxity: a scientist forced to
re-authenticate every five minutes with gloved hands will find a way around it,
and the way around it is a shared login.

## Consequences

**Good.** Immediate revocation. No durable credential reachable by script.
No permission lookup per request. Theft is detected. The audience check rejects
a cross-interface token before any authorisation logic runs.

**Bad, and accepted:**

- **A session read on every request.** One indexed primary-key lookup, cacheable
  in Redis later if it ever shows up in a profile.
- **Up to 15 minutes of permission staleness** in the worst case, if the
  `permissions_version` bump is somehow missed. Bounded and audited.
- **Page refresh costs a round-trip.** Accepted.
- **`SameSite=Strict` complicates any future cross-site embedding.** Accepted;
  there is no such requirement, and relaxing it later is a conscious decision.
- **Concurrent refreshes must be deduplicated client-side**, or several
  simultaneous 401s would rotate the family against itself and trip reuse
  detection, logging the user out. Handled in `api-client.ts` with a single
  in-flight refresh promise. Recorded here because it is non-obvious and would
  present as a mysterious intermittent logout.

## Alternatives considered

- **Pure stateless JWT.** Rejected: no immediate revocation. Unacceptable when a
  suspended member of staff can authorise a transfusion until their token
  expires.
- **Pure server-side session cookie.** Rejected: a permission lookup per request,
  and it does not fit the future machine-to-machine hospital API (FR-HSP-14).
- **Long-lived access token, no refresh.** Rejected: a stolen token is valid for
  its whole lifetime, and there is no detection.
- **Third-party identity provider.** Rejected for MVP: a hard dependency on
  internet connectivity for authentication, in an environment where connectivity
  is unreliable and the internal application is deliberately LAN-restricted.
  OIDC remains addable as an additional method (OD-08).
