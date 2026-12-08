/**
 * Scan-to-open routing.
 *
 * The failure that matters is a bad scan that opens something anyway. These
 * tests try to get a misread or ambiguous value onto a route.
 */

import { describe, expect, it } from 'vitest';

import { IDENTIFIER_KINDS, mod37CheckCharacter } from '@/lib/domain/identifiers';

import { scanDestination } from './scan-destination';

function din(data = 'HAEM126000041'): string {
  return data + mod37CheckCharacter(data);
}

describe('a valid scan opens its screen', () => {
  it.each([
    [`${din()}-E0336`, `/inventory/${din()}-E0336`],
    ['HAEM-D-000001', '/donors/HAEM-D-000001'],
    ['REQ-2026-000118', '/requests/REQ-2026-000118'],
    [din(), `/donations/${din()}`],
  ])('%s opens %s', (value, href) => {
    const result = scanDestination(value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.href).toBe(href);
  });

  // About one DIN in 37 ends in '*'. Moved here from the demo-store tests
  // when the store was deleted: the case must not depend on fixture luck.
  it('opens a unit and a donation whose DIN check character is *', () => {
    let data = '';
    for (let serial = 1; serial < 10_000; serial += 1) {
      const candidate = `HAEM126${String(serial).padStart(6, '0')}`;
      if (mod37CheckCharacter(candidate) === '*') {
        data = candidate;
        break;
      }
    }
    expect(data).not.toBe('');
    const starred = `${data}*`;

    const unit = scanDestination(`${starred}-E0336`);
    expect(unit.ok && unit.href).toBe(`/inventory/${encodeURIComponent(starred)}-E0336`);
    const donation = scanDestination(starred);
    expect(donation.ok && donation.href).toBe(`/donations/${encodeURIComponent(starred)}`);
  });

  it('normalises a lower-case scan before routing', () => {
    const result = scanDestination(`  ${din().toLowerCase()}-e0336 `);
    expect(result.ok && result.href).toBe(`/inventory/${din()}-E0336`);
  });
});

describe('a bad scan never reaches a route', () => {
  it('refuses a unit label with a failed check character', () => {
    const data = 'HAEM126000041';
    const wrong = mod37CheckCharacter(data) === '7' ? '8' : '7';

    const result = scanDestination(`${data}${wrong}-E0336`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('CHECK_CHARACTER_FAILED');
    expect(result.valid).toBe(false);
  });

  it('refuses an ambiguous value rather than guessing its kind', () => {
    const result = scanDestination('LOC-D-000001');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('AMBIGUOUS_IDENTIFIER');
  });

  it('refuses free text', () => {
    const result = scanDestination('Adaeze');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('UNRECOGNISED_IDENTIFIER');
  });
});

describe('a valid scan with no screen says so, and is not sent to a list page', () => {
  it.each(['UTH-P-004412', 'HAEM-S-000912', 'ISS-2026-000094', 'LOC-FRIDGE-01', 'TRF-2026-000004'])(
    '%s is refused as valid-but-unrouted',
    (value) => {
      const result = scanDestination(value);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('NO_SCREEN_FOR_KIND');
      expect(result.valid).toBe(true);
      expect(result.message).toMatch(/^That is a valid /);
    },
  );

  it('has an answer for every identifier kind', () => {
    // A new kind added to the domain without a decision here would fall
    // through the switch; the type checker catches that, and this catches
    // a decision that silently returns nothing.
    const samples: Readonly<Record<(typeof IDENTIFIER_KINDS)[number], string>> = {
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

    for (const kind of IDENTIFIER_KINDS) {
      const result = scanDestination(samples[kind]);
      expect(result.ok || result.valid).toBe(true);
    }
  });
});
