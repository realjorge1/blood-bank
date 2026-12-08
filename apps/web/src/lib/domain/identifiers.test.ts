/**
 * Identifier tests.
 *
 * The important cases are the near-misses: a valid identifier of the wrong
 * kind, and a single transposed character. Both must fail closed, because both
 * would otherwise resolve against a real but different record.
 */

import { describe, expect, it } from 'vitest';

import {
  IDENTIFIER_KINDS,
  IDENTIFIER_PATTERNS,
  hasValidMod37CheckCharacter,
  identifyScan,
  matchingKinds,
  mod37CheckCharacter,
  resolveScan,
  validateScan,
} from './identifiers';

/** A donation number plus its correct check character. */
function din(data = 'HAEM1' + '26' + '000041'): string {
  return data + mod37CheckCharacter(data);
}

describe('MOD 37-2 check character', () => {
  it('round-trips: a computed check character validates', () => {
    for (const data of ['HAEM126000041', 'ABCDE26000001', 'ZZZZZ99999999', '0000000000000']) {
      expect(hasValidMod37CheckCharacter(data + mod37CheckCharacter(data))).toBe(true);
    }
  });

  it('produces a single character from the published alphabet', () => {
    const char = mod37CheckCharacter('HAEM126000041');
    expect(char).toHaveLength(1);
    expect('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ*').toContain(char);
  });

  it('rejects a value whose check character is wrong', () => {
    const data = 'HAEM126000041';
    const correct = mod37CheckCharacter(data);
    const wrong = correct === '0' ? '1' : '0';
    expect(hasValidMod37CheckCharacter(data + wrong)).toBe(false);
  });

  it('catches a single transposed digit', () => {
    // The classic misread. Transposing two adjacent digits changes the
    // accumulator, so the check character no longer matches.
    const good = din('HAEM126000041');
    const transposed = good.replace('000041', '000014');
    expect(hasValidMod37CheckCharacter(good)).toBe(true);
    expect(hasValidMod37CheckCharacter(transposed)).toBe(false);
  });

  it('refuses a value too short to carry a check character', () => {
    expect(hasValidMod37CheckCharacter('')).toBe(false);
    expect(hasValidMod37CheckCharacter('A')).toBe(false);
  });

  it('refuses characters outside the alphabet instead of throwing', () => {
    expect(hasValidMod37CheckCharacter('HAEM1-26-0041')).toBe(false);
    expect(hasValidMod37CheckCharacter('héllo')).toBe(false);
  });
});

describe('identifier kinds are mutually exclusive', () => {
  const samples: Readonly<Record<string, string>> = {
    donor: 'HAEM-D-000001',
    donation: din(),
    unit: `${din()}-E0336`,
    patient: 'UTH-P-004412',
    sample: 'HAEM-S-000912',
    request: 'REQ-2026-000118',
    issuance: 'ISS-2026-000094',
    location: 'LOC-FRIDGE-01',
    transfer: 'TRF-2026-000004',
  };

  it('covers every kind with a sample', () => {
    expect(Object.keys(samples).sort()).toEqual([...IDENTIFIER_KINDS].sort());
  });

  it.each(IDENTIFIER_KINDS)('identifies a %s and nothing else', (kind) => {
    const sample = samples[kind] ?? '';
    expect(IDENTIFIER_PATTERNS[kind].test(sample)).toBe(true);

    const matching = IDENTIFIER_KINDS.filter((other) => IDENTIFIER_PATTERNS[other].test(sample));
    expect(matching).toEqual([kind]);
  });
});

describe('a scan into the wrong field is refused, and says which field', () => {
  it('refuses a donor card scanned into a unit field', () => {
    const result = validateScan('HAEM-D-000001', 'unit');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('WRONG_IDENTIFIER_KIND');
    // Names what was scanned AND what was wanted. "No such unit" would be
    // wrong: a perfectly valid donor card was scanned.
    expect(result.message).toContain('donor card');
    expect(result.message).toContain('unit label');
  });

  it('refuses a patient wristband scanned into a sample field', () => {
    const result = validateScan('UTH-P-004412', 'sample');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('WRONG_IDENTIFIER_KIND');
  });

  it('reports an unrecognised value as malformed, and suggests manual entry', () => {
    const result = validateScan('NOT-AN-IDENTIFIER-AT-ALL', 'unit');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('MALFORMED_IDENTIFIER');
    expect(result.message).toContain('manual entry');
  });

  it('reports an empty scan as empty', () => {
    const result = validateScan('   ', 'unit');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('EMPTY_SCAN');
  });
});

