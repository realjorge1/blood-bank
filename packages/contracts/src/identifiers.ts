/**
 * Identifier generation, formatting, parsing and check-character validation.
 *
 * Every scannable identifier in the system is produced and validated here —
 * one implementation, shared by the API and both frontends, so a label printed
 * by the server and a scan validated in the browser cannot disagree.
 *
 * Design rules:
 *  1. An identifier declares its own type, so the system can always tell a
 *     donor card from a unit label from a location label and refuse a mismatch
 *     (FR-BAR-04).
 *  2. Identifiers carry a check character, so a misread scan fails closed
 *     rather than resolving to the wrong record.
 *  3. Nothing is ever reused. A rolled-back transaction leaves a gap in the
 *     sequence, which is correct (FR-DNR-01).
 */

// ---------------------------------------------------------------------------
// ISO/IEC 7064 MOD 37-2 check character
//
// This is the algorithm ISBT 128 specifies for the Donation Identification
// Number check character. The alphabet is 0-9, A-Z, '*' (value 36).
//
// Recursion used here (the "pure" system):
//     P0 = 0
//     Pi = ((P(i-1) + value(ai)) * 2) mod 37
// A string including its check character is valid when the final P equals 1.
// The check character therefore satisfies  (Pdata + c) * 2 === 1 (mod 37),
// i.e. c = (19 - Pdata) mod 37, since 2 * 19 = 38 === 1 (mod 37).
//
// NOTE FOR GO-LIVE: this implementation is internally consistent and
// round-trips (see identifiers.test.ts), but it has NOT been validated against
// ICCBBA's published test vectors, which are only available to registered
// facilities. Tracked as OD-02 in docs/11-open-architectural-decisions.md.
// Validate before printing a label that leaves the building.
// ---------------------------------------------------------------------------

const MOD37_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ*';

function mod37Value(char: string): number {
  const index = MOD37_ALPHABET.indexOf(char);
  if (index === -1) {
    throw new Error(`character "${char}" is not valid in a MOD 37-2 identifier`);
  }
  return index;
}

function mod37Accumulate(data: string): number {
  let p = 0;
  for (const char of data.toUpperCase()) {
    p = ((p + mod37Value(char)) * 2) % 37;
  }
  return p;
}

/** Compute the ISO/IEC 7064 MOD 37-2 check character for `data`. */
export function mod37CheckCharacter(data: string): string {
  const remainder = (19 - mod37Accumulate(data)) % 37;
  const index = (remainder + 37) % 37;
  const char = MOD37_ALPHABET[index];
  if (char === undefined) {
    throw new Error('check character index out of range');
  }
  return char;
}

/** True when `value`'s final character is a valid MOD 37-2 check character. */
export function hasValidMod37CheckCharacter(value: string): boolean {
  if (value.length < 2) return false;
  try {
    return mod37Accumulate(value) === 1;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Identifier types
// ---------------------------------------------------------------------------

export const IDENTIFIER_KINDS = [
  'donor',
  'donation',
  'unit',
  'patient',
  'sample',
  'request',
  'issuance',
  'location',
  'transfer',
] as const;

export type IdentifierKind = (typeof IDENTIFIER_KINDS)[number];

/**
 * Patterns. These are kept deliberately identical to the CHECK constraints in
 * the migrations; `identifiers.test.ts` asserts that every generated
 * identifier satisfies the pattern, and the database rejects anything that
 * does not, so the two cannot drift apart silently.
 */
export const IDENTIFIER_PATTERNS: Readonly<Record<IdentifierKind, RegExp>> = {
  donor: /^[A-Z0-9]{3,12}-D-\d{6,10}$/,
  // The check position admits '*': MOD 37-2's alphabet is 0-9, A-Z and '*',
  // so about one DIN in 37 ends in it. Nowhere else may '*' appear. Migration
  // 0013 holds the database to the same shape.
  donation: /^[A-Z0-9]{5}\d{2}\d{6}[0-9A-Z*]$/,
  // Product code is alphanumeric only so that '-' remains an unambiguous
  // field separator; see blood_products_code_format in migration 0003.
  unit: /^[A-Z0-9]{5}\d{2}\d{6}[0-9A-Z*]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$/,
  patient: /^[A-Z0-9]{3,12}-P-\d{6,10}$/,
  sample: /^[A-Z0-9]{3,12}-S-\d{6,10}$/,
  request: /^REQ-\d{4}-\d{6,10}$/,
  issuance: /^ISS-\d{4}-\d{6,10}$/,
  location: /^LOC-[A-Z0-9][A-Z0-9._-]{0,31}$/,
  transfer: /^TRF-\d{4}-\d{6,10}$/,
};

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

function padSerial(serial: number, width: number): string {
  if (!Number.isInteger(serial) || serial < 1) {
    throw new Error(`serial must be a positive integer, got ${String(serial)}`);
  }
  const text = String(serial);
  if (text.length > width) {
    throw new Error(
      `serial ${text} exceeds ${String(width)} digits; the facility's sequence needs widening before it wraps`,
    );
  }
  return text.padStart(width, '0');
}

function normaliseFacilityCode(code: string): string {
  const upper = code.toUpperCase();
  if (!/^[A-Z0-9]{3,12}$/.test(upper)) {
    throw new Error(`facility code "${code}" must be 3-12 characters of A-Z and 0-9`);
  }
  return upper;
}

function normaliseDinPrefix(prefix: string): string {
  const upper = prefix.toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(upper)) {
    throw new Error(`DIN prefix "${prefix}" must be exactly 5 characters of A-Z and 0-9`);
  }
  return upper;
}

export function formatDonorNumber(facilityCode: string, serial: number): string {
  return `${normaliseFacilityCode(facilityCode)}-D-${padSerial(serial, 6)}`;
}

export function formatPatientNumber(facilityCode: string, serial: number): string {
  return `${normaliseFacilityCode(facilityCode)}-P-${padSerial(serial, 6)}`;
}

export function formatSampleNumber(facilityCode: string, serial: number): string {
  return `${normaliseFacilityCode(facilityCode)}-S-${padSerial(serial, 6)}`;
}

/**
 * Donation Identification Number.
 *
 * Structure: 5-character facility prefix + 2-digit year + 6-digit serial +
 * MOD 37-2 check character. The serial is scoped to (facility, year), so the
 * DIN is globally unique without a global sequence.
 */
export function formatDin(dinPrefix: string, year: number, serial: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2099) {
    throw new Error(`year must be between 2000 and 2099, got ${String(year)}`);
  }
  const body = `${normaliseDinPrefix(dinPrefix)}${String(year % 100).padStart(2, '0')}${padSerial(
    serial,
    6,
  )}`;
  return `${body}${mod37CheckCharacter(body)}`;
}

