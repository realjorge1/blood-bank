import { ArrowLeftIcon, ArrowRightIcon, ClipboardListIcon } from 'lucide-react';
import Link from 'next/link';

import { StartCountForm } from '@/components/actions/count-forms';
import { StateBadge } from '@/components/domain/state-badge';
import { PageHeader, SectionTitle } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, listStockCounts, locations, me } from '@/lib/data/gateway';
import { countScopeOptions } from '@/lib/data/options';
import { formatInstant } from '@/lib/format';
import { countStatusState } from '@/lib/presentation';

/**
 * Stock counts (FR-INV-08): the shelf against the record.
 *
 * One count runs at a time, and everyone counting scans into it. A bag the
 * record holds that nobody finds is withdrawn from issuable stock when the
 * count completes; the count is then reconciled by someone who did not count.
 */
export default async function StockCountsPage() {
  const who = await me();
  const mayCount = can(who, 'inventory:count');
  const [counts, allLocations] = await Promise.all([
    listStockCounts(),
    mayCount ? locations() : Promise.resolve([]),
  ]);
  const open = counts.find((c) => c.status === 'in_progress');

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/inventory">
          <ArrowLeftIcon className="size-4" />
          Back to inventory
        </Link>
      </Button>

      <PageHeader
        eyebrow="Inventory"
        title="Stock counts"
        description="Scan every bag where it sits. The count compares each one with the record and says where they disagree; it never changes the record to agree with the shelf. A bag the record holds that nobody finds is withdrawn from stock until it is found."
      />

      {open !== undefined ? (
        <Link
          href={`/inventory/counts/${open.reference}`}
          className="mb-8 flex items-center justify-between gap-4 surface p-5 transition-colors hover:border-white/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <span className="space-y-1">
            <span className="flex items-center gap-2">
              <span className="font-mono text-sm text-foreground">{open.reference}</span>
              <StateBadge tone="caution">Counting</StateBadge>
            </span>
            <span className="block text-sm text-muted-foreground">
              {open.scope?.name ?? 'The whole facility'} · started {formatInstant(open.startedAt)}{' '}
              by {open.startedBy ?? '—'} ·{' '}
              {Object.entries(open.tally)
                .filter(([outcome]) => outcome !== 'missing')
                .reduce((sum, [, n]) => sum + n, 0)}{' '}
              scanned
            </span>
          </span>
          <span className="flex items-center gap-1 text-sm text-primary">
            {mayCount ? 'Join the count' : 'Open'}
            <ArrowRightIcon className="size-4" aria-hidden="true" />
          </span>
        </Link>
      ) : (
        mayCount && (
          <section className="mb-8 surface p-5">
            <SectionTitle hint="One count runs at a time per facility.">Start a count</SectionTitle>
            <StartCountForm scopes={countScopeOptions(allLocations)} />
          </section>
        )
      )}

      <section>
        <SectionTitle hint="Most recent first.">Counts</SectionTitle>
        {counts.length === 0 ? (
          <EmptyState
            icon={ClipboardListIcon}
            title="No stock count yet"
            description="No count has been started at this facility."
          />
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Count</TableHead>
                  <TableHead>Area</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Expected · counted · variance</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {counts.map((c) => {
                  const state = countStatusState(c.status);
                  return (
                    <TableRow key={c.id}>
                      <TableCell>
                        <Link
                          href={`/inventory/counts/${c.reference}`}
                          className="font-mono text-xs hover:text-primary"
                        >
                          {c.reference}
                        </Link>
                      </TableCell>
                      <TableCell className="text-sm">{c.scope?.name ?? 'Whole facility'}</TableCell>
                      <TableCell className="text-xs text-muted-foreground tnum">
                        {formatInstant(c.startedAt)} · {c.startedBy ?? '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs tnum">
                        {c.expectedCount === null
                          ? '—'
                          : `${String(c.expectedCount)} · ${String(c.countedCount ?? 0)} · ${String(c.varianceCount ?? 0)}`}
                      </TableCell>
                      <TableCell>
                        <StateBadge tone={state.tone}>{state.label}</StateBadge>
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
