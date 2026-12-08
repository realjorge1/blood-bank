/**
 * Identifier tests.
 *
 * The round-trip and wrong-type cases matter most. A barcode that resolves to
 * the WRONG record is far more dangerous than one that fails to resolve, so
 * every test here asserts that invalid or mistyped input fails closed.
 */

import { describe, expect, it } from 'vitest';
import {
  formatDin,
  formatDonorNumber,
  formatIssuanceReference,
  formatPatientNumber,
  formatRequestNumber,
  formatSampleNumber,
  formatUnitNumber,
  hasValidMod37CheckCharacter,
  IDENTIFIER_PATTERNS,
  mod37CheckCharacter,
  parseIdentifier,
  validateScan,
} from './identifiers.js';

describe('MOD 37-2 check character', () => {
  it('round-trips: a computed check character validates', () => {
    const samples = ['K000126000001', 'ABCDE26000042', 'Z999999999999', '00000000000000'];
    for (const body of samples) {
      const full = `${body}${mod37CheckCharacter(body)}`;
      expect(hasValidMod37CheckCharacter(full), `${full} should validate`).toBe(true);
    }
  });

  it('rejects a corrupted check character', () => {
    const body = 'K000126000001';
    const check = mod37CheckCharacter(body);
    const wrong = check === '0' ? '1' : '0';
    expect(hasValidMod37CheckCharacter(`${body}${wrong}`)).toBe(false);
  });

  it('detects any single-character substitution in the body', () => {
    // The point of a check character: a misread digit must not validate.
    const body = 'K000126000001';
    const valid = `${body}${mod37CheckCharacter(body)}`;
    expect(hasValidMod37CheckCharacter(valid)).toBe(true);

    let detected = 0;
    let tested = 0;
    const alphabet = '0123456789';

    for (let i = 5; i < body.length; i += 1) {
      for (const replacement of alphabet) {
        if (body[i] === replacement) continue;
        tested += 1;
        const corrupted = `${body.slice(0, i)}${replacement}${body.slice(i + 1)}`;
        if (!hasValidMod37CheckCharacter(`${corrupted}${mod37CheckCharacter(body)}`)) {
          detected += 1;
        }
      }
    }

    expect(tested).toBeGreaterThan(50);
    // ISO 7064 MOD 37-2 detects all single-character substitutions.
    expect(detected).toBe(tested);
  });

  it('detects adjacent transpositions', () => {
    const body = 'K000126001234';
    const check = mod37CheckCharacter(body);
    let detected = 0;
    let tested = 0;

    for (let i = 5; i < body.length - 1; i += 1) {
      const a = body[i];
      const b = body[i + 1];
      if (a === b || a === undefined || b === undefined) continue;
      tested += 1;
      const swapped = `${body.slice(0, i)}${b}${a}${body.slice(i + 2)}`;
      if (!hasValidMod37CheckCharacter(`${swapped}${check}`)) detected += 1;
    }

    expect(tested).toBeGreaterThan(3);
    expect(detected).toBe(tested);
  });

  it('rejects characters outside the alphabet', () => {
    expect(hasValidMod37CheckCharacter('K0001-6000001')).toBe(false);
    expect(hasValidMod37CheckCharacter('')).toBe(false);
  });
});

