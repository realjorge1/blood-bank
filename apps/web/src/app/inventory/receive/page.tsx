import { ArrowLeftIcon, BuildingIcon, TruckIcon } from 'lucide-react';
import Link from 'next/link';

import {
  ConsignmentForm,
  SupplierForm,
  SupplierStatusForm,
} from '@/components/actions/receipt-forms';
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
import { can, consignments, me, suppliers, type SupplierView } from '@/lib/data/gateway';
import { formatDate, formatInstant } from '@/lib/format';
import type { StateTone } from '@/lib/presentation';

/**
 * A suspended supplier is drawn as blocked because that is exactly what it
 * does: none of its units can pass the release gate. The word says so too.
 */
const SUPPLIER_STATUS: Readonly<
  Record<SupplierView['status'], { readonly tone: StateTone; readonly label: string }>
> = {
  active: { tone: 'cleared', label: 'Active' },
  suspended: { tone: 'blocked', label: 'Suspended — units held' },
  closed: { tone: 'neutral', label: 'Closed' },
};

/**
 * Receiving units from a registered supplier (FR-RCV).
 *
 * A received unit was tested and released by the supplier; that is why it
 * has a different gate from a unit collected here (ADR-0009). What stands in
 * for the panel is checked on this path: a registered, active supplier, the
 * documentation, an acceptable cold chain, and a group confirmed here.
 */
export default async function ReceivePage() {
  const who = await me();
  const [supplierList, consignmentList] = await Promise.all([
    can(who, 'supplier:read') ? suppliers() : Promise.resolve([]),
    consignments(),
  ]);
  const active = supplierList
    .filter((s) => s.status === 'active')
    .map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }));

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
        title="Receive from a supplier"
        description="Book the consignment in as it arrived, then receive each unit as its label reads. Every unit goes into quarantine; it is released only after its group is confirmed here, by someone other than the person who received it."
      />

      {can(who, 'unit:receive:external') && (
        <div className="mb-8 space-y-3">
          <ConsignmentForm suppliers={active} />
          {can(who, 'supplier:manage') && <SupplierForm />}
        </div>
      )}

      {can(who, 'supplier:read') && (
        <section className="mb-8">
          <SectionTitle hint="Only an active supplier’s units can be released. Suspending one holds its units still in quarantine.">
            Suppliers
          </SectionTitle>
          {supplierList.length === 0 ? (
            <EmptyState
              icon={BuildingIcon}
              title="No supplier registered"
              description="Units can be received only from a registered supplier."
            />
          ) : (
            <div className="relative surface">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Supplier</TableHead>
                    <TableHead>ISBT 128</TableHead>
                    <TableHead>Licence</TableHead>
                    <TableHead>Standing</TableHead>
                    {can(who, 'supplier:manage') && (
                      <TableHead>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {supplierList.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-sm">
                        {s.name}{' '}
                        <span className="font-mono text-xs text-muted-foreground">{s.code}</span>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {s.isbt128FacilityCode ?? '—'}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {s.licenceNumber ?? '—'}
                        {s.licenceExpiresOn !== null &&
                          ` · expires ${formatDate(s.licenceExpiresOn)}`}
                      </TableCell>
                      <TableCell>
                        <StateBadge tone={SUPPLIER_STATUS[s.status].tone}>
                          {SUPPLIER_STATUS[s.status].label}
                        </StateBadge>
                      </TableCell>
                      {can(who, 'supplier:manage') && (
                        <TableCell className="align-top">
                          {s.status !== 'closed' && (
                            <SupplierStatusForm
                              supplierId={s.id}
                              supplierName={s.name}
                              status={s.status}
                            />
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}

      <section>
        <SectionTitle hint="Most recent first.">Consignments</SectionTitle>
        {consignmentList.length === 0 ? (
          <EmptyState
            icon={TruckIcon}
            title="No consignment booked in"
            description="Nothing has been received from a supplier at this facility."
          />
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Received</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead>Units</TableHead>
                  <TableHead>Cold chain</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {consignmentList.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono text-xs tnum">
                      <Link href={`/inventory/receive/${c.id}`} className="hover:text-primary">
                        {formatInstant(c.receivedAt)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{c.supplier.name}</TableCell>
                    <TableCell className="font-mono text-xs">{c.supplierReference}</TableCell>
                    <TableCell className="text-sm tnum">
                      {c.enteredUnitCount}
                      {c.declaredUnitCount !== null &&
                        ` of ${String(c.declaredUnitCount)} declared`}
                    </TableCell>
                    <TableCell>
                      <StateBadge tone={c.coldChainAcceptable ? 'cleared' : 'blocked'}>
                        {c.coldChainAcceptable ? 'Acceptable' : 'Not acceptable'}
                      </StateBadge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}
