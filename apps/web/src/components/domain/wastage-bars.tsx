import type { WastageView } from '@/lib/data/gateway';
import { wastageCategoryLabel } from '@/lib/expiry-pressure';

/**
 * Discards by cause, as single-hue horizontal bars.
 *
 * One series, so one hue (the validated cyan) and no legend: the row label
 * names each bar, and the figure is printed beside it, so the bar is a second
 * reading of a number that is already there in words — the list is its own
 * table view. Bars share one scale, anchored at the left edge.
 *
 * The causes under each bar are printed too, not hidden in a tooltip: "why
 * did we lose these?" is the question the panel exists to answer.
 *
 * Wastage is not a state, so nothing here is green, amber or red.
 */
export function WastageBars({ categories }: { readonly categories: WastageView['categories'] }) {
  const max = Math.max(1, ...categories.map((c) => c.units + c.donations));

  return (
    <ul className="space-y-4">
      {categories.map((c) => {
        const total = c.units + c.donations;
        const parts = [
          c.units > 0 ? `${String(c.units)} unit${c.units === 1 ? '' : 's'}` : null,
          c.donations > 0 ? `${String(c.donations)} donation${c.donations === 1 ? '' : 's'}` : null,
        ].filter((p): p is string => p !== null);
        return (
          <li key={c.category}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-sm text-foreground">
                {wastageCategoryLabel(c.category)}
              </span>
              <span className="shrink-0 font-mono text-xs text-foreground tnum">
                {parts.join(' · ')}
              </span>
            </div>
            <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full bg-white/5">
              <div
                className="h-full rounded-r-[4px] bg-linear-to-r from-primary/40 to-primary shadow-[0_0_12px_-2px_var(--cyber-glow-strong)]"
                style={{ width: `${String(Math.max(2, (total / max) * 100))}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {c.reasons.map((r) => `${r.label} ×${String(r.count)}`).join(' · ')}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