describe('identifier formatting', () => {
  it('formats a donor number matching its pattern', () => {
    const value = formatDonorNumber('KBB01', 1);
    expect(value).toBe('KBB01-D-000001');
    expect(IDENTIFIER_PATTERNS.donor.test(value)).toBe(true);
  });

  it('formats a patient and sample number', () => {
    expect(IDENTIFIER_PATTERNS.patient.test(formatPatientNumber('KBB01', 42))).toBe(true);
    expect(IDENTIFIER_PATTERNS.sample.test(formatSampleNumber('KBB01', 42))).toBe(true);
  });

  it('formats a DIN of exactly 14 characters with a valid check character', () => {
    const din = formatDin('K0001', 2026, 19);
    expect(din).toHaveLength(14);
    expect(IDENTIFIER_PATTERNS.donation.test(din)).toBe(true);
    expect(hasValidMod37CheckCharacter(din)).toBe(true);
  });

  // MOD 37-2's alphabet is 0-9, A-Z and '*', so about one DIN in 37 has '*'
  // as its check character. The pattern once allowed only [0-9A-Z] there, and
  // the generator produced DINs its own pattern — and the database — refused.
  it('formats a DIN whose check character is *, and its own pattern accepts it', () => {
    const din = formatDin('K0001', 2026, 389);
    expect(din).toBe('K000126000389*');
    expect(IDENTIFIER_PATTERNS.donation.test(din)).toBe(true);
    expect(hasValidMod37CheckCharacter(din)).toBe(true);
    expect(IDENTIFIER_PATTERNS.unit.test(formatUnitNumber(din, 'RBCLR'))).toBe(true);
    expect(IDENTIFIER_PATTERNS.unit.test(formatUnitNumber(din, 'RBCLR', 'A1'))).toBe(true);
  });

  it('never generates a DIN or unit number that its own pattern refuses', () => {
    // Exhaustive over a range wide enough to hit every check character
    // several times: the generator and the pattern cannot disagree.
    const seen = new Set<string>();
    for (let serial = 1; serial <= 2000; serial++) {
      const din = formatDin('K0001', 2026, serial);
      seen.add(din.slice(-1));
      expect(IDENTIFIER_PATTERNS.donation.test(din)).toBe(true);
      expect(IDENTIFIER_PATTERNS.unit.test(formatUnitNumber(din, 'RBCLR'))).toBe(true);
    }
    expect(seen.size).toBe(37);
  });

  it('refuses * anywhere but the check position', () => {
    expect(IDENTIFIER_PATTERNS.donation.test('K00012600*389*')).toBe(false);
    expect(IDENTIFIER_PATTERNS.donation.test('K000*26000389*')).toBe(false);
    expect(IDENTIFIER_PATTERNS.unit.test('K000126000389*-RBC*R')).toBe(false);
    expect(IDENTIFIER_PATTERNS.unit.test('K000126000389*-RBCLR-A*')).toBe(false);
  });

  it('formats a unit number from a DIN and product code', () => {
    const din = formatDin('K0001', 2026, 19);
    const unit = formatUnitNumber(din, 'RBCLR');
    expect(unit).toBe(`${din}-RBCLR`);
    expect(IDENTIFIER_PATTERNS.unit.test(unit)).toBe(true);
  });

  it('formats a split unit with a division suffix', () => {
    const din = formatDin('K0001', 2026, 19);
    const unit = formatUnitNumber(din, 'RBCLR', 'A1');
    expect(unit).toBe(`${din}-RBCLR-A1`);
    expect(IDENTIFIER_PATTERNS.unit.test(unit)).toBe(true);
  });

  it('rejects a product code containing a hyphen', () => {
    // A hyphen would make the division suffix ambiguous.
    const din = formatDin('K0001', 2026, 19);
    expect(() => formatUnitNumber(din, 'RBC-LR')).toThrow(/alphanumeric only/);
  });

  it('rejects a serial that would overflow its field rather than truncating', () => {
    expect(() => formatDonorNumber('KBB01', 12_345_678)).toThrow(/exceeds 6 digits/);
  });

  it('rejects a non-positive serial', () => {
    expect(() => formatDonorNumber('KBB01', 0)).toThrow(/positive integer/);
  });

  it('rejects an implausible year', () => {
    expect(() => formatDin('K0001', 1999, 1)).toThrow(/between 2000 and 2099/);
  });

  it('rejects a DIN prefix of the wrong length', () => {
    expect(() => formatDin('K01', 2026, 1)).toThrow(/exactly 5 characters/);
  });

  it('formats request and issuance references', () => {
    expect(formatRequestNumber(2026, 142)).toBe('REQ-2026-000142');
    expect(formatIssuanceReference(2026, 7)).toBe('ISS-2026-000007');
  });
});

