import type { BloodGroup } from '@/lib/domain/enums';
import { cn } from '@/lib/utils';

/**
 * A blood group, drawn as a group.
 *
 * One style for all eight groups. Colour-coding ABO/Rh was considered and
 * rejected: eight categorical hues cannot be made distinguishable to a
 * colour-blind reader, and a group misread is the beginning of a
 * wrong-blood-in-patient event. The glyph is the identity, in a mono face at a
 * size that survives a glance, and the Rh sign is given its own weight because
 * "A+" and "A-" differ by one character.
 */
export function BloodGroupBadge({
  group,
  size = 'md',
  className,
}: {
  readonly group: BloodGroup;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly className?: string;
}) {
  const abo = group.slice(0, -1);
  const rh = group.slice(-1);

  return (
    <span
      data-slot="blood-group"
      aria-label={`Blood group ${abo} ${rh === '+' ? 'positive' : 'negative'}`}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5 font-mono font-semibold text-foreground',
        size === 'sm' && 'min-w-9 px-1.5 py-0.5 text-xs',
        size === 'md' && 'min-w-11 px-2 py-0.5 text-sm',
        size === 'lg' && 'min-w-16 px-3 py-1.5 text-xl',
        className,
      )}
    >
      <span aria-hidden="true">{abo}</span>
      <span aria-hidden="true" className="ml-0.5 font-bold">
        {rh}
      </span>
    </span>
  );
}
