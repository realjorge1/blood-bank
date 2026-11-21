# API Conventions

**Version:** 1.0.0
**Last updated:** 2026-11-21

---

## 1. Principles

1. **One contract, one definition.** Request and response shapes are Zod schemas
   in `@haemos/contracts`. The same schema validates at runtime and generates
   the OpenAPI document, so the published contract cannot drift from what the
   server actually accepts (NFR-37).
2. **Deny by default.** Every route declares a permission or an explicit
   `public: true`. A route that declares neither throws at registration and the
   application does not boot.
3. **Errors are actionable.** A refusal names what is wrong and what to do.
4. **Idempotent writes.** Every mutating endpoint accepts `Idempotency-Key`.
5. **Additive evolution.** Fields are added, never repurposed.

---

## 2. URL structure

```
/api/v1/<resource>[/<id>][/<sub-resource>][/<action>]
/api/v1/portal/<resource>...        hospital audience only
```

Resources are plural nouns. Actions are verbs only where the operation is not
CRUD and genuinely is a state transition:

```
POST   /api/v1/units/:id/release          a safety gate, not an update
POST   /api/v1/units/:id/quarantine
POST   /api/v1/issuances/:id/authorise
POST   /api/v1/requests/:id/accept
POST   /api/v1/reservations/:id/extend
```

`PATCH /units/:id` with `{ "status": "available" }` is deliberately **not**
offered. A release is an authorised clinical act with its own permission, its
own separation-of-duties rule and its own audit action name. Modelling it as a
field update would hide all three.

---

## 3. Methods and status codes

| Method   | Use                                                        | Success                    |
| -------- | ---------------------------------------------------------- | -------------------------- |
| `GET`    | Read. Never changes state                                  | 200                        |
| `POST`   | Create, or a state transition                              | 201 create, 200 transition |
| `PATCH`  | Partial update                                             | 200                        |
| `PUT`    | Full replacement (rare)                                    | 200                        |
| `DELETE` | Deactivate a configuration record. Never a clinical record | 204                        |

| Status  | Meaning                                                       |
| ------- | ------------------------------------------------------------- |
| 400     | Malformed, or failed validation                               |
| 401     | Not authenticated, or token expired or of the wrong audience  |
| 403     | Authenticated but not permitted                               |
| 404     | Not found, **or** present but outside the caller's scope      |
| 409     | Conflict: concurrent change, duplicate, idempotency key reuse |
| **422** | **A safety gate refused the operation**                       |
| 429     | Rate limited                                                  |
| 500     | Internal fault                                                |

### Why 404 for an out-of-scope record

A request for a unit at another facility returns 404, not 403. A 403 would
confirm the record exists, which is itself a disclosure. Row-level security
makes this the natural outcome: the row is simply not visible to the query.

### Why 422 is its own class

422 means "the request was well-formed and you were permitted, but a clinical
safety rule says no". It is the system working correctly. It is logged at `warn`
rather than `error`, so that genuine faults are not buried under a stream of
correct refusals — which is how alerting gets ignored.

---

## 4. Headers

| Header                        | Direction | Purpose                                        |
| ----------------------------- | --------- | ---------------------------------------------- |
| `Authorization: Bearer <jwt>` | in        | Access token, 15-minute lifetime               |
| `Idempotency-Key`             | in        | Required on mutating requests                  |
| `X-Correlation-Id`            | both      | Propagated if well-formed, generated otherwise |
| `X-Reason`                    | in        | Required for reason-requiring permissions      |
| `Retry-After`                 | out       | On 429                                         |

The refresh token is **not** a header. It is an httpOnly, `Secure`,
`SameSite=Strict` cookie, invisible to JavaScript, so an XSS bug cannot
exfiltrate a long-lived credential.

---

## 5. Error response

One shape, always:

```json
{
  "error": {
    "code": "UNIT_NOT_RELEASED",
    "message": "Unit K0001260000019-RBCLR cannot be issued: not released to available stock.",
    "details": {
      "blockingReasons": ["MANDATORY_TESTS_MISSING:1", "TESTS_AWAITING_VERIFICATION:2"],
      "requiredAction": "Complete and verify mandatory testing, then request release.",
      "entity": { "type": "blood_unit", "label": "K0001260000019-RBCLR" }
    },
    "correlationId": "01JD5MZ9K3QF8VYTN2X4H7B6PA",
    "timestamp": "2026-11-21T09:14:02.511Z"
  }
}
```

Rules:

- `code` is stable and append-only. Clients branch on it.
- `message` is for a human under time pressure, and it names the entity.
- `blockingReasons` and `requiredAction` are **mandatory** on 422 — the
  `InvariantViolationError` constructor requires them.
- `correlationId` is on every error, including 500. It is how an operator's
  verbal report reaches the right log lines.
