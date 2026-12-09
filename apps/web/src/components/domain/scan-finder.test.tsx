/**
 * Scan anything to open it.
 *
 * The hazards are a misread label that opens a record anyway, and a scan
 * meant for a field that is taken by the screen-wide lookup instead. Each
 * test below drives a keyboard-wedge burst — keystrokes far faster than a
 * person types, ending in Enter — and asserts where it went.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mod37CheckCharacter } from '@/lib/domain/identifiers';

import { ScanFab, ScanFinderProvider } from './scan-finder';

/** The provider and one trigger, as the app mounts them. */
function ScanFinder() {
  return (
    <ScanFinderProvider>
      <ScanFab />
    </ScanFinderProvider>
  );
}

const push = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));

function din(data = 'HAEM126000041'): string {
  return data + mod37CheckCharacter(data);
}

/** A scanner burst: every key in one tick, then Enter. */
function scan(value: string, target: Window | Element = window): void {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    act(() => {
      for (const key of value) fireEvent.keyDown(target, { key });
      fireEvent.keyDown(target, { key: 'Enter' });
    });
  } finally {
    clock.mockRestore();
  }
}

beforeEach(() => {
  push.mockReset();
});

describe('a scan from anywhere opens what was scanned', () => {
  it('opens a unit when its label is scanned', () => {
    render(<ScanFinder />);
    scan(`${din()}-E0336`);
    expect(push).toHaveBeenCalledWith(`/inventory/${din()}-E0336`);
  });

  it('opens a request when its number is scanned', () => {
    render(<ScanFinder />);
    scan('REQ-2026-000118');
    expect(push).toHaveBeenCalledWith('/requests/REQ-2026-000118');
  });
});

describe('a misread scan opens nothing and says why', () => {
  it('refuses a unit label whose check character fails', () => {
    const data = 'HAEM126000041';
    const wrong = mod37CheckCharacter(data) === '7' ? '8' : '7';

    render(<ScanFinder />);
    scan(`${data}${wrong}-E0336`);

    expect(push).not.toHaveBeenCalled();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Scan refused');
    expect(alert).toHaveTextContent('check character does not match');
  });

  it('says a valid label with no screen has no screen, without navigating', () => {
    render(<ScanFinder />);
    scan('UTH-P-004412');

    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('No screen');
  });
});

describe('a scan meant for a field stays in that field', () => {
  it('ignores a burst whose target is inside a local scan scope', () => {
    render(
      <>
        <ScanFinder />
        <div data-scan-scope="local">
          <input aria-label="Unit for issue" />
        </div>
      </>,
    );

    scan(`${din()}-E0336`, screen.getByLabelText('Unit for issue'));

    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('typed lookup', () => {
  it('offers no search for a number that looks like a unit label but fails its check', () => {
    // A substring search on a misread number is a second way to land on the
    // wrong unit, so the only answer offered is the refusal.
    const data = 'HAEM126000041';
    const wrong = mod37CheckCharacter(data) === '7' ? '8' : '7';

    render(<ScanFinder />);
    fireEvent.click(screen.getByRole('button', { name: /scan or find/i }));
    fireEvent.change(screen.getByLabelText('Identifier or search text'), {
      target: { value: `${data}${wrong}-E0336` },
    });

    expect(screen.getByText('Refused')).toBeInTheDocument();
    expect(screen.queryByText(/Search inventory for/)).toBeNull();
  });

  it('offers a search for free text', () => {
    render(<ScanFinder />);
    fireEvent.click(screen.getByRole('button', { name: /scan or find/i }));
    fireEvent.change(screen.getByLabelText('Identifier or search text'), {
      target: { value: 'Okonkwo' },
    });

    expect(screen.getByText('Search donors for “Okonkwo”')).toBeInTheDocument();
  });
});
