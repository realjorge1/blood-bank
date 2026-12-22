import { forest, sarimax } from './forecast-models';
import { BLOOD_GROUPS, type BloodGroup, type ComponentClass } from './domain/enums';

export const DAY = 86400000;
export const products = ['red_cells', 'platelets', 'plasma', 'whole_blood'] as const;
export type Product = (typeof products)[number];
export type Unit = {
  id: string;
  group: BloodGroup | null;
  component: ComponentClass;
  expiry: string;
  location: string | null;
};
export interface Snapshot {
  limits?: Record<string, number>;
  runs?: {
    id: string;
    saved: string;
    scenario: {
      source: string;
      model: string;
      additionalUnits: number;
      cutoff: string;
      plans: {
        group: string;
        component: ComponentClass;
        order: number;
        fit: { forecast: number[] };
      }[];
    };
  }[];
  cutoff: string;
  since: string;
  shelf: Unit[];
  recorded: number;
  minimums: Record<BloodGroup, number>;
  losses: { component: ComponentClass; reason: string; units: number }[];
  ledger: {
    opening: number;
    entered: number;
    left: number;
    received: number;
    issued: number;
    previousReceived: number;
    previousIssued: number;
    previousWaste: number;
  };
}
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const dateKey = (time: number) => new Date(time).toISOString().slice(0, 10);
export const models = [
  'Seasonal naive',
  'Weekday mean',
  'Linear trend + weekday',
  'Gradient boosting',
  'Random Forest',
  'SARIMAX',
] as const;
export type Model = (typeof models)[number];

// Squared-error gradient boosting with depth-one trees. Every feature is
// known at the forecast origin, including the seven-day lag for day seven.
function boosted(history: number[]) {
  const targets = history.slice(7);
  const base = sum(targets) / targets.length;
  const residual = targets.map((value) => value - base);
  const result = Array.from({ length: 7 }, () => base);
  const lag = history.slice(0, -7).sort((a, b) => a - b);
  const splits: Array<(i: number) => boolean> = Array.from(
    { length: 7 },
    (_, day) => (i: number) => i % 7 === day,
  );
  for (const q of [0.25, 0.5, 0.75]) {
    const threshold = Number(lag[Math.floor(q * lag.length)]);
    splits.push((i) => Number(history[i]) <= threshold);
    splits.push((i) => i < targets.length * q);
  }
  const candidates = splits
    .map((test) => ({
      test,
      left: targets.map((_, i) => i).filter(test),
    }))
    .filter((s) => s.left.length && s.left.length < targets.length);
  for (let tree = 0; tree < 32; tree++) {
    const total = sum(residual);
    let best = 0;
    let update: ((i: number) => number) | undefined;
    for (const { test, left } of candidates) {
      const n = left.length;
      const m = targets.length - n;
      const a = left.reduce((acc, i) => acc + Number(residual[i]), 0) / n;
      const b = (total - n * a) / m;
      const gain = n * a * a + m * b * b;
      if (gain > best) {
        best = gain;
        update = (i) => 0.4 * (test(i) ? a : b);
      }
    }
    if (!update) break;
    for (let i = 0; i < targets.length; i++) residual[i] = Number(residual[i]) - update(i);
    for (let i = 0; i < 7; i++) result[i] = Number(result[i]) + update(targets.length + i);
  }
  return result.map((value) => Math.max(0, Math.round(value)));
}

// Seven separate least-squares fits keep weekday effects out of the trend.
function predict(history: number[], model: Model) {
  if (model === 'Random Forest') return forest(history);
  if (model === 'SARIMAX') return sarimax(history);
  if (model === 'Gradient boosting') return boosted(history);
  return Array.from({ length: 7 }, (_, day) => {
    const ys = history.filter((_, i) => (history.length + day - i) % 7 === 0);
    if (model === models[0]) return ys.at(-1) ?? 0;
    const mean = sum(ys) / ys.length;
    if (model === models[1]) return Math.round(mean);
    const center = (ys.length - 1) / 2;
    const slope =
      sum(ys.map((y, i) => (i - center) * (y - mean))) / sum(ys.map((_, i) => (i - center) ** 2));
    return Math.max(0, Math.round(mean + slope * (ys.length - center)));
  });
}

export function evaluate(history: number[], model: Model) {
  if (history.length < 84 || history.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 1000000))
    throw new Error('Provide at least 84 daily whole counts between 0 and 1,000,000.');
  const errors: number[] = [];
  // Rolling weekly origins. Train only on data preceding each held-out week.
  for (let i = history.length - 56; i < history.length; i += 7) {
    predict(history.slice(0, i), model).forEach((y, j) => errors.push(y - Number(history[i + j])));
  }
  const absolute = errors.map(Math.abs).sort((a, b) => a - b);
  return {
    model,
    mae: sum(absolute) / errors.length,
    bias: sum(errors) / errors.length,
    radius: absolute[Math.ceil(0.95 * errors.length) - 1] ?? 0,
    forecast: predict(history, model),
  };
}

export function sample(index: number, cutoff: number) {
  return Array.from({ length: 112 }, (_, i) => {
    const day = Math.floor(cutoff / DAY) - 112 + i;
    return Math.max(
      0,
      Math.round(
        1 + (index % 5) + Math.sin((day * 2 * Math.PI) / 7) * 1.6 + Math.cos(day * 1.31 + index),
      ),
    );
  });
}

export function simulate(
  expiries: number[],
  cutoff: number,
  forecast: number[],
  buffer: number,
  arrivals: number[] = [],
  leadDays = 0,
) {
  // Conservative scenario: use only stock that lasts through each planning day.
  const stock = [...expiries].filter((t) => t > cutoff).sort((a, b) => a - b);
  let cursor = 0;
  let incoming = 0;
  const daily = forecast.map((demand, i) => {
    const end = cutoff + (i + 1) * DAY;
    const start = cursor;
    while (cursor < stock.length && Number(stock[cursor]) <= end) cursor++;
    const expired = cursor - start;
    const consumed = Math.min(demand, stock.length - cursor);
    cursor += consumed;
    const arrival = arrivals[i] ?? 0;
    incoming += arrival;
    const used = Math.min(incoming, demand - consumed);
    incoming -= used;
    const short = demand - consumed - used;
    return {
      date: dateKey(end),
      arrival,
      arrangeBy: dateKey(end - (leadDays + 1) * DAY),
      earlyGap: i < leadDays ? short : 0,
      demand,
      expired,
      remaining: stock.length - cursor + incoming,
      short,
    };
  });
  const shortage = sum(daily.map((d) => d.short));
  const topUp = Math.max(0, buffer - (stock.length - cursor + incoming));
  return { daily, shortage, topUp, order: shortage + topUp, target: buffer };
}

export function categories(data: Snapshot) {
  return products.flatMap((component) =>
    BLOOD_GROUPS.map((group) => {
      const units = data.shelf.filter((u) => u.group === group && u.component === component);
      return {
        group,
        component,
        available: units.length,
        minimum: component === 'red_cells' ? data.minimums[group] : null,
        expiries: units.map((u) => Date.parse(u.expiry)),
      };
    }),
  );
}

export function reconcile(data: Snapshot) {
  const { opening, entered, left, received } = data.ledger;
  const expected = opening + entered - left;
  const waste = sum(data.losses.map((l) => l.units));
  return {
    expected,
    variance: data.recorded - expected,
    waste,
    rate: received ? (100 * waste) / received : null,
  };
}
