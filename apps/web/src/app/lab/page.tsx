import { FlaskConicalIcon } from 'lucide-react';
import Link from 'next/link';

import { VerifyResultForms } from '@/components/actions/testing-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { StatTile } from '@/components/domain/stat-tile';
import { StateBadge } from '@/components/domain/state-badge';
import { PageHeader, SectionTitle } from '@/components/layout/page-header';
import { ResultOutcome } from '@/components/records/result-outcome';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { can, labWorklist, me, verificationQueue, type VerificationItem } from '@/lib/data/gateway';
import { COMPONENT_CLASS_LABELS, UNIT_ORIGIN_LABELS, UNIT_STATUS_LABELS } from '@/lib/domain/enums';
import { formatTimeRemaining } from '@/lib/domain/expiry';
import { formatDate, formatInstant } from '@/lib/format';
import { expiryBandTone, unitStatusTone } from '@/lib/presentation';

export default async function LaboratoryPage() {
  const who = await me();
  const [worklist, queue] = await Promise.all([
    labWorklist(),
    can(who, 'test:read')
      ? verificationQueue()
      : Promise.resolve<readonly VerificationItem[] | null>(null),
  ]);
  const ready = worklist.filter((row) => row.blockers.length === 0);
  const blocked = worklist.filter((row) => row.blockers.length > 0);
  const mayVerify = can(who, 'test:verify');

  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader
        eyebrow="Laboratory"
        title="Release queue"
        description="Results waiting for a second person, then units in quarantine, most blocked first. Each row shows what is outstanding and what to do about it — the gate is the work list."
      />

      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <StatTile
          label="In the queue"
          value={worklist.length}
          icon={FlaskConicalIcon}
          hint="Units in quarantine."
        />
        <StatTile
          label="Ready to release"
          value={ready.length}
          hint="Record is clear. Needs a decision from someone who did not record the evidence."
          {...(ready.length > 0
            ? { state: { tone: 'caution' as const, label: 'Decision due' } }
            : {})}
        />
        <StatTile
          label="Blocked"
          value={blocked.length}
          hint="One or more gate blockers outstanding."
          {...(blocked.length > 0
            ? { state: { tone: 'blocked' as const, label: 'Action needed' } }
            : { state: { tone: 'cleared' as const, label: 'Clear' } })}
        />
      </div>

      {/* ---------------------------------------------------------------- */}
      {/* Verification                                                    */}
      {/* ---------------------------------------------------------------- */}
      {queue !== null && (
        <section className="mb-10">
          <SectionTitle hint="Every result is checked by somebody other than the person who recorded it (SOD-1). The server and the database both refuse a self-verification.">
            Awaiting verification
          </SectionTitle>
          {queue.length === 0 ? (
            <EmptyState
              icon={FlaskConicalIcon}
              title="No result is waiting for verification"
              description="Results appear here as soon as they are recorded."
            />
          ) : (
            <ul className="space-y-3">
              {queue.map((item) => (
                <li key={item.result.id} className="relative surface p-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={
                            item.result.subject.kind === 'donation'
                              ? `/donations/${item.subjectLabel}`
                              : `/inventory/${item.subjectLabel}`
                          }
                          className="font-mono text-sm hover:text-primary"
                        >
                          {item.subjectLabel}
                        </Link>
                        <span className="text-sm">{item.result.testName}</span>
                        <ResultOutcome result={item.result} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Recorded by {item.result.recordedBy ?? '—'}
                        {item.result.recordedAt !== null &&
                          ` at ${formatInstant(item.result.recordedAt)}`}
                        {item.result.supersedesId !== null && ' · an amendment'}
                      </p>
                    </div>
                    <div className="shrink-0">
                      {!mayVerify ? (
                        <span className="text-xs text-muted-foreground">
                          Your role does not verify results.
                        </span>
                      ) : item.youMayVerify ? (
                        <VerifyResultForms resultId={item.result.id} />
                      ) : (
                        <StateBadge tone="caution">
                          You recorded this; someone else verifies it
                        </StateBadge>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* Ready to release                                                */}
      {/* ---------------------------------------------------------------- */}
      <section className="mb-10">
        <SectionTitle hint="A clear record is not a release. The act still needs a holder of unit:release who did not record or verify the evidence.">
          Awaiting a release decision
        </SectionTitle>

        {ready.length === 0 ? (
          <EmptyState
            icon={FlaskConicalIcon}
            title="Nothing is waiting on a decision"
            description="Every unit in the queue still has outstanding work at the bench. Units appear here once their record is clear."
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {ready.map((row) => (
              <li
                key={row.unit.id}
                className="relative rounded-xl border border-cleared/30 bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-2">
                    <Link
                      href={`/inventory/${row.unit.unitNumber}`}
                      className="block font-mono text-sm break-all hover:text-primary"
                    >
                      {row.unit.unitNumber}
                    </Link>
                    <div className="flex flex-wrap items-center gap-2">
                      {row.group === null ? (
                        <StateBadge tone="caution">Group not determined</StateBadge>
                      ) : (
                        <BloodGroupBadge group={row.group} size="sm" />
                      )}
                      <span className="text-xs text-muted-foreground">
                        {COMPONENT_CLASS_LABELS[row.unit.componentClass]}
                      </span>
                      <Badge variant="outline">{UNIT_ORIGIN_LABELS[row.unit.origin]}</Badge>
                    </div>
                  </div>
                  <StateBadge tone="cleared" size="md">
                    No blockers
                  </StateBadge>
                </div>

                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground tnum">
                    Expires {formatDate(row.unit.expiresAt)}
                  </span>
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/inventory/${row.unit.unitNumber}`}>Review and release</Link>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* Blocked                                                         */}
      {/* ---------------------------------------------------------------- */}
      <section>
        <SectionTitle hint="The first outstanding item is shown. Open a unit for the full list and the required action for each.">
          Blocked at the gate
        </SectionTitle>

        {blocked.length === 0 ? (
          <EmptyState
            icon={FlaskConicalIcon}
            title="Nothing is blocked"
            description="No unit in the queue has an outstanding gate blocker."
          />
        ) : (
          <ul className="space-y-3">
            {blocked.map((row) => {
              const first = row.blockers[0];
              return (
                <li
                  key={row.unit.id}
                  className="relative rounded-xl border border-blocked/30 bg-card p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/inventory/${row.unit.unitNumber}`}
                          className="font-mono text-sm break-all hover:text-primary"
                        >
                          {row.unit.unitNumber}
                        </Link>
                        {row.group === null ? (
                          <StateBadge tone="caution">Group not determined</StateBadge>
                        ) : (
                          <BloodGroupBadge group={row.group} size="sm" />
                        )}
                        <span className="text-xs text-muted-foreground">
                          {COMPONENT_CLASS_LABELS[row.unit.componentClass]}
                        </span>
                        <Badge variant="outline">{UNIT_ORIGIN_LABELS[row.unit.origin]}</Badge>
                        <StateBadge tone={unitStatusTone(row.unit.status)}>
                          {UNIT_STATUS_LABELS[row.unit.status]}
                        </StateBadge>
                        <StateBadge tone={expiryBandTone(row.expiry.band)}>
                          {formatTimeRemaining(row.expiry)}
                        </StateBadge>
                      </div>

                      {first !== undefined && (
                        <div className="space-y-1">
                          <p className="text-sm text-foreground">{first.reason}</p>
                          <p className="text-sm text-caution">
                            <span className="text-xs text-muted-foreground">
                              Required action&nbsp;
                            </span>
                            {first.requiredAction}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <StateBadge tone="blocked" size="md">
                        {row.blockers.length} blocker{row.blockers.length === 1 ? '' : 's'}
                      </StateBadge>
                      <Button size="sm" variant="outline" asChild>
                        <Link href={`/inventory/${row.unit.unitNumber}`}>Open unit</Link>
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
