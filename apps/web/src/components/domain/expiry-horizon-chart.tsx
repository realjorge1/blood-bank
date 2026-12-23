'use client';

import { TableIcon, LineChartIcon } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

/**
 * Stock by expiry week, drawn as a mirror: issuable units above the axis,
 * units held back below it, on ONE scale.
 *
 * Form. The job is change over a horizon, so lines; and the job of the lower
 * half is "and this much more is coming, but not yet", so it mirrors the
 * upper half on the same unit scale rather than getting an axis of its own —
 * a second scale would invent a relationship the data does not have.
 *
 * Colour. Two categorical series, cyan and violet (provenance: collected
 * here, received from a supplier), validated on the card surface — CVD ΔE
 * 11.8, normal ΔE 19.9, both above 3:1, neither near a clinical state colour.
 * Held-back stock is neutral grey: it is context, not a third identity. Text
 * never wears a series colour; identity is carried by the legend AND a
 * direct label, never by hue alone.
 *
 * Curves are monotone cubic (Fritsch–Carlson): smooth, but never overshooting
 * a data point, so the curve cannot suggest a count the data does not contain.
 *
 * Every value is reachable without a pointer: arrow keys move the crosshair,
 * and the table view shows the numbers outright.
 */

export interface HorizonPoint {
  readonly label: string;
  readonly collected: number;
  readonly received: number;
  readonly heldBack: number;
}

const SERIES = [
  { key: 'collected', name: 'Collected here', color: 'var(--series-1)' },
  { key: 'received', name: 'Received from supplier', color: 'var(--series-2)' },
] as const;

const HELD = { key: 'heldBack', name: 'Held back', color: 'var(--series-held)' } as const;

const PAD = { left: 40, right: 16, top: 22, bottom: 14 };
const PLOT_HEIGHT = 320;
const LABEL_BAND = 30;

function niceStep(max: number): number {
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 500]) {
    if (max / step <= 4) return step;
  }
  return 1000;
}

