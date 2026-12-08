/**
 * Display formatting.
 *
 * Everything here is pinned to `en-GB` and `UTC` on purpose. Two reasons:
 *
 *  1. A server-rendered timestamp and the same timestamp re-rendered in the
 *     browser must be byte-identical, or React reports a hydration mismatch
 *     and the page flickers. Letting the formatter pick up the viewer's locale
 *     guarantees that mismatch.
 *  2. A transfusion record is read across shifts and sometimes across sites.
 *     "11/12" is ambiguous between two continents; "11 Dec" is not.
 *
 * When a facility needs its own timezone this becomes a setting, read from the
 * facility record — not from the workstation.
 */

import type { Instant } from './domain/types';

const LOCALE = 'en-GB';
const ZONE = 'UTC';

const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: ZONE,
});

const dateFormat = new Intl.DateTimeFormat(LOCALE, {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: ZONE,
});

const timeFormat = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: ZONE,
});

/** e.g. "22 Nov, 14:05" */
export function formatInstant(instant: Instant): string {
  return dateTimeFormat.format(new Date(Date.parse(instant)));
}

/**
 * e.g. "22 Nov 2026".
 *
 * Takes either an `Instant` or a `CalendarDate` — both are ISO-8601 strings
 * that `Date.parse` reads, and a date-only value parses as UTC midnight,
 * which is the zone this formatter prints in anyway.
 */
export function formatDate(value: Instant): string {
  return dateFormat.format(new Date(Date.parse(value)));
}

/** e.g. "14:05" */
export function formatTime(instant: Instant): string {
  return timeFormat.format(new Date(Date.parse(instant)));
}

/**
 * How far `instant` is from `now`, in the coarsest useful unit.
 *
 * Deliberately blunt. "in 3 h" is what someone planning a theatre list needs;
 * "in 2 hours 47 minutes" is noise, except under an hour, where the minutes
 * are the whole point.
 */
export function formatRelative(instant: Instant, now: Instant): string {
  const deltaMs = Date.parse(instant) - Date.parse(now);
  const past = deltaMs < 0;
  const abs = Math.abs(deltaMs);

  const minutes = Math.round(abs / 60000);
  const hours = Math.round(abs / 3_600_000);
  const days = Math.round(abs / 86_400_000);

  let magnitude: string;
  if (minutes < 1) magnitude = 'now';
  else if (minutes < 60) magnitude = `${minutes} min`;
  else if (hours < 48) magnitude = `${hours} h`;
  else magnitude = `${days} d`;

  if (magnitude === 'now') return 'now';
  return past ? `${magnitude} ago` : `in ${magnitude}`;
}

/** Signed minutes, formatted for a required-by column. */
export function formatDueIn(minutes: number): string {
  if (minutes < 0) return `${Math.abs(minutes)} min overdue`;
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}

/** e.g. "4.1 °C" */
export function formatTemperature(celsius: number | null): string {
  if (celsius === null) return '—';
  return `${celsius.toFixed(1)} °C`;
}

/** e.g. "2 to 6 °C" */
export function formatRange(min: number | null, max: number | null): string {
  if (min === null || max === null) return '—';
  return `${min} to ${max} °C`;
}

export function formatVolume(millilitres: number): string {
  return `${millilitres} mL`;
}

const dayMonthFormat = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'short',
  timeZone: ZONE,
});

const headlineFormat = new Intl.DateTimeFormat(LOCALE, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: ZONE,
});

/** "5 Dec" — for axis labels, where the year is implied by the chart. */
export function formatDayMonth(instant: Instant): string {
  return dayMonthFormat.format(new Date(Date.parse(instant)));
}

/** The parts of a page headline date: "28 November", "2026", "Saturday". */
export function headlineDate(instant: Instant): {
  readonly dayMonth: string;
  readonly year: string;
  readonly weekday: string;
} {
  const parts = headlineFormat.formatToParts(new Date(Date.parse(instant)));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return {
    dayMonth: `${part('day')} ${part('month')}`,
    year: part('year'),
    weekday: part('weekday'),
  };
}
