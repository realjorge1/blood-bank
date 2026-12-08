/**
 * Scannable identifiers: formats, check characters, and scan validation.
 *
 * Three rules shape this file:
 *
 *  1. **An identifier declares its own type.** The system can always tell a
 *     donor card from a unit label from a location label, and a scan into the
 *     wrong field is refused rather than resolved against the wrong record.
 *  2. **An identifier carries a check character.** A misread scan fails closed
 *     instead of landing on a real but different record.
 *  3. **Nothing is ever reused.** A rolled-back transaction leaves a gap in
 *     the sequence, which is correct.
 *
 * Validating here is a convenience for the person at the bench — it fails a
 * bad scan in milliseconds instead of after a round trip. The server repeats
 * every check. The client is not the control.
 */

// ---------------------------------------------------------------------------
// ISO/IEC 7064 MOD 37-2 check character
//
// The algorithm ISBT 128 specifies for the Donation Identification Number.
// Alphabet is 0-9, A-Z, '*' (36).
//
//     P0 = 0
//     Pi = ((P(i-1) + value(ai)) * 2) mod 37
//
// A string including its check character is valid when the final P is 1. The
// check character therefore satisfies (Pdata + c) * 2 === 1 (mod 37), i.e.
// c = (19 - Pdata) mod 37, since 2 * 19 = 38 === 1 (mod 37).
//
// NOT YET VALIDATED against ICCBBA's published test vectors, which are only
// available to registered facilities. The implementation is internally
// consistent and round-trips (see the tests), but validate it before printing
// a label that leaves the building. Tracked as OD-02.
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

/** The ISO/IEC 7064 MOD 37-2 check character for `data`. */
export function mod37CheckCharacter(data: string): string {
  const remainder = (19 - mod37Accumulate(data)) % 37;
  const char = MOD37_ALPHABET[(remainder + 37) % 37];
  if (char === undefined) throw new Error('check character index out of range');
  return char;
}

