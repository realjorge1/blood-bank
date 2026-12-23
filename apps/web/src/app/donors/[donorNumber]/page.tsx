import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon, InfoIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  ConsentForm,
  DeferForm,
  LiftDeferralForm,
  RecordDonationForm,
  ScreeningForm,
  WithdrawConsentForm,
} from '@/components/actions/donor-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { StateBadge } from '@/components/domain/state-badge';
import { SectionTitle } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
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
import { serverNow, serverToday } from '@/lib/data/clock';
import { can, getDonor, groupOf, me, reasonCodes } from '@/lib/data/gateway';
import { reasonOptions } from '@/lib/data/options';
import { DONATION_KIND_LABELS } from '@/lib/domain/enums';
import { ageInYears } from '@/lib/domain/eligibility';
import { formatDate, formatInstant, formatVolume } from '@/lib/format';
import { humanise } from '@/lib/presentation';

/** A screening is good for a donation for one day (the API enforces it). */
const SCREENING_VALID_MS = 24 * 60 * 60 * 1000;

export default async function DonorDetailPage({
  params,
}: {
  readonly params: Promise<{ donorNumber: string }>;
}) {
  const { donorNumber } = await params;
  const [row, who] = await Promise.all([getDonor(decodeURIComponent(donorNumber)), me()]);

  if (row === null) notFound();

  const { donor, group, eligibility, deferrals, screenings, donations } = row;
  const [deferralReasons] = await Promise.all([
    can(who, 'donor:defer') || can(who, 'donor:screen')
      ? reasonCodes('donor_deferral')
      : Promise.resolve([]),
  ]);
  const today = serverToday();
  const now = Date.parse(serverNow());
  const age = ageInYears(donor.dateOfBirth, today);
  const name =
    donor.identity === null
      ? donor.donorNumber
      : `${donor.identity.givenName} ${donor.identity.familyName}`;

  const recentPassed = screenings
    .filter((s) => s.passed && now - Date.parse(s.screenedAt) < SCREENING_VALID_MS)
    .map((s) => ({
      value: s.id,
      label: `${formatInstant(s.screenedAt)}${s.vitals.haemoglobinGdl === null ? '' : ` · Hb ${s.vitals.haemoglobinGdl}`}`,
    }));

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/donors">
          <ArrowLeftIcon className="size-4" />
          Back to donor register
        </Link>
      </Button>

      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">Donor</p>
              <h1 className="text-2xl font-bold tracking-tight">{name}</h1>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">{donor.donorNumber}</span>
                {group === null ? (
                  <Badge variant="outline">Group not on record</Badge>
                ) : (
                  <BloodGroupBadge group={group} size="md" />
                )}
                {donor.historicalGroup !== null &&
                  (donor.historicalGroup.confirmed ? (
                    <StateBadge tone="cleared">Group confirmed</StateBadge>
                  ) : (
                    <StateBadge tone="caution">Group unconfirmed</StateBadge>
                  ))}
                <StateBadge tone={donor.consent.current ? 'cleared' : 'caution'}>
                  {donor.consent.current
                    ? `Consent ${donor.consent.version ?? ''}`.trim()
                    : 'No current consent'}
                </StateBadge>
                {donor.status !== 'active' && (
                  <StateBadge tone="blocked">{humanise(donor.status)}</StateBadge>
                )}
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Age</dt>
              <dd className="mt-0.5 tnum">{age}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Lifetime donations</dt>
              <dd className="mt-0.5 tnum">{donor.lifetimeDonations}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last donation</dt>
              <dd className="mt-0.5 tnum">
                {donor.lastDonationDate === null ? 'Never' : formatDate(donor.lastDonationDate)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">First donation</dt>
              <dd className="mt-0.5 tnum">
                {donor.firstDonationDate === null ? '—' : formatDate(donor.firstDonationDate)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Next eligible</dt>
              <dd className="mt-0.5 tnum">
                {eligibility.nextEligibleOn === null ? '—' : formatDate(eligibility.nextEligibleOn)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Contact</dt>
              <dd className="mt-0.5 font-mono text-xs">
                {donor.identity === null ? 'Not shown to your role' : (donor.identity.phone ?? '—')}
              </dd>
            </div>
          </dl>
        </div>
      </header>

      {/* -------------------------------------------------------------- */}
      {/* At the chair: consent, screening, donation                    */}
      {/* -------------------------------------------------------------- */}
      {(can(who, 'donor:update') || can(who, 'donor:screen') || can(who, 'donation:create')) &&
        donor.status === 'active' && (
          <section aria-label="Attendance" className="mb-6 space-y-3">
            {!donor.consent.current && can(who, 'donor:update') && (
              <div className="surface p-5">
                <SectionTitle hint="A donation cannot be recorded without current consent.">
                  Consent
                </SectionTitle>
                {donor.consent.withdrawnAt !== null && (
                  <p className="mb-3 text-sm text-caution">
                    Consent was withdrawn on {formatInstant(donor.consent.withdrawnAt)}. Take new
                    consent only if the donor asks to give again.
                  </p>
                )}
                <ConsentForm donorId={donor.id} />
              </div>
            )}
            {can(who, 'donor:screen') && (
              <ScreeningForm donorId={donor.id} reasons={reasonOptions(deferralReasons)} />
            )}
            {can(who, 'donation:create') && (
              <RecordDonationForm
                donorId={donor.id}
                screenings={recentPassed}
                canOverride={can(who, 'donor:defer:override')}
              />
            )}
          </section>
        )}

      {/* Withdrawal is offered whatever the donor's status: a deferred donor
          may withdraw too, and the record must take it at once. */}
      {donor.consent.current && can(who, 'donor:update') && (
        <div className="mb-6">
          <WithdrawConsentForm donorId={donor.id} donorNumber={donor.donorNumber} />
        </div>
      )}

      <div className="mb-6 grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        {/* ------------------------------------------------------------ */}
        {/* Eligibility findings                                        */}
        {/* ------------------------------------------------------------ */}
        <section className="relative surface p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <SectionTitle>Eligibility assessment</SectionTitle>
            <StateBadge tone={eligibility.findings.length === 0 ? 'cleared' : 'caution'} size="md">
              {eligibility.findings.length === 0
                ? 'No findings'
                : `${eligibility.findings.length} finding${eligibility.findings.length === 1 ? '' : 's'}`}
            </StateBadge>
          </div>

          <div className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-background/40 p-3">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <p className="text-xs text-muted-foreground">
              Advisory. These are findings for the assessor, not a decision. A donor is deferred
              when a named assessor records a deferral, and that record is what the system acts on
              afterwards. Recording a donation re-checks them on the server.
            </p>
          </div>

          {eligibility.findings.length === 0 ? (
            <p className="text-sm text-foreground">
              Nothing on record stands against a donation today.
            </p>
          ) : (
            <ol className="space-y-3">
              {eligibility.findings.map((finding, index) => (
                <li
                  key={`${finding.code}-${String(index)}`}
                  className="rounded-lg border border-caution/25 bg-caution/5 p-3"
                >
                  <p className="text-sm text-foreground">{finding.reason}</p>
                  <p className="mt-1.5 text-sm text-caution">
                    <span className="text-xs text-muted-foreground">Required action&nbsp;</span>
                    {finding.requiredAction}
                  </p>
                  <p className="mt-1.5 font-mono text-caption uppercase tracking-wider text-muted-foreground/70">
                    {finding.code}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* ------------------------------------------------------------ */}
        {/* Deferrals                                                   */}
        {/* ------------------------------------------------------------ */}
        <section className="relative surface p-5">
          <SectionTitle hint="A deferral stays on the record after it lapses. The history is part of the donor's record, not a flag to be cleared.">
            Deferral history
          </SectionTitle>

          {can(who, 'donor:defer') && donor.status === 'active' && (
            <div className="mb-4">
              <DeferForm donorId={donor.id} reasons={reasonOptions(deferralReasons)} />
            </div>
          )}

          {deferrals.length === 0 ? (
            <p className="text-sm text-muted-foreground">No deferral has ever been recorded.</p>
          ) : (
            <ul className="space-y-3">
              {deferrals.map((deferral) => (
                <li key={deferral.id} className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StateBadge
                      tone={
                        deferral.liftedAt !== null
                          ? 'neutral'
                          : deferral.kind === 'permanent'
                            ? 'blocked'
                            : deferral.inForce
                              ? 'caution'
                              : 'neutral'
                      }
                    >
                      {deferral.liftedAt !== null
                        ? 'Lifted'
                        : deferral.kind === 'permanent'
                          ? 'Permanent'
                          : deferral.inForce
                            ? 'In force'
                            : 'Lapsed'}
                    </StateBadge>
                    <span className="text-xs text-muted-foreground tnum">
                      {formatDate(deferral.startsOn)}
                      {deferral.endsOn !== null && ` → ${formatDate(deferral.endsOn)} (inclusive)`}
                    </span>
                  </div>
                  <p className="mt-2 text-sm">
                    {deferral.reasonLabel ?? deferral.reasonCode ?? '—'}
                    {deferral.reasonDetail !== null && (
                      <span className="text-muted-foreground"> — {deferral.reasonDetail}</span>
                    )}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Recorded by {deferral.deferredBy ?? '—'}
                  </p>
                  {deferral.liftedAt !== null && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Lifted {formatInstant(deferral.liftedAt)} by {deferral.liftedBy ?? '—'}:{' '}
                      {deferral.liftReason}
                    </p>
                  )}
                  {deferral.inForce && deferral.liftedAt === null && can(who, 'donor:defer') && (
                    <div className="mt-3">
                      <LiftDeferralForm donorId={donor.id} deferralId={deferral.id} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* -------------------------------------------------------------- */}
      {/* Screenings                                                    */}
      {/* -------------------------------------------------------------- */}
      {screenings.length > 0 && (
        <section className="mb-6">
          <SectionTitle hint="Each screening is the assessor's decision, recorded as theirs.">
            Screenings
          </SectionTitle>
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Hb</TableHead>
                  <TableHead>Weight</TableHead>
                  <TableHead>BP</TableHead>
                  <TableHead>Decision</TableHead>
                  <TableHead>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {screenings.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-mono text-xs tnum">
                      {formatInstant(s.screenedAt)}
                    </TableCell>
                    <TableCell className="text-sm tnum">
                      {s.vitals.haemoglobinGdl === null ? '—' : `${s.vitals.haemoglobinGdl} g/dL`}
                    </TableCell>
                    <TableCell className="text-sm tnum">
                      {s.vitals.weightKg === null ? '—' : `${s.vitals.weightKg} kg`}
                    </TableCell>
                    <TableCell className="text-sm tnum">
                      {s.vitals.systolicMmHg === null || s.vitals.diastolicMmHg === null
                        ? '—'
                        : `${String(s.vitals.systolicMmHg)}/${String(s.vitals.diastolicMmHg)}`}
                    </TableCell>
                    <TableCell>
                      <StateBadge tone={s.passed ? 'cleared' : 'blocked'}>
                        {s.passed
                          ? 'Passed'
                          : `Not passed${s.failureReasonLabel === null ? '' : `: ${s.failureReasonLabel}`}`}
                      </StateBadge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {s.screenedBy ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {/* -------------------------------------------------------------- */}
      {/* Donation history                                              */}
      {/* -------------------------------------------------------------- */}
      <section>
        <SectionTitle hint="The link between a donation and its donor is immutable (SI-8).">
          Donation history
        </SectionTitle>

        {donations.length === 0 ? (
          <EmptyState
            title="No donations recorded"
            description="This donor has not given at this facility. A first attendance starts with consent and a screening."
          />
        ) : (
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Donation number</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead>Volume</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Group</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {donations.map((donation) => {
                  const g = groupOf(donation.group);
                  return (
                    <TableRow key={donation.id}>
                      <TableCell className="font-mono text-xs">
                        <Link href={`/donations/${donation.din}`} className="hover:text-primary">
                          {donation.din}
                        </Link>
                      </TableCell>
                      <TableCell className="text-xs tnum">
                        {formatDate(donation.collectedAt)}
                      </TableCell>
                      <TableCell className="text-sm">
                        {DONATION_KIND_LABELS[donation.kind]}
                      </TableCell>
                      <TableCell className="text-sm tnum">
                        {donation.volumeMl === null ? '—' : formatVolume(donation.volumeMl)}
                      </TableCell>
                      <TableCell className="text-sm">{humanise(donation.status)}</TableCell>
                      <TableCell>
                        {g === null ? (
                          <span className="text-xs text-muted-foreground">Not yet grouped</span>
                        ) : (
                          <BloodGroupBadge group={g} size="sm" />
                        )}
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
