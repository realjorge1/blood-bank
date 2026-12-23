import { SnowflakeIcon, ThermometerIcon } from 'lucide-react';
import Link from 'next/link';

import { ReadingForm } from '@/components/actions/cold-chain-forms';
import { excursionState } from '@/components/records/excursion-state';
import { StatTile } from '@/components/domain/stat-tile';
import { StateBadge } from '@/components/domain/state-badge';
import { TemperatureRangeBar } from '@/components/domain/temperature-range-bar';
import { PageHeader, SectionTitle } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { serverNow } from '@/lib/data/clock';
import { can, coldChainDevices, listExcursions, me, type ExcursionView } from '@/lib/data/gateway';
import { formatInstant, formatRange, formatRelative, formatTemperature } from '@/lib/format';

const isOpen = (e: ExcursionView): boolean => e.status === 'open' || e.status === 'under_review';
const c = (value: string | null): string => (value === null ? '—' : `${String(Number(value))} °C`);

export default async function ColdChainPage() {
  const [devices, excursions, who] = await Promise.all([
    coldChainDevices(),
    listExcursions(),
    me(),
  ]);
  const now = serverNow();

  const open = excursions.filter(isOpen);
  const outOfRange = devices.filter((d) => d.inRange === false);
  const unitsPending = open.reduce((sum, e) => sum + e.unitsPending, 0);
  const overdue = devices.filter((d) => d.readingOverdue);

  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader
        eyebrow="Cold chain"
        title="Storage and excursions"
        description="A reading outside a device's range opens an excursion and holds every unit in that device: none of them can be released, reserved or issued until a person records what happens to each. Nothing is discarded or quarantined automatically."
      />

      <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Monitored devices"
          value={devices.length}
          icon={ThermometerIcon}
          hint="Fridges, freezers and platelet agitators."
          {...(overdue.length > 0
            ? {
                state: {
                  tone: 'caution' as const,
                  label: `${String(overdue.length)} reading overdue`,
                },
              }
            : {})}
        />
        <StatTile
          label="Out of range now"
          value={outOfRange.length}
          hint="Latest reading outside the configured range."
          {...(outOfRange.length > 0
            ? { state: { tone: 'blocked' as const, label: 'Out of range' } }
            : { state: { tone: 'cleared' as const, label: 'All in range' } })}
        />
        <StatTile
          label="Open excursions"
          value={open.length}
          icon={SnowflakeIcon}
          hint="Awaiting a review and a recorded disposition for each unit."
          {...(open.length > 0 ? { state: { tone: 'blocked' as const, label: 'Review due' } } : {})}
        />
        <StatTile
          label="Units awaiting disposition"
          value={unitsPending}
          hint="Held: these cannot be released, reserved or issued until each has a disposition."
          {...(unitsPending > 0 ? { state: { tone: 'blocked' as const, label: 'Held' } } : {})}
        />
      </div>

      {/* -------------------------------------------------------------- */}
      {/* Devices                                                        */}
      {/* -------------------------------------------------------------- */}
      <section className="mb-10">
        <SectionTitle hint="Units held counts everything in this facility's custody at that location, including quarantined and expired stock.">
          Devices
        </SectionTitle>

        {devices.length === 0 && (
          <EmptyState
            icon={ThermometerIcon}
            title="No monitored devices"
            description="No temperature-controlled device is configured for this facility."
          />
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {devices.map((device) => (
            <div
              key={device.location.id}
              className={
                device.inRange === false
                  ? 'relative rounded-xl border border-blocked/40 bg-card p-5'
                  : 'relative surface p-5'
              }
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">{device.location.name}</h3>
                  <p className="font-mono text-caption text-muted-foreground">
                    {device.location.code}
                    {device.location.isQuarantineStore && ' · quarantine store'}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <StateBadge
                    tone={
                      device.inRange === null ? 'neutral' : device.inRange ? 'cleared' : 'blocked'
                    }
                    size="md"
                  >
                    {device.inRange === null
                      ? 'No reading'
                      : device.inRange
                        ? 'In range'
                        : 'Out of range'}
                  </StateBadge>
                  {device.readingOverdue && <StateBadge tone="caution">Reading overdue</StateBadge>}
                </div>
              </div>

              <div className="mt-4 flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Latest reading</p>
                  {/* Neutral ink: the badge above says in words whether the
                      reading is in range, and the bar below says by how much.
                      Only StateBadge renders a state colour. */}
                  <p className="mt-1 text-3xl font-semibold text-foreground">
                    {formatTemperature(device.lastReadingC)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {device.location.lastReading === null
                      ? 'Never read'
                      : formatRelative(device.location.lastReading.at, now)}
                  </p>
                </div>

                <dl className="space-y-2 text-right text-xs">
                  <div>
                    <dt className="text-muted-foreground">Acceptable range</dt>
                    <dd className="tnum">{formatRange(device.minC, device.maxC)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Units held</dt>
                    <dd className="tnum">{device.location.unitsHeld}</dd>
                  </div>
                </dl>
              </div>

              <div className="mt-4">
                <TemperatureRangeBar
                  minC={device.minC}
                  maxC={device.maxC}
                  readingC={device.lastReadingC}
                />
              </div>

              {device.location.openExcursion !== null && (
                <div className="mt-4 rounded-lg border border-blocked/25 bg-blocked/5 p-3">
                  <p className="text-xs text-foreground">
                    Excursion{' '}
                    <Link
                      href={`/cold-chain/excursions/${device.location.openExcursion.id}`}
                      className="font-mono underline"
                    >
                      {device.location.openExcursion.reference}
                    </Link>{' '}
                    is open. Units in this device are held until each has a disposition.
                  </p>
                </div>
              )}

              {can(who, 'temperature:record') && (
                <div className="mt-4">
                  <ReadingForm locationId={device.location.id} />
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* -------------------------------------------------------------- */}
      {/* Excursions                                                     */}
      {/* -------------------------------------------------------------- */}
      <section>
        <SectionTitle hint="An excursion closes with a root cause, and only once every exposed unit has a disposition — not merely when the temperature comes back into range.">
          Excursion log
        </SectionTitle>

        {excursions.length === 0 ? (
          <EmptyState
            icon={SnowflakeIcon}
            title="No excursions recorded"
            description="No reading outside a device's range has been recorded at this facility."
          />
        ) : (
          <ul className="space-y-3">
            {excursions.map((excursion) => {
              const state = excursionState(excursion.status);
              return (
                <li
                  key={excursion.id}
                  className={
                    isOpen(excursion)
                      ? 'relative rounded-xl border border-blocked/40 bg-card p-4'
                      : 'relative surface p-4'
                  }
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <StateBadge tone={state.tone}>{state.label}</StateBadge>
                        <span className="font-mono text-xs">{excursion.reference}</span>
                        <span className="text-sm font-medium">{excursion.location.name}</span>
                        <span className="font-mono text-xs text-muted-foreground tnum">
                          {c(excursion.minTemperatureC)} to {c(excursion.maxTemperatureC)} observed
                        </span>
                      </div>

                      <p className="text-xs text-muted-foreground tnum">
                        Started {formatInstant(excursion.startedAt)}
                        {excursion.endedAt === null
                          ? ' · still out of range or not yet read back in range'
                          : ` · ended ${formatInstant(excursion.endedAt)}`}
                      </p>

                      {excursion.rootCause === null ? (
                        <p className="text-sm text-caution">
                          <span className="text-xs text-muted-foreground">
                            Required action&nbsp;
                          </span>
                          Record a disposition for each exposed unit, then close it with a root
                          cause.
                        </p>
                      ) : (
                        <p className="text-sm text-foreground">
                          <span className="text-xs text-muted-foreground">Root cause&nbsp;</span>
                          {excursion.rootCause}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <span className="font-mono text-xs text-muted-foreground tnum">
                        {excursion.unitsAffected} exposed · {excursion.unitsPending} awaiting
                        disposition
                      </span>
                      <Button size="sm" variant="outline" asChild>
                        <Link href={`/cold-chain/excursions/${excursion.id}`}>Open excursion</Link>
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
