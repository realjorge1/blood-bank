import { SectionArt } from '@/components/layout/section-art';
import { ArrowLeftIcon, TagIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  DecideDiscardForms,
  ModifyUnitForm,
  QuarantineForm,
  RecallForm,
  ReleaseForm,
  RelocateForm,
  RequestDiscardForm,
  UnitLabelForm,
  VerifyLabelForm,
} from '@/components/actions/unit-forms';
import { RecordResultForm, VerifyResultForms } from '@/components/actions/testing-forms';
import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { GatePanel } from '@/components/domain/gate-panel';
import { StateBadge } from '@/components/domain/state-badge';
import { SectionTitle } from '@/components/layout/page-header';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { assays, can, getUnit, locations, me, products, reasonCodes } from '@/lib/data/gateway';
import { reasonOptions, storeOptions } from '@/lib/data/options';
import {
  COMPONENT_CLASS_LABELS,
  MOVEMENT_KINDS,
  MOVEMENT_KIND_LABELS,
  UNIT_ORIGIN_LABELS,
  UNIT_STATUS_LABELS,
  type MovementKind,
} from '@/lib/domain/enums';
import { formatTimeRemaining } from '@/lib/domain/expiry';
import { formatDate, formatInstant, formatVolume } from '@/lib/format';
import { expiryBandTone, humanise, unitStatusTone } from '@/lib/presentation';

function movementLabel(kind: string): string {
  return (MOVEMENT_KINDS as readonly string[]).includes(kind)
    ? MOVEMENT_KIND_LABELS[kind as MovementKind]
    : humanise(kind);
}

/** States in which the bag is still ours to move, label or take out of use. */
const IN_HAND = new Set(['in_preparation', 'quarantined', 'available', 'reserved', 'returned']);

