import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  AdverseReactionForm,
  CompleteDonationForm,
  DiscardDonationForm,
  DonationLabelForm,
  PrepareComponentsForm,
} from '@/components/actions/donation-forms';
import {
  AmendResultForm,
  RecordResultForm,
  ResolveDiscrepancyForm,
  VerifyResultForms,
} from '@/components/actions/testing-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { DonationTrace } from '@/components/domain/donation-trace';
import { StateBadge } from '@/components/domain/state-badge';
import { SectionTitle } from '@/components/layout/page-header';
import { donationTone } from '@/components/records/donation-state';
import { ResultOutcome, ResultVerification } from '@/components/records/result-outcome';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  can,
  donationTesting,
  getDonation,
  groupOf,
  locations,
  me,
  products,
  reasonCodes,
} from '@/lib/data/gateway';
import { productOptions, reasonOptions, storeOptions } from '@/lib/data/options';
import {
  COMPONENT_CLASS_LABELS,
  DONATION_KIND_LABELS,
  UNIT_STATUS_LABELS,
} from '@/lib/domain/enums';
import { formatInstant, formatVolume } from '@/lib/format';
import { humanise, unitStatusTone } from '@/lib/presentation';

/**
 * One donation: the collection, its test panel, and the bags made from it.
 *
 * Results are recorded against the DONATION, because every bag from it
 * shares them; the release gate on each unit reads them from here.
 */