/**
 * Unit (bag) identifier: the parent DIN, the product code, and an optional
 * division suffix for a split or aliquot.
 */
export function formatUnitNumber(din: string, productCode: string, division?: string): string {
  const code = productCode.toUpperCase();
  if (!/^[A-Z0-9]{2,24}$/.test(code)) {
    throw new Error(
      `product code "${productCode}" is not valid in a unit identifier: alphanumeric only, 2-24 characters`,
    );
  }
  const base = `${din.toUpperCase()}-${code}`;
  if (division === undefined) return base;

  const suffix = division.toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(suffix)) {
    throw new Error(`division suffix "${division}" must be 1-3 characters of A-Z and 0-9`);
  }
  return `${base}-${suffix}`;
}

export function formatRequestNumber(year: number, serial: number): string {
  return `REQ-${String(year)}-${padSerial(serial, 6)}`;
}

export function formatIssuanceReference(year: number, serial: number): string {
  return `ISS-${String(year)}-${padSerial(serial, 6)}`;
}

export function formatTransferReference(year: number, serial: number): string {
  return `TRF-${String(year)}-${padSerial(serial, 6)}`;
}

export function formatLocationLabel(locationCode: string): string {
  const code = locationCode.toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(code)) {
    throw new Error(`location code "${locationCode}" is not valid`);
  }
  return `LOC-${code}`;
}

// ---------------------------------------------------------------------------
// Parsing and validation
// ---------------------------------------------------------------------------

export interface ParsedIdentifier {
  readonly kind: IdentifierKind;
  readonly value: string;
  /** Present for a DIN and for a unit identifier derived from one. */
  readonly din?: string;
  readonly productCode?: string;
  readonly division?: string;
}

/**
 * Identify a scanned string.
 *
 * Returns null when the value matches no known pattern, or when a DIN-bearing
 * identifier fails its check character. Failing closed is deliberate: a
 * misread barcode must not resolve to a different real record.
 *
 * `unit` is tried before `donation` because a unit identifier begins with a
 * complete DIN and would otherwise be partially matched.
 */
export function parseIdentifier(raw: string): ParsedIdentifier | null {
  const value = raw.trim().toUpperCase();
  if (value.length === 0) return null;

  const order: IdentifierKind[] = [
    'unit',
    'donation',
    'donor',
    'patient',
    'sample',
    'request',
    'issuance',
    'transfer',
    'location',
  ];

  for (const kind of order) {
    if (!IDENTIFIER_PATTERNS[kind].test(value)) continue;

    if (kind === 'donation') {
      if (!hasValidMod37CheckCharacter(value)) return null;
      return { kind, value, din: value };
    }

    if (kind === 'unit') {
      // Unambiguous because neither the DIN nor the product code may contain
      // a hyphen: [0] = DIN, [1] = product code, [2] = optional division.
      const [din, productCode, division] = value.split('-');
      if (din === undefined || productCode === undefined) return null;
      if (!hasValidMod37CheckCharacter(din)) return null;
      return {
        kind,
        value,
        din,
        productCode,
        ...(division !== undefined ? { division } : {}),
      };
    }

    return { kind, value };
  }

  return null;
}

/**
 * Validate a scan against the identifier type the focused field expects
 * (FR-BAR-04). Scanning a donor card into a unit field is rejected here, before
 * the value is sent anywhere.
 */
export function validateScan(
  raw: string,
  expected: IdentifierKind,
): { ok: true; parsed: ParsedIdentifier } | { ok: false; code: string; message: string } {
  const parsed = parseIdentifier(raw);

  if (parsed === null) {
    return {
      ok: false,
      code: 'SCAN_UNRECOGNISED',
      message:
        'That barcode was not recognised, or its check character is wrong. Re-scan; if the label is damaged, use reasoned manual entry.',
    };
  }

  if (parsed.kind !== expected) {
    return {
      ok: false,
      code: 'SCAN_WRONG_TYPE',
      message: `Expected a ${expected} barcode but scanned a ${parsed.kind} barcode.`,
    };
  }

  return { ok: true, parsed };
}
