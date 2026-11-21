# Barcode and Labelling

**Version:** 1.0.0
**Last updated:** 2026-11-21
**Implementation:** [`packages/contracts/src/identifiers.ts`](../packages/contracts/src/identifiers.ts),
[`apps/web-internal/src/lib/use-barcode-scanner.ts`](../apps/web-internal/src/lib/use-barcode-scanner.ts)

---

## 1. Why this matters more than it looks

A barcode that fails to scan is an inconvenience. A barcode that scans and
resolves to the **wrong record** is a wrong-blood-in-patient event. Every
decision in this document is made to prefer the first failure over the second.

Three rules follow:

1. **Every identifier declares its own type**, so the system can always tell a
   donor card from a unit label from a location label, and refuse a mismatch
   (FR-BAR-04).
2. **Every identifier carries a check character**, so a misread fails closed
   rather than resolving to a different real record.
3. **One implementation**, shared by server and browser, so a label printed by
   the server and a scan validated in the client cannot disagree.

---

## 2. The standard: ISBT 128

ISBT 128 is the international standard for the identification, labelling and
information transfer of blood, cells and tissues. It is the target because:

- it is required for any inter-facility or cross-border exchange;
- it defines a globally unique Donation Identification Number;
- its structures and check character are specified and well understood.

**Registration status is an open decision** —
[OD-02](./11-open-architectural-decisions.md). Until a facility holds an ICCBBA
facility identification number, the system runs on a documented interim scheme
with the _same structure_, and the migration preserves historical identifiers.

### Symbologies

| Where                    | Symbology                       | Why                                                                          |
| ------------------------ | ------------------------------- | ---------------------------------------------------------------------------- |
| Blood bag labels         | Code 128 (linear) + Data Matrix | Code 128 for existing scanners; Data Matrix for density and damage tolerance |
| Donor cards              | Code 128                        | Linear is sufficient and cheap to print                                      |
| Sample tubes             | Code 128                        | Narrow label                                                                 |
| Storage locations        | Code 128                        | Printed once, scanned often                                                  |
| Mobile / camera scanning | Data Matrix or QR               | Cameras read 2D far more reliably                                            |

---

## 3. Identifier formats

| Entity             | Format                           | Example                   | Length |
| ------------------ | -------------------------------- | ------------------------- | ------ |
| Donor              | `{FACILITY}-D-{serial6}`         | `KBB01-D-000001`          | var    |
| Patient            | `{FACILITY}-P-{serial6}`         | `KBB01-P-000001`          | var    |
| Sample             | `{FACILITY}-S-{serial6}`         | `KBB01-S-000001`          | var    |
| **Donation (DIN)** | `{PREFIX5}{YY}{serial6}{check1}` | `K0001260000019`          | **14** |
| **Unit**           | `{DIN}-{PRODUCT}[-{DIV}]`        | `K0001260000019-RBCLR-A1` | var    |
| Request            | `REQ-{YYYY}-{serial6}`           | `REQ-2026-000142`         | 15     |
| Issuance           | `ISS-{YYYY}-{serial6}`           | `ISS-2026-000007`         | 15     |
| Location           | `LOC-{CODE}`                     | `LOC-FRIDGE1`             | var    |
| Transfer           | `TRF-{YYYY}-{serial6}`           | `TRF-2026-000003`         | 15     |

### The DIN

```
K0001  26  000001  9
│      │   │       └─ ISO/IEC 7064 MOD 37-2 check character
│      │   └───────── serial, per facility per year
│      └───────────── two-digit year
└──────────────────── five-character facility prefix
```

Scoping the serial to `(facility, year)` makes the DIN globally unique without a
global sequence becoming a contention point.

### The unit identifier

```
K0001260000019 - RBCLR - A1
│                │       └─ division suffix (split or aliquot), optional
│                └───────── product code
└────────────────────────── the parent DIN, intact
```

Keeping the whole DIN as a prefix means a unit label is self-describing: an
operator reading `K0001260000019-RBCLR-A1` can see which donation it came from
without a lookup, and a look-back can match on prefix.

