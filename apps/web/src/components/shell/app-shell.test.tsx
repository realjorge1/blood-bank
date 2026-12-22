/**
 * The sidebar's behaviour, as the reader meets it.
 *
 * Collapsed by default; one control on the rail's edge opens and closes it —
 * a button of its own, not the logo in disguise — and the choice is
 * remembered. The open section is marked in the accessibility tree and in
 * weight, not by a shape at the edge. Sections are grouped, with the unit's
 * journey in the order a unit travels. Every icon carries the motion wrappers,
 * and the wave runs top to bottom. The collapsed red-cell tile still tells a
 * screen reader every group's holding.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScanFinderProvider } from '@/components/domain/scan-finder';

import { AppShell, type ShellNav } from './app-shell';
import { SECTION_GROUPS, SECTIONS, SIDEBAR_COOKIE } from './sections';

vi.mock('next/navigation', () => ({
  usePathname: () => '/lab',
  useRouter: () => ({ push: vi.fn() }),
}));

const NAV: ShellNav = {
  counts: { '/lab': { value: 10, describes: 'units in quarantine' } },
  groups: [],
  asOf: null,
};

const NAV_WITH_STOCK: ShellNav = {
  ...NAV,
  groups: [
    { group: 'O-', available: 2, minimum: 6 },
    { group: 'A+', available: 9, minimum: 6 },
  ],
};

function renderShell(initiallyExpanded = false, nav: ShellNav = NAV) {
  return render(
    <ScanFinderProvider>
      <AppShell nav={nav} initiallyExpanded={initiallyExpanded}>
        <input aria-label="A field on the page" />
      </AppShell>
    </ScanFinderProvider>,
  );
}

const sidebar = () => screen.getByRole('complementary', { name: 'Sidebar' });

beforeEach(() => {
  document.cookie = `${SIDEBAR_COOKIE}=; max-age=0; path=/`;
});

describe('one open/close control, on the rail’s edge', () => {
  it('starts collapsed, with one control to open it and none to close it', () => {
    renderShell();
    expect(within(sidebar()).getByRole('button', { name: 'Open sidebar' })).toBeInTheDocument();
    expect(within(sidebar()).queryByRole('button', { name: 'Close sidebar' })).toBeNull();
  });

  it('opens and closes, and remembers the choice', () => {
    renderShell();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Open sidebar' }));

    const close = within(sidebar()).getByRole('button', { name: 'Close sidebar' });
    expect(close).toHaveAttribute('aria-expanded', 'true');
    expect(document.cookie).toContain(`${SIDEBAR_COOKIE}=expanded`);

    fireEvent.click(close);
    expect(within(sidebar()).getByRole('button', { name: 'Open sidebar' })).toBeInTheDocument();
    expect(document.cookie).toContain(`${SIDEBAR_COOKIE}=collapsed`);
  });

  it('toggles on "[" — but never while the reader is typing in a field', () => {
    renderShell();

    act(() => {
      fireEvent.keyDown(screen.getByLabelText('A field on the page'), { key: '[' });
    });
    expect(within(sidebar()).queryByRole('button', { name: 'Close sidebar' })).toBeNull();

    act(() => {
      fireEvent.keyDown(document.body, { key: '[' });
    });
    expect(within(sidebar()).getByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
  });
});

describe('the control is its own button, not the logo', () => {
  it('leaves the mark as a plain link home, collapsed and expanded', () => {
    for (const expanded of [false, true]) {
      const { unmount } = renderShell(expanded);
      const home = within(sidebar()).getByRole('link', { name: 'HeartBeat — overview' });
      expect(home).toHaveAttribute('href', '/');
      expect(within(home).queryByRole('button')).toBeNull();
      expect(
        within(sidebar()).getAllByRole('button', { name: /^(Open|Close) sidebar$/ }),
      ).toHaveLength(1);
      unmount();
    }
  });
});

describe('the sections are grouped', () => {
  it('lists the unit journey in the order a unit travels, then monitoring', () => {
    renderShell(true);
    const nav = within(sidebar()).getByRole('navigation', { name: 'Sections' });
    const journey = within(nav).getByRole('group', { name: 'Unit journey' });
    const order = within(journey)
      .getAllByRole('link')
      .map((link) => SECTIONS.find((section) => link.textContent.startsWith(section.label))?.label);
    expect(order).toEqual(['Donors', 'Donations', 'Laboratory', 'Inventory', 'Requests']);
    const monitoring = within(nav).getByRole('group', { name: 'Monitoring' });
    expect(within(monitoring).getByRole('link', { name: /Cold chain/ })).toBeInTheDocument();
  });

  it('puts every section in exactly one group', () => {
    const keys = SECTION_GROUPS.map((g) => g.key);
    for (const section of SECTIONS) {
      expect(keys.filter((k) => k === section.group)).toHaveLength(1);
    }
  });
});

describe('the collapsed red-cell tile', () => {
  it('goes to the red-cell inventory and still reads out every group, below-minimum in words', () => {
    renderShell(false, NAV_WITH_STOCK);
    const tile = within(sidebar()).getByRole('link', { name: /Red cells available by group/ });
    expect(tile).toHaveAttribute('href', '/inventory?component=red_cells&status=available');
    expect(tile).toHaveAccessibleName(
      'Red cells available by group: O- 2, below the minimum of 6; A+ 9',
    );
  });
});

describe('the open section is marked simply', () => {
  it('is the current page to assistive technology, and bolder than the rest', () => {
    renderShell(true);
    const nav = within(sidebar()).getByRole('navigation', { name: 'Sections' });
    const lab = within(nav).getByRole('link', { name: /Laboratory/ });
    const donors = within(nav).getByRole('link', { name: /Donors/ });

    expect(lab).toHaveAttribute('aria-current', 'page');
    expect(lab).toHaveClass('font-semibold');
    expect(donors).not.toHaveAttribute('aria-current');
    expect(donors).not.toHaveClass('font-semibold');
  });

  it('keeps every section name in the accessibility tree while collapsed', () => {
    renderShell(false);
    const nav = within(sidebar()).getByRole('navigation', { name: 'Sections' });
    for (const section of SECTIONS) {
      expect(within(nav).getByRole('link', { name: new RegExp(section.label) })).toBeVisible();
    }
  });
});

describe('icon motion', () => {
  it('gives every icon both motion wrappers, with its section’s movement', () => {
    const { container } = renderShell();
    const waves = container.querySelectorAll<HTMLElement>('nav .nav-icon-wave');
    expect(waves).toHaveLength(SECTIONS.length);
    waves.forEach((wave, i) => {
      expect(wave.dataset.motion).toBe(SECTIONS[i]?.motion);
      expect(wave.querySelector('.nav-icon-hover')).not.toBeNull();
    });
  });

  it('runs the wave top to bottom: each icon starts after the one above it', () => {
    const { container } = renderShell();
    const delays = [...container.querySelectorAll<HTMLElement>('nav .nav-icon-wave')].map((w) =>
      Number.parseInt(w.style.animationDelay, 10),
    );
    for (let i = 1; i < delays.length; i++) {
      expect(delays[i]).toBeGreaterThan(delays[i - 1] ?? Number.POSITIVE_INFINITY);
    }
  });
});
