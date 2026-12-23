import { formatTemperature } from '@/lib/format';

/**
 * A storage device's latest reading against its acceptable range.
 *
 * The track is the scale; the lit segment is the acceptable range; the needle
 * is the reading. Whether the reading is in range is said beside this, in a
 * `StateBadge`, with an icon and a word — this bar's colours never change with
 * the answer, because a needle that turned red would tell a red-green
 * colour-blind reader nothing. What it adds is HOW FAR out of range, which a
 * badge cannot show.
 */
export function TemperatureRangeBar({
  minC,
  maxC,
  readingC,
}: {
  readonly minC: number | null;
  readonly maxC: number | null;
  readonly readingC: number | null;
}) {
  if (minC === null || maxC === null || readingC === null) {
    return <p className="text-xs text-muted-foreground">No range or reading recorded.</p>;
  }

  // Half the range's width of headroom either side, widened if the reading
  // falls further out, so the needle is always on the track.
  const span = Math.max(0.5, maxC - minC);
  const low = Math.min(minC - span / 2, readingC - span * 0.15);
  const high = Math.max(maxC + span / 2, readingC + span * 0.15);
  const at = (value: number): number => ((value - low) / (high - low)) * 100;

  return (
    <div>
      <div className="relative h-5" aria-hidden="true">
        {/* Track */}
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/6" />
        {/* Acceptable range */}
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-primary/35 shadow-[0_0_12px_-2px_var(--cyber-glow-strong)]"
          style={{ left: `${String(at(minC))}%`, width: `${String(at(maxC) - at(minC))}%` }}
        />
        {/* Reading */}
        <div
          className="absolute top-0 bottom-0 flex -translate-x-1/2 flex-col items-center"
          style={{ left: `${String(at(readingC))}%` }}
        >
          <span className="size-2 rotate-45 border border-foreground bg-background" />
          <span className="w-px flex-1 bg-foreground" />
        </div>
      </div>
      <div
        className="relative mt-1 h-4 font-mono text-caption text-muted-foreground"
        aria-hidden="true"
      >
        <span className="absolute -translate-x-1/2" style={{ left: `${String(at(minC))}%` }}>
          {minC}
        </span>
        <span className="absolute -translate-x-1/2" style={{ left: `${String(at(maxC))}%` }}>
          {maxC}
        </span>
      </div>
      <p className="sr-only">
        Latest reading {formatTemperature(readingC)}; acceptable range {minC} to {maxC} °C.
      </p>
    </div>
  );
}
