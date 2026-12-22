'use client';
import { useState } from 'react';
import Link from 'next/link';

import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import type { StockLevel } from '@/components/domain/stock-meter';

/**
 * Issuable red cells, one column per blood group.
 *
 * Bars, because the job is comparing magnitudes across named categories. One
 * hue for every column: a blood group's identity is its glyph under the bar,
 * and colour-coding the eight groups is forbidden here — eight hues cannot be
 * told apart by a colour-blind reader, and a misread group is the start of a
 * wrong-blood-in-patient event.
 *
 * The hairline across each column is the configured minimum holding. A column
 * that stops short of it also carries a notch above it — shape, not colour —
 * and the words "below minimum" for a screen reader.
 */
export function GroupColumns({ levels }: { readonly levels: readonly StockLevel[] }) {
  const ceiling = Math.max(1, ...levels.map((l) => Math.max(l.available, l.minimum)));
  const PLOT = 196;
  const [active, setActive] = useState<StockLevel>();

  return (
    <div>
      <p className="mb-4 min-h-10 text-sm" aria-live="polite">
        {active
          ? active.group +
            ' · ' +
            String(active.available) +
            ' available · minimum ' +
            String(active.minimum) +
            ' · ' +
            String(Math.max(0, active.minimum - active.available)) +
            ' short'
          : 'Focus or hover over a group for its stock gap. Select to view units.'}
      </p>
      <ul className="grid grid-cols-4 items-end gap-2 sm:grid-cols-8 sm:gap-3">
        {levels.map((level) => {
          const low = level.available < level.minimum;
          const height = Math.max(4, Math.round((level.available / ceiling) * PLOT));
          const minimumAt = Math.round((level.minimum / ceiling) * PLOT);

          return (
            <li key={level.group}>
              <Link
                onFocus={() => setActive(level)}
                onMouseEnter={() => setActive(level)}
                href={`/inventory?component=red_cells&status=available&group=${encodeURIComponent(level.group)}`}
                className="group/col flex flex-col items-center gap-2 rounded-lg focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="sr-only">
                  {level.group}: {level.available} available, minimum holding {level.minimum}
                  {low ? ', below minimum' : ''}
                </span>

                <span aria-hidden="true" className="relative w-full" style={{ height: PLOT + 30 }}>
                  {/* Value at the cap, in text ink. */}
                  <span
                    className="absolute inset-x-0 text-center font-mono text-xs text-foreground"
                    // Above the bar AND the minimum line, so the figure never sits on the
                    // hairline it is being compared with.
                    style={{ bottom: Math.max(height, minimumAt) + 6 }}
                  >
                    {low && (
                      <svg
                        viewBox="0 0 8 6"
                        className="mx-auto mb-0.5 block w-2 text-muted-foreground"
                      >
                        <path d="M0 0 L8 0 L4 6 Z" fill="currentColor" />
                      </svg>
                    )}
                    {level.available}
                  </span>

                  {/* Track */}
                  <span className="absolute inset-x-0 bottom-0 mx-auto h-full w-full max-w-9 rounded-t-md bg-white/[0.025]" />

                  {/* Bar: rounded at the data end only, anchored to the baseline. */}
                  <span
                    className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-9 rounded-t-[4px] bg-gradient-to-t from-primary/25 via-primary/60 to-primary shadow-[0_0_18px_-4px_var(--cyber-glow-strong)] transition-[filter] group-hover/col:brightness-125"
                    style={{ height }}
                  />

                  {/* Minimum holding */}
                  <span
                    className="absolute inset-x-0 mx-auto h-px w-full max-w-12 bg-foreground/50"
                    style={{ bottom: minimumAt }}
                  />
                </span>

                <BloodGroupBadge group={level.group} size="sm" />
              </Link>
            </li>
          );
        })}
      </ul>

      <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
        <span aria-hidden="true" className="inline-block h-px w-4 bg-foreground/50" />
        Minimum holding
        <svg viewBox="0 0 8 6" className="ml-3 w-2 text-muted-foreground" aria-hidden="true">
          <path d="M0 0 L8 0 L4 6 Z" fill="currentColor" />
        </svg>
        Below minimum
      </p>
    </div>
  );
}
