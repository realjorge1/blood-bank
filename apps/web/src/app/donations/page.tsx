import { DropletIcon } from 'lucide-react';
import Link from 'next/link';

import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { StatTile } from '@/components/domain/stat-tile';
import { StateBadge } from '@/components/domain/state-badge';
import { PageHeader } from '@/components/layout/page-header';
import { donationTone } from '@/components/records/donation-state';
import { EmptyState } from '@/components/ui/empty-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { groupOf, listDonations } from '@/lib/data/gateway';
import { DONATION_KIND_LABELS } from '@/lib/domain/enums';
import { formatInstant, formatVolume } from '@/lib/format';
import { humanise } from '@/lib/presentation';

export default async function DonationsPage() {
  const rows = await listDonations();

  const awaitingTesting = rows.filter((d) => d.status !== 'discarded' && d.testing === null).length;
  const totalVolume = rows.reduce((sum, d) => sum + (d.volumeMl ?? 0), 0);

  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader
        eyebrow="Donations"
        title="Collections"
        description="Every donation has exactly one donor, and the link cannot be changed afterwards. A donation is recorded from the donor's screen, after consent and a passed screening; its bags start in quarantine, and that initial state is not a default anyone can skip."
      />

      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <StatTile label="Donations on record" value={rows.length} icon={DropletIcon} />
        <StatTile
          label="Testing incomplete"
          value={awaitingTesting}
          hint="The mandatory panel is not yet complete and verified."
          {...(awaitingTesting > 0
            ? { state: { tone: 'caution' as const, label: 'In progress' } }
            : {})}
        />
        <StatTile
          label="Volume collected"
          value={totalVolume.toLocaleString('en-GB')}
          unit="mL"
          hint="Across the donations listed here."
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={DropletIcon}
          title="No donations recorded"
          description="Open a donor, record consent and a screening, then record the donation. Its identification number is allocated at that point."
        />
      ) : (
        <div className="relative surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Donation number</TableHead>
                <TableHead>Donor</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Collected</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Volume</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Units</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((donation) => {
                const group = groupOf(donation.group);
                return (
                  <TableRow key={donation.id}>
                    <TableCell className="font-mono text-xs">
                      <Link href={`/donations/${donation.din}`} className="hover:text-primary">
                        {donation.din}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {donation.donor === null ? (
                        '—'
                      ) : (
                        <Link
                          href={`/donors/${donation.donor.donorNumber}`}
                          className="text-sm hover:text-primary"
                        >
                          {donation.donor.identity === null
                            ? donation.donor.donorNumber
                            : `${donation.donor.identity.givenName} ${donation.donor.identity.familyName}`}
                        </Link>
                      )}
                    </TableCell>
                    <TableCell>
                      {group === null ? (
                        <span className="text-xs text-muted-foreground">Not yet grouped</span>
                      ) : (
                        <BloodGroupBadge group={group} size="sm" />
                      )}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap tnum">
                      {formatInstant(donation.collectionStartedAt)}
                    </TableCell>
                    <TableCell className="text-sm">{DONATION_KIND_LABELS[donation.kind]}</TableCell>
                    <TableCell className="text-sm tnum">
                      {donation.volumeMl === null ? '—' : formatVolume(donation.volumeMl)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <StateBadge
                          tone={donationTone(donation.status, donation.testing?.passed ?? null)}
                        >
                          {humanise(donation.status)}
                        </StateBadge>
                        {donation.groupDiscrepancy !== null && (
                          <StateBadge tone="blocked">Group discrepancy</StateBadge>
                        )}
                        {donation.testing?.passed === false && (
                          <StateBadge tone="blocked">Testing failed</StateBadge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {donation.units.length === 0 ? (
                        <span className="text-xs text-muted-foreground">None yet</span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {donation.units.map((unit) => (
                            <Link
                              key={unit.id}
                              href={`/inventory/${unit.unitNumber}`}
                              className="font-mono text-caption hover:text-primary"
                            >
                              {unit.productCode}
                            </Link>
                          ))}
                        </div>
                      )}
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
