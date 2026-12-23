import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { StateBadge } from '@/components/domain/state-badge';
import type { DonationDetail } from '@/lib/data/gateway';
import {
  COMPONENT_CLASS_LABELS,
  DONATION_KIND_LABELS,
  UNIT_STATUS_LABELS,
} from '@/lib/domain/enums';
import { formatInstant, formatVolume } from '@/lib/format';
import { humanise, unitStatusTone } from '@/lib/presentation';
import { traceDestination } from '@/lib/trace';
import { cn } from '@/lib/utils';

/**
 * Forward trace: donor → donation → test panel → every bag made from it →
 * where each bag is now.
 *
 * This is the question a look-back asks ("this donor's next sample was
 * reactive: where did everything from the last donation go?"), so the chain
 * is drawn in the order a unit travels and every step is a link to its
 * record. It is markup first — nested ordered lists a screen reader walks in
 * order — and the connecting lines are decoration on top (aria-hidden).
 *
 * It ends at the blood bank. Issue and transfusion are module M6; until they
 * exist there is no recipient to show, and the trace says so in one line
 * rather than drawing an empty column.
 */

function TraceNode({
  kicker,
  href,
  children,
  className,
}: {
  readonly kicker: string;
  readonly href?: string;
  readonly children: React.ReactNode;
  readonly className?: string;
}) {
  const body = (
    <>
      <p className="font-mono text-caption tracking-[0.2em] text-muted-foreground uppercase">
        {kicker}
      </p>
      <div className="mt-1.5 space-y-1.5">{children}</div>
    </>
  );
  const frame = cn(
    'relative block min-w-0 rounded-xl border border-white/8 bg-white/[0.025] p-3 shadow-[0_0_0_1px_rgba(0,0,0,0.2)]',
    className,
  );
  return href === undefined ? (
    <div className={frame}>{body}</div>
  ) : (
    <Link
      href={href}
      className={cn(
        frame,
        'transition-colors hover:border-primary/40 hover:bg-primary/[0.04] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
      )}
    >
      {body}
    </Link>
  );
}

/** The lit line between two steps. Vertical on a phone, horizontal from lg. */
function Connector() {
  return (
    <span
      aria-hidden="true"
      className="relative ml-6 block h-5 w-px shrink-0 bg-linear-to-b from-primary/60 to-primary/20 lg:mx-0 lg:h-px lg:w-8 lg:bg-linear-to-r"
    >
      <span className="absolute -right-0.5 -bottom-0.5 hidden size-1.5 rounded-full bg-primary/80 shadow-[0_0_6px_var(--color-primary)] lg:-top-[2.5px] lg:-right-[3px] lg:bottom-auto lg:block" />
    </span>
  );
}

