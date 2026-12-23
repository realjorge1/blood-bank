import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  AbandonCountForm,
  CompleteCountForm,
  ReconcileCountForm,
  ScanStation,
} from '@/components/actions/count-forms';
import { StateBadge } from '@/components/domain/state-badge';
import { SectionTitle } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, getStockCount, locations, me } from '@/lib/data/gateway';
import { countLocationOptions } from '@/lib/data/options';
import { UNIT_STATUS_LABELS } from '@/lib/domain/enums';
import { formatInstant } from '@/lib/format';
import { countOutcomeState, countStatusState, unitStatusTone } from '@/lib/presentation';

/**
 * One stock count: the bench screen while it is open, the variance report
 * once it is complete, and the record once it is reconciled.
 */
export default async function StockCountPage({
  params,
}: {
  readonly params: Promise<{ reference: string }>;
}) {
  const { reference } = await params;
  const who = await me();
  const count = await getStockCount(decodeURIComponent(reference));
  if (count === null) notFound();

  const open = count.status === 'in_progress';
  const mayCount = can(who, 'inventory:count');
  const allLocations = open && mayCount ? await locations() : [];
  const standAt = countLocationOptions(allLocations, count.scope?.path ?? null);
  const state = countStatusState(count.status);
  const scanned = count.lines.filter((l) => l.outcome !== 'missing').length;
  const variances = count.lines.filter((l) => l.outcome !== 'matched');

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/inventory/counts">
          <ArrowLeftIcon className="size-4" />
          Back to stock counts
        </Link>
      </Button>

      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">Stock count</p>
              <h1 className="font-mono text-2xl font-bold tracking-tight">{count.reference}</h1>
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge tone={state.tone} size="md">
                  {state.label}
                </StateBadge>
                <span className="text-sm text-muted-foreground">
                  {count.scope?.name ?? 'The whole facility'}
                </span>
              </div>
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Scanned</dt>
              <dd className="mt-0.5 text-2xl font-medium tnum">{scanned}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {open ? 'Not yet scanned' : 'Not found'}
              </dt>
              <dd className="mt-0.5 text-2xl font-medium tnum">
                {open ? (count.outstandingTotal ?? '—') : count.tally.missing}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Variances</dt>
              <dd className="mt-0.5 text-2xl font-medium tnum">{variances.length}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Started</dt>
              <dd className="mt-0.5 text-xs tnum">
                {formatInstant(count.startedAt)}
                <span className="block text-muted-foreground">{count.startedBy ?? '—'}</span>
              </dd>
            </div>
          </dl>
        </div>
      </header>

      {/* ---------------------------------------------------------------- */}
      {/* Counting                                                        */}
      {/* ---------------------------------------------------------------- */}
      {open && mayCount && (
        <section className="mb-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div className="surface p-5">
            <SectionTitle hint="Choose where you are standing, then scan each bag. Anything but a clean match asks what you see before it is recorded.">
              Scan
            </SectionTitle>
            {standAt.length === 0 ? (
              <p className="text-sm text-caution">
                There is no storage location inside this count’s area to count at.
              </p>
            ) : (
              <ScanStation countId={count.id} locations={standAt} />
            )}
          </div>
          <div className="space-y-3">
            <div className="surface p-5">
              <SectionTitle hint="Completing records every bag below as not found and withdraws it from issuable stock.">
                Complete
              </SectionTitle>
              <CompleteCountForm countId={count.id} outstanding={count.outstandingTotal ?? 0} />
            </div>
            <AbandonCountForm countId={count.id} reference={count.reference} />
          </div>
        </section>
      )}

      {open && count.outstanding !== null && (
        <section className="mb-6">
          <SectionTitle hint="Bags the record places in this area that nobody has scanned yet. The list empties as you count.">
            Not yet scanned
          </SectionTitle>
          {count.outstanding.length === 0 ? (
            <div className="relative surface p-5 text-sm text-muted-foreground">
              Every bag the record places here has been scanned.
            </div>
          ) : (
            <div className="relative surface">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Unit</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>Recorded at</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {count.outstanding.map((u) => (
                    <TableRow key={u.id}>
                      <TableCell className="font-mono text-xs">{u.unitNumber}</TableCell>
                      <TableCell className="text-sm">{u.productName}</TableCell>
                      <TableCell className="text-sm">
                        {u.location?.name ?? (
                          <span className="text-caution">Unknown — not found at a count</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <StateBadge tone={unitStatusTone(u.status)}>
                          {UNIT_STATUS_LABELS[u.status]}
                        </StateBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {count.outstandingTotal !== null &&
                count.outstandingTotal > count.outstanding.length && (
                  <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
                    Showing {count.outstanding.length} of {count.outstandingTotal}.
                  </p>
                )}
            </div>
          )}
        </section>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* Reconciliation                                                  */}
      {/* ---------------------------------------------------------------- */}
      {count.status === 'pending_reconciliation' && (
        <section className="mb-6 surface p-5">
          <SectionTitle hint="Reconciling accepts the variance report with a reason. It is done by someone who took no part in the count (SOD-10), and it changes no unit.">
            Reconcile
          </SectionTitle>
          <p className="mb-4 font-mono text-xs text-muted-foreground tnum">
            expected {count.expectedCount ?? '—'} · counted {count.countedCount ?? '—'} · variance{' '}
            {count.varianceCount ?? '—'} · completed{' '}
            {count.completedAt === null ? '—' : formatInstant(count.completedAt)} by{' '}
            {count.completedBy ?? '—'}
          </p>
          {count.youMayReconcile ? (
            <ReconcileCountForm countId={count.id} reference={count.reference} />
          ) : can(who, 'inventory:count:reconcile') ? (
            <StateBadge tone="caution">
              You took part in this count; someone else reconciles it
            </StateBadge>
          ) : (
            <p className="text-sm text-muted-foreground">
              A quality officer or administrator who did not count reconciles it.
            </p>
          )}
        </section>
      )}

      {count.status === 'reconciled' && (
        <section className="mb-6 surface p-5 text-sm">
          <SectionTitle>Reconciled</SectionTitle>
          <p className="text-foreground">{count.reconciliationNote}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {count.reconciledBy ?? '—'}
            {count.reconciledAt !== null && `, ${formatInstant(count.reconciledAt)}`}
          </p>
        </section>
      )}

      {count.status === 'abandoned' && (
        <section className="mb-6 surface p-5 text-sm">
          <SectionTitle>Abandoned</SectionTitle>
          <p className="text-foreground">{count.abandonReason}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {count.abandonedBy ?? '—'}
            {count.abandonedAt !== null && `, ${formatInstant(count.abandonedAt)}`} · no unit was
            changed
          </p>
        </section>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* The evidence                                                    */}
      {/* ---------------------------------------------------------------- */}
      <section>
        <SectionTitle hint="Append-only: a line cannot be edited or removed once recorded. Newest first.">
          Lines
        </SectionTitle>
        {count.lines.length === 0 ? (
          <div className="relative surface p-5 text-sm text-muted-foreground">
            Nothing scanned yet.
          </div>
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Bag</TableHead>
                  <TableHead>Finding</TableHead>
                  <TableHead>Record → shelf</TableHead>
                  <TableHead>Note</TableHead>
                  <TableHead>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {count.lines.map((l) => {
                  const outcome = countOutcomeState(l.outcome);
                  return (
                    <TableRow key={l.id}>
                      <TableCell className="font-mono text-xs whitespace-nowrap tnum">
                        {formatInstant(l.countedAt)}
                      </TableCell>
                      <TableCell>
                        {l.unit === null ? (
                          <span className="font-mono text-xs">{l.scannedIdentifier ?? '—'}</span>
                        ) : (
                          <Link
                            href={`/inventory/${l.unit.unitNumber}`}
                            className="font-mono text-xs hover:text-primary"
                          >
                            {l.unit.unitNumber}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell>
                        <StateBadge tone={outcome.tone}>{outcome.label}</StateBadge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {l.expectedLocation?.name ??
                          (l.expectedStatus === null ? 'No record' : 'Unknown')}{' '}
                        → {l.foundLocation?.name ?? 'not found'}
                      </TableCell>
                      <TableCell className="max-w-sm text-xs text-muted-foreground">
                        {l.note ?? '—'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {l.countedBy ?? '—'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}
