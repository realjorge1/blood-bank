import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CloseExcursionForm, DispositionForm } from '@/components/actions/cold-chain-forms';
import { StateBadge } from '@/components/domain/state-badge';
import { SectionTitle } from '@/components/layout/page-header';
import { excursionState } from '@/components/records/excursion-state';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, getExcursion, locations, me } from '@/lib/data/gateway';
import { storeOptions } from '@/lib/data/options';
import { formatInstant } from '@/lib/format';
import { humanise } from '@/lib/presentation';

const c = (value: string | null): string => (value === null ? '—' : `${String(Number(value))} °C`);

const DISPOSITION_LABELS: Readonly<Record<string, string>> = {
  pending: 'Awaiting disposition',
  retained: 'Retained',
  quarantined_pending_test: 'Quarantined pending assessment',
  discarded: 'Discarded',
};

/**
 * One excursion: what was exposed, and what a person decided for each unit.
 *
 * Every unit in the device when it went out of range is held — blocked from
 * release, reservation and issue by the database — until it has a
 * disposition here. The excursion cannot close while any is pending.
 */
export default async function ExcursionPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [excursion, who, allLocations] = await Promise.all([getExcursion(id), me(), locations()]);
  if (excursion === null) notFound();

  const state = excursionState(excursion.status);
  const open = excursion.status === 'open' || excursion.status === 'under_review';
  const mayReview = can(who, 'temperature:excursion:review');
  const quarantineStores = storeOptions(allLocations, 'quarantine');

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/cold-chain">
          <ArrowLeftIcon className="size-4" />
          Back to cold chain
        </Link>
      </Button>

      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">Temperature excursion</p>
              <h1 className="font-mono text-2xl font-bold tracking-tight">{excursion.reference}</h1>
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge tone={state.tone} size="md">
                  {state.label}
                </StateBadge>
                <span className="text-sm">{excursion.location.name}</span>
                <span className="text-xs text-muted-foreground">
                  Severity: {humanise(excursion.severity)}
                </span>
              </div>
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Started</dt>
              <dd className="mt-0.5 tnum">{formatInstant(excursion.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Ended</dt>
              <dd className="mt-0.5 tnum">
                {excursion.endedAt === null ? '—' : formatInstant(excursion.endedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Observed</dt>
              <dd className="mt-0.5 tnum">
                {c(excursion.minTemperatureC)} to {c(excursion.maxTemperatureC)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Exposed units</dt>
              <dd className="mt-0.5 tnum">{excursion.unitsAffected}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Awaiting disposition</dt>
              <dd className="mt-0.5 tnum">{excursion.unitsPending}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Detected by</dt>
              <dd className="mt-0.5">{excursion.detectedBy ?? 'System'}</dd>
            </div>
          </dl>
        </div>
      </header>

      <section className="mb-6">
        <SectionTitle hint="Each decision is recorded against the person who made it. Retaining a unit releases the hold; it does not release the unit.">
          Exposed units
        </SectionTitle>
        <div className="relative surface">
          {excursion.units.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">
              The device held no units when it went out of range.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Unit</TableHead>
                  <TableHead>Status when exposed</TableHead>
                  <TableHead>Now</TableHead>
                  <TableHead>Disposition</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {excursion.units.map((u) => (
                  <TableRow key={u.unitId}>
                    <TableCell>
                      <Link
                        href={`/inventory/${u.unitNumber}`}
                        className="font-mono text-xs hover:text-primary"
                      >
                        {u.unitNumber}
                      </Link>
                      <p className="text-xs text-muted-foreground">{u.productName}</p>
                    </TableCell>
                    <TableCell className="text-xs">{humanise(u.statusAtExposure)}</TableCell>
                    <TableCell className="text-xs">{humanise(u.currentStatus)}</TableCell>
                    <TableCell className="min-w-80">
                      {u.disposition === 'pending' ? (
                        open && mayReview ? (
                          <DispositionForm
                            excursionId={excursion.id}
                            unitId={u.unitId}
                            quarantineStores={quarantineStores}
                          />
                        ) : (
                          <StateBadge tone="blocked">Awaiting disposition</StateBadge>
                        )
                      ) : (
                        <div className="space-y-1">
                          <StateBadge tone={u.disposition === 'discarded' ? 'neutral' : 'cleared'}>
                            {DISPOSITION_LABELS[u.disposition] ?? humanise(u.disposition)}
                          </StateBadge>
                          <p className="text-xs text-muted-foreground">
                            {u.dispositionBy ?? '—'}
                            {u.dispositionAt !== null && `, ${formatInstant(u.dispositionAt)}`}
                          </p>
                          {u.dispositionReason !== null && (
                            <p className="text-xs">{u.dispositionReason}</p>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      <section className="relative surface p-5">
        <SectionTitle hint="Closing records the investigation. It is refused while any exposed unit is still awaiting a disposition.">
          Investigation
        </SectionTitle>
        {open ? (
          mayReview ? (
            <CloseExcursionForm excursionId={excursion.id} />
          ) : (
            <p className="text-sm text-muted-foreground">Your role does not review excursions.</p>
          )
        ) : (
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Root cause</dt>
              <dd className="mt-0.5">{excursion.rootCause ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Corrective action</dt>
              <dd className="mt-0.5">{excursion.correctiveAction ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Reviewed by</dt>
              <dd className="mt-0.5">{excursion.reviewedBy ?? '—'}</dd>
            </div>
          </dl>
        )}
      </section>
    </div>
  );
}