describe('a misread scan fails closed', () => {
  it('accepts a well-formed donation number with a valid check character', () => {
    const result = validateScan(din(), 'donation');
    expect(result.ok).toBe(true);
  });

  it('refuses a well-formed donation number with a bad check character', () => {
    const data = 'HAEM126000041';
    const correct = mod37CheckCharacter(data);
    const wrong = correct === '7' ? '8' : '7';

    const result = validateScan(data + wrong, 'donation');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('CHECK_CHARACTER_FAILED');
    // Tells the reader to scan again rather than type it: typing a misread
    // number in by hand reproduces the error.
    expect(result.message).toContain('Scan again');
  });

  it('checks the donation number inside a unit label', () => {
    const data = 'HAEM126000041';
    const wrong = mod37CheckCharacter(data) === '7' ? '8' : '7';

    expect(validateScan(`${din()}-E0336`, 'unit').ok).toBe(true);
    expect(validateScan(`${data}${wrong}-E0336`, 'unit').ok).toBe(false);
  });

  it('does not demand a check character from kinds that do not carry one', () => {
    for (const [value, kind] of [
      ['HAEM-D-000001', 'donor'],
      ['REQ-2026-000118', 'request'],
      ['LOC-FRIDGE-01', 'location'],
    ] as const) {
      expect(validateScan(value, kind).ok).toBe(true);
    }
  });
});

describe('normalisation', () => {
  it('accepts a lower-case scan and returns it upper-cased', () => {
    const result = validateScan(din().toLowerCase(), 'donation');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBe(din());
  });

  it('trims surrounding whitespace a wedge scanner may add', () => {
    expect(validateScan(`  ${din()}\t`, 'donation').ok).toBe(true);
  });

  it('identifies nothing for an unrecognised value', () => {
    expect(identifyScan('hello world')).toBeNull();
  });
});

describe('a scan of unknown kind resolves to one kind or is refused', () => {
  it('resolves each kind to itself, carrying the kind it found', () => {
    for (const [value, kind] of [
      ['HAEM-D-000001', 'donor'],
      [`${din()}-E0336`, 'unit'],
      [din(), 'donation'],
      ['REQ-2026-000118', 'request'],
    ] as const) {
      const result = resolveScan(value);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.kind).toBe(kind);
    }
  });

  it('refuses a unit label whose check character fails, even with no field to expect it', () => {
    const data = 'HAEM126000041';
    const wrong = mod37CheckCharacter(data) === '7' ? '8' : '7';

    const result = resolveScan(`${data}${wrong}-E0336`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('CHECK_CHARACTER_FAILED');
  });

  it('refuses a value that fits two kinds instead of picking the first', () => {
    // A three-letter facility prefix of "LOC" would make this both a donor
    // card and a location label. identifyScan would call it a donor.
    expect(matchingKinds('LOC-D-000001')).toEqual(['donor', 'location']);

    const result = resolveScan('LOC-D-000001');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('AMBIGUOUS_IDENTIFIER');
    expect(result.message).toContain('donor card');
    expect(result.message).toContain('location label');
  });

  it('refuses an unrecognised value and an empty one, with different codes', () => {
    const unrecognised = resolveScan('hello world');
    const empty = resolveScan('   ');
    expect(unrecognised.ok || empty.ok).toBe(false);
    if (unrecognised.ok || empty.ok) return;
    expect(unrecognised.code).toBe('UNRECOGNISED_IDENTIFIER');
    expect(empty.code).toBe('EMPTY_SCAN');
  });
});

describe('a check character of * is valid, and only in the check position', () => {
  // MOD 37-2's alphabet is 0-9, A-Z and '*'. The pattern once allowed only
  // [0-9A-Z] in the check position, so about one correctly generated DIN in
  // 37 was refused by its own validation.
  const starred = 'HAEM126000098';

  it('computes * for a real serial, so the case is not hypothetical', () => {
    expect(mod37CheckCharacter(starred)).toBe('*');
  });

  it('accepts a donation number and a unit label whose check character is *', () => {
    expect(validateScan(`${starred}*`, 'donation').ok).toBe(true);
    expect(validateScan(`${starred}*-E0336`, 'unit').ok).toBe(true);
    expect(validateScan(`${starred}*-E0336-A1`, 'unit').ok).toBe(true);

    const resolved = resolveScan(`${starred}*-E0336`);
    expect(resolved.ok && resolved.kind).toBe('unit');
  });

  it('accepts every DIN the check-character function can produce', () => {
    const seen = new Set<string>();
    for (let serial = 1; serial <= 2000; serial++) {
      const value = din(`HAEM126${String(serial).padStart(6, '0')}`);
      seen.add(value.slice(-1));
      expect(validateScan(value, 'donation').ok).toBe(true);
      expect(validateScan(`${value}-E0336`, 'unit').ok).toBe(true);
    }
    expect(seen.size).toBe(37);
  });

  it('still refuses * anywhere but the check position', () => {
    expect(IDENTIFIER_PATTERNS.donation.test('HAEM12600*098*')).toBe(false);
    expect(IDENTIFIER_PATTERNS.unit.test(`${starred}*-E03*6`)).toBe(false);
    expect(IDENTIFIER_PATTERNS.unit.test(`${starred}*-E0336-A*`)).toBe(false);
  });

  it('still refuses a * check character that is wrong for its DIN', () => {
    // '*' is a valid symbol, not a wildcard: the check must still compute.
    const result = validateScan('HAEM126000041*', 'donation');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('CHECK_CHARACTER_FAILED');
  });
});
