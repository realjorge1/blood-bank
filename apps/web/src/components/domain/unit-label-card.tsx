import { DropletIcon } from 'lucide-react';

import type { BloodGroup } from '@/lib/domain/enums';

/**
 * A blood-unit label, tilted, with a second one behind it — the overview's
 * one illustration, in the place a card illustration would sit on a finance
 * dashboard.
 *
 * Decoration. The barcode is drawn from the unit number's characters so each
 * label looks different, but it is NOT a scannable encoding and must never be
 * printed or photographed as one. The group is shown as its glyph in neutral
 * ink, like everywhere else: a blood group is never colour-coded.
 */
function bars(unitNumber: string): readonly number[] {
  return [...unitNumber].flatMap((char) => {
    const code = char.charCodeAt(0);
    return [1 + (code % 3), 1 + ((code >> 2) % 2)];
  });
}

export function UnitLabelCard({
  unitNumber,
  group,
}: {
  readonly unitNumber: string;
  readonly group: BloodGroup;
}) {
  const widths = bars(unitNumber);
  const total = widths.reduce((sum, w) => sum + w, 0);
  let x = 0;

  return (
    <div className="relative h-[132px] w-[212px]">
      {/* The label behind. */}
      <div className="absolute top-0 left-10 h-[104px] w-[164px] rotate-[9deg] rounded-xl border border-white/8 bg-gradient-to-br from-[#26262b] to-[#121214] shadow-[0_16px_40px_-12px_rgba(0,0,0,0.9)]" />

      {/* The label in front. */}
      <div className="absolute top-5 left-0 h-[104px] w-[176px] -rotate-[7deg] overflow-hidden rounded-xl border border-white/12 bg-gradient-to-br from-[#2e2e34] via-[#1c1c21] to-[#111114] p-3 shadow-[0_20px_44px_-12px_rgba(0,0,0,0.95),inset_0_1px_0_0_rgba(255,255,255,0.1)]">
        {/* A sheen across the laminate. */}
        <span className="absolute -inset-y-4 -left-10 w-16 rotate-12 bg-gradient-to-r from-transparent via-white/[0.06] to-transparent" />

        <div className="relative flex items-center justify-between">
          <span className="flex items-center gap-1 text-[9px] font-medium tracking-wide text-white/70">
            <DropletIcon className="size-2.5 text-primary" aria-hidden="true" />
            HeartBeat
          </span>
          <span className="rounded border border-white/15 px-1 font-mono text-[11px] font-semibold text-white/90">
            {group}
          </span>
        </div>

        <svg
          viewBox={`0 0 ${String(total)} 10`}
          preserveAspectRatio="none"
          className="relative mt-3 h-7 w-full text-white/80"
          aria-hidden="true"
        >
          {widths.map((w, i) => {
            const at = x;
            x += w;
            return i % 2 === 0 ? (
              <rect key={i} x={at} y={0} width={w} height={10} fill="currentColor" />
            ) : null;
          })}
        </svg>

        <p className="relative mt-1.5 truncate font-mono text-[9px] tracking-wider text-white/55">
          {unitNumber}
        </p>
      </div>
    </div>
  );
}
