/**
 * The expiry chart's counts.
 *
 * What would mislead: a unit counted twice, a unit silently dropped, a unit
 * past its expiry drawn as ordinary stock, or a held-back unit drawn as
 * issuable. Each test tries one of those.
 */

import { describe, expect, it } from 'vitest';

import { type HorizonUnit, expiryHorizon } from './expiry-horizon';

const NOW = '2026-11-28T12:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number): string => new Date(Date.parse(NOW) + days * DAY).toISOString();

const unit = (overrides: Partial<HorizonUnit> & { days: number }): HorizonUnit => ({
  status: overrides.status ?? 'available',
  origin: overrides.origin ?? 'in_house',
  expiresAt: inDays(overrides.days),
});

describe('stock by expiry week', () => {
  it('places a unit in the week it expires, split by provenance', () => {
    const h = expiryHorizon(
      [unit({ days: 1 }), unit({ days: 8, origin: 'external' }), unit({ days: 13 })],
      NOW,
    );
    expect(h.weeks.map((w) => [w.collected, w.received])).toEqual([
      [1, 0],
      [1, 1],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  it('never draws a held-back unit as issuable', () => {
    const h = expiryHorizon(
      [
        unit({ days: 3, status: 'quarantined' }),
        unit({ days: 3, status: 'reserved' }),
        unit({ days: 3, status: 'in_preparation' }),
      ],
      NOW,
    );
    expect(h.weeks[0]).toMatchObject({ collected: 0, received: 0, heldBack: 3 });
    expect(h.issuable).toBe(0);
    expect(h.heldBack).toBe(3);
  });

  it('surfaces a unit past its expiry instead of drawing it as stock', () => {
    const h = expiryHorizon([unit({ days: -1 }), unit({ days: -2, status: 'quarantined' })], NOW);
    expect(h.pastExpiryOnShelf).toBe(2);
    expect(h.weeks.every((w) => w.collected + w.received + w.heldBack === 0)).toBe(true);
    expect(h.issuable + h.heldBack).toBe(0);
  });

  it('counts units beyond the drawn weeks rather than dropping them', () => {
    const h = expiryHorizon([unit({ days: 200 }), unit({ days: 2 })], NOW, 6);
    expect(h.beyond).toBe(1);
    expect(h.issuable).toBe(2);
  });

  it('ignores units no longer in the stock picture', () => {
    const h = expiryHorizon(
      [
        unit({ days: 5, status: 'issued' }),
        unit({ days: 5, status: 'discarded' }),
        unit({ days: 5, status: 'expired' }),
      ],
      NOW,
    );
    expect(h.issuable + h.heldBack + h.beyond + h.pastExpiryOnShelf).toBe(0);
  });

  it('accounts for every counted unit exactly once', () => {
    const units = [
      unit({ days: 1 }),
      unit({ days: 9, origin: 'external' }),
      unit({ days: 20, status: 'reserved' }),
      unit({ days: 400 }),
      unit({ days: -3 }),
    ];
    const h = expiryHorizon(units, NOW);
    const inWeeks = h.weeks.reduce((n, w) => n + w.collected + w.received + w.heldBack, 0);
    expect(inWeeks + h.beyond + h.pastExpiryOnShelf).toBe(units.length);
  });
});