export function DonationTrace({ donation }: { readonly donation: DonationDetail }) {
  const donor = donation.donor;
  const donorLabel =
    donor === null
      ? null
      : donor.identity === null
        ? null
        : `${donor.identity.givenName} ${donor.identity.familyName}`;

  const panel =
    donation.testing === null
      ? ({ tone: 'caution', label: 'Panel incomplete' } as const)
      : donation.testing.passed
        ? ({ tone: 'cleared', label: 'Panel complete and passed' } as const)
        : ({ tone: 'blocked', label: 'Panel failed' } as const);

  return (
    <div className="relative surface overflow-hidden p-5">
      {/* A soft light behind the chain. Decoration only. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 left-1/3 size-[22rem] rounded-full bg-primary/[0.05] blur-3xl"
      />

      <ol aria-label="Forward trace" className="relative flex flex-col lg:flex-row lg:items-center">
        <li className="flex flex-col lg:min-w-0 lg:flex-1 lg:flex-row lg:items-center">
          <TraceNode
            kicker="Donor"
            className="lg:flex-1"
            {...(donor === null ? {} : { href: `/donors/${donor.donorNumber}` })}
          >
            <p className="font-mono text-xs break-all text-foreground">
              {donor?.donorNumber ?? '—'}
            </p>
            {donorLabel !== null && <p className="text-xs text-muted-foreground">{donorLabel}</p>}
          </TraceNode>
          <Connector />
        </li>

        <li className="flex flex-col lg:min-w-0 lg:flex-1 lg:flex-row lg:items-center">
          <TraceNode kicker="Donation" className="lg:flex-1">
            <p className="font-mono text-xs break-all text-foreground">{donation.din}</p>
            <p className="text-xs text-muted-foreground">
              {DONATION_KIND_LABELS[donation.kind]}
              {donation.volumeMl !== null && ` · ${formatVolume(donation.volumeMl)}`}
            </p>
            <p className="text-xs text-muted-foreground tnum">
              {formatInstant(donation.collectionStartedAt)}
            </p>
            <StateBadge tone={donation.status === 'discarded' ? 'blocked' : 'neutral'}>
              {humanise(donation.status)}
            </StateBadge>
          </TraceNode>
          <Connector />
        </li>

        <li className="flex flex-col lg:min-w-0 lg:flex-1 lg:flex-row lg:items-center">
          <TraceNode kicker="Test panel" className="lg:flex-1">
            <StateBadge tone={panel.tone}>{panel.label}</StateBadge>
            {donation.groupDiscrepancy !== null && (
              <StateBadge tone="blocked">Group discrepancy</StateBadge>
            )}
            {donation.testing !== null && (
              <p className="text-xs text-muted-foreground tnum">
                {formatInstant(donation.testing.completeAt)}
              </p>
            )}
          </TraceNode>
          <Connector />
        </li>

        <li className="lg:min-w-0 lg:flex-[2.6]">
          {donation.units.length === 0 ? (
            <TraceNode kicker="Components">
              <p className="text-xs text-muted-foreground">
                {donation.status === 'discarded'
                  ? 'Discarded before any component was made.'
                  : 'No component prepared yet.'}
              </p>
            </TraceNode>
          ) : (
            <ol aria-label="Components" className="relative space-y-3 pl-6">
              {/* The spine every component hangs from. Decoration. */}
              <span
                aria-hidden="true"
                className="absolute top-6 bottom-6 left-0 w-px bg-linear-to-b from-primary/50 via-primary/30 to-primary/50"
              />
              {donation.units.map((unit) => {
                const destination = traceDestination(unit.status, unit.location);
                return (
                  <li key={unit.id} className="relative">
                    <span
                      aria-hidden="true"
                      className="absolute top-1/2 -left-6 h-px w-6 bg-primary/40"
                    />
                    <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1.1fr)_auto_minmax(0,1fr)]">
                      <TraceNode kicker="Unit" href={`/inventory/${unit.unitNumber}`}>
                        <p className="font-mono text-xs break-all text-foreground">
                          {unit.unitNumber}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {unit.productName} · {COMPONENT_CLASS_LABELS[unit.componentClass]}
                        </p>
                        {unit.attributes.length > 0 && (
                          <p className="text-xs text-muted-foreground">
                            {unit.attributes.join(', ')}
                          </p>
                        )}
                      </TraceNode>
                      <ArrowRightIcon
                        className="hidden size-4 text-primary/60 sm:block"
                        aria-hidden="true"
                      />
                      <TraceNode kicker="Now">
                        <StateBadge tone={unitStatusTone(unit.status)}>
                          {UNIT_STATUS_LABELS[unit.status]}
                        </StateBadge>
                        <p className="text-xs text-foreground">{destination.where}</p>
                        {destination.detail !== null && (
                          <p className="text-xs text-muted-foreground">{destination.detail}</p>
                        )}
                      </TraceNode>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </li>
      </ol>

      <p className="relative mt-4 text-xs text-muted-foreground">
        The trace ends at the blood bank. Issue and transfusion are recorded from module M6; the
        recipient of each bag will appear at the end of its line then.
      </p>
    </div>
  );
}
