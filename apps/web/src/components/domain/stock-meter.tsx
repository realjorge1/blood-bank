import { StateBadge } from '@/components/domain/state-badge';
import type { BloodGroup } from '@/lib/domain/enums';
import type { StateTone } from '@/lib/presentation';
import { cn } from '@/lib/utils';

/**
 * Stock by blood group.
 *
 * Form: a horizontal bar per group, because the job is comparing magnitudes
 * across named categories and bar length is the only encoding people read
 * accurately. Not a pie: eight slices of a circle cannot be ranked by eye.
 *
 * Colour: ONE hue. Identity already lives in the row label, so hue has no work
 * to do, and eight categorical hues cannot clear the colour-blindness
 * separation floors anyway. The only colour that varies is the state chip at
 * the end of the row, which also carries an icon and a word.
 *
 * The dashed marker is the configured minimum holding for that group. A bar
 * short of its marker is the thing this chart exists to show.
 */

export interface StockLevel {
  readonly group: BloodGroup;
  readonly available: number;
  /** The holding this facility aims to keep for this group. */
  readonly minimum: number;
}

function levelState(level: StockLevel): { tone: StateTone; label: string } {
  if (level.available === 0) return { tone: 'blocked', label: 'None held' };
  if (level.available < level.minimum / 2) return { tone: 'blocked', label: 'Critical' };
  if (level.available < level.minimum) return { tone: 'caution', label: 'Below minimum' };
  return { tone: 'cleared', label: 'At level' };
}

export function StockMeter({
  levels,
  className,
}: {
  readonly levels: readonly StockLevel[];
  readonly className?: string;
}) {
  // Scale to the largest of the actual holdings and the targets, so a bar
  // short of its marker is visibly short rather than scaled to fill the row.
  const scaleMax = Math.max(1, ...levels.map((l) => Math.max(l.available, l.minimum)));

  return (
    <div className={cn('space-y-0.5', className)}>
      {levels.map((level) => {
        const state = levelState(level);
        const widthPct = (level.available / scaleMax) * 100;
        const markerPct = (level.minimum / scaleMax) * 100;

        return (
          <div
            key={level.group}
            className="grid grid-cols-[3rem_1fr_7.5rem] items-center gap-3 py-1"
          >
            <span className="font-mono text-sm font-semibold text-foreground">{level.group}</span>

            <div className="relative h-5">
              {/* Track */}
              <div className="absolute inset-0 rounded-sm bg-[var(--data-mark-dim)]/40" />

              {/* Bar. Rounded only at the data end, anchored to the baseline,
                  so length is read from a straight edge. */}
              <div
                className="absolute inset-y-0 left-0 rounded-r-[4px] bg-[var(--data-mark)]"
                style={{ width: `${Math.max(widthPct, level.available > 0 ? 1.5 : 0)}%` }}
              />

              {/* Minimum-holding marker */}
              <div
                aria-hidden="true"
                className="absolute inset-y-[-2px] w-0 border-l-2 border-dashed border-foreground/50"
                style={{ left: `${markerPct}%` }}
              />

              <span className="absolute inset-y-0 right-2 flex items-center font-mono text-xs text-foreground/90 tnum">
                {level.available}
              </span>

              <span className="sr-only">
                {level.available} units available, minimum holding {level.minimum}
              </span>
            </div>

            <StateBadge tone={state.tone}>{state.label}</StateBadge>
          </div>
        );
      })}

      <p className="pt-3 text-xs text-muted-foreground">
        <span
          aria-hidden="true"
          className="mr-1.5 inline-block h-3 w-0 border-l-2 border-dashed border-foreground/50 align-middle"
        />
        Dashed marker is the configured minimum holding for that group.
      </p>
    </div>
  );
}
