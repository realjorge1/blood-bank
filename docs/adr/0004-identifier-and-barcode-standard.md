# ADR-0004 — ISBT 128-shaped identifiers with a documented interim prefix

**Status:** Accepted
**Date:** 2026-11-21
**Related:** FR-BAR-07, FR-DON-01, OD-02

## Context

Every donation needs an identifier that is globally unique, never reused,
machine-readable, and able to detect a misread. ISBT 128 is the international
standard and is required for any inter-facility or cross-border exchange.

But ISBT 128 requires registration with ICCBBA to obtain a facility
identification number. Registration has a cost and a lead time, and the
conformance test vectors needed to validate a check-character implementation are
available only to registered facilities.

We cannot wait for registration to start building, and we must not build
something that has to be thrown away.

## Decision

Adopt the ISBT 128 **structure** immediately, with a locally assigned prefix
until registration completes, and a migration path that rewrites nothing.

```
DIN:  {PREFIX5}{YY}{serial6}{check1}      K0001260000019
Unit: {DIN}-{PRODUCT}[-{DIV}]             K0001260000019-RBCLR-A1
```

Two separate columns on `facilities`:

| Column                             | Meaning                                    |
| ---------------------------------- | ------------------------------------------ |
| `din_prefix char(5) NOT NULL`      | The prefix **actually used** in DINs today |
| `isbt128_facility_code` (nullable) | The registered ICCBBA code, once issued    |

On registration, `din_prefix` changes for **new** donations. **Historical DINs
keep their original prefix.** No identifier is ever rewritten, so no printed
label becomes wrong and no look-back chain breaks.

The check character is ISO/IEC 7064 MOD 37-2, the algorithm ISBT 128 specifies.

## Why not UUIDs on the label

Tempting, and wrong for this domain:

- A UUID cannot be read aloud over a telephone during an emergency.
- A UUID cannot be transcribed onto a paper form during the fallback procedure.
- A UUID has no check character, so a transcription error produces a
  valid-looking identifier that resolves to nothing — or worse, to something
  else.
- A UUID carries no facility or year, so a human cannot sanity-check it.
- It would have to be replaced for any inter-facility exchange.

UUIDs _are_ used as primary keys internally. They are not used as the identifier
on a label.

## Why not a plain sequential number

No check character, no facility scoping, and a single global sequence becomes a
contention point. Scoping the serial to `(facility, year)` gives uniqueness
without that.

## Consequences

**Good.** We build now, on the right structure. Registration is additive rather
than a migration. The check character detects all single-character substitutions
and all adjacent transpositions, proven by test. One implementation is shared by
server and browser, so a printed label and a validated scan cannot disagree.

**Bad, and accepted:**

- **The MOD 37-2 implementation is unvalidated against official vectors.** It
  round-trips and passes the substitution and transposition tests, but ICCBBA's
  vectors are not public. This is stated in a comment at the implementation and
  tracked as OD-02. It must be validated before a label leaves the building.
- **Physical stock in hand at registration keeps the old prefix.** Operationally
  fine — both prefixes remain valid and resolvable — but it argues for timing
  registration to a low-stock period.
- **Product codes cannot contain a hyphen.** `-` is the field separator in a
  unit identifier, so a hyphen would make `DIN-RBC-LR` ambiguous between product
  `RBC-LR` and product `RBC` division `LR`. Enforced by
  `blood_products_code_format` and by `formatUnitNumber`. A small naming
  constraint in exchange for an unambiguous parse — and this ambiguity was found
  and fixed during Section 1 rather than in production.

## Alternatives considered

- **Wait for registration.** Rejected: blocks development on an external
  dependency with an unknown date.
- **Invent a scheme and migrate later.** Rejected: a real migration of printed
  identifiers is exactly what the dual-column approach avoids.
- **Use ISBT 128 structure with an arbitrary five-character code.** Rejected: a
  code that looks registered but is not could collide with a real one, which is
  worse than an obviously local prefix.