**Product codes are alphanumeric only.** Deliberately: `-` is the field
separator, so permitting a hyphen in a product code would make `DIN-RBC-LR`
ambiguous between product `RBC-LR` and product `RBC` division `LR`. Enforced by
`blood_products_code_format` in the database and by `formatUnitNumber` in the
shared code.

---

## 4. The check character

ISO/IEC 7064 MOD 37-2, the algorithm ISBT 128 specifies for the DIN.

Alphabet: `0-9`, `A-Z`, `*` (value 36).

```
P₀ = 0
Pᵢ = ((Pᵢ₋₁ + value(aᵢ)) × 2) mod 37

A string including its check character is valid when the final P equals 1.
The check character therefore satisfies (P_data + c) × 2 ≡ 1 (mod 37),
i.e. c = (19 − P_data) mod 37, since 2 × 19 = 38 ≡ 1 (mod 37).
```

### What it detects

Proven by test, exhaustively over the serial portion:

| Error class                       | Detection |
| --------------------------------- | --------- |
| Any single-character substitution | **100%**  |
| Any adjacent transposition        | **100%**  |
| Characters outside the alphabet   | Rejected  |

Those two classes are the overwhelming majority of real misreads and
mistypings.

### The honest caveat

The implementation round-trips and passes the tests above, but **it has not been
validated against ICCBBA's published test vectors**, which are available only to
registered facilities. This is stated in a comment at the point of
implementation and tracked as [OD-02](./11-open-architectural-decisions.md). It
must be validated before a label leaves the building.

---

## 5. Scanning

### 5.1 Keyboard-wedge (HID) — the default

Handheld scanners are keyboard devices: they "type" the barcode and press Enter.
There is no API to subscribe to, so a scan is detected by **timing**.

```
MAX_INTERKEY_MS = 50    a scanner is typically < 20 ms between characters;
                        a fast human is 80-150 ms. 50 ms separates them with
                        margin on both sides.
MIN_SCAN_LENGTH = 6     shorter than any real identifier; filters stray Enters.
```

A burst of keystrokes faster than that threshold, terminated by Enter, is routed
to the focused scan target. The `keydown` listener is registered with
`capture: true` and calls `preventDefault()` on the terminating Enter, so the
scan does not also submit the surrounding form — the scan _is_ the action.

This works with any scanner on the market and needs no driver, no client
installation and no vendor SDK. For a facility with mixed hardware and no IT
staff on site, that is the deciding advantage.

### 5.2 Camera

`BarcodeDetector` where the browser provides it, ZXing-WASM as a fallback. Used
on phones and tablets for ward rounds, stock sweeps and mobile drives. Data
Matrix and QR only — camera reading of dense linear codes is unreliable enough
to be a safety concern.

### 5.3 Type validation at the point of scan

Every scan target declares what it expects:

```ts
const { lastRejection, submitManual } = useBarcodeScanner({
  expect: 'unit',
  onScan: (parsed) => confirmUnit(parsed.value),
});
```

A donor card scanned into a unit field is rejected **client-side**, before the
value is sent anywhere:

```
SCAN_WRONG_TYPE — Expected a unit barcode but scanned a donor barcode.
```

The server repeats the check. The client is a convenience, not a control.

### 5.4 Manual entry

Labels get torn, smudged and frozen. Manual entry is permitted (FR-BAR-05) but:

- requires a reason of at least 10 characters;
- is recorded on `issuance_units.manual_entry_reason`;
- sets `scan_method = 'manual'`, which a database constraint ties to the reason;
- raises a quality review item.

The point is not to forbid it but to make it visible, so that a rising rate of
manual entry surfaces a printer or label-stock problem rather than quietly
eroding the control.

---

## 6. Label content

### 6.1 Blood unit label

A label must be readable by a human when the scanner fails, and the
safety-critical fields must be legible at arm's length.

```
┌────────────────────────────────────────────────────┐
│ CENTRAL BLOOD BANK                    KBB01        │
│                                                     │
│ ║║│║│║││║│║║│║││║║│║  K0001260000019                │
│                                                     │
│   ┌─────────┐                                       │
│   │ ▪▪ ▪ ▪▪ │   O NEG            ← largest element  │
│   │ ▪  ▪▪ ▪ │                                       │
│   │ ▪▪▪  ▪▪ │   RED CELLS, LEUCODEPLETED            │
│   └─────────┘   280 mL                              │
│                                                     │
│ Collected : 2026-11-19                              │
│ EXPIRES   : 2026-12-24  23:59      ← second largest │
│                                                     │
│ ║║│║││║│║║│║  K0001260000019-RBCLR                  │
│                                                     │
│ Store 2-6 °C   Do not use after expiry              │
└────────────────────────────────────────────────────┘
```

