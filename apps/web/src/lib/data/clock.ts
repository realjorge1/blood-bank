/**
 * The one place the web app reads a clock.
 *
 * Every expiry band and every "how long ago" on screen takes `now` as an
 * argument, and this is where it comes from: the web SERVER's clock, never
 * the browser's, so a workstation with a wrong date cannot make an expired
 * unit look in date. The gates themselves run on the API, against the
 * database's clock; this only labels what is displayed.
 *
 * Read once per request (React's `cache` is request-scoped on the server), so
 * a page and every panel on it agree about what time it is mid-render.
 */

import { cache } from 'react';
import { demo } from './runtime';
import { demoTime } from './demo';

import type { CalendarDate, Instant } from '../domain/types';

/** Server time for this request, as an ISO-8601 instant. */
export const serverNow = cache((): Instant => (demo ? demoTime : new Date().toISOString()));

/** Server date for this request, as `YYYY-MM-DD` (UTC). */
export function serverToday(): CalendarDate {
  return serverNow().slice(0, 10);
}
