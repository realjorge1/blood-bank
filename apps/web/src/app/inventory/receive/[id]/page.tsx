import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { ReceiveUnitForm } from '@/components/actions/receipt-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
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
import { can, getConsignment, groupOf, locations, me, products } from '@/lib/data/gateway';
import { productOptions, storeOptions } from '@/lib/data/options';
import { formatInstant } from '@/lib/format';
import { humanise } from '@/lib/presentation';

export default async function ConsignmentPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [consignment, who] = await Promise.all([getConsignment(id), me()]);
  if (consignment === null) notFound();

  // A consignment whose cold chain failed on arrival is on record but yields
  // no stock; the server refuses a unit from it whatever this page shows.
  const mayReceive =
    can(who, 'unit:receive:external') &&
    consignment.coldChainAcceptable &&
    consignment.supplier.status === 'active';
  const [catalogue, allLocations] = await Promise.all([
    mayReceive ? products() : Promise.resolve([]),
    mayReceive ? locations() : Promise.resolve([]),
  ]);

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/inventory/receive">
          <ArrowLeftIcon className="size-4" />
          Back to receiving
        </Link>
      </Button>

      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Consignment from {consignment.supplier.name}
              </p>
              <h1 className="font-mono text-2xl font-bold tracking-tight">
                {consignment.supplierReference}
              </h1>
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge
                  tone={consignment.coldChainAcceptable ? 'cleared' : 'blocked'}
                  size="md"
                >
                  {consignment.coldChainAcceptable
                    ? 'Cold chain acceptable'
                    : 'Cold chain not acceptable'}
                </StateBadge>
                <StateBadge tone={consignment.supplier.status === 'active' ? 'cleared' : 'blocked'}>
                  {`Supplier ${humanise(consignment.supplier.status).toLowerCase()}`}
                </StateBadge>
              </div>
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Received</dt>
              <dd className="mt-0.5 tnum">{formatInstant(consignment.receivedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Received by</dt>
              <dd className="mt-0.5">{consignment.receivedBy ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Documentation</dt>
              <dd className="mt-0.5 font-mono text-xs">{consignment.documentationReference}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Units</dt>
              <dd className="mt-0.5 tnum">
                {consignment.enteredUnitCount}
                {consignment.declaredUnitCount !== null &&
                  ` of ${String(consignment.declaredUnitCount)} declared`}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Transport temperature</dt>
              <dd className="mt-0.5 tnum">
                {consignment.transportTemperatureC === null
                  ? '—'
                  : `${String(Number(consignment.transportTemperatureC))} °C`}
              </dd>
            </div>
          </dl>
        </div>
        {consignment.coldChainAssessment !== null && (
          <p className="mt-4 text-sm text-muted-foreground">{consignment.coldChainAssessment}</p>
        )}
      </header>

      {!consignment.coldChainAcceptable && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-blocked/30 bg-blocked/[0.06] p-4 text-sm"
        >
          The cold chain was not acceptable on arrival, so no unit can be received into stock from
          this consignment. It is kept for the record.
        </div>
      )}

      {mayReceive && (
        <div className="mb-6">
          <ReceiveUnitForm
            consignmentId={consignment.id}
            products={productOptions(catalogue)}
            quarantineStores={storeOptions(allLocations, 'quarantine')}
          />
        </div>
      )}

      <section>
        <SectionTitle hint="Each unit is quarantined until its group is confirmed here.">
          Units received
        </SectionTitle>
        {consignment.units.length === 0 ? (
          <div className="relative surface p-5 text-sm text-muted-foreground">
            No unit received yet.
          </div>
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Unit</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Group (supplier’s label)</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {consignment.units.map((u) => {
                  const g = groupOf(u.group);
                  return (
                    <TableRow key={u.id}>
                      <TableCell>
                        <Link
                          href={`/inventory/${u.unitNumber}`}
                          className="font-mono text-xs hover:text-primary"
                        >
                          {u.unitNumber}
                        </Link>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{u.productCode}</TableCell>
                      <TableCell>
                        {g === null ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <BloodGroupBadge group={g} size="sm" />
                        )}
                      </TableCell>
                      <TableCell className="text-xs">{humanise(u.status)}</TableCell>
                      <TableCell className="text-xs tnum">{formatInstant(u.expiresAt)}</TableCell>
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