export default async function DonationPage({
  params,
}: {
  readonly params: Promise<{ din: string }>;
}) {
  const { din } = await params;
  const ref = decodeURIComponent(din);
  const who = await me();
  const [donation, testing] = await Promise.all([
    getDonation(ref),
    can(who, 'test:read') ? donationTesting(ref) : Promise.resolve(null),
  ]);
  if (donation === null) notFound();

  const mayPrepare =
    can(who, 'unit:create') &&
    ['collected', 'in_processing', 'processed'].includes(donation.status);
  const [catalogue, allLocations, discardReasons] = await Promise.all([
    mayPrepare ? products() : Promise.resolve([]),
    mayPrepare ? locations() : Promise.resolve([]),
    can(who, 'donation:discard') ? reasonCodes('donation_discard') : Promise.resolve([]),
  ]);

  const group = groupOf(donation.group);
  const donorName =
    donation.donor === null
      ? '—'
      : donation.donor.identity === null
        ? donation.donor.donorNumber
        : `${donation.donor.identity.givenName} ${donation.donor.identity.familyName}`;

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/donations">
          <ArrowLeftIcon className="size-4" />
          Back to donations
        </Link>
      </Button>

      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">Donation</p>
              <h1 className="font-mono text-2xl font-bold tracking-tight break-all">
                {donation.din}
              </h1>
              <div className="flex flex-wrap items-center gap-2">
                {group === null ? (
                  <StateBadge tone="caution" size="md">
                    Group not determined
                  </StateBadge>
                ) : (
                  <BloodGroupBadge group={group} size="lg" />
                )}
                <StateBadge
                  tone={donationTone(donation.status, donation.testing?.passed ?? null)}
                  size="md"
                >
                  {humanise(donation.status)}
                </StateBadge>
                {donation.testing === null ? (
                  <StateBadge tone="caution">Testing incomplete</StateBadge>
                ) : donation.testing.passed ? (
                  <StateBadge tone="cleared">Panel complete and passed</StateBadge>
                ) : (
                  <StateBadge tone="blocked">Panel failed</StateBadge>
                )}
                {donation.groupDiscrepancy !== null && (
                  <StateBadge tone="blocked">Group discrepancy</StateBadge>
                )}
                <Badge variant="outline">{DONATION_KIND_LABELS[donation.kind]}</Badge>
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Donor</dt>
              <dd className="mt-0.5">
                {donation.donor === null ? (
                  '—'
                ) : (
                  <Link
                    href={`/donors/${donation.donor.donorNumber}`}
                    className="hover:text-primary"
                  >
                    {donorName}
                  </Link>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Started</dt>
              <dd className="mt-0.5 tnum">{formatInstant(donation.collectionStartedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Ended</dt>
              <dd className="mt-0.5 tnum">
                {donation.collectionEndedAt === null
                  ? '—'
                  : formatInstant(donation.collectionEndedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Volume</dt>
              <dd className="mt-0.5 tnum">
                {donation.volumeMl === null ? '—' : formatVolume(donation.volumeMl)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Collected by</dt>
              <dd className="mt-0.5">{donation.collectedBy ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Bag lot</dt>
              <dd className="mt-0.5 font-mono text-xs">{donation.bagLotNumber ?? '—'}</dd>
            </div>
          </dl>
        </div>
      </header>

      {donation.deferralOverride !== null && (
        <div className="mb-6 rounded-xl border border-caution/30 bg-caution/[0.05] p-4 text-sm">
          <p>
            Collected despite a deferral or interval finding, on the decision of{' '}
            {donation.deferralOverride.by ?? '—'}: {donation.deferralOverride.reason}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            A quality review was opened when this was recorded.
          </p>
        </div>
      )}

      {donation.discard !== null && (
        <div className="mb-6 rounded-xl border border-blocked/30 bg-blocked/[0.06] p-4 text-sm">
          <p>
            Discarded: {donation.discard.reasonLabel ?? donation.discard.reasonCode ?? '—'}
            {donation.discard.detail !== null && ` — ${donation.discard.detail}`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {donation.discard.by ?? '—'}
            {donation.discard.at !== null && `, ${formatInstant(donation.discard.at)}`}
          </p>
        </div>
      )}

      {/* -------------------------------------------------------------- */}
      {/* Collection                                                    */}
      {/* -------------------------------------------------------------- */}
      {can(who, 'donation:create') && donation.status !== 'discarded' && (
        <section className="mb-6 grid gap-6 lg:grid-cols-2">
          <div className="relative surface p-5">
            <SectionTitle hint="The DIN label goes on the bag and every sample tube before the needle goes in.">
              Collection
            </SectionTitle>
            <div className="space-y-4">
              <DonationLabelForm donationId={donation.id} />
              {donation.status === 'in_progress' && (
                <CompleteDonationForm donationId={donation.id} />
              )}
            </div>
          </div>
          {can(who, 'donation:discard') &&
            (donation.status === 'in_progress' || donation.status === 'collected') && (
              <div>
                <DiscardDonationForm
                  donationId={donation.id}
                  reasons={reasonOptions(discardReasons)}
                />
              </div>
            )}
        </section>
      )}

      {/* -------------------------------------------------------------- */}
      {/* Donor reactions                                               */}
      {/* -------------------------------------------------------------- */}
      {/* Shown whatever became of the donation: a collection stopped for a
          faint is usually discarded, and the faint still belongs on record. */}
      {(donation.adverseReactions.length > 0 || can(who, 'donation:create')) && (
        <section className="mb-6">
          <SectionTitle hint="Complications at or after collection. They stay on the donor’s history and are read at the next screening.">
            Donor reactions
          </SectionTitle>
          {can(who, 'donation:create') && (
            <div className="mb-3">
              <AdverseReactionForm donationId={donation.id} />
            </div>
          )}
          {donation.adverseReactions.length === 0 ? (
            <div className="relative surface p-5 text-sm text-muted-foreground">
              No reaction recorded at this donation.
            </div>
          ) : (
            <ul className="space-y-3">
              {donation.adverseReactions.map((r) => (
                <li key={r.id} className="relative surface p-4 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{r.reactionType}</span>
                    {/* Severity is a word, not a state colour: red is reserved for
                        "blocked", and a reaction does not block a bag. */}
                    <Badge variant="outline">{humanise(r.severity)}</Badge>
                    <span className="text-xs text-muted-foreground tnum">
                      onset {formatInstant(r.onsetAt)}
                    </span>
                  </div>
                  <p className="mt-2 text-foreground">{r.description}</p>
                  {(r.management !== null || r.outcome !== null) && (
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                      {r.management !== null && (
                        <div>
                          <dt className="text-muted-foreground">Management</dt>
                          <dd className="text-foreground">{r.management}</dd>
                        </div>
                      )}
                      {r.outcome !== null && (
                        <div>
                          <dt className="text-muted-foreground">Outcome</dt>
                          <dd className="text-foreground">{r.outcome}</dd>
                        </div>
                      )}
                    </dl>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Recorded by {r.recordedBy ?? '—'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* -------------------------------------------------------------- */}
      {/* Testing                                                       */}
      {/* -------------------------------------------------------------- */}
      <section className="mb-6">
        <SectionTitle hint="Each result needs a second person to verify it. An amendment supersedes, never overwrites: the original stays on record.">
          Test panel
        </SectionTitle>

        {testing === null ? (
          <div className="relative surface p-5 text-sm text-muted-foreground">
            Your role does not read test results.
          </div>
        ) : (
          <>
            {testing.groupDiscrepancy && (
              <div className="mb-4 rounded-xl border border-blocked/30 bg-blocked/[0.06] p-4 text-sm">
                <p className="text-foreground">
                  {donation.groupDiscrepancy?.note ??
                    'This donation’s grouping disagrees with the group on the donor’s record.'}
                </p>
                <p className="mt-1 text-caution">
                  No bag from this donation can be released until it is resolved: amend this
                  grouping if it is wrong, or correct the donor’s recorded group if the history is
                  wrong.
                </p>
                {can(who, 'test:amend') && (
                  <div className="mt-3">
                    <ResolveDiscrepancyForm donationId={donation.id} />
                  </div>
                )}
              </div>
            )}
            <div className="relative surface">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Test</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead>Recorded</TableHead>
                    <TableHead>Verified</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {testing.panel.map((line) => {
                    const current = line.current;
                    const grouping = line.category === 'abo_rh_grouping';
                    return (
                      <TableRow key={line.testCode}>
                        <TableCell className="text-sm">
                          {line.testName}
                          {line.mandatory && (
                            <span className="ml-2 text-caption tracking-wide text-muted-foreground uppercase">
                              mandatory
                            </span>
                          )}
                          {line.history.length > 1 && (
                            <p className="text-xs text-muted-foreground">
                              {line.history.length - 1} earlier result
                              {line.history.length === 2 ? '' : 's'} kept on record
                            </p>
                          )}
                        </TableCell>
                        <TableCell>
                          {current === null ? (
                            <StateBadge tone={line.mandatory ? 'blocked' : 'neutral'}>
                              Not recorded
                            </StateBadge>
                          ) : (
                            <ResultOutcome result={current} />
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {current === null ? '—' : (current.recordedBy ?? '—')}
                        </TableCell>
                        <TableCell>
                          {current === null ? '—' : <ResultVerification result={current} />}
                        </TableCell>
                        <TableCell className="min-w-72">
                          {current === null || current.verification === 'rejected' ? (
                            can(who, 'test:record') && donation.status !== 'discarded' ? (
                              <RecordResultForm
                                subject={{ donationId: donation.id }}
                                testCode={line.testCode}
                                testName={line.testName}
                                grouping={grouping}
                              />
                            ) : null
                          ) : (
                            <div className="space-y-2">
                              {current.verification === 'unverified' &&
                                can(who, 'test:verify') &&
                                (current.recordedById === who.userId ? (
                                  <StateBadge tone="caution">
                                    You recorded this; someone else verifies it
                                  </StateBadge>
                                ) : (
                                  <VerifyResultForms resultId={current.id} />
                                ))}
                              {can(who, 'test:amend') && (
                                <AmendResultForm
                                  resultId={current.id}
                                  testName={line.testName}
                                  grouping={grouping}
                                  forwardOnly={false}
                                />
                              )}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>

      {/* -------------------------------------------------------------- */}
      {/* Components                                                    */}
      {/* -------------------------------------------------------------- */}
      <section>
        <SectionTitle hint="Each bag is its own unit with its own release gate. All start in quarantine.">
          Components
        </SectionTitle>
        {mayPrepare && (
          <div className="mb-4">
            <PrepareComponentsForm
              donationId={donation.id}
              products={productOptions(catalogue)}
              quarantineStores={storeOptions(allLocations, 'quarantine')}
            />
          </div>
        )}
        {donation.units.length === 0 ? (
          <div className="relative surface p-5 text-sm text-muted-foreground">
            {donation.status === 'in_progress'
              ? 'Complete the collection before preparing components.'
              : 'No components prepared from this donation yet.'}
          </div>
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Unit</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {donation.units.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell>
                      <Link
                        href={`/inventory/${u.unitNumber}`}
                        className="font-mono text-xs hover:text-primary"
                      >
                        {u.unitNumber}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">
                      {u.productName}{' '}
                      <span className="text-xs text-muted-foreground">
                        {COMPONENT_CLASS_LABELS[u.componentClass]}
                      </span>
                    </TableCell>
                    <TableCell>
                      <StateBadge tone={unitStatusTone(u.status)}>
                        {UNIT_STATUS_LABELS[u.status]}
                      </StateBadge>
                    </TableCell>
                    <TableCell className="text-xs tnum">{formatInstant(u.expiresAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {/* -------------------------------------------------------------- */}
      {/* Forward trace                                                 */}
      {/* -------------------------------------------------------------- */}
      <section className="mt-6">
        <SectionTitle hint="Where everything from this donation went, in the order a bag travels. Each step opens its record.">
          Forward trace
        </SectionTitle>
        <DonationTrace donation={donation} />
      </section>
    </div>
  );
}