| Element                     | Required        | Note                                                         |
| --------------------------- | --------------- | ------------------------------------------------------------ |
| Facility name and code      | Yes             | Human-readable                                               |
| DIN, barcode + text         | Yes             | Code 128 and eye-readable                                    |
| Unit number, barcode + text | Yes             | Includes product code                                        |
| **ABO/Rh**                  | Yes             | **Largest element on the label**                             |
| Product description         | Yes             | Full words, not only a code                                  |
| Volume                      | Yes             | —                                                            |
| Collection date             | Yes             | —                                                            |
| **Expiry date and time**    | Yes             | Second largest. Time matters for platelets and thawed plasma |
| Storage temperature         | Yes             | —                                                            |
| Modification flags          | When applicable | IRRADIATED, WASHED, CMV NEG                                  |
| Data Matrix                 | Yes             | Carries the structured payload                               |

**ABO/Rh is the largest element** because it is the field whose misreading kills.
Everything else is secondary to that.

Group is printed as text (`O NEG`), never by colour alone — the label may be
photocopied, faxed, or read under a red-tinted cold-room light.

### 6.2 Sample tube label

Narrow. Patient number, sample number barcode, collection date/time, and the
request number.

### 6.3 Location label

`LOC-FRIDGE1` barcode plus the human path (`MAIN / LAB / FRIDGE1`), so a
relocation scan is a single action and an operator can confirm they are at the
right shelf.

---

## 7. Printing

| Aspect            | Decision                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| MVP               | Browser print to a PDF layout sized for the label stock                                               |
| Later (FR-BAR-08) | Direct ZPL to networked thermal printers                                                              |
| Stock             | Direct thermal, blood-bag rated: adhesive that survives 2–6 °C and −30 °C, and does not lift when wet |
| Reprint           | Permitted, **audited**, and the reprint reason recorded                                               |
| Verification      | A printed label must be **scanned back** before the unit can be released                              |

The scan-back step is why `blood_units.label_verified_at` exists and why
`blood_units_released_has_label` refuses release without it. Printing a label is
not the same as having the right label on the right bag, and the only way to
know is to read it back with a machine.

**Reprints are audited** because an unexplained reprint is a signal — a wrong
label was printed, or two labels now exist for one bag.

---

## 8. What is scannable

FR-BAR-01 requires a scannable identifier on every entity in a critical
identification path:

| Entity           | Scanned at                                                             |
| ---------------- | ---------------------------------------------------------------------- |
| Donor            | Registration, repeat donation, screening                               |
| Donation         | Collection, component preparation, testing                             |
| Blood unit       | Preparation, labelling, movement, count, crossmatch, **issue**, return |
| Patient sample   | Receipt, crossmatch                                                    |
| Request          | Sample matching, issue                                                 |
| Storage location | Every movement, every count                                            |

The issue step is the one that is **scan-mandatory** (FR-BAR-05): unit identity
at issue is confirmed by scanning, with the reasoned manual fallback above.

---

## 9. Testing

| Test                      | Covers                                                           |
| ------------------------- | ---------------------------------------------------------------- |
| Round-trip                | Every generated identifier matches its pattern and validates     |
| Single-substitution       | All single-character substitutions detected                      |
| Transposition             | All adjacent transpositions detected                             |
| Wrong type                | A donor card into a unit field is rejected with both types named |
| Unrecognised              | Returns null; the message mentions the manual fallback           |
| Corrupted check character | Fails closed                                                     |
| Hostile input             | `<script>`, empty, whitespace, overlong — all rejected           |
| Overflow                  | A serial exceeding its field throws rather than truncating       |
| Database agreement        | Generated identifiers satisfy the database regex constraints     |

The overflow case is worth calling out: silently truncating a serial would
produce a _valid-looking_ duplicate identifier, which is precisely the failure
the whole scheme exists to prevent.
