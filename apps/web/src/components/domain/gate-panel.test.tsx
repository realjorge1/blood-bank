/**
 * The gate panel is how a refusal reaches a person. These tests assert the
 * two rules that make it useful rather than merely accurate:
 *
 *  1. Every blocker shows its required action, not just its reason.
 *  2. The guarded action is absent while the gate is blocked — not disabled.
 *     A disabled button invites someone to look for the way to enable it; an
 *     absent one sends them to the list of what to fix.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { SafetyBlocker } from '@/lib/domain/blockers';

import { GatePanel } from './gate-panel';

const BLOCKERS: readonly SafetyBlocker[] = [
  {
    code: 'UNIT_EXPIRED',
    reason: 'The unit is past its expiry. An expired unit can never be released.',
    requiredAction: 'Discard the unit against a recorded reason.',
  },
  {
    code: 'LABEL_NOT_VERIFIED',
    reason: 'The printed label has not been scanned back and confirmed against the record.',
    requiredAction: 'Scan the unit label to verify it against this record.',
  },
];

function renderBlocked() {
  return render(
    <GatePanel
      title="Release gate"
      description="What stands between this unit and the shelf."
      blockers={BLOCKERS}
      clearedMessage="Nothing outstanding."
      action={<button type="button">Release into stock</button>}
    />,
  );
}

describe('a blocked gate', () => {
  it('shows every reason', () => {
    renderBlocked();
    for (const blocker of BLOCKERS) {
      expect(screen.getByText(blocker.reason)).toBeInTheDocument();
    }
  });

  it('shows every required action, not just the reasons', () => {
    renderBlocked();
    for (const blocker of BLOCKERS) {
      expect(screen.getByText(blocker.requiredAction, { exact: false })).toBeInTheDocument();
    }
  });

  it('shows the machine-readable code for each blocker', () => {
    renderBlocked();
    expect(screen.getByText('UNIT_EXPIRED')).toBeInTheDocument();
    expect(screen.getByText('LABEL_NOT_VERIFIED')).toBeInTheDocument();
  });

  it('counts the blockers in words', () => {
    renderBlocked();
    expect(screen.getByText('2 blockers')).toBeInTheDocument();
  });

  it('does not render the guarded action at all', () => {
    renderBlocked();
    expect(screen.queryByRole('button', { name: 'Release into stock' })).toBeNull();
  });

  it('says why the action is unavailable', () => {
    renderBlocked();
    expect(
      screen.getByText(/unavailable until every blocker above is resolved/i),
    ).toBeInTheDocument();
  });

  it('does not rely on colour to say it is blocked', () => {
    const { container } = renderBlocked();
    expect(container.textContent).toContain('Blocked');
  });
});

describe('a clear gate', () => {
  function renderClear() {
    return render(
      <GatePanel
        title="Release gate"
        description="What stands between this unit and the shelf."
        blockers={[]}
        clearedMessage="The record is clear."
        action={<button type="button">Release into stock</button>}
      />,
    );
  }

  it('says there are no blockers', () => {
    renderClear();
    expect(screen.getByText('No blockers')).toBeInTheDocument();
  });

  it('renders the cleared message', () => {
    renderClear();
    expect(screen.getByText('The record is clear.')).toBeInTheDocument();
  });

  it('renders the guarded action', () => {
    renderClear();
    expect(screen.getByRole('button', { name: 'Release into stock' })).toBeInTheDocument();
  });

  it('uses singular wording for a single blocker', () => {
    render(
      <GatePanel
        title="Issue gate"
        description="Checked again at this instant."
        blockers={[BLOCKERS[0] as SafetyBlocker]}
        clearedMessage="Clear."
      />,
    );
    expect(screen.getByText('1 blocker')).toBeInTheDocument();
  });

  it('is labelled by its title for assistive technology', () => {
    renderClear();
    expect(screen.getByRole('region', { name: 'Release gate' })).toBeInTheDocument();
  });
});
