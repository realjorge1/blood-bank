import { CheckCircle2Icon, LockIcon, ShieldAlertIcon } from 'lucide-react';

import { StateBadge } from '@/components/domain/state-badge';
import type { SafetyBlocker } from '@/lib/domain/blockers';
import { cn } from '@/lib/utils';

/**
 * The gate panel — how a refusal is shown to a person.
 *
 * This component exists because of one rule: an error names what is wrong AND
 * what to do about it. Someone reads this with a patient waiting, so every
 * blocker is rendered as a pair — the finding, and the next concrete step
 * underneath it. There is no collapsed "3 problems" summary that hides the
 * actions, and no way to render a blocker without its required action, because
 * the type does not allow one.
 *
 * It is also deliberately not a toast. A gate result is not a transient
 * notification; it is the state of the record, and it stays on screen until
 * the record changes.
 */

export interface GatePanelProps {
  readonly title: string;
  /** What this gate decides, in one line. */
  readonly description: string;
  readonly blockers: readonly SafetyBlocker[];
  /** Shown in place of the blocker list when nothing is outstanding. */
  readonly clearedMessage: string;
  /** The action the gate guards, rendered only when the gate is clear. */
  readonly action?: React.ReactNode;
  readonly className?: string;
}

export function GatePanel({
  title,
  description,
  blockers,
  clearedMessage,
  action,
  className,
}: GatePanelProps) {
  const clear = blockers.length === 0;

  return (
    <section
      aria-label={title}
      className={cn(
        'relative rounded-2xl border bg-card p-5',
        clear ? 'border-cleared/30' : 'border-blocked/40',
        className,
      )}
    >
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            {clear ? (
              <CheckCircle2Icon className="size-4 text-cleared" aria-hidden="true" />
            ) : (
              <ShieldAlertIcon className="size-4 text-blocked" aria-hidden="true" />
            )}
            {title}
          </h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>

        <StateBadge tone={clear ? 'cleared' : 'blocked'} size="md">
          {clear ? 'No blockers' : `${blockers.length} blocker${blockers.length === 1 ? '' : 's'}`}
        </StateBadge>
      </header>

      {clear ? (
        <div className="rounded-xl border border-cleared/20 bg-cleared/5 p-4">
          <p className="text-sm text-foreground">{clearedMessage}</p>
          {action !== undefined && <div className="mt-4">{action}</div>}
        </div>
      ) : (
        <>
          <ol className="space-y-3">
            {blockers.map((blocker, index) => (
              <li
                key={`${blocker.code}-${index}`}
                className="rounded-xl border border-blocked/20 bg-blocked/5 p-3.5"
              >
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="mt-0.5 font-mono text-xs text-blocked tnum">
                    {String(index + 1).padStart(2, '0')}
                  </span>

                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="text-sm text-foreground">{blocker.reason}</p>

                    <p className="text-sm text-caution">
                      <span className="text-xs text-muted-foreground">Required action&nbsp;</span>
                      {blocker.requiredAction}
                    </p>

                    <p className="font-mono text-caption uppercase tracking-wider text-muted-foreground/70">
                      {blocker.code}
                    </p>
                  </div>
                </div>
              </li>
            ))}
          </ol>

          {/* The guarded action is not rendered at all while the gate is
              blocked. A disabled button invites someone to look for the way
              to enable it; an absent one sends them to the list above. */}
          <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
            <LockIcon className="size-3.5 shrink-0" aria-hidden="true" />
            This action is unavailable until every blocker above is resolved.
          </p>
        </>
      )}
    </section>
  );
}
