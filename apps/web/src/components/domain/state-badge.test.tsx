/**
 * These tests guard an accessibility property that is also a safety property.
 *
 * The validated state palette puts "cleared" green and "blocked" red 4.1 ΔE
 * apart under deuteranopia — indistinguishable to roughly one man in twelve.
 * So a state must never be carried by colour alone, and these tests fail if
 * anyone makes the label optional, drops the icon, or renders a bare dot.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { StateTone } from '@/lib/presentation';

import { StateBadge } from './state-badge';

const TONES: readonly StateTone[] = ['cleared', 'caution', 'blocked', 'neutral'];

describe('every state carries a word', () => {
  it.each(TONES)('renders the visible label for tone "%s"', (tone) => {
    render(<StateBadge tone={tone}>Expired</StateBadge>);
    expect(screen.getByText('Expired')).toBeInTheDocument();
  });

  it('announces the tone to a screen reader as well as the label', () => {
    const { container } = render(<StateBadge tone="blocked">Expired</StateBadge>);

    // "Blocked: Expired" — the state word is not left to the colour.
    expect(container.textContent).toContain('Blocked');
    expect(container.textContent).toContain('Expired');
  });

  it.each([
    ['cleared', 'Cleared'],
    ['caution', 'Needs attention'],
    ['blocked', 'Blocked'],
  ] as const)('prefixes tone "%s" with "%s" for assistive technology', (tone, word) => {
    const { container } = render(<StateBadge tone={tone}>Something</StateBadge>);
    expect(container.textContent).toContain(word);
  });
});

describe('every state carries a shape', () => {
  it.each(TONES)('renders an icon alongside the label for tone "%s"', (tone) => {
    const { container } = render(<StateBadge tone={tone}>Label</StateBadge>);

    const icon = container.querySelector('svg');
    expect(icon).not.toBeNull();
    // Decorative: the word is what is read, the icon reinforces it.
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('gives each tone a distinct icon, so shape alone separates them', () => {
    const shapes = TONES.map((tone) => {
      const { container } = render(<StateBadge tone={tone}>Label</StateBadge>);
      return container.querySelector('svg')?.outerHTML ?? '';
    });

    expect(new Set(shapes).size).toBe(TONES.length);
  });
});

describe('the tone is exposed for styling without being the only signal', () => {
  it.each(TONES)('stamps data-tone="%s"', (tone) => {
    const { container } = render(<StateBadge tone={tone}>Label</StateBadge>);
    expect(container.querySelector('[data-slot="state-badge"]')?.getAttribute('data-tone')).toBe(
      tone,
    );
  });

  it('renders at two sizes without losing the label', () => {
    for (const size of ['sm', 'md'] as const) {
      const { container } = render(
        <StateBadge tone="caution" size={size}>
          Below minimum
        </StateBadge>,
      );
      expect(container.textContent).toContain('Below minimum');
      expect(container.querySelector('svg')).not.toBeNull();
    }
  });
});
