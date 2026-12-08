/**
 * Choices for the action forms, built from what the API returned.
 *
 * These narrow a list so a person is not offered a store the server will
 * refuse. They are a convenience, not a check: the server applies the same
 * rule (`assertStorageSuits`) at the moment of the write, and the database
 * applies its own.
 */

import type { LocationView, ProductView, ReasonCodeView } from './gateway';

export interface Option {
  readonly value: string;
  readonly label: string;
}

const c = (value: string | null): string => (value === null ? '?' : String(Number(value)));

/**
 * Temperature-controlled devices of one kind — quarantine or issuable stock —
 * that are in range now, and whose range sits inside the product's storage
 * envelope. A device that strays outside the envelope on either side is not
 * offered, exactly as the server would refuse it.
 */
export function storeOptions(
  all: readonly LocationView[],
  purpose: 'quarantine' | 'stock',
  storage?: { readonly minC: string; readonly maxC: string },
): Option[] {
  return (
    all
      .filter(
        (l) =>
          l.kind === 'device' && l.isActive && l.isQuarantineStore === (purpose === 'quarantine'),
      )
      // Out of range now: a bag put there would be exposed to a running
      // excursion. The server and the database refuse it (migration 0014).
      .filter((l) => l.lastReading?.outOfRange !== true)
      .filter(
        (l) =>
          storage === undefined ||
          (l.tempMinC !== null &&
            l.tempMaxC !== null &&
            Number(l.tempMinC) >= Number(storage.minC) &&
            Number(l.tempMaxC) <= Number(storage.maxC)),
      )
      .map((l) => ({ value: l.id, label: `${l.name} (${c(l.tempMinC)} to ${c(l.tempMaxC)} °C)` }))
  );
}

/** A non-breaking space: a browser collapses ordinary leading spaces in an option. */
const NBSP = String.fromCharCode(0xa0);

/** The areas a count can cover: a room or a device, indented by depth. */
export function countScopeOptions(all: readonly LocationView[]): Option[] {
  return [...all]
    .filter((l) => l.isActive && (l.kind === 'room' || l.kind === 'device' || l.kind === 'site'))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((l) => ({ value: l.id, label: `${NBSP.repeat(2 * l.depth)}${l.name}` }));
}

/**
 * Where a counter can stand inside a count's area: the devices, shelves and
 * positions bags sit in. Every one, in range or not — a count records where a
 * bag IS, and a bag in an out-of-range fridge is exactly what it must find.
 * The server refuses anything outside the area.
 */
export function countLocationOptions(
  all: readonly LocationView[],
  scopePath: string | null,
): Option[] {
  return [...all]
    .filter((l) => l.isActive && ['device', 'shelf', 'position'].includes(l.kind))
    .filter((l) => scopePath === null || l.path === scopePath || l.path.startsWith(`${scopePath}/`))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((l) => ({
      value: l.id,
      label: `${l.name}${l.isQuarantineStore ? ' — quarantine' : ''}`,
    }));
}

export function reasonOptions(reasons: readonly ReasonCodeView[]): Option[] {
  return reasons.map((r) => ({ value: r.code, label: r.label }));
}

export function productOptions(products: readonly ProductView[]): Option[] {
  return products.map((p) => ({ value: p.code, label: `${p.name} (${p.code})` }));
}
