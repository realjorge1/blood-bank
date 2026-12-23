import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BoxesIcon,
  ClipboardListIcon,
  FlaskConicalIcon,
  ChartNoAxesCombinedIcon,
} from 'lucide-react';
import Link from 'next/link';
import './overview.css';

import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { ExpiryHorizonChart, type HorizonPoint } from '@/components/domain/expiry-horizon-chart';
import { GroupColumns } from '@/components/domain/group-columns';
import { StatTile } from '@/components/domain/stat-tile';
import { StateBadge } from '@/components/domain/state-badge';
import { TemperatureRangeBar } from '@/components/domain/temperature-range-bar';
import { UnitLabelCard } from '@/components/domain/unit-label-card';
import { WastageBars } from '@/components/domain/wastage-bars';
import { BloodHero } from '@/components/landing/blood-hero';
import { RedCell } from '@/components/landing/red-cell';
import { Kicker } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { ShootingStars } from '@/components/ui/shooting-stars';
import {
  coldChainDevices,
  labWorklist,
  listUnits,
  overview,
  stockLevels,
  wastage,
} from '@/lib/data/gateway';
import { formatTimeRemaining } from '@/lib/domain/expiry';
import { COMPONENT_CLASS_LABELS } from '@/lib/domain/enums';
import { expiryHorizon } from '@/lib/expiry-horizon';
import { expiryPressure } from '@/lib/expiry-pressure';
import {
  formatDayMonth,
  formatInstant,
  formatTemperature,
  formatTime,
  headlineDate,
} from '@/lib/format';
import { expiryBandTone } from '@/lib/presentation';

const WASTAGE_DAYS = 30;

/**
 * The overview: the shelf at a glance, for the start of a shift.
 *
 * Every figure here comes from the API through the gateway, and every state
 * is a `StateBadge` with an icon and a word. Requests and issue arrive with
 * M6; until then their panels say so rather than showing a number. The decoration — glows, the label
 * illustration — never carries meaning. Nothing on this screen acts; each
 * panel links to the screen where the work is done.
 */
