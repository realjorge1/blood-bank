/**
 * The forward trace is what a look-back reads: "where did everything from
 * this donation go?". These tests hold it to three things:
 *
 *  1. Every bag made from the donation appears, in order, with a link to its
 *     record — a trace that drops a bag is the failure that matters.
 *  2. A bag in custody with no location says "location unknown", never a
 *     blank that reads as "somewhere in the fridge".
 *  3. It ends at the blood bank and says why, instead of drawing an empty
 *     recipient column that would read as "nobody received this".
 */

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { DonationDetail } from '@/lib/data/gateway';
import { traceDestination } from '@/lib/trace';

import { DonationTrace } from './donation-trace';

type Unit = DonationDetail['units'][number];

function unit(overrides: Partial<Unit> & Pick<Unit, 'unitNumber' | 'status'>): Unit {
  return {
    id: overrides.unitNumber,
    productCode: 'RBCLR',
    productName: 'Red cells, leucodepleted',
    componentClass: 'red_cells',
    aboGroup: 'O',
    rhFactor: 'negative',
    expiresAt: '2027-01-05T10:00:00.000Z',
    releasedAt: null,
    location: { code: 'FRIDGE1', name: 'Issue fridge 1' },
    attributes: [],
    ...overrides,
  };
}

function donation(units: Unit[]): DonationDetail {
  return {
    id: 'd1',
    din: 'K0001260000019',
    donor: {
      id: 'p1',
      donorNumber: 'KBB01-D-000001',
      identity: { givenName: 'Test', familyName: 'Donor' },
      historicalGroup: null,
    },
    kind: 'whole_blood',
    status: 'processed',
    collectionStartedAt: '2026-11-20T08:00:00.000Z',
    collectionEndedAt: '2026-11-20T08:12:00.000Z',
    volumeMl: 450,
    bagLotNumber: null,
    anticoagulant: null,
    collectedBy: null,
    venepunctureSite: null,
    group: { abo: 'O', rh: 'negative' },
    groupDiscrepancy: null,
    testing: { completeAt: '2026-11-21T09:00:00.000Z', passed: true },
    deferralOverride: null,
    discard: null,
    units,
    adverseReactions: [],
  };
}

describe('DonationTrace', () => {
  it('lists every bag from the donation, each linked to its record, after donor, donation and panel', () => {
    render(
      <DonationTrace
        donation={donation([
          unit({ unitNumber: 'K0001260000019-RBCLR', status: 'available' }),
          unit({
            unitNumber: 'K0001260000019-FFP',
            status: 'quarantined',
            productName: 'Fresh frozen plasma',
            componentClass: 'plasma',
            location: { code: 'QFREEZER', name: 'Quarantine freezer' },
          }),
        ])}
      />,
    );

    const trace = screen.getByRole('list', { name: 'Forward trace' });
    const steps = within(trace).getAllByRole('listitem');
    // Donor, donation, panel, then the components step and its two bags.
    expect(steps[0]).toHaveTextContent('KBB01-D-000001');
    expect(steps[1]).toHaveTextContent('K0001260000019');
    expect(steps[2]).toHaveTextContent('Panel complete and passed');

    const components = screen.getByRole('list', { name: 'Components' });
    const bags = within(components).getAllByRole('listitem');
    expect(bags).toHaveLength(2);
    expect(within(bags[0] as HTMLElement).getByRole('link')).toHaveAttribute(
      'href',
      '/inventory/K0001260000019-RBCLR',
    );
    expect(bags[0]).toHaveTextContent('Issue fridge 1');
    expect(bags[1]).toHaveTextContent('Quarantine freezer');
    expect(bags[1]).toHaveTextContent('Not issuable until released');
  });

  it('says "location unknown" for a bag in custody that has no location', () => {
    render(
      <DonationTrace
        donation={donation([
          unit({ unitNumber: 'K0001260000019-RBCLR', status: 'quarantined', location: null }),
        ])}
      />,
    );
    expect(screen.getByText('Location unknown')).toBeInTheDocument();
    expect(screen.getByText(/not found at a stock count/i)).toBeInTheDocument();
  });

  it('ends at the blood bank and says where the recipient will come from', () => {
    render(<DonationTrace donation={donation([])} />);
    expect(screen.getByText(/the trace ends at the blood bank/i)).toBeInTheDocument();
    expect(screen.queryByText(/recipient:/i)).not.toBeInTheDocument();
  });

  it('a failed panel is shown as failed, in words', () => {
    const failed = {
      ...donation([]),
      testing: { completeAt: '2026-11-21T09:00:00.000Z', passed: false },
    };
    render(<DonationTrace donation={failed} />);
    expect(screen.getByText('Panel failed')).toBeInTheDocument();
  });
});

describe('traceDestination', () => {
  it('never leaves a bag in custody without a place or a reason', () => {
    for (const status of [
      'in_preparation',
      'quarantined',
      'available',
      'reserved',
      'expired',
      'recalled',
      'returned',
    ] as const) {
      const lost = traceDestination(status, null);
      expect(lost.where, status).toBe('Location unknown');
      const shelved = traceDestination(status, { name: 'Issue fridge 1' });
      expect(shelved.where, status).toBe('Issue fridge 1');
    }
  });

  it('does not pretend to know a recipient before issue exists', () => {
    expect(traceDestination('issued', null).detail).toMatch(/module M6/);
    expect(traceDestination('transfused', null).detail).toMatch(/module M6/);
  });

  it('a discarded bag ends the line', () => {
    expect(traceDestination('discarded', null).where).toBe('Discarded');
  });
});
