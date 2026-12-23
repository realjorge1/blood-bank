import { vi } from 'vitest';
vi.mock('./actions', () => ({ persistPlanning: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect } from 'vitest';
import { Planning } from './planning';
it('keeps projections off until a source is selected and clears entered data on group changes', () => {
  render(
    <Planning
      days={30}
      data={{
        cutoff: '2026-10-31T00:00:00Z',
        since: '2026-10-01T00:00:00Z',
        shelf: [],
        recorded: 0,
        losses: [],
        minimums: { 'A+': 1, 'O+': 2, 'A-': 1, 'O-': 2, 'AB+': 1, 'AB-': 2, 'B+': 1, 'B-': 2 },
        ledger: {
          opening: 0,
          entered: 0,
          left: 0,
          received: 0,
          issued: 0,
          previousReceived: 0,
          previousIssued: 0,
          previousWaste: 0,
        },
      }}
    />,
  );
  expect(screen.queryByRole('img', { name: /Daily demand/ })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: /Demand/ }), {
    target: { value: 'manual' },
  });
  fireEvent.change(screen.getByLabelText('Daily request totals'), {
    target: { value: Array.from({ length: 84 }, () => 5).join(',') },
  });
  fireEvent.click(screen.getByText('Run forecast'));
  expect(screen.getByText(/35 units expected/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: /Group/ }), { target: { value: 'A+' } });
  expect(screen.queryByText(/35 units expected/)).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: /Demand/ }), { target: { value: 'demo' } });
  expect(screen.getByText(/Synthetic demand · all 32/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Lead time in days'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('2026-11-01'), { target: { value: '8' } });
  expect(screen.getByText(/units short before normal lead time/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Re-run forecast'));
  expect(screen.getByText('Save forecast and plan')).toBeEnabled();
}, 15000);