export default async function UnitDetailPage({
  params,
}: {
  readonly params: Promise<{ unitNumber: string }>;
}) {
  const { unitNumber } = await params;
  const [detail, who] = await Promise.all([getUnit(decodeURIComponent(unitNumber)), me()]);

  if (detail === null) notFound();

  const { unit, release } = detail;
  const [allLocations, catalogue, discardReasons, assayList] = await Promise.all([
    locations(),
    products(),
    can(who, 'unit:discard:request') ? reasonCodes('unit_discard') : Promise.resolve([]),
    can(who, 'test:panel:read') ? assays() : Promise.resolve([]),
  ]);

  const product = catalogue.find((p) => p.code === unit.productCode);
  const stockStores = storeOptions(allLocations, 'stock', product?.storage);
  const quarantineStores = storeOptions(allLocations, 'quarantine', product?.storage);
  const inHand = IN_HAND.has(unit.status);

  // Received units are grouped here before release (FR-RCV): the assay is
  // the facility's unit-subject grouping, matched by category and subject
  // exactly as the gate matches it.
  const confirmatory =
    unit.origin === 'external'
      ? assayList.find((a) => a.subjectKind === 'unit' && a.category === 'abo_rh_grouping')
      : undefined;
  const confirmatoryRecorded = detail.results.some(
    (r) =>
      r.category === 'abo_rh_grouping' &&
      (r.verification === 'unverified' || r.verification === 'verified'),
  );

  const statusLabel = UNIT_STATUS_LABELS[unit.status];

  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/inventory">
          <ArrowLeftIcon className="size-4" />
          Back to inventory
        </Link>
      </Button>

      {/* ---------------------------------------------------------------- */}
      {/* Identity header                                                 */}
      {/* ---------------------------------------------------------------- */}
      <header className="relative mb-6 surface p-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="record-title">
            <SectionArt />
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">Blood unit</p>
              <h1 className="font-mono text-2xl font-bold tracking-tight break-all">
                {unit.unitNumber}
              </h1>
              <div className="flex flex-wrap items-center gap-2">
                {detail.group === null ? (
                  <StateBadge tone="caution" size="md">
                    Group not determined
                  </StateBadge>
                ) : (
                  <BloodGroupBadge group={detail.group} size="lg" />
                )}
                <StateBadge tone={unitStatusTone(unit.status)} size="md">
                  {statusLabel}
                </StateBadge>
                <StateBadge tone={expiryBandTone(detail.expiry.band)} size="md">
                  {formatTimeRemaining(detail.expiry)}
                </StateBadge>
                <Badge variant="outline">{UNIT_ORIGIN_LABELS[unit.origin]}</Badge>
                {unit.attributes.map((a) => (
                  <Badge key={a} variant="outline">
                    {humanise(a)}
                  </Badge>
                ))}
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Component</dt>
              <dd className="mt-0.5">{COMPONENT_CLASS_LABELS[unit.componentClass]}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Product</dt>
              <dd className="mt-0.5">
                {unit.productName}{' '}
                <span className="font-mono text-xs text-muted-foreground">{unit.productCode}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Volume</dt>
              <dd className="mt-0.5 tnum">
                {unit.volumeMl === null ? '—' : formatVolume(unit.volumeMl)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Collected</dt>
              <dd className="mt-0.5 tnum">{formatDate(unit.collectedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Expires</dt>
              <dd className="mt-0.5 tnum">{formatInstant(unit.expiresAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Location</dt>
              <dd className="mt-0.5">{unit.location?.name ?? '—'}</dd>
            </div>
          </dl>
        </div>
      </header>

      {detail.excursionHold !== null && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-blocked/30 bg-blocked/[0.06] p-4 text-sm"
        >
          <p className="text-foreground">
            Held by temperature excursion{' '}
            <Link
              href={`/cold-chain/excursions/${detail.excursionHold.excursionId}`}
              className="font-mono underline"
            >
              {detail.excursionHold.reference}
            </Link>
            {detail.excursionHold.maxTemperatureC !== null &&
              ` (peak ${String(Number(detail.excursionHold.maxTemperatureC))} °C)`}
            , with no disposition recorded for this unit.
          </p>
          <p className="mt-1 text-caution">
            It cannot be released, reserved or issued until quality records what happens to it.
          </p>
        </div>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* The gate                                                        */}
      {/* ---------------------------------------------------------------- */}
      <div className="mb-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <GatePanel
          title="Release gate"
          description={
            unit.origin === 'in_house'
              ? 'Collected here, so this facility owns the whole test panel. Every mandatory test must be present, clear and independently verified.'
              : 'Received from a supplier, which performed and certified the testing. A registered supplier, documentation on file, an acceptable cold chain and a group confirmed here stand in for the panel.'
          }
          blockers={release.blockers}
          clearedMessage={
            unit.status === 'quarantined'
              ? 'The record is clear. Release needs a holder of unit:release who did not record or verify the evidence, prepare this unit, or receive its consignment.'
              : unit.releasedAt === null
                ? `The unit is ${statusLabel.toLowerCase()}.`
                : `Released into stock on ${formatInstant(unit.releasedAt)}${unit.releasedBy === null ? '' : ` by ${unit.releasedBy}`}.`
          }
          action={
            unit.status !== 'quarantined' ? undefined : (
              <div className="space-y-3">
                {release.actBlockers.length > 0 ? (
                  <ul className="space-y-1.5 text-sm">
                    {release.actBlockers.map((b) => (
                      <li key={b.code}>
                        <span className="text-foreground">{b.reason}</span>{' '}
                        <span className="text-caution">{b.requiredAction}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ReleaseForm unitId={unit.id} stores={stockStores} />
                )}
                <p className="text-xs text-muted-foreground">
                  Releasing a unit into stock and authorising its issue to a patient are different
                  acts, held by different people. This gate is the first one only.
                </p>
              </div>
            )
          }
        />

        {/* Provenance panel */}
        <div className="relative surface p-5">
          <SectionTitle hint="The gate above branched on this, and on nothing else.">
            Provenance
          </SectionTitle>

          {detail.provenance.origin === 'in_house' ? (
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Donation</dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {detail.provenance.donation === null ? (
                    '—'
                  ) : (
                    <Link
                      href={`/donations/${detail.provenance.donation.din}`}
                      className="hover:text-primary"
                    >
                      {detail.provenance.donation.din}
                    </Link>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Donor</dt>
                <dd className="mt-0.5">
                  {detail.provenance.donation?.donor == null ? (
                    '—'
                  ) : (
                    <Link
                      href={`/donors/${detail.provenance.donation.donor.donorNumber}`}
                      className="hover:text-primary"
                    >
                      {detail.provenance.donation.donor.identity === null
                        ? detail.provenance.donation.donor.donorNumber
                        : `${detail.provenance.donation.donor.identity.givenName} ${detail.provenance.donation.donor.identity.familyName}`}
                    </Link>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Collected by</dt>
                <dd className="mt-0.5">{detail.provenance.donation?.collectedBy ?? '—'}</dd>
              </div>
            </dl>
          ) : (
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Supplier</dt>
                <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                  {detail.provenance.consignment?.supplier.name ?? '—'}
                  {detail.provenance.consignment != null && (
                    <StateBadge
                      tone={
                        detail.provenance.consignment.supplier.status === 'active'
                          ? 'cleared'
                          : 'blocked'
                      }
                    >
                      {detail.provenance.consignment.supplier.status === 'active'
                        ? 'Registered, active'
                        : humanise(detail.provenance.consignment.supplier.status)}
                    </StateBadge>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Consignment</dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {detail.provenance.consignment == null ? (
                    '—'
                  ) : (
                    <Link
                      href={`/inventory/receive/${detail.provenance.consignment.id}`}
                      className="hover:text-primary"
                    >
                      {detail.provenance.consignment.supplierReference}
                    </Link>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Documentation</dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {detail.provenance.consignment?.documentationReference ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Cold chain on arrival</dt>
                <dd className="mt-0.5">
                  {detail.provenance.consignment == null ? (
                    '—'
                  ) : detail.provenance.consignment.coldChainAcceptable ? (
                    <StateBadge tone="cleared">Acceptable</StateBadge>
                  ) : (
                    <StateBadge tone="blocked">Not acceptable</StateBadge>
                  )}
                </dd>
              </div>
              {unit.supplierProductCode !== null && (
                <div>
                  <dt className="text-xs text-muted-foreground">Supplier’s product code</dt>
                  <dd className="mt-0.5 font-mono text-xs">{unit.supplierProductCode}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
      </div>

      {/* ---------------------------------------------------------------- */}
      {/* Label, and what can be done to the bag                          */}
      {/* ---------------------------------------------------------------- */}
      {inHand && (
        <div className="mb-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <section aria-label="Label" className="relative surface p-5">
            <SectionTitle hint="Printed by the system, fixed to the bag, then scanned back: the scan must match the record.">
              <span className="flex items-center gap-2">
                <TagIcon className="size-4" aria-hidden="true" />
                Label
              </span>
            </SectionTitle>
            <div className="mb-4 flex flex-wrap gap-2">
              <StateBadge tone={unit.labelPrintedAt === null ? 'caution' : 'cleared'}>
                {unit.labelPrintedAt === null
                  ? 'Not printed'
                  : `Printed ${formatInstant(unit.labelPrintedAt)}`}
              </StateBadge>
              <StateBadge tone={unit.labelVerifiedAt === null ? 'caution' : 'cleared'}>
                {unit.labelVerifiedAt === null
                  ? 'Not verified'
                  : `Verified ${formatInstant(unit.labelVerifiedAt)}`}
              </StateBadge>
            </div>
            {can(who, 'unit:label:print') ? (
              <div className="space-y-4">
                <UnitLabelForm unitId={unit.id} reprint={unit.labelPrintedAt !== null} />
                {unit.labelPrintedAt !== null && unit.labelVerifiedAt === null && (
                  <VerifyLabelForm unitId={unit.id} />
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Your role does not print labels.</p>
            )}
          </section>

          <section aria-label="Unit actions" className="space-y-3">
            {can(who, 'unit:modify') && unit.status !== 'reserved' && (
              <ModifyUnitForm unitId={unit.id} />
            )}
            {can(who, 'inventory:move') && (
              <RelocateForm
                unitId={unit.id}
                stores={unit.status === 'quarantined' ? quarantineStores : stockStores}
              />
            )}
            {can(who, 'unit:quarantine') && unit.status === 'available' && (
              <QuarantineForm unitId={unit.id} stores={quarantineStores} />
            )}
            {can(who, 'unit:recall') && <RecallForm unitId={unit.id} />}
            {can(who, 'unit:discard:request') && detail.openDiscard === null && (
              <RequestDiscardForm unitId={unit.id} reasons={reasonOptions(discardReasons)} />
            )}
          </section>
        </div>
      )}

      {detail.openDiscard !== null && (
        <section
          aria-label="Discard request"
          className="mb-6 rounded-xl border border-caution/30 bg-caution/[0.05] p-5"
        >
          <SectionTitle hint="A discard is two acts by two people. The bag is not destroyed until it is approved.">
            Discard requested
          </SectionTitle>
          <p className="text-sm">
            {detail.openDiscard.reasonLabel}
            {detail.openDiscard.detail !== null && ` — ${detail.openDiscard.detail}`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Requested by {detail.openDiscard.requestedBy ?? '—'} at{' '}
            {formatInstant(detail.openDiscard.requestedAt)}
          </p>
          <div className="mt-4">
            {!can(who, 'unit:discard:approve') ? (
              <p className="text-sm text-muted-foreground">Your role does not approve discards.</p>
            ) : detail.openDiscard.requestedById === who.userId ? (
              <p className="text-sm text-caution">
                You requested this discard, so somebody else must approve it.
              </p>
            ) : (
              <DecideDiscardForms discardId={detail.openDiscard.id} />
            )}
          </div>
        </section>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* Evidence                                                        */}
      {/* ---------------------------------------------------------------- */}
      <Tabs defaultValue="tests">
        <TabsList>
          <TabsTrigger value="tests">Test results</TabsTrigger>
          <TabsTrigger value="ledger">Movement ledger</TabsTrigger>
        </TabsList>

        <TabsContent value="tests">
          <div className="relative surface">
            {confirmatory !== undefined &&
              !confirmatoryRecorded &&
              can(who, 'test:record') &&
              unit.status === 'quarantined' && (
                <div className="border-b border-border p-5">
                  <RecordResultForm
                    subject={{ unitId: unit.id }}
                    testCode={confirmatory.code}
                    testName="the confirmatory group"
                    grouping
                  />
                </div>
              )}
            {detail.results.length === 0 ? (
              <div className="p-5">
                <SectionTitle>Test results</SectionTitle>
                <p className="text-sm text-muted-foreground">
                  {unit.origin === 'external'
                    ? 'No result recorded here yet. The supplier tested the donation; this facility confirms the group before release.'
                    : 'No results recorded. The release gate above names every mandatory test still missing.'}
                </p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Test</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead>Recorded by</TableHead>
                    <TableHead>Verified by</TableHead>
                    <TableHead className="sr-only">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.results.map((result) => (
                    <TableRow key={result.id}>
                      <TableCell className="text-sm">
                        {result.testName}
                        {result.subject.kind === 'donation' && (
                          <span className="ml-1 text-xs text-muted-foreground">(donation)</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <ResultOutcome result={result} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {result.recordedBy ?? '—'}
                      </TableCell>
                      <TableCell>
                        <ResultVerification result={result} />
                      </TableCell>
                      <TableCell>
                        {result.verification === 'unverified' &&
                          result.subject.kind === 'unit' &&
                          can(who, 'test:verify') &&
                          result.recordedById !== who.userId && (
                            <VerifyResultForms resultId={result.id} />
                          )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {unit.origin === 'in_house' &&
              detail.provenance.origin === 'in_house' &&
              detail.provenance.donation !== null && (
                <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
                  Donation results are recorded, verified and amended on the{' '}
                  <Link href={`/donations/${detail.provenance.donation.din}`} className="underline">
                    donation
                  </Link>
                  , because every bag from it shares them.
                </p>
              )}
          </div>
        </TabsContent>

        <TabsContent value="ledger">
          <div className="relative surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Movement</TableHead>
                  <TableHead>Transition</TableHead>
                  <TableHead>By</TableHead>
                  <TableHead>Note</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.movements.map((movement) => (
                  <TableRow key={movement.id}>
                    <TableCell className="font-mono text-xs whitespace-nowrap tnum">
                      {formatInstant(movement.at)}
                    </TableCell>
                    <TableCell className="text-sm">{movementLabel(movement.kind)}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {movement.statusBefore ?? '—'} → {movement.statusAfter}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {movement.system ? 'System' : (movement.by ?? '—')}
                    </TableCell>
                    <TableCell className="max-w-md text-xs text-muted-foreground">
                      {movement.reason ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="px-5 py-3 text-xs text-muted-foreground">
              The ledger is append-only. Every status change appears here and in the audit log, and
              neither can be edited after the fact.
            </p>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