- A 500 never carries a stack trace, a SQL fragment or PHI.

### Validation errors

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "The request did not pass validation.",
    "fieldErrors": {
      "quantityRequested": ["must be between 1 and 100"],
      "clinicalIndication": ["must be at least 5 characters"]
    },
    "correlationId": "01JD5MZ9K3QF8VYTN2X4H7B6PA",
    "timestamp": "2026-11-21T09:14:02.511Z"
  }
}
```

---

## 6. Pagination

Cursor-based by default:

```
GET /api/v1/units?cursor=eyJpZCI6...&limit=50&order=desc
```

```json
{
  "data": [],
  "page": { "nextCursor": "eyJpZCI6...", "hasMore": true, "limit": 50 }
}
```

Cursor rather than offset because operational lists are large, continuously
changing and read newest-first — exactly the case where an offset shifts under
the reader and silently skips or repeats rows. A skipped row in a stock list is
a unit nobody looked at.

`limit` defaults to 50, maximum 200.

---

## 7. Idempotency

```
POST /api/v1/issuances
Idempotency-Key: 7f3c9a1b4e2d8f06a5c3b1e9d7f40281
```

| Situation                    | Behaviour                                       |
| ---------------------------- | ----------------------------------------------- |
| First use of the key         | Process, store the response, return it          |
| Same key, same request body  | Return the stored response without re-executing |
| Same key, **different** body | 409 `IDEMPOTENCY_KEY_REUSED`                    |
| Same key, still in flight    | 409 `IDEMPOTENT_REQUEST_IN_PROGRESS`            |
| Key older than 24 hours      | Treated as new                                  |

This is what makes the system safe on an unreliable network: a staff member
whose connection drops mid-issue and retries does not issue twice.

---

## 8. Filtering and sorting

```
GET /api/v1/units?status=available&component=red_cells&abo=O&rh=negative
                 &expiringWithinDays=7&sort=expiresAt&order=asc
```

Filter names are camelCase and validated against a per-endpoint allowlist.
Sort fields are an allowlist too — never an arbitrary column name, which would
be both an injection surface and an unindexed-query hazard.

---

## 9. Dates and numbers

- Timestamps are RFC 3339 with an offset: `2026-11-21T09:14:02.511Z`.
- Dates without a time are `YYYY-MM-DD`.
- **Expiry comparisons use server time, never a client-supplied time** (NFR-06).
- Volumes are integers in millilitres.
- Measurements are decimal strings rather than JSON numbers, to avoid
  floating-point representation drift: `"haemoglobinGDl": "13.5"`.

---

## 10. Advisory endpoints

Suggestion endpoints — first-expiry-first-out ordering, shortage warnings,
expiry forecasts — return a marked envelope and have **no side effects**:

```json
{
  "advisory": true,
  "generatedAt": "2026-11-21T09:14:02.511Z",
  "basis": "first-expiry-first-out over available stock matching the request",
  "suggestions": []
}
```

They cannot create a reservation or change a status. They return data for a human
to act on (architecture §9.3).

---

## 11. The portal subtree

`/api/v1/portal/*` is a separate Fastify plugin scope with:

- its own authentication instance bound to `aud: "hospital"`;
- a tighter rate limit (120/min against 600/min);
- no internal handlers registered within it.

An internal route is not reachable through the portal prefix — not by
convention, but because it is not registered there.

---

## 12. Versioning

`/api/v1` is in the path. Within v1, changes must be additive:

| Allowed                                 | Not allowed                |
| --------------------------------------- | -------------------------- |
| Adding an optional request field        | Adding a required one      |
| Adding a response field                 | Removing or renaming one   |
| Adding an enum value clients may ignore | Changing a field's meaning |
| Adding an error code                    | Renaming one               |
| Relaxing a validation rule              | Tightening one             |

A breaking change gets `/api/v2`, with v1 maintained for a stated deprecation
window. Hospital integrations (FR-HSP-14) cannot be redeployed on our schedule.

---

## 13. OpenAPI

Generated from the Zod schemas attached to each route and served at
`/api/v1/openapi.json`. A CI snapshot test fails on an unintended contract
change, so a breaking edit has to be acknowledged deliberately rather than
discovered by a client.

---

## 14. Declaring a route

```ts
app.post(
  '/units/:id/release',
  {
    // The access decision. Without this (or `public: true`) registration throws.
    config: { permission: 'unit:release' },
    preHandler: [app.authenticate, app.authorize('unit:release')],
    schema: {
      params: UnitIdParams,
      body: ReleaseUnitBody,
      response: { 200: UnitResponse },
    },
  },
  releaseUnitHandler,
);
```

The `config.permission` and the `authorize(...)` call are both present on
purpose: the former is what the deny-by-default hook inspects at registration,
the latter is what enforces at request time. A test asserts they always match.
