import { BoxesIcon, SearchIcon } from 'lucide-react';
import Link from 'next/link';

import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { StateBadge } from '@/components/domain/state-badge';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, listUnits, me, type UnitFilters } from '@/lib/data/gateway';
import {
  BLOOD_GROUPS,
  COMPONENT_CLASSES,
  COMPONENT_CLASS_LABELS,
  UNIT_ORIGIN_LABELS,
  UNIT_STATUSES,
  UNIT_STATUS_LABELS,
} from '@/lib/domain/enums';
import { formatTimeRemaining } from '@/lib/domain/expiry';
import { formatDate } from '@/lib/format';
import { expiryBandTone, unitStatusTone } from '@/lib/presentation';

type SearchParams = Record<string, string | string[] | undefined>;

function one(params: SearchParams, key: string): string | undefined {
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

export default async function InventoryPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;

  // The filter form is a plain GET form and the filters live in the URL. That
  // makes a filtered view something you can send to a colleague — "look at
  // this shelf" — and it keeps working with scripting disabled.
  const filters: UnitFilters = {
    status: (one(params, 'status') as UnitFilters['status']) ?? 'all',
    componentClass: (one(params, 'component') as UnitFilters['componentClass']) ?? 'all',
    group: (one(params, 'group') as UnitFilters['group']) ?? 'all',
    origin: (one(params, 'origin') as UnitFilters['origin']) ?? 'all',
    search: one(params, 'q') ?? '',
  };

  const [rows, who] = await Promise.all([listUnits(filters), me()]);

  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader
        eyebrow="Inventory"
        title="Blood units"
        description="One shelf. A unit collected here and a unit received from a supplier sit side by side, because once released they are the same thing — provenance decided which gate each had to pass, and that decision is already made."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link href="/inventory/counts">Stock counts</Link>
            </Button>
            {can(who, 'unit:receive:external') && (
              <Button variant="outline" asChild>
                <Link href="/inventory/receive">Receive from a supplier</Link>
              </Button>
            )}
          </div>
        }
      />

      {/* Filters. One row, above the table. */}
      <form method="get" className="relative mb-6 surface p-4" aria-label="Filter units">
        <div className="grid gap-4 md:grid-cols-5">
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="q">Unit number</Label>
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="q"
                name="q"
                defaultValue={filters.search}
                placeholder="Scan or type a unit number"
                className="pl-9"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="status">Status</Label>
            <Select id="status" name="status" defaultValue={filters.status}>
              <option value="all">All statuses</option>
              {UNIT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {UNIT_STATUS_LABELS[status]}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="component">Component</Label>
            <Select id="component" name="component" defaultValue={filters.componentClass}>
              <option value="all">All components</option>
              {COMPONENT_CLASSES.map((componentClass) => (
                <option key={componentClass} value={componentClass}>
                  {COMPONENT_CLASS_LABELS[componentClass]}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="group">Group</Label>
            <Select id="group" name="group" defaultValue={filters.group}>
              <option value="all">All groups</option>
              {BLOOD_GROUPS.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="origin">Provenance</Label>
            <Select id="origin" name="origin" defaultValue={filters.origin} className="w-56">
              <option value="all">Collected here and received</option>
              <option value="in_house">Collected here</option>
              <option value="external">Received from supplier</option>
            </Select>
          </div>

          <Button type="submit">Apply filters</Button>
          <Button type="button" variant="ghost" asChild>
            <Link href="/inventory">Clear</Link>
          </Button>

          <p className="ml-auto font-mono text-xs text-muted-foreground tnum">
            {rows.length} unit{rows.length === 1 ? '' : 's'}
          </p>
        </div>
      </form>

      {rows.length === 0 ? (
        <EmptyState
          icon={BoxesIcon}
          title="No units match these filters"
          description="The shelf is not necessarily empty — these filters excluded everything on it. Clear them to see all units in this facility's custody."
          action={
            <Button variant="outline" asChild>
              <Link href="/inventory">Clear filters</Link>
            </Button>
          }
        />
      ) : (
        <div className="relative surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Unit number</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Component</TableHead>
                <TableHead>Provenance</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Gate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.unit.id}>
                  <TableCell>
                    <Link
                      href={`/inventory/${row.unit.unitNumber}`}
                      className="font-mono text-xs hover:text-primary"
                    >
                      {row.unit.unitNumber}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {row.group === null ? (
                      <span
                        className="text-xs text-muted-foreground"
                        title="Group not yet determined"
                      >
                        —
                      </span>
                    ) : (
                      <BloodGroupBadge group={row.group} size="sm" />
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {COMPONENT_CLASS_LABELS[row.unit.componentClass]}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{UNIT_ORIGIN_LABELS[row.unit.origin]}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <StateBadge tone={unitStatusTone(row.unit.status)}>
                        {UNIT_STATUS_LABELS[row.unit.status]}
                      </StateBadge>
                      {row.unit.heldByExcursion && (
                        <StateBadge tone="blocked">Excursion hold</StateBadge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <StateBadge tone={expiryBandTone(row.expiry.band)}>
                        {formatTimeRemaining(row.expiry)}
                      </StateBadge>
                      <span className="hidden text-xs text-muted-foreground lg:inline tnum">
                        {formatDate(row.unit.expiresAt)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {row.location?.name ?? '—'}
                  </TableCell>
                  <TableCell>
                    {row.unit.status === 'available' ? (
                      <span className="text-xs text-muted-foreground">Released</span>
                    ) : row.releaseBlockerCount === 0 ? (
                      <StateBadge tone="cleared">Clear</StateBadge>
                    ) : (
                      <StateBadge tone="blocked">{row.releaseBlockerCount} blocked</StateBadge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
