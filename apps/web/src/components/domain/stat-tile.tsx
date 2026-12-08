import type * as React from 'react';

import { StateBadge } from '@/components/domain/state-badge';
import type { StateTone } from '@/lib/presentation';
import { cn } from '@/lib/utils';

/**
 * A single headline figure.
 *
 * Not a chart. When the data's job is "tell me one number", a chart is a
 * decoration around the number, so the number is the whole mark: large, in
 * the same sans as everything else, with proportional figures (tabular digits
 * look loose at display size). The line beneath it, in mono, is the context a
 * reader needs to trust the number — what it excludes, what it is waiting on.
 *
 * `state` is optional and, when given, renders through `StateBadge` — so a
 * tile that reports a problem says so in words next to the figure. `aside` is
 * decoration only and is hidden from assistive technology.
 */
export function StatTile({
  label,
  value,
  unit,
  sub,
  hint,
  state,
  icon: Icon,
  aside,
  className,
}: {
  readonly label: string;
  readonly value: string | number;
  readonly unit?: string;
  /** One line of context under the figure, set in mono. */
  readonly sub?: string;
  readonly hint?: string;
  readonly state?: { readonly tone: StateTone; readonly label: string };
  readonly icon?: React.ComponentType<{ className?: string }>;
  /** A decorative illustration on the right of the tile. */
  readonly aside?: React.ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn('surface relative flex flex-col overflow-hidden p-5', className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        {Icon !== undefined && <Icon className="size-4 shrink-0 text-muted-foreground/70" />}
      </div>

      <p className="relative z-10 mt-3 flex items-baseline gap-1.5">
        <span className="text-4xl font-medium tracking-tight text-foreground">{value}</span>
        {unit !== undefined && <span className="text-sm text-muted-foreground">{unit}</span>}
      </p>

      {sub !== undefined && (
        <p className="relative z-10 mt-2 font-mono text-xs text-muted-foreground">{sub}</p>
      )}

      {state !== undefined && (
        <div className="relative z-10 mt-3">
          <StateBadge tone={state.tone}>{state.label}</StateBadge>
        </div>
      )}

      {hint !== undefined && (
        <p className="relative z-10 mt-auto max-w-[36ch] pt-3 text-xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      )}

      {aside !== undefined && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 hidden items-center pr-6 sm:flex"
        >
          {aside}
        </div>
      )}
    </div>
  );
}