/** Fritsch–Carlson monotone cubic through the points, as an SVG path. */
function monotonePath(points: readonly (readonly [number, number])[]): string {
  const n = points.length;
  const first = points[0];
  if (first === undefined) return '';
  if (n === 1) return `M${String(first[0])},${String(first[1])}`;

  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const at = (arr: readonly number[], i: number): number => arr[i] ?? 0;

  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    slopes.push((at(ys, i + 1) - at(ys, i)) / (at(xs, i + 1) - at(xs, i)));
  }

  const tangents: number[] = [at(slopes, 0)];
  for (let i = 1; i < n - 1; i++) {
    const a = at(slopes, i - 1);
    const b = at(slopes, i);
    tangents.push(a * b <= 0 ? 0 : (a + b) / 2);
  }
  tangents.push(at(slopes, n - 2));

  for (let i = 0; i < n - 1; i++) {
    const s = at(slopes, i);
    if (s === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = at(tangents, i) / s;
    const b = at(tangents, i + 1) / s;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      tangents[i] = t * a * s;
      tangents[i + 1] = t * b * s;
    }
  }

  let d = `M${String(at(xs, 0))},${String(at(ys, 0))}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (at(xs, i + 1) - at(xs, i)) / 3;
    d +=
      ` C${String(at(xs, i) + dx)},${String(at(ys, i) + dx * at(tangents, i))}` +
      ` ${String(at(xs, i + 1) - dx)},${String(at(ys, i + 1) - dx * at(tangents, i + 1))}` +
      ` ${String(at(xs, i + 1))},${String(at(ys, i + 1))}`;
  }
  return d;
}

export function ExpiryHorizonChart({ points }: { readonly points: readonly HorizonPoint[] }) {
  const id = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [view, setView] = useState<'chart' | 'table'>('chart');

  useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry !== undefined) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [view]);

  // --- Scale: one unit size above and below the axis ----------------------
  const maxTop = Math.max(0, ...points.flatMap((p) => [p.collected, p.received]));
  const maxBottom = Math.max(0, ...points.map((p) => p.heldBack));
  const step = niceStep(Math.max(maxTop, maxBottom, 1));
  const topMax = Math.max(step, Math.ceil(maxTop / step) * step);
  const bottomMax = Math.max(step, Math.ceil(maxBottom / step) * step);
  // Stagger adjacent weeks on narrow plots, keeping every date visible.
  const compact = width < 480;
  const band = compact ? 48 : LABEL_BAND;
  const unitPx = ((compact ? 234 : PLOT_HEIGHT) - band) / (topMax + bottomMax);

  const topBase = PAD.top + topMax * unitPx;
  const bottomBase = topBase + band;
  const height = bottomBase + bottomMax * unitPx + PAD.bottom;

  const plotWidth = Math.max(0, width - PAD.left - PAD.right);
  const xAt = (i: number): number =>
    PAD.left + (points.length <= 1 ? plotWidth / 2 : (i * plotWidth) / (points.length - 1));
  const yTop = (v: number): number => topBase - v * unitPx;
  const yBottom = (v: number): number => bottomBase + v * unitPx;

  const topTicks: number[] = [];
  for (let v = 0; v <= topMax; v += step) topTicks.push(v);
  const bottomTicks: number[] = [];
  for (let v = 0; v <= bottomMax; v += step) bottomTicks.push(v);

  // --- Direct labels: one per series with any stock, at its peak ----------
  const directLabels: { name: string; x: number; y: number }[] = [];
  for (const series of SERIES) {
    const values = points.map((p) => p[series.key]);
    const peak = Math.max(...values);
    if (peak <= 0) continue;
    const i = values.indexOf(peak);
    let y = yTop(peak) - 10;
    const x = Math.min(Math.max(xAt(i), PAD.left + 50), width - PAD.right - 50);
    for (const placed of directLabels) {
      if (Math.abs(placed.x - x) < 120 && Math.abs(placed.y - y) < 14) y = placed.y - 15;
    }
    directLabels.push({ name: series.name, x, y: Math.max(12, y) });
  }

  function indexFromPointer(event: PointerEvent<SVGRectElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    if (points.length <= 1) return 0;
    const i = Math.round((x / rect.width) * (points.length - 1));
    return Math.min(points.length - 1, Math.max(0, i));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      setActive((current) =>
        Math.min(
          points.length - 1,
          Math.max(0, (current ?? (delta > 0 ? -1 : points.length)) + delta),
        ),
      );
    } else if (event.key === 'Escape') {
      setActive(null);
    }
  }

  const activePoint = active === null ? undefined : points[active];

  return (
    <div>
      {/* Legend, always present for more than one series, plus the view switch. */}
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        {[...SERIES, HELD].map((series) => (
          <span key={series.key} className="flex items-center gap-2 text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="h-0.5 w-4 rounded-full"
              style={{ backgroundColor: series.color }}
            />
            {series.name}
          </span>
        ))}
        <div className="ml-auto flex rounded-lg border border-white/8 bg-white/3 p-0.5">
          {(
            [
              ['chart', 'Chart', LineChartIcon],
              ['table', 'Table', TableIcon],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              onClick={() => {
                setView(value);
              }}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors',
                view === value
                  ? 'bg-white/8 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === 'table' ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Units by week of expiry</caption>
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="py-2 pr-4 font-normal">Week of expiry</th>
                <th className="py-2 pr-4 text-right font-normal">Collected here</th>
                <th className="py-2 pr-4 text-right font-normal">Received</th>
                <th className="py-2 text-right font-normal">Held back</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.label} className="border-b border-border/60 last:border-0">
                  <td className="py-2 pr-4">{p.label}</td>
                  <td className="py-2 pr-4 text-right font-mono tnum">{p.collected}</td>
                  <td className="py-2 pr-4 text-right font-mono tnum">{p.received}</td>
                  <td className="py-2 text-right font-mono tnum">{p.heldBack}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={containerRef}
          role="group"
          aria-label="Units by week of expiry. Use the left and right arrow keys to read each week."
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBlur={() => {
            setActive(null);
          }}
          className="relative rounded-lg focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          style={{ height }}
        >
          {width > 0 && (
            <svg width={width} height={height} aria-hidden="true" className="overflow-visible">
              <defs>
                <filter id={`${id}-glow`} x="-20%" y="-50%" width="140%" height="200%">
                  <feGaussianBlur stdDeviation="5" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                {[...SERIES, HELD].map((series) => (
                  <linearGradient
                    key={series.key}
                    id={`${id}-fill-${series.key}`}
                    x1="0"
                    y1={series.key === 'heldBack' ? '1' : '0'}
                    x2="0"
                    y2={series.key === 'heldBack' ? '0' : '1'}
                  >
                    <stop offset="0%" stopColor={series.color} stopOpacity={0.22} />
                    <stop offset="100%" stopColor={series.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>

              {/* Grid and y ticks: solid hairlines, one shade off the surface. */}
              {topTicks.map((v) => (
                <g key={`t${String(v)}`}>
                  <line
                    x1={PAD.left}
                    x2={width - PAD.right}
                    y1={yTop(v)}
                    y2={yTop(v)}
                    stroke="var(--data-grid)"
                  />
                  <text
                    x={PAD.left - 10}
                    y={yTop(v)}
                    dy="0.32em"
                    textAnchor="end"
                    className="fill-muted-foreground font-mono text-caption"
                  >
                    {v}
                  </text>
                </g>
              ))}
              {bottomTicks.map((v) => (
                <g key={`b${String(v)}`}>
                  <line
                    x1={PAD.left}
                    x2={width - PAD.right}
                    y1={yBottom(v)}
                    y2={yBottom(v)}
                    stroke="var(--data-grid)"
                  />
                  <text
                    x={PAD.left - 10}
                    y={yBottom(v)}
                    dy="0.32em"
                    textAnchor="end"
                    className="fill-muted-foreground font-mono text-caption"
                  >
                    {v}
                  </text>
                </g>
              ))}

              {/* Week labels in the band between the halves. */}
              {points.map((p, i) => (
                <text
                  key={p.label}
                  x={xAt(i)}
                  y={topBase + band / 2 + (compact ? (i % 2 === 0 ? -9 : 9) : 0)}
                  dy="0.32em"
                  textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
                  className={cn(
                    'font-mono text-caption',
                    active === i ? 'fill-foreground' : 'fill-muted-foreground',
                  )}
                >
                  {p.label}
                </text>
              ))}

              {/* Held back, mirrored below the axis on the same scale. */}
              {(() => {
                const line = monotonePath(points.map((p, i) => [xAt(i), yBottom(p.heldBack)]));
                return (
                  <g>
                    <path
                      d={`${line} L${String(xAt(points.length - 1))},${String(bottomBase)} L${String(xAt(0))},${String(bottomBase)} Z`}
                      fill={`url(#${id}-fill-heldBack)`}
                    />
                    <path
                      d={line}
                      fill="none"
                      stroke={HELD.color}
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                  </g>
                );
              })()}

              {/* Issuable, above the axis. Areas first, then lines on top. */}
              {SERIES.map((series) => {
                const line = monotonePath(points.map((p, i) => [xAt(i), yTop(p[series.key])]));
                return (
                  <path
                    key={`${series.key}-area`}
                    d={`${line} L${String(xAt(points.length - 1))},${String(topBase)} L${String(xAt(0))},${String(topBase)} Z`}
                    fill={`url(#${id}-fill-${series.key})`}
                  />
                );
              })}
              {SERIES.map((series) => (
                <path
                  key={`${series.key}-line`}
                  d={monotonePath(points.map((p, i) => [xAt(i), yTop(p[series.key])]))}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter={`url(#${id}-glow)`}
                />
              ))}

              {/* Direct labels, in text ink beside the mark they name. */}
              {directLabels.map((label) => (
                <text
                  key={label.name}
                  x={label.x}
                  y={label.y}
                  textAnchor="middle"
                  className="fill-foreground text-caption"
                >
                  {label.name}
                </text>
              ))}

              {/* Crosshair and markers for the active week. */}
              {activePoint !== undefined && active !== null && (
                <g>
                  <line
                    x1={xAt(active)}
                    x2={xAt(active)}
                    y1={PAD.top - 6}
                    y2={height - PAD.bottom}
                    stroke="rgba(255,255,255,0.22)"
                  />
                  {SERIES.map((series) => (
                    <circle
                      key={series.key}
                      cx={xAt(active)}
                      cy={yTop(activePoint[series.key])}
                      r={4.5}
                      fill={series.color}
                      stroke="var(--card)"
                      strokeWidth={2}
                    />
                  ))}
                  <circle
                    cx={xAt(active)}
                    cy={yBottom(activePoint.heldBack)}
                    r={4.5}
                    fill={HELD.color}
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                </g>
              )}

              {/* The hit area is the whole plot, not the 2px line. */}
              <rect
                x={PAD.left}
                y={0}
                width={plotWidth}
                height={height}
                fill="transparent"
                onPointerMove={(event) => {
                  setActive(indexFromPointer(event));
                }}
                onPointerLeave={() => {
                  setActive(null);
                }}
              />
            </svg>
          )}

          {activePoint !== undefined && active !== null && (
            <div
              role="status"
              className="pointer-events-none absolute top-2 z-10 w-52 rounded-xl border border-white/10 bg-popover/95 p-3 text-xs shadow-[0_12px_40px_-8px_rgba(0,0,0,0.8)] backdrop-blur-md"
              style={
                width < 500
                  ? { left: Math.max(0, (width - 208) / 2) }
                  : xAt(active) > width / 2
                    ? { right: width - xAt(active) + 14 }
                    : { left: xAt(active) + 14 }
              }
            >
              <p className="mb-2 text-muted-foreground">
                Expiring in the week of {activePoint.label}
              </p>
              {[...SERIES, HELD].map((series) => (
                <p key={series.key} className="flex items-center gap-2 py-0.5">
                  <span
                    aria-hidden="true"
                    className="h-0.5 w-3 rounded-full"
                    style={{ backgroundColor: series.color }}
                  />
                  <span className="flex-1 text-foreground">{series.name}</span>
                  <span className="font-mono text-foreground tnum">{activePoint[series.key]}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
