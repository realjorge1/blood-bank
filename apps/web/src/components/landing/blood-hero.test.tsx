/**
 * The hero is decoration around a real heading. These are the promises that
 * matter on a clinical overview: the heading is text, the picture is hidden
 * from assistive technology, nothing in it is a figure, and when the particle
 * field cannot run the reader still gets the heading and the picture.
 */

import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BloodHero } from './blood-hero';

const META = 'Sunday 29 November 2026 · shelf read at 14:54';

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener: vi.fn() })),
  );
});

function renderHero() {
  return render(<BloodHero kicker="Shift overview" meta={META} />);
}

describe('the overview hero', () => {
  it('is headed by real text, not by the particles that draw it', () => {
    renderHero();
    expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(
      'Donate blood, save a life',
    );
  });

  it('hides its canvas and its picture from assistive technology', () => {
    const { container } = renderHero();
    expect(container.querySelector('canvas')).toHaveAttribute('aria-hidden', 'true');
    for (const img of container.querySelectorAll('img')) {
      expect(img).toHaveAttribute('alt', '');
    }
  });

  it('carries no figure of its own — the only digits are the date line it is given', () => {
    const { container } = renderHero();
    const text = (container.textContent ?? '').replace(META, '');
    expect(text).not.toMatch(/\d/);
  });

  it('falls back to the still picture, with the heading visible, when the field cannot run', async () => {
    // jsdom has no WebGL and cannot decode images: the same path as a
    // browser without WebGL 2 or on a software renderer.
    const { container } = renderHero();
    const hero = container.querySelector('[data-particles]');
    await waitFor(() => {
      expect(hero).toHaveAttribute('data-particles', 'still');
    });
    expect(container.querySelector('img')).toHaveAttribute('src', '/hero/blood-donation.webp');
  });
});
