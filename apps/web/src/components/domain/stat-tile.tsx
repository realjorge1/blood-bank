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
  breakdown,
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
  readonly breakdown?: readonly { label: string; value: number }[];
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
    <div
      className={cn(
        'surface @container relative flex min-w-0 flex-col overflow-hidden p-4 sm:p-5',
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        {Icon !== undefined && (
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-xl border border-foreground/10 bg-background/50"
          >
            <Icon className="size-4 text-foreground" />
          </span>
        )}
        <p className="text-sm font-semibold tracking-tight text-foreground">{label}</p>
      </div>

      <div className="relative z-10 mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <p className="flex items-baseline gap-1.5">
          <span className="text-4xl font-semibold tracking-tight text-foreground">{value}</span>
          {unit !== undefined && <span className="text-sm text-muted-foreground">{unit}</span>}
        </p>
        {breakdown?.map((item) => (
          <div key={item.label} className="border-l border-foreground/20 pl-3">
            <div className="text-xl font-semibold tnum">{item.value}</div>
            <div className="text-xs text-muted-foreground">{item.label}</div>
          </div>
        ))}
      </div>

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
          className="unit-art pointer-events-none absolute inset-y-0 right-0 hidden items-center pr-6 @min-[35rem]:flex"
        >
          {aside}
        </div>
      )}
    </div>
  );
}
