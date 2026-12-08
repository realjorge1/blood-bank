import { SearchIcon, UsersIcon } from 'lucide-react';
import Link from 'next/link';

import { RegisterDonorForm } from '@/components/actions/donor-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { StateBadge } from '@/components/domain/state-badge';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, listDonors, me } from '@/lib/data/gateway';
import { formatDate } from '@/lib/format';

type SearchParams = Record<string, string | string[] | undefined>;

export default async function DonorsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const raw = params['q'];
  const query = (Array.isArray(raw) ? raw[0] : raw) ?? '';

  const [rows, who] = await Promise.all([listDonors(query), me()]);

  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader
        eyebrow="Donors"
        title="Donor register"
        description="Eligibility findings are advisory. They are here so that nothing is missed — a deferral entered six months ago, or an interval two days short — but the decision to accept or defer is recorded by a named assessor, not by the system."
      />

      {can(who, 'donor:create') && (
        <div className="mb-6">
          <RegisterDonorForm />
        </div>
      )}

      <form method="get" className="relative mb-6 surface p-4" aria-label="Search donors">
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-64 flex-1 space-y-1.5">
            <Label htmlFor="q">Name or donor number</Label>
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="q"
                name="q"
                defaultValue={query}
                placeholder="Scan a donor card, or type a name"
                className="pl-9"
              />
            </div>
          </div>
          <Button type="submit">Search</Button>
          {query !== '' && (
            <Button type="button" variant="ghost" asChild>
              <Link href="/donors">Clear</Link>
            </Button>
          )}
          <p className="ml-auto font-mono text-xs text-muted-foreground tnum">
            {rows.length} donor{rows.length === 1 ? '' : 's'}
          </p>
        </div>
      </form>

      {rows.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title={query === '' ? 'No donors registered yet' : 'No donors match that search'}
          description={
            query === ''
              ? 'The register is empty. Register a donor above; nothing is pre-loaded, because a donor record is a real person.'
              : 'This search excluded everyone in the register. Names are matched by sound, so try the donor number or national ID.'
          }
          {...(query === ''
            ? {}
            : {
                action: (
                  <Button variant="outline" asChild>
                    <Link href="/donors">Clear search</Link>
                  </Button>
                ),
              })}
        />
      ) : (
        <div className="relative surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Donor</TableHead>
                <TableHead>Number</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Donations</TableHead>
                <TableHead>Last donation</TableHead>
                <TableHead>Assessment</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ donor, group, eligibility }) => {
                // Advisory: findings for the assessor, never a decision.
                const substantive = eligibility.findings;
                const first = substantive[0];

                return (
                  <TableRow key={donor.id}>
                    <TableCell>
                      <Link
                        href={`/donors/${donor.donorNumber}`}
                        className="text-sm hover:text-primary"
                      >
                        {donor.identity === null
                          ? donor.donorNumber
                          : `${donor.identity.givenName} ${donor.identity.familyName}`}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {donor.donorNumber}
                    </TableCell>
                    <TableCell>
                      {group === null ? (
                        <span className="text-xs text-muted-foreground">Not confirmed</span>
                      ) : (
                        <BloodGroupBadge group={group} size="sm" />
                      )}
                    </TableCell>
                    <TableCell className="text-sm tnum">{donor.lifetimeDonations}</TableCell>
                    <TableCell className="text-xs text-muted-foreground tnum">
                      {donor.lastDonationDate === null
                        ? 'Never'
                        : formatDate(donor.lastDonationDate)}
                    </TableCell>
                    <TableCell>
                      <div className="space-y-1">
                        <StateBadge tone={substantive.length === 0 ? 'cleared' : 'caution'}>
                          {substantive.length === 0
                            ? 'No findings'
                            : `${substantive.length} finding${substantive.length === 1 ? '' : 's'}`}
                        </StateBadge>
                        {first !== undefined && (
                          <p className="max-w-sm text-xs text-muted-foreground">{first.reason}</p>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