describe('parseIdentifier', () => {
  const din = formatDin('K0001', 2026, 19);

  it('identifies a DIN', () => {
    const parsed = parseIdentifier(din);
    expect(parsed?.kind).toBe('donation');
    expect(parsed?.din).toBe(din);
  });

  it('identifies a unit and extracts its parts', () => {
    const parsed = parseIdentifier(`${din}-RBCLR-A1`);
    expect(parsed?.kind).toBe('unit');
    expect(parsed?.din).toBe(din);
    expect(parsed?.productCode).toBe('RBCLR');
    expect(parsed?.division).toBe('A1');
  });

  it('identifies a unit without a division', () => {
    const parsed = parseIdentifier(`${din}-RBCLR`);
    expect(parsed?.kind).toBe('unit');
    expect(parsed?.productCode).toBe('RBCLR');
    expect(parsed?.division).toBeUndefined();
  });

  it('prefers unit over donation for a unit identifier', () => {
    // A unit identifier begins with a complete DIN; matching 'donation' first
    // would silently mis-type every unit scan.
    expect(parseIdentifier(`${din}-RBCLR`)?.kind).toBe('unit');
  });

  it('identifies donor, patient, sample, request and location', () => {
    expect(parseIdentifier('KBB01-D-000001')?.kind).toBe('donor');
    expect(parseIdentifier('KBB01-P-000001')?.kind).toBe('patient');
    expect(parseIdentifier('KBB01-S-000001')?.kind).toBe('sample');
    expect(parseIdentifier('REQ-2026-000142')?.kind).toBe('request');
    expect(parseIdentifier('LOC-FRIDGE1')?.kind).toBe('location');
  });

  it('normalises case and whitespace', () => {
    expect(parseIdentifier('  kbb01-d-000001  ')?.value).toBe('KBB01-D-000001');
  });

  it('fails closed on a DIN with a bad check character', () => {
    const corrupted = `${din.slice(0, 13)}${din[13] === '0' ? '1' : '0'}`;
    expect(parseIdentifier(corrupted)).toBeNull();
  });

  it('fails closed on a unit whose DIN check character is wrong', () => {
    const corrupted = `${din.slice(0, 13)}${din[13] === '0' ? '1' : '0'}-RBCLR`;
    expect(parseIdentifier(corrupted)).toBeNull();
  });

  it('returns null for unrecognised input', () => {
    expect(parseIdentifier('')).toBeNull();
    expect(parseIdentifier('hello world')).toBeNull();
    expect(parseIdentifier('12345')).toBeNull();
    expect(parseIdentifier('<script>alert(1)</script>')).toBeNull();
  });
});

describe('validateScan — FR-BAR-04', () => {
  const din = formatDin('K0001', 2026, 19);

  it('accepts the expected type', () => {
    const result = validateScan(`${din}-RBCLR`, 'unit');
    expect(result.ok).toBe(true);
  });

  it('accepts a unit whose DIN check character is *, and parses the DIN out whole', () => {
    const starred = formatDin('K0001', 2026, 389);
    const result = validateScan(`${starred}-RBCLR`, 'unit');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.parsed.din).toBe(starred);
  });

  it('rejects a donor card scanned into a unit field', () => {
    const result = validateScan('KBB01-D-000001', 'unit');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCAN_WRONG_TYPE');
      // The message must name both what was expected and what was scanned.
      expect(result.message).toContain('unit');
      expect(result.message).toContain('donor');
    }
  });

  it('rejects an unrecognised barcode with actionable guidance', () => {
    const result = validateScan('NONSENSE', 'unit');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCAN_UNRECOGNISED');
      expect(result.message).toMatch(/manual entry/i);
    }
  });
});
