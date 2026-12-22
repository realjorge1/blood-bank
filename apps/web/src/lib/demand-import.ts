import { BLOOD_GROUPS } from './domain/enums';
import { DAY, dateKey, products } from './planning';

export type DemandSeries = { group: string; component: string; history: number[] };
export function parseDemand(input: string, cutoff: number): DemandSeries[] {
  const [header, ...lines] = input.trim().split(/\r?\n/);
  if (header?.trim() !== 'date,group,component,units')
    throw new Error('Expected date,group,component,units as the first line.');
  if (!lines.length || lines.length > 730 * 32)
    throw new Error('Include 84–730 days for each of up to 32 categories.');
  const series = new Map<string, DemandSeries & { last: number }>();
  for (const [index, line] of lines.entries()) {
    const cells = line.split(',').map((c) => c.trim());
    const [date = '', group = '', component = '', value = ''] = cells;
    const day = Date.parse(date + 'T00:00:00Z');
    if (
      cells.length !== 4 ||
      !Number.isFinite(day) ||
      dateKey(day) !== date ||
      !BLOOD_GROUPS.some((g) => g === group) ||
      !products.some((p) => p === component) ||
      !/^\d+$/.test(value) ||
      Number(value) > 1000000
    )
      throw new Error('Invalid date, group, component or count on line ' + String(index + 2) + '.');
    const key = group + component;
    const item = series.get(key) ?? { group, component, history: [] as number[], last: day - DAY };
    if (day !== item.last + DAY)
      throw new Error('Missing, repeated or unsorted date on line ' + String(index + 2) + '.');
    item.history.push(Number(value));
    item.last = day;
    series.set(key, item);
  }
  for (const s of series.values()) {
    if (s.history.length < 84 || s.history.length > 730 || dateKey(s.last) !== dateKey(cutoff))
      throw new Error(
        s.group +
          ' ' +
          s.component +
          ' needs 84–730 consecutive days ending ' +
          dateKey(cutoff) +
          '.',
      );
  }
  return [...series.values()].map(({ group, component, history }) => ({
    group,
    component,
    history,
  }));
}
