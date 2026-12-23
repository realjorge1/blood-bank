import { AlertTriangleIcon, CheckCircle2Icon, CircleDashedIcon, XCircleIcon } from 'lucide-react';
import type * as React from 'react';

import type { StateTone } from '@/lib/presentation';
import { cn } from '@/lib/utils';

/**
 * The only component in this app permitted to render a clinical state colour.
 *
 * Why it is shaped this way:
 *
 * The validated state palette puts "cleared" green and "blocked" red 4.1 ΔE
 * apart under deuteranopia. For a reader with the commonest form of colour
 * blindness — roughly one man in twelve, and some of them are the people
 * working the bench at 3am — those two are effectively the same colour. A
 * red/green dot would therefore communicate *nothing* to them about whether a
 * unit may be issued.
 *
 * So `children` is required, not optional. There is no way to construct this
 * component without a word, and each tone carries a distinct icon shape as
 * well. Colour is the third redundant channel, not the first.
 *
 * `aria-label` is derived from the tone and the label together, so a screen
 * reader hears "blocked: expired", not "expired".
 */

const TONE_STYLES: Readonly<Record<StateTone, string>> = {
  cleared: 'border-cleared/25 bg-cleared/10 text-cleared',
  caution: 'border-caution/25 bg-caution/10 text-caution',
  blocked: 'border-blocked/30 bg-blocked/10 text-blocked',
  neutral: 'border-white/10 bg-white/4 text-muted-foreground',
};

const TONE_ICONS: Readonly<Record<StateTone, React.ComponentType<{ className?: string }>>> = {
  cleared: CheckCircle2Icon,
  caution: AlertTriangleIcon,
  blocked: XCircleIcon,
  neutral: CircleDashedIcon,
};

/** The word a screen reader hears before the label. */
const TONE_WORDS: Readonly<Record<StateTone, string>> = {
  cleared: 'Cleared',
  caution: 'Needs attention',
  blocked: 'Blocked',
  neutral: 'Status',
};

export interface StateBadgeProps {
  readonly tone: StateTone;
  /** Required. A state is never communicated by colour alone. */
  readonly children: React.ReactNode;
  readonly className?: string;
  /** Larger form, for the one headline state on a detail page. */
  readonly size?: 'sm' | 'md';
}

export function StateBadge({ tone, children, className, size = 'sm' }: StateBadgeProps) {
  const Icon = TONE_ICONS[tone];

  return (
    <span
      data-slot="state-badge"
      data-tone={tone}
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border font-medium whitespace-nowrap',
        size === 'sm' ? 'px-2 py-0.5 text-caption' : 'px-2.5 py-1 text-xs',
        TONE_STYLES[tone],
        className,
      )}
    >
      <Icon className={cn('shrink-0', size === 'sm' ? 'size-3' : 'size-3.5')} aria-hidden="true" />
      <span className="sr-only">{TONE_WORDS[tone]}: </span>
      {children}
    </span>
  );
}
