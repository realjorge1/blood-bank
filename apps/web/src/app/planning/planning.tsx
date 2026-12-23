'use client';
import { useMemo, useState, type ReactNode } from 'react';
import { parseDemand, type DemandSeries } from '@/lib/demand-import';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { views } from './sections';
import { persistPlanning } from './actions';
import { StatTile } from '@/components/domain/stat-tile';
import { Button } from '@/components/ui/button';
import { COMPONENT_CLASS_LABELS as labels, BLOOD_GROUPS } from '@/lib/domain/enums';
import { assessExpiry, formatTimeRemaining } from '@/lib/domain/expiry';
import {
  DAY,
  categories,
  dateKey,
  evaluate,
  models,
  products,
  reconcile,
  sample,
  simulate,
  sum,
  type Model,
  type Snapshot,
} from '@/lib/planning';

const panel = 'surface p-5 space-y-4 min-w-0';
const input = 'rounded-lg border bg-background px-3 py-2 text-sm';
function Grid({ heads, rows }: { heads: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="planning-table w-full text-left text-sm tabular-nums whitespace-nowrap">
        <thead className="text-muted-foreground">
          <tr>
            {heads.map((h) => (
              <th key={h} className="pr-5 pb-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t">
              {r.map((v, j) => (
                <td data-label={heads[j]} className="pr-5 py-3" key={j}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && (
        <p className="text-sm text-muted-foreground">No matching records in this snapshot.</p>
      )}
    </div>
  );
}

function Breakdown({ data, dimension }: { data: Snapshot; dimension: 'component' | 'reason' }) {
  const counts = new Map<string, number>();
  for (const loss of data.losses) {
    const name = dimension === 'component' ? labels[loss.component] : loss.reason;
    counts.set(name, (counts.get(name) ?? 0) + loss.units);
  }
  const total = sum([...counts.values()]);
  return (
    <section className={panel}>
      <h2 className="text-lg font-medium">Unit losses by {dimension}</h2>
      {!total && <p>No unit losses recorded.</p>}
      {[...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([label, count]) => (
          <div key={label}>
            <div className="flex justify-between gap-3 text-sm">
              <span>{label}</span>
              <span>
                {count} · {((100 * count) / total).toFixed(1)}%
              </span>
            </div>
            <div className="mt-2 rounded-full bg-muted">
              <div
                className="h-2 rounded-full bg-primary"
                style={{ width: String((100 * count) / total) + '%' }}
              />
            </div>
          </div>
        ))}
    </section>
  );
}

function download(report: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Planning({
  data,
  days,
  section = '',
  manage = false,
  readOnly = false,
}: {
  data: Snapshot;
  days: number;
  section?: string;
  manage?: boolean;
  readOnly?: boolean;
}) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(kind: 'runs' | 'limits', value: unknown) {
    setBusy(true);
    setNotice('Saving…');
    try {
      const ok = await persistPlanning(kind, value);
      setNotice(
        ok
          ? kind === 'runs'
            ? 'Scenario saved to history.'
            : 'Facility minimums saved.'
          : 'Save failed. Check access and retry.',
      );
    } catch {
      setNotice('Save failed. Check your connection.');
    } finally {
      setBusy(false);
    }
  }
  const show = (id: string) => !section || section === id;
  const [group, setGroup] = useState('O+');
  const [product, setProduct] = useState('red_cells');
  const [model, setModel] = useState<Model>(models[0]);
  const [buffer, setBuffer] = useState(0);
  const [source, setSource] = useState('off');
  const [series, setSeries] = useState<DemandSeries[]>([]);
  const [arrivals, setArrivals] = useState<Record<string, number[]>>({});
  const [leadDays, setLeadDays] = useState(0);
  const [deliveryDay, setDeliveryDay] = useState(0);
  const [useMinimum, setUseMinimum] = useState(false);
  const [revision, setRevision] = useState(0);
  const router = useRouter();
  const [custom, setCustom] = useState('');
  const [applied, setApplied] = useState<number[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [limits, setLimits] = useState<Record<string, number>>(data.limits ?? {});
  const cutoff = Date.parse(data.cutoff);
  const { ledger: l } = data;
  const stats = reconcile(data);
  const rows = useMemo(
    () =>
      categories(data).map((r) => ({
        ...r,
        minimum: limits[r.group + r.component] ?? r.minimum,
      })),
    [data, limits],
  );
  const selected = rows.find((r) => r.group === group && r.component === product);
  const low = rows.filter((r) => r.minimum !== null && r.available < r.minimum);
  const expiring = data.shelf
    .filter((u) => Date.parse(u.expiry) <= cutoff + 7 * DAY)
    .map((u) => ({ ...u, assessment: assessExpiry(u.expiry, data.cutoff, u.component) }));
  const urgent = expiring.filter((u) => u.assessment.band === 'critical');
  const matches = expiring.filter((u) =>
    [u.group, u.id, u.location, labels[u.component], u.assessment.band]
      .join(' ')
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const fits = useMemo(
    () =>
      rows.flatMap((r, i) => {
        const history =
          source === 'demo'
            ? sample(i, cutoff)
            : source === 'manual' && r === selected
              ? applied
              : source === 'csv'
                ? series.find((s) => s.group === r.group && s.component === r.component)?.history
                : null;
        if (!history) return [];
        const fit = evaluate(history, model);
        return [
          {
            group: r.group,
            component: r.component,
            available: r.available,
            history,
            fit,
            row: r,
          },
        ];
      }),
    [source, rows, selected, model, cutoff, applied, series, revision],
  );
  const plans = fits.map(({ row, ...p }) => ({
    ...p,
    ...simulate(
      row.expiries,
      cutoff,
      p.fit.forecast,
      useMinimum ? Math.max(buffer, row.minimum ?? 0) : buffer,
      arrivals[p.group + p.component],
      leadDays,
    ),
  }));
  const plan = plans.find((r) => r.group === group && r.component === product);
  const history = plan?.history;
  const comparison = useMemo(
    () => (history ? models.map((m) => evaluate(history, m)).sort((a, b) => a.mae - b.mae) : []),
    [history],
  );
  if (!selected) throw new Error('Unknown planning category');
  const total = sum(plans.map((p) => p.order));
  const previous = (n: number) => String(n) + ' prior ' + String(days) + 'd';
  const report = {
    since: data.since,
    cutoff: data.cutoff,
    ledger: l,
    recordedAvailable: data.recorded,
    usable: data.shelf.length,
    ...stats,
    losses: data.losses,
    thresholdOverrides: limits,
    stock: rows.map((r) => ({
      group: r.group,
      component: r.component,
      available: r.available,
      minimum: r.minimum,
    })),
    urgent: urgent.length,
    scenario: plans.length
      ? {
          source,
          cutoff: data.cutoff,
          model,
          version: 1,
          buffer,
          leadDays,
          useMinimum,
          additionalUnits: total,
          activeCategories: plans.filter((p) => p.order > 0).length,
          plans,
        }
      : null,
  };
  function reset() {
    setApplied(null);
    setCustom('');
    setError('');
  }
  return (
    <div className="space-y-5">
      <nav aria-label="Analytics" className="flex flex-wrap gap-2 text-sm font-medium">
        {([['', 'Overview'], ...views] as const).map(([id, name]) => (
          <Link
            className="rounded-lg border px-3 py-2 hover:bg-muted aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
            aria-current={section === id ? 'page' : undefined}
            href={'/planning' + (id ? '/' + id : '') + '?days=' + String(days)}
            key={id}
          >
            {name}
          </Link>
        ))}
      </nav>
      {(show('report') || section === 'loss') && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              label="Units received"
              value={l.received}
              sub={previous(l.previousReceived)}
            />
            <StatTile label="Issued" value={l.issued} sub={previous(l.previousIssued)} />
            <StatTile label="Units discarded" value={stats.waste} sub={previous(l.previousWaste)} />
            <StatTile
              label="Available now"
              value={data.shelf.length}
              sub="In date · no unresolved excursion"
            />
          </div>
          <p className="text-sm text-muted-foreground">
            Receipts include units created in-house and from suppliers. Issues reflect ledger
            entries only. Demand fulfilment is unavailable until requests are recorded.
          </p>
        </>
      )}
      {!section && (
        <div className="grid gap-3 md:grid-cols-3">
          {[
            { id: 'stock', value: low.length, label: 'Below minimum' },
            { id: 'expiry', value: urgent.length, label: 'Critical expiry' },
            {
              id: 'plan',
              value: plan ? total : '—',
              label: plan ? 'Scenario additions · 7 days' : 'No demand scenario',
            },
          ].map((a) => (
            <a
              key={a.id}
              className="surface flex items-center justify-between gap-3 p-4 hover:underline"
              href={'#' + a.id}
            >
              {a.label} ↗ <strong className="text-2xl">{a.value}</strong>
            </a>
          ))}
        </div>
      )}
      {show('stock') && (
        <section id="stock" className={panel}>
          <h2 className="text-xl font-medium">Stock gaps today</h2>
          <p className="text-sm text-muted-foreground">
            Facility red-cell minimums include configured defaults. Other minimums start unset.
            Changes are previews until saved. Clearing a saved override restores the default on
            reload. {rows.filter((r) => r.minimum === null).length} categories have no minimum.
          </p>
          <Grid
            heads={['Group', 'Component', 'Available', 'Minimum', 'Gap']}
            rows={low.map((r) => [
              r.group,
              labels[r.component],
              r.available,
              r.minimum,
              Number(r.minimum) - r.available,
            ])}
          />
          <details>
            <summary className="cursor-pointer">Review all 32 categories and test minimums</summary>
            <Grid
              heads={['Group', 'Component', 'Available', 'Minimum', 'Override']}
              rows={rows.map((r) => {
                const key = r.group + r.component;
                return [
                  r.group,
                  labels[r.component],
                  r.available,
                  r.minimum ?? 'Unset',
                  <input
                    key={key}
                    aria-label={key + ' minimum'}
                    className={input + ' w-28'}
                    type="number"
                    min="0"
                    max="100000"
                    placeholder="Default"
                    value={limits[key] ?? ''}
                    onChange={(e) => {
                      const next = { ...limits };
                      if (!e.target.value) delete next[key];
                      else if (e.target.validity.valid) next[key] = Number(e.target.value);
                      setLimits(next);
                    }}
                  />,
                ];
              })}
            />
            {manage && (
              <Button
                disabled={busy}
                onClick={() => {
                  const changes: Record<string, number | null> = {};
                  for (const key of new Set([
                    ...Object.keys(data.limits ?? {}),
                    ...Object.keys(limits),
                  ])) {
                    if (data.limits?.[key] !== limits[key]) changes[key] = limits[key] ?? null;
                  }
                  void save('limits', { changes });
                }}
              >
                Save facility minimums
              </Button>
            )}
            <p role="status">{notice}</p>
          </details>
        </section>
      )}
      {show('expiry') && (
        <section id="expiry" className={panel}>
          <h2 className="text-xl font-medium">Expiring within seven days · {expiring.length}</h2>
          <input
            className={input + ' w-full'}
            aria-label="Filter expiry list"
            placeholder="Find unit, group, location, component or critical status"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
          <Grid
            heads={['Unit', 'Group', 'Component', 'Location', 'Time left', 'Band']}
            rows={matches.slice(page * 20, page * 20 + 20).map((u) => [
              <Link
                key={u.id}
                className="underline"
                href={'/inventory/' + encodeURIComponent(u.id)}
              >
                {u.id}
              </Link>,
              u.group ?? '—',
              labels[u.component],
              u.location ?? '—',
              formatTimeRemaining(u.assessment),
              u.assessment.band,
            ])}
          />
          {matches.length > 20 && (
            <div className="flex items-center gap-4">
              <Button disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              {page + 1} / {Math.ceil(matches.length / 20)}
              <Button
                disabled={(page + 1) * 20 >= matches.length}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </section>
      )}
      {show('loss') && (
        <div id="loss" className="grid gap-4 lg:grid-cols-2">
          <Breakdown data={data} dimension="component" />
          <Breakdown data={data} dimension="reason" />
        </div>
      )}
      {(show('forecast') || section === 'plan') && (
        <section id="forecast" className={panel}>
          <h2 className="text-xl font-medium">Seven-day demand forecast</h2>
          <p className="text-sm text-muted-foreground">
            Choose a demonstration or supply anonymous daily request totals. Stock comes from the
            current facility snapshot. Save advisory scenarios before changing pages or periods.
          </p>
          <div className="flex flex-wrap gap-3">
            <label>
              Demand{' '}
              <select
                className={input}
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setSeries([]);
                  setArrivals({});
                  setNotice('');
                  reset();
                }}
              >
                <option value="off">Choose source</option>
                <option value="demo">Synthetic · 32 categories</option>
                <option value="manual">Daily counts · one category</option>
                <option value="csv">Import daily counts · CSV</option>
              </select>
            </label>
            <label>
              Group{' '}
              <select
                className={input}
                value={group}
                onChange={(e) => {
                  setGroup(e.target.value);
                  reset();
                }}
              >
                {BLOOD_GROUPS.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </label>
            <label>
              Product{' '}
              <select
                className={input}
                value={product}
                onChange={(e) => {
                  setProduct(e.target.value);
                  reset();
                }}
              >
                {products.map((p) => (
                  <option key={p} value={p}>
                    {labels[p]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Model{' '}
              <select
                className={input}
                value={model}
                onChange={(e) => setModel(e.target.value as Model)}
              >
                {models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
          </div>
          {source === 'csv' && (
            <div className="space-y-3">
              <p>
                Import a CSV with the header <code>date,group,component,units</code>. Use YYYY-MM-DD
                and red_cells, plasma, whole_blood or platelets. For each group and component
                include 84–730 daily totals in order, ending {dateKey(cutoff)} UTC at the snapshot
                hour. Include zero days. No personal data.
              </p>
              <input
                type="file"
                className={input}
                aria-label="Demand CSV"
                accept=".csv,text/csv"
                onChange={(e) => {
                  const field = e.currentTarget;
                  const file = field.files?.[0];
                  setSeries([]);
                  setArrivals({});
                  setError('');
                  if (!file) return;
                  void (async () => {
                    try {
                      if (file.size > 1500000) throw new Error('CSV exceeds 1.5 MB.');
                      const imported = parseDemand(await file.text(), cutoff);
                      if (!field.isConnected || field.files?.[0] !== file) return;
                      const first = imported[0];
                      if (first) {
                        setGroup(first.group);
                        setProduct(first.component);
                        setSeries(imported);
                      }
                    } catch (err) {
                      if (field.isConnected && field.files?.[0] === file)
                        setError(err instanceof Error ? err.message : 'Could not load file.');
                    }
                  })();
                }}
              />
              <p role="alert">{error}</p>
              {series.length > 0 && (
                <p>
                  {series.length} categories loaded.{' '}
                  {plan ? '' : 'Choose an imported category to see its chart.'}
                </p>
              )}
            </div>
          )}
          {source === 'manual' && (
            <div className="space-y-3">
              <p>
                Paste 84–730 consecutive 24-hour totals ending at the snapshot, oldest first. Use
                commas or whitespace. Include zero-demand days. Do not include names or identifiers.
              </p>
              <textarea
                className={input + ' w-full'}
                aria-label="Daily request totals"
                value={custom}
                maxLength={10000}
                onChange={(e) => {
                  setCustom(e.target.value);
                  setApplied(null);
                  setError('');
                }}
              />
              <Button
                onClick={() => {
                  const parts = custom.trim().split(/\s*,\s*|\s+/);
                  if (
                    parts.length < 84 ||
                    parts.length > 730 ||
                    parts.some((x) => !/^\d+$/.test(x) || Number(x) > 1000000)
                  ) {
                    setError('Enter 84–730 whole counts from 0 to 1,000,000.');
                    return;
                  }
                  setApplied(parts.map(Number));
                }}
              >
                Run forecast
              </Button>
              <p role="alert">{error}</p>
            </div>
          )}
          {plan && (
            <>
              <p className="font-medium">
                {source === 'demo' ? 'Synthetic demand' : 'Entered counts'} · {group}{' '}
                {labels[selected.component]} · {model} · {sum(plan.fit.forecast)} units expected
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  setRevision((n) => n + 1);
                  router.refresh();
                }}
              >
                Re-run forecast
              </Button>
              <Chart
                history={plan.history.slice(-14)}
                forecast={plan.fit.forecast}
                cutoff={cutoff}
                radius={plan.fit.radius}
              />
              <Grid
                heads={[
                  'Day ending (UTC)',
                  'Demand',
                  'Lower',
                  'Upper',
                  'Expires unused',
                  'Stock left',
                  'Unmet',
                ]}
                rows={plan.daily.map((d) => [
                  d.date,
                  d.demand,
                  Math.max(0, d.demand - plan.fit.radius),
                  d.demand + plan.fit.radius,
                  d.expired,
                  d.remaining,
                  d.short,
                ])}
              />
              <h3 className="font-medium">Model comparison · eight held-out weeks</h3>
              <Grid
                heads={['Model', 'Mean absolute error', 'Bias', '95th percentile error']}
                rows={comparison.map((fit) => {
                  return [
                    <button
                      key={fit.model}
                      className="underline"
                      onClick={() => setModel(fit.model)}
                    >
                      {fit.model}
                    </button>,
                    fit.mae.toFixed(2),
                    fit.bias.toFixed(2),
                    fit.radius,
                  ];
                })}
              />
              <p className="text-sm text-muted-foreground">
                Ranked by mean absolute error for this category. Select a model to apply it across
                the scenario. Errors are in units per day. Positive bias means overprediction.
                Bounds use the 95th percentile of 56 historical absolute errors. Future coverage is
                unverified.
              </p>
            </>
          )}
        </section>
      )}
      {(show('plan') || section === 'forecast') && (
        <section className={panel} id="plan">
          <h2 className="text-xl font-medium">Replenishment scenario</h2>
          {!plan ? (
            <a className="underline" href="#forecast">
              Select a demand source to calculate additions
            </a>
          ) : (
            <>
              <p>
                {source === 'demo'
                  ? 'Synthetic demand · all 32 categories'
                  : source === 'csv'
                    ? 'Imported demand · ' + String(plans.length) + ' categories'
                    : 'Entered demand · selected category only'}{' '}
                · {total} additional units over seven days
              </p>
              <label>
                Target ending buffer per category{' '}
                <input
                  className={input + ' w-28'}
                  type="number"
                  min="0"
                  max="10000"
                  value={buffer}
                  onChange={(e) => {
                    if (e.target.validity.valid) setBuffer(Number(e.target.value));
                  }}
                />
              </label>
              <p className="text-sm text-muted-foreground">
                Each day excludes units expiring by its end, then consumes the earliest remaining
                stock first. Only enter arrivals confirmed for the start of that day that remain
                usable through the week. Additions cover unmet demand and the ending buffer. No
                substitutions or automatic orders.
              </p>
              <div className="flex flex-wrap items-center gap-4">
                <label>
                  Lead time in days{' '}
                  <input
                    className={input + ' w-24'}
                    type="number"
                    min={0}
                    max={7}
                    value={leadDays}
                    onChange={(e) => {
                      if (e.target.validity.valid) setLeadDays(Number(e.target.value));
                    }}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={useMinimum}
                    onChange={(e) => setUseMinimum(e.target.checked)}
                  />{' '}
                  Keep at least each configured minimum at week end
                </label>
              </div>
              <h3>
                Confirmed arrivals · {group} {labels[selected.component]}
              </h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
                {plan.daily.map((d, i) => (
                  <label key={d.date} className="text-xs">
                    {d.date}
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      className={input + ' w-full'}
                      value={d.arrival}
                      onChange={(e) => {
                        if (!e.target.validity.valid) return;
                        const list = plan.daily.map((r) => r.arrival);
                        list[i] = Number(e.target.value);
                        setArrivals({ ...arrivals, [group + product]: list });
                      }}
                    />
                  </label>
                ))}
              </div>
              <h3>
                Delivery schedule · {sum(plans.flatMap((p) => p.daily.map((d) => d.earlyGap)))}{' '}
                units short before normal lead time
              </h3>
              <div
                className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7"
                role="group"
                aria-label="Daily additions"
              >
                {plan.daily.map((d, i) => (
                  <button
                    key={d.date}
                    aria-pressed={i === deliveryDay}
                    className="rounded-lg border p-2 text-sm hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/10"
                    onClick={() => setDeliveryDay(i)}
                  >
                    {d.date.slice(5)}
                    <strong className="block text-xl">
                      {sum(plans.map((p) => (p.daily[i]?.short ?? 0) + (i === 6 ? p.topUp : 0)))}
                    </strong>{' '}
                    units
                  </button>
                ))}
              </div>
              <Grid
                heads={[
                  'Day ending',
                  'Arrange by',
                  'Group',
                  'Product',
                  'Demand gap',
                  'Buffer gap',
                  'Timing',
                ]}
                rows={plans
                  .flatMap((p) =>
                    p.daily.flatMap((d, i) => {
                      if (i !== deliveryDay) return [];
                      const extra = i === 6 ? p.topUp : 0;
                      return d.short + extra
                        ? [
                            {
                              date: d.date,
                              cells: [
                                d.date,
                                d.arrangeBy,
                                p.group,
                                labels[p.component],
                                d.short,
                                extra,
                                i < leadDays ? 'Review urgently' : 'Within lead time',
                              ],
                            },
                          ]
                        : [];
                    }),
                  )
                  .map((r) => r.cells)}
              />
              <h3>Seven-day totals by category</h3>
              <Grid
                heads={[
                  'Group',
                  'Product',
                  'Demand',
                  'Available',
                  'First short day',
                  'Unmet',
                  'Buffer gap',
                  'Add',
                ]}
                rows={[...plans]
                  .sort((a, b) => b.order - a.order)
                  .map((p) => [
                    p.group,
                    labels[p.component],
                    sum(p.fit.forecast),
                    p.available,
                    p.daily.find((d) => d.short)?.date ?? '—',
                    p.shortage,
                    p.topUp,
                    p.order,
                  ])}
              />
            </>
          )}
          {plan && !readOnly && (
            <Button disabled={busy} onClick={() => void save('runs', report.scenario)}>
              Save forecast and plan
            </Button>
          )}
          {plan && (
            <Button
              variant="outline"
              onClick={() => download(report.scenario, 'replenishment-' + dateKey(cutoff))}
            >
              Export full plan
            </Button>
          )}
          <p role="status">{notice}</p>
        </section>
      )}
      {(show('plan') || section === 'forecast' || section === 'report') && (
        <section className={panel}>
          <h2 className="text-xl font-medium">Saved scenarios</h2>
          <p className="text-sm text-muted-foreground">
            Your ten most recent snapshots. Historical projections use stock at the original cutoff.
          </p>
          {!data.runs?.length && <p>No saved scenarios.</p>}
          {data.runs?.map(({ id, scenario: s, saved }) => (
            <details key={id}>
              <summary className="cursor-pointer py-2">
                {new Date(saved).toUTCString()} · {s.source === 'demo' ? 'Synthetic' : 'Entered'} ·{' '}
                {s.model} · {s.additionalUnits} additions
              </summary>
              <Grid
                heads={['Group', 'Component', 'Seven-day forecast', 'Additional units']}
                rows={s.plans.map((p) => [
                  p.group,
                  labels[p.component],
                  p.fit.forecast.join(' · '),
                  p.order,
                ])}
              />
              <Button variant="outline" onClick={() => download(s, 'scenario-' + id)}>
                Download saved scenario
              </Button>
            </details>
          ))}
        </section>
      )}
      {show('report') && (
        <section className={panel} id="report">
          <h2 className="text-xl font-medium">Available stock reconciliation</h2>
          <p className="text-sm text-muted-foreground">
            {new Date(data.since).toUTCString()} → {new Date(data.cutoff).toUTCString()}
          </p>
          <Grid
            heads={[
              'Opening',
              'Entered',
              'Left',
              'Expected',
              'Recorded',
              'Variance',
              'Waste / receipts',
            ]}
            rows={[
              [
                l.opening,
                l.entered,
                l.left,
                stats.expected,
                data.recorded,
                stats.variance,
                stats.rate === null ? 'Undefined' : stats.rate.toFixed(2) + '%',
              ],
            ]}
          />
          <p className="text-sm text-muted-foreground">
            Counts transitions into and out of available status. {data.recorded - data.shelf.length}{' '}
            recorded units excluded from the planning shelf for expiry or unresolved excursions.
            Export includes active scenario inputs and projections.
          </p>
          {stats.variance !== 0 && (
            <p role="alert">Ledger mismatch. Investigate before relying on this report.</p>
          )}
          <Button onClick={() => download(report, 'haemos-' + dateKey(cutoff))}>
            Export JSON report
          </Button>
        </section>
      )}
    </div>
  );
}

function Chart({
  history,
  forecast,
  cutoff,
  radius,
}: {
  history: number[];
  forecast: number[];
  cutoff: number;
  radius: number;
}) {
  const values = [...history, ...forecast];
  const max = Math.max(1, ...history, ...forecast.map((v) => v + radius));
  const y = (v: number) => 155 - (130 * v) / max;
  const x = (i: number) => 35 + i * 29;
  const line = (a: number[], start: number) =>
    a.map((v, i) => [x(start + i), y(v)].join(',')).join(' ');
  const offset = history.length;
  const [point, setPoint] = useState(offset);
  return (
    <figure className="overflow-auto">
      <figcaption className="text-sm">
        Daily units · 14 historical days (blue) and seven predicted days (dashed) · shaded error
        range
      </figcaption>
      <svg
        viewBox="-26 0 684 190"
        className="w-full min-w-[560px]"
        role="img"
        aria-label="Daily demand history and forecast"
      >
        {[0, Math.round(max / 2), max].map((v, i) => (
          <g key={i}>
            <path d={'M35 ' + String(y(v)) + ' h590'} stroke="currentColor" opacity=".15" />
            <text x="30" y={y(v)} textAnchor="end" fontSize="10" fill="currentColor">
              {v}
            </text>
          </g>
        ))}
        <polygon
          fill="currentColor"
          opacity=".09"
          points={
            line(
              forecast.map((v) => v + radius),
              offset,
            ) +
            ' ' +
            line(
              forecast.map((v) => Math.max(0, v - radius)),
              offset,
            )
              .split(' ')
              .reverse()
              .join(' ')
          }
        />
        <polyline points={line(history, 0)} fill="none" stroke="#4285db" strokeWidth="2" />
        <polyline
          points={line(forecast, offset)}
          strokeDasharray="5 4"
          stroke="#e65062"
          fill="none"
          strokeWidth="2"
        />
        <path d="M426 18 V158" stroke="currentColor" opacity=".5" />
        {values.map((v, i) => {
          const date = dateKey(cutoff + (i - offset + 1) * DAY);
          return (
            <g key={date}>
              <circle
                onPointerEnter={() => setPoint(i)}
                onClick={() => setPoint(i)}
                cx={x(i)}
                cy={y(v)}
                r={point === i ? 7 : 4}
                fill={i < offset ? '#4285db' : '#e65062'}
              >
                <title>{date + ' · ' + String(v) + ' units'}</title>
              </circle>
              {i % 4 === 0 && (
                <text x={x(i)} y="178" fontSize="11" textAnchor="middle" fill="currentColor">
                  {date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <label className="flex flex-wrap gap-3 items-center text-sm">
        Explore daily demand
        <input
          aria-label="Explore daily demand"
          type="range"
          min={0}
          max={values.length - 1}
          value={point}
          onChange={(e) => setPoint(Number(e.target.value))}
        />
        <output aria-live="polite">
          {dateKey(cutoff + (point - offset + 1) * DAY)} · {point < offset ? 'History' : 'Forecast'}{' '}
          · {values[point]} units
        </output>
      </label>
    </figure>
  );
}