/** True when the final character of `value` is a valid MOD 37-2 check character. */
export function hasValidMod37CheckCharacter(value: string): boolean {
  if (value.length < 2) return false;
  try {
    return mod37Accumulate(value) === 1;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Identifier kinds and formats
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
 * Patterns, kept identical to the CHECK constraints in the migrations so the
 * two cannot drift apart silently.
 */
export const IDENTIFIER_PATTERNS: Readonly<Record<IdentifierKind, RegExp>> = {
  donor: /^[A-Z0-9]{3,12}-D-\d{6,10}$/,
  // The check position admits '*': MOD 37-2's alphabet is 0-9, A-Z and '*',
  // so about one DIN in 37 ends in it. Nowhere else may '*' appear. Migration
  // 0013 holds the database to the same shape.
  donation: /^[A-Z0-9]{5}\d{2}\d{6}[0-9A-Z*]$/,
  // The product code is alphanumeric only, so '-' stays an unambiguous
  // field separator.
  unit: /^[A-Z0-9]{5}\d{2}\d{6}[0-9A-Z*]-[A-Z0-9]{2,24}(-[A-Z0-9]{1,3})?$/,
  patient: /^[A-Z0-9]{3,12}-P-\d{6,10}$/,
  sample: /^[A-Z0-9]{3,12}-S-\d{6,10}$/,
  request: /^REQ-\d{4}-\d{6,10}$/,
  issuance: /^ISS-\d{4}-\d{6,10}$/,
  location: /^LOC-[A-Z0-9][A-Z0-9._-]{0,31}$/,
  transfer: /^TRF-\d{4}-\d{6,10}$/,
};

export const IDENTIFIER_KIND_LABELS: Readonly<Record<IdentifierKind, string>> = {
  donor: 'donor card',
  donation: 'donation number',
  unit: 'unit label',
  patient: 'patient wristband',
  sample: 'sample label',
  request: 'request',
  issuance: 'issue record',
  location: 'location label',
  transfer: 'transfer note',
};

/** Which kinds carry a MOD 37-2 check character in their final position. */
const CHECK_CHARACTER_KINDS: readonly IdentifierKind[] = ['donation', 'unit'];

// ---------------------------------------------------------------------------
// Scan validation
// ---------------------------------------------------------------------------

export type ScanResult =
  | { readonly ok: true; readonly kind: IdentifierKind; readonly value: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The kind, if `value` matches exactly one pattern. */
export function identifyScan(value: string): IdentifierKind | null {
  const normalised = value.trim().toUpperCase();
  for (const kind of IDENTIFIER_KINDS) {
    if (IDENTIFIER_PATTERNS[kind].test(normalised)) return kind;
  }
  return null;
}

/**
 * Validate a scanned value against the kind the scan target expects.
 *
 * A mismatch is refused here, before the value is sent anywhere. Scanning a
 * donor card into a unit field is a real mistake with a real consequence, and
 * "no such unit" would be the wrong thing to tell someone who has in fact
 * scanned a perfectly valid card.
 */
export function validateScan(raw: string, expect: IdentifierKind): ScanResult {
  const value = raw.trim().toUpperCase();

  if (value === '') {
    return { ok: false, code: 'EMPTY_SCAN', message: 'Nothing was scanned. Try again.' };
  }

  if (!IDENTIFIER_PATTERNS[expect].test(value)) {
    const actual = identifyScan(value);

    if (actual !== null) {
      return {
        ok: false,
        code: 'WRONG_IDENTIFIER_KIND',
        message: `That is a ${IDENTIFIER_KIND_LABELS[actual]}, but this field expects a ${IDENTIFIER_KIND_LABELS[expect]}. Scan the ${IDENTIFIER_KIND_LABELS[expect]} instead.`,
      };
    }

    return {
      ok: false,
      code: 'MALFORMED_IDENTIFIER',
      message: `That is not a recognised ${IDENTIFIER_KIND_LABELS[expect]}. Check the label and scan again; if it is damaged, use reasoned manual entry.`,
    };
  }

  if (CHECK_CHARACTER_KINDS.includes(expect)) {
    // The check character guards the donation number. For a unit label the
    // donation number is the first field, before the first '-'.
    const checked = expect === 'unit' ? (value.split('-')[0] ?? '') : value;

    if (!hasValidMod37CheckCharacter(checked)) {
      return {
        ok: false,
        code: 'CHECK_CHARACTER_FAILED',
        message:
          'The check character does not match, so the scan was misread or the label is damaged. Scan again rather than typing it in.',
      };
    }
  }

  return { ok: true, kind: expect, value };
}

/** Every kind whose pattern `value` matches. More than one is an ambiguity. */
export function matchingKinds(value: string): readonly IdentifierKind[] {
  const normalised = value.trim().toUpperCase();
  return IDENTIFIER_KINDS.filter((kind) => IDENTIFIER_PATTERNS[kind].test(normalised));
}

/**
 * Validate a scan whose kind is not known in advance — the "scan anything to
 * open it" lookup, as opposed to a field that expects one kind.
 *
 * Stricter than `identifyScan`, which returns the first match. Here a value
 * that fits two patterns is REFUSED rather than resolved to whichever kind is
 * listed first: `LOC-D-000001` is a well-formed location label and also a
 * well-formed donor card, and guessing between them would open a real but
 * possibly different record. The facility prefixes in use today do not
 * collide, so this costs nothing in practice — it is here so that a future
 * prefix cannot make a lookup quietly ambiguous.
 *
 * A kind that carries a check character must pass it, exactly as it would in
 * a field that expected it.
 */
export function resolveScan(raw: string): ScanResult {
  const value = raw.trim().toUpperCase();

  if (value === '') {
    return { ok: false, code: 'EMPTY_SCAN', message: 'Nothing was scanned. Try again.' };
  }

  const kinds = matchingKinds(value);
  const [kind] = kinds;

  if (kind === undefined) {
    return {
      ok: false,
      code: 'UNRECOGNISED_IDENTIFIER',
      message:
        'That is not a recognised identifier. Check the label and scan again; if it is damaged, find the record by searching instead.',
    };
  }

  if (kinds.length > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_IDENTIFIER',
      message: `That value is a well-formed ${kinds.map((k) => IDENTIFIER_KIND_LABELS[k]).join(' and a well-formed ')}, so it cannot be opened without guessing which. Open it from the screen it belongs to.`,
    };
  }

  return validateScan(value, kind);
}
