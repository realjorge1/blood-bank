/**
 * "No two cards show the light at once" is kept by construction: there is
 * one star, and it moves between cards. These tests hold that shape, and
 * hold that nothing moves under reduced motion.
 */

import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ShootingStars } from './shooting-stars';

function stubMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reduce && query.includes('reduce'),
      media: query,
      addEventListener: vi.fn(),
    })),
  );
}

function renderCards() {
  return render(
    <ShootingStars>
      <div className="surface">One</div>
      <div className="surface">Two</div>
      <div className="surface">Three</div>
    </ShootingStars>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the shooting star', () => {
  it('is a single overlay, however many cards there are, and hidden from assistive technology', () => {
    stubMotion(false);
    const { container } = renderCards();
    const stars = container.querySelectorAll('svg');
    expect(stars).toHaveLength(1);
    expect(stars[0]).toHaveAttribute('aria-hidden', 'true');
    expect(stars[0]).toHaveClass('pointer-events-none');
  });

  it('never appears under reduced motion', () => {
    stubMotion(true);
    const animate = vi.fn();
    Element.prototype.animate = animate;
    const { container } = renderCards();
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(animate).not.toHaveBeenCalled();
    expect(container.querySelector('svg')?.style.visibility).not.toBe('visible');
  });
});