export default async function OverviewPage() {
  const [summary, levels, devices, worklist, units, available, waste] = await Promise.all([
    overview(),
    stockLevels(),
    coldChainDevices(),
    labWorklist(),
    Promise.all(
      (['quarantined', 'reserved', 'in_preparation'] as const).map((status) =>
        listUnits({ status }),
      ),
    ).then((pages) => pages.flat()),
    listUnits({ status: 'available' }),
    wastage(WASTAGE_DAYS),
  ]);
  const pressure = expiryPressure(available, { truncated: false });
  const pressing = pressure.critical + pressure.soon;
  const wasted = waste.unitsDiscarded;

  const date = headlineDate(summary.now);
  const belowMinimum = levels.filter((l) => l.available < l.minimum);

  const horizon = expiryHorizon(
    [...units, ...available].map(({ unit }) => ({
      status: unit.status,
      origin: unit.origin,
      expiresAt: unit.expiresAt,
    })),
    summary.now,
  );
  const points: HorizonPoint[] = horizon.weeks.map((week) => ({
    label: formatDayMonth(week.startsAt),
    collected: week.collected,
    received: week.received,
    heldBack: week.heldBack,
  }));

  // The red cell unit that expires first on the shelf — first-expiry,
  // first-out. Shown on the label illustration; the inventory screen is where
  // a unit is actually chosen.
  const firstToExpire = available
    .filter(({ unit }) => unit.status === 'available' && unit.componentClass === 'red_cells')
    .sort((a, b) => Date.parse(a.unit.expiresAt) - Date.parse(b.unit.expiresAt))[0];
  const firstGroup = firstToExpire?.group ?? null;
  const meta = `${date.weekday} ${date.dayMonth} ${date.year} · shelf read at ${formatTime(summary.now)}`;

  return (
    <div className="space-y-5">
      {/* ------------------------------------------------------------------ */}
      {/* Hero: decoration, plus the date and the way into the work. It     */}
      {/* carries no figure — every number is in the cards below.          */}
      {/* ------------------------------------------------------------------ */}
      <BloodHero
        kicker="Shift overview"
        meta={meta}
        actions={
          <>
            <Button asChild>
              <Link href="/inventory">
                Open inventory
                <ArrowRightIcon className="size-4" />
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/planning">
                <ChartNoAxesCombinedIcon aria-hidden="true" />
                Planning &amp; reports
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/lab">
                <FlaskConicalIcon aria-hidden="true" />
                Laboratory queue
              </Link>
            </Button>
          </>
        }
      />
      {/* One light runs along one card's edge at a time. Decoration. */}
      <ShootingStars className="space-y-5">
        {/* ------------------------------------------------------------------ */}
        {/* Headline figures                                                   */}
        {/* ------------------------------------------------------------------ */}
        <section
          aria-label="Shift totals"
          className="shift-totals grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4"
        >
          <div className="stock-summary relative col-span-2">
            <StatTile
              className="h-full"
              icon={BoxesIcon}
              label="Units available"
              value={summary.unitsAvailable}
              breakdown={[
                { value: summary.unitsQuarantined, label: 'In quarantine' },
                { value: summary.unitsReserved, label: 'Reserved' },
              ]}
              hint="Released units held here. Units in transit are excluded at both facilities."
              {...(firstToExpire !== undefined && firstGroup !== null
                ? {
                    aside: (
                      <UnitLabelCard
                        unitNumber={firstToExpire.unit.unitNumber}
                        group={firstGroup}
                      />
                    ),
                  }
                : {})}
            />

            <RedCell />
          </div>
          <Link
            href="/lab"
            className="group block rounded-[calc(var(--radius)+4px)] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <StatTile
              className="h-full transition-colors group-hover:border-white/15"
              icon={FlaskConicalIcon}
              label="Awaiting release"
              value={summary.awaitingReleaseDecision}
              sub={`${String(summary.blockedInLab)} blocked in the laboratory`}
              hint="Review requires a quality officer who did not record the results."
              {...(summary.awaitingReleaseDecision > 0
                ? { state: { tone: 'caution' as const, label: 'Decision due' } }
                : {})}
            />
          </Link>

          <Link
            href="/requests"
            className="group block rounded-[calc(var(--radius)+4px)] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <StatTile
              className="h-full transition-colors group-hover:border-white/15"
              icon={ClipboardListIcon}
              label="Requests"
              value="—"
              sub="Hospital requests and issue"
              hint="Counts will appear when module M6 is available."
              state={{ tone: 'neutral' as const, label: 'Not built yet' }}
            />
          </Link>
        </section>

        {/* ------------------------------------------------------------------ */}
        {/* Expiry horizon + the right-hand column                             */}
        {/* ------------------------------------------------------------------ */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="surface relative overflow-hidden p-6 xl:col-span-2">
            {/* A soft light over the plot. Decoration only. */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-32 left-1/4 size-[28rem] rounded-full bg-primary/[0.07] blur-3xl"
            />

            <div className="relative mb-6 flex flex-wrap items-start justify-between gap-4">
              <div>
                <Kicker>Stock by expiry</Kicker>
                <p className="mt-3 flex items-baseline gap-2">
                  <span className="text-4xl font-medium tracking-tight text-foreground">
                    {horizon.issuable}
                  </span>
                  <span className="text-sm text-muted-foreground">units issuable</span>
                </p>
                <p className="mt-1.5 font-mono text-xs text-muted-foreground">
                  {horizon.heldBack} held back · {summary.expiringWithin48h} expiring within 48 h
                  {horizon.beyond > 0 ? ` · ${String(horizon.beyond)} beyond six weeks` : ''}
                </p>
              </div>
              {horizon.pastExpiryOnShelf > 0 && (
                <StateBadge tone="blocked" size="md">
                  {horizon.pastExpiryOnShelf} past expiry on the shelf
                </StateBadge>
              )}
            </div>

            <div className="relative">
              <ExpiryHorizonChart points={points} />
            </div>

            <p className="relative mt-4 text-xs text-muted-foreground">
              Above the line: released units, by the week they expire. Below it: units not yet
              issuable — in quarantine, in preparation, or reserved for a patient.
            </p>
          </div>

          <div className="flex flex-col gap-4">
            {/* Requests: M6 */}
            <div className="surface p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Kicker>Most urgent request</Kicker>
                <StateBadge tone="neutral">Arrives with M6</StateBadge>
              </div>
              <p className="mt-4 text-sm text-muted-foreground">
                Hospital requests, crossmatch, reservation and issue are module M6, built next.
                Until then there is nothing to rank here, and nothing is invented to fill the space.
              </p>
            </div>

            {/* Cold chain */}
            <div className="surface flex-1 p-5">
              <div className="flex items-center justify-between gap-3">
                <Kicker>Cold chain</Kicker>
                <Link
                  href="/cold-chain"
                  className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  Devices <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
                </Link>
              </div>

              {devices.length === 0 && (
                <p className="mt-4 text-sm text-muted-foreground">
                  No temperature-controlled devices are configured.
                </p>
              )}
              <ul className="mt-4 space-y-4">
                {devices.map((device) => (
                  <li key={device.location.id}>
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                        {device.location.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-xs text-foreground">
                          {formatTemperature(device.lastReadingC)}
                        </span>
                        <StateBadge
                          tone={
                            device.inRange === null
                              ? 'neutral'
                              : device.inRange
                                ? 'cleared'
                                : 'blocked'
                          }
                        >
                          {device.inRange === null
                            ? 'No reading'
                            : device.inRange
                              ? 'In range'
                              : 'Out of range'}
                        </StateBadge>
                      </span>
                    </div>
                    <TemperatureRangeBar
                      minC={device.minC}
                      maxC={device.maxC}
                      readingC={device.lastReadingC}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------------ */}
        {/* Red cells by group + laboratory queue                              */}
        {/* ------------------------------------------------------------------ */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <div className="surface relative overflow-hidden p-6 xl:col-span-3">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-40 left-1/2 size-[26rem] -translate-x-1/2 rounded-full bg-primary/[0.06] blur-3xl"
            />
            <div className="relative mb-6 flex flex-wrap items-start justify-between gap-4">
              <div>
                <Kicker>Red cells by group</Kicker>
                <p className="mt-3 text-sm text-muted-foreground">
                  Issuable now. Reserved units are promised to a patient and are not counted.
                </p>
              </div>
              {belowMinimum.length > 0 ? (
                <StateBadge tone="caution" size="md">
                  {belowMinimum.length} of {levels.length} below minimum
                </StateBadge>
              ) : (
                <StateBadge tone="cleared" size="md">
                  All groups at level
                </StateBadge>
              )}
            </div>
            <div className="relative">
              <GroupColumns levels={levels} />
            </div>
          </div>

          <div className="surface p-6 xl:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Kicker>Laboratory queue</Kicker>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/lab">
                  <BoxesIcon className="size-4" />
                  Full queue
                </Link>
              </Button>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              Most blocked first — the units furthest from the shelf need the most work.
            </p>

            <ul className="mt-4 divide-y divide-border">
              {worklist.slice(0, 6).map((row) => (
                <li key={row.unit.id}>
                  <Link
                    href={`/inventory/${row.unit.unitNumber}`}
                    className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-white/3"
                  >
                    {row.group === null ? (
                      <span
                        className="w-9 text-center font-mono text-xs text-muted-foreground"
                        title="Group not yet determined"
                      >
                        —
                      </span>
                    ) : (
                      <BloodGroupBadge group={row.group} size="sm" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-xs text-foreground">
                        {row.unit.unitNumber}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {COMPONENT_CLASS_LABELS[row.unit.componentClass]}
                      </span>
                    </span>
                    <StateBadge tone={row.blockers.length === 0 ? 'cleared' : 'blocked'}>
                      {row.blockers.length === 0
                        ? 'Ready to release'
                        : `${String(row.blockers.length)} blocker${row.blockers.length === 1 ? '' : 's'}`}
                    </StateBadge>
                  </Link>
                </li>
              ))}
            </ul>

            {worklist.length === 0 && (
              <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                <ClipboardListIcon className="size-4" aria-hidden="true" />
                Nothing in quarantine.
              </p>
            )}
          </div>
        </section>

        {/* ------------------------------------------------------------------ */}
        {/* Expiry pressure + wastage                                          */}
        {/* ------------------------------------------------------------------ */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <div className="surface relative overflow-hidden p-6 xl:col-span-3">
            <div className="relative flex flex-wrap items-start justify-between gap-4">
              <div>
                <Kicker>Use first</Kicker>
                <p className="mt-3 flex items-baseline gap-2">
                  <span className="text-4xl font-medium tracking-tight text-foreground">
                    {pressing}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    issuable unit{pressing === 1 ? '' : 's'} close to expiry
                  </span>
                </p>
                <p className="mt-1.5 font-mono text-xs text-muted-foreground">
                  {pressure.critical} in the final hours · {pressure.soon} soon
                  {pressure.byComponent.length > 0 &&
                    ` · ${pressure.byComponent
                      .map(
                        (c) =>
                          `${COMPONENT_CLASS_LABELS[c.componentClass].toLowerCase()} ${String(c.critical + c.soon)}`,
                      )
                      .join(', ')}`}
                </p>
              </div>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/inventory?status=available">
                  <BoxesIcon className="size-4" />
                  Available stock
                </Link>
              </Button>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              First-expiry, first-out. “Soon” is measured per component — two days for platelets, a
              week for red cells, a month for frozen plasma.
            </p>

            {pressure.first.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">
                No issuable unit is close to its expiry.
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-border">
                {pressure.first.map((row) => (
                  <li key={row.unit.id}>
                    <Link
                      href={`/inventory/${row.unit.unitNumber}`}
                      className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-white/3"
                    >
                      {row.group === null ? (
                        <span className="w-9 text-center font-mono text-xs text-muted-foreground">
                          —
                        </span>
                      ) : (
                        <BloodGroupBadge group={row.group} size="sm" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-xs text-foreground">
                          {row.unit.unitNumber}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {row.unit.productName}
                          {row.location !== null && ` · ${row.location.name}`}
                        </span>
                      </span>
                      <StateBadge tone={expiryBandTone(row.expiry.band)}>
                        {formatTimeRemaining(row.expiry)}
                      </StateBadge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="surface relative overflow-hidden p-6 xl:col-span-2">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-24 -bottom-32 size-88 rounded-full bg-primary/5 blur-3xl"
            />
            <div className="relative">
              <Kicker>Wastage, last {WASTAGE_DAYS} days</Kicker>
              <p className="mt-3 flex items-baseline gap-2">
                <span className="text-4xl font-medium tracking-tight text-foreground">
                  {wasted}
                </span>
                <span className="text-sm text-muted-foreground">units discarded</span>
              </p>
              <p className="mt-1.5 font-mono text-xs text-muted-foreground">
                {waste.unitsDiscarded} unit{waste.unitsDiscarded === 1 ? '' : 's'} ·{' '}
                {waste.donationsDiscarded} donation{waste.donationsDiscarded === 1 ? '' : 's'} at
                collection · since {formatInstant(waste.since)}
              </p>

              <div className="mt-5">
                {waste.categories.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nothing was discarded in the last {WASTAGE_DAYS} days.
                  </p>
                ) : (
                  <WastageBars categories={waste.categories} />
                )}
              </div>

              {waste.expiredAwaitingDiscard > 0 && (
                <p className="mt-5 text-sm">
                  <Link
                    href="/inventory?status=expired"
                    className="text-caution underline-offset-2 hover:underline"
                  >
                    {waste.expiredAwaitingDiscard} expired unit
                    {waste.expiredAwaitingDiscard === 1 ? '' : 's'} on the shelf, not yet discarded
                  </Link>
                  <span className="block text-xs text-muted-foreground">
                    Counted here once a discard is approved, under “Reached expiry”.
                  </span>
                </p>
              )}
              <p className="mt-4 text-xs text-muted-foreground">
                Approved discards only: a request that was rejected put the bag back.
              </p>
            </div>
          </div>
        </section>
      </ShootingStars>
    </div>
  );
}
