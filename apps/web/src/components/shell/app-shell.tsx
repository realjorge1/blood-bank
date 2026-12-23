'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronRightIcon, DropletIcon, MenuIcon, UserRoundCogIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useState } from 'react';

import { BloodGroupBadge } from '@/components/domain/blood-group-badge';
import { Controls, type AlertItem } from './controls';
import { ScanSearchTrigger } from '@/components/domain/scan-finder';
import { BloodBagIcon } from '@/components/ui/blood-bag-icon';
import type { BloodGroup } from '@/lib/domain/enums';
import { cn } from '@/lib/utils';

import { SECTION_GROUPS, SECTIONS, type Section, SIDEBAR_COOKIE, sectionFor } from './sections';

/**
 * The application frame: an icon rail that expands to show its labels, the
 * top bar, and the mobile drawer.
 *
 * The rail is collapsed by default and remembers the reader's choice in a
 * cookie, which the layout reads on the server, so the page renders in the
 * right state rather than flashing from one to the other.
 *
 * The open/close control is a handle of its own on the rail's edge, where the
 * rail meets the top bar's rule — always visible, never disguised as the
 * logo. Sections sit in groups; the five that a unit passes through, donor to
 * request, are joined by a line, and once every ten seconds a pulse runs down
 * it, each icon stirring as the pulse passes. Every icon sits on a tile, so
 * the rail reads as a set of controls rather than loose glyphs.
 *
 * The active section is marked simply — bolder text, its tile in the accent
 * colour — and nothing at the rail's edge. Everything that moves is
 * decoration: the light travelling down the rail's edge, the pulse, and each
 * icon's small movement. All of it stops under prefers-reduced-motion.
 * Nothing here is clinical state: the counts are wayfinding, uncoloured, and
 * say what they count; the stock bars use one hue, because a blood group's
 * identity lives in its glyph and never in a colour.
 */

export interface NavCount {
  readonly value: number;
  /** What the number counts, e.g. "units in quarantine". */
  readonly describes: string;
}

export interface GroupHolding {
  readonly group: BloodGroup;
  readonly available: number;
  readonly minimum: number;
}

export interface ShellNav {
  readonly alerts?: AlertItem[];
  readonly light?: boolean;
  readonly counts: Readonly<Partial<Record<string, NavCount>>>;
  readonly groups: readonly GroupHolding[];
  /** When the counts were read, already formatted for display. */
  readonly asOf: string | null;
}

const ITEM_HEIGHT = 44;
const ITEM_GAP = 6;
const RAIL_WIDTH = 72;
const PANEL_WIDTH = 264;
/** When the icon wave starts, and how far apart each icon starts. See globals.css. */
const WAVE_START_MS = 1500;
const WAVE_STEP_MS = 120;

/** The tile every rail icon sits on. Opaque, so the journey line passes behind it. */
const TILE =
  'relative flex size-9 shrink-0 items-center justify-center rounded-[11px] border transition-[background-color,border-color,box-shadow] duration-200';
const TILE_IDLE =
  'border-white/[0.07] rail-tile bg-[var(--nav-tile)] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] group-hover/item:border-white/[0.14] group-hover/item:bg-[var(--nav-hover)]';
const TILE_ACTIVE =
  'border-primary/40 rail-tile bg-[var(--nav-active)] shadow-[0_0_18px_-5px_var(--cyber-glow-strong),inset_0_1px_0_rgba(255,255,255,0.07)]';

function rememberChoice(expanded: boolean): void {
  // A per-viewer layout preference, not clinical data. A year, site-wide.
  document.cookie = `${SIDEBAR_COOKIE}=${expanded ? 'expanded' : 'collapsed'}; path=/; max-age=31536000; samesite=lax`;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** The hexagonal mark with its slow halo: the one ornament with no job. */
function LogoMark() {
  return (
    <span className="relative flex size-10 shrink-0 items-center justify-center rounded-xl rail-tile bg-[var(--nav-tile)]">
      <svg viewBox="0 0 40 40" className="absolute inset-0 size-10" aria-hidden="true">
        <defs>
          <linearGradient id="haemos-logo-edge" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--cyber-blue-bright)" stopOpacity="0.9" />
            <stop offset="100%" stopColor="var(--cyber-blue-dark)" stopOpacity="0.4" />
          </linearGradient>
        </defs>
        <path
          d="M20 2 L35.6 11 L35.6 29 L20 38 L4.4 29 L4.4 11 Z"
          fill="rgba(24,206,242,0.06)"
          stroke="url(#haemos-logo-edge)"
          strokeWidth="1.25"
        />
      </svg>
      <span className="absolute inset-1 rounded-full bg-primary/10 blur-md motion-safe:animate-[pulse_4s_ease-in-out_infinite]" />
      <DropletIcon className="relative size-4 text-sidebar-icon" aria-hidden="true" />
    </span>
  );
}

/** The mark, and the wordmark when there is room. Its rule lines up with the top bar's. */
function SidebarHeader({ expanded }: { readonly expanded: boolean }) {
  return (
    <div
      className={cn(
        'flex h-14 shrink-0 items-center overflow-hidden border-b border-white/[0.06]',
        expanded ? 'pr-3 pl-4' : 'justify-center',
      )}
    >
      <Link
        href="/"
        aria-label="HeartBeat — overview"
        className="flex min-w-0 items-center gap-3 rounded-xl focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <LogoMark />
        {expanded && (
          <span className="min-w-0 whitespace-nowrap">
            <span className="block text-[17px] leading-none font-semibold tracking-tight text-foreground">
              Heart<span className="text-primary">Beat</span>
            </span>
            <span className="mt-1 block font-mono text-caption tracking-[0.2em] text-muted-foreground uppercase">
              blood bank
            </span>
          </span>
        )}
      </Link>
    </div>
  );
}

/**
 * The open/close control: a handle on the rail's edge, on the rule under the
 * header, in the accent colour. Its name says what it will do; `[` does the
 * same from anywhere outside a text field.
 */
function SidebarToggle({
  expanded,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="absolute top-14 right-0 z-50 translate-x-1/2 -translate-y-1/2">
      <button
        type="button"
        onClick={onToggle}
        aria-label={expanded ? 'Close sidebar' : 'Open sidebar'}
        aria-expanded={expanded}
        aria-controls="haemos-sidebar"
        className="flex size-8 items-center justify-center rounded-full border border-primary/50 rail-tile bg-[var(--nav-handle)] text-primary shadow-[0_0_0_4px_var(--background),0_0_22px_-4px_var(--cyber-glow-strong),inset_0_1px_0_rgba(255,255,255,0.09)] transition-[transform,border-color,color,box-shadow] duration-200 hover:scale-110 hover:border-primary hover:text-white hover:shadow-[0_0_0_4px_var(--background),0_0_28px_-2px_var(--cyber-glow-strong),inset_0_1px_0_rgba(255,255,255,0.12)] focus-visible:ring-[3px] focus-visible:ring-ring/60 focus-visible:outline-none active:scale-95 motion-reduce:transition-none"
      >
        <ChevronRightIcon
          className={cn(
            'size-4 text-sidebar-icon transition-transform duration-300 motion-reduce:transition-none',
            expanded && 'rotate-180',
          )}
          strokeWidth={2.6}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

/** Shown beside a collapsed icon on hover or keyboard focus. */
function RailTooltip({ children }: { readonly children: ReactNode }) {
  return (
    <span
      role="presentation"
      className="pointer-events-none absolute top-1/2 left-full z-50 ml-4 -translate-y-1/2 translate-x-1 rounded-md border border-primary/25 bg-popover/95 px-2.5 py-1.5 font-mono text-caption tracking-wide whitespace-nowrap text-foreground opacity-0 shadow-[0_0_24px_-6px_var(--cyber-glow-strong)] backdrop-blur-md transition duration-150 group-hover/item:translate-x-0 group-hover/item:opacity-100 group-focus-visible/item:translate-x-0 group-focus-visible/item:opacity-100 group-focus-within/item:translate-x-0 group-focus-within/item:opacity-100 motion-reduce:transition-none"
    >
      <span className="absolute top-1/2 -left-[5px] size-2 -translate-y-1/2 rotate-45 border-b border-l border-primary/25 bg-popover" />
      {children}
    </span>
  );
}

/**
 * A group's heading: its name when expanded, a short rule when collapsed. The
 * same height either way, so the icons do not move when the rail opens.
 */
function GroupHeading({
  expanded,
  children,
}: {
  readonly expanded: boolean;
  readonly children: ReactNode;
}) {
  return (
    <p
      className="relative mb-2 flex h-4 items-center pl-2 font-mono text-caption tracking-[0.2em] text-muted-foreground uppercase"
      aria-hidden={!expanded}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1/2 h-px -translate-y-1/2 transition-[left,width,background-color] duration-200 motion-reduce:transition-none',
          expanded ? 'left-2 w-3 bg-primary/60' : 'left-[15px] w-[18px] bg-white/[0.12]',
        )}
      />
      <span
        className={cn(
          'pl-5 whitespace-nowrap transition-opacity duration-200 motion-reduce:transition-none',
          expanded ? 'opacity-100' : 'opacity-0',
        )}
      >
        {children}
      </span>
    </p>
  );
}

/**
 * The line through the unit-journey icons, and the pulse that runs down it.
 * The pulse is timed to reach each icon as that icon's wave plays, so the
 * icons appear to stir as it passes. Decoration.
 */
function JourneyLine({
  count,
  firstIndex,
}: {
  readonly count: number;
  readonly firstIndex: number;
}) {
  const length = (count - 1) * (ITEM_HEIGHT + ITEM_GAP);
  // The wave peaks ~180 ms after an icon starts; the pulse arrives 100 ms
  // into its own animation (the 1% keyframe of a ten-second cycle).
  const delay = WAVE_START_MS + firstIndex * WAVE_STEP_MS + 180 - 100;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute left-[24px] w-px -translate-x-1/2"
      style={{ top: ITEM_HEIGHT / 2, height: length }}
    >
      <span className="absolute inset-0 bg-gradient-to-b from-primary/25 via-white/[0.12] to-white/[0.06]" />
      <span
        className="journey-pulse absolute -top-[14px] left-1/2 h-7 w-[3px] rounded-full bg-gradient-to-b from-transparent via-primary to-transparent shadow-[0_0_10px_1px_var(--cyber-glow-strong)]"
        style={
          {
            '--journey': `${String(length)}px`,
            animationDelay: `${String(delay)}ms`,
          } as CSSProperties
        }
      />
    </span>
  );
}

function NavItem({
  section,
  index,
  isActive,
  count,
  expanded,
  onNavigate,
}: {
  readonly section: Section;
  readonly index: number;
  readonly isActive: boolean;
  readonly count: NavCount | undefined;
  readonly expanded: boolean;
  readonly onNavigate: (() => void) | undefined;
}) {
  const { href, label, icon: Icon, motion } = section;
  return (
    <li className="relative" style={{ height: `${String(ITEM_HEIGHT)}px` }}>
      <Link
        href={href}
        {...(onNavigate !== undefined ? { onClick: onNavigate } : {})}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          // The active section is simply bolder, with its tile in the accent
          // colour. No shapes at the edge.
          'group/item relative flex h-full items-center gap-3 rounded-xl pl-1.5 text-sm transition-colors duration-200 focus-visible:outline-none',
          isActive
            ? 'font-semibold text-foreground'
            : 'font-normal text-muted-foreground hover:text-foreground',
          expanded && (isActive ? 'bg-primary/10' : 'hover:bg-primary/5'),
        )}
      >
        <span
          className={cn(
            TILE,
            'group-focus-visible/item:ring-[3px] group-focus-visible/item:ring-ring/50',
            isActive ? TILE_ACTIVE : TILE_IDLE,
          )}
        >
          {/* Two wrappers, two triggers: the outer one plays the ten-second
              wave, staggered down the rail; the inner one plays on hover or
              focus. See globals.css. */}
          <span
            aria-hidden="true"
            className="nav-icon-wave"
            data-motion={motion}
            style={{ animationDelay: `${String(WAVE_START_MS + index * WAVE_STEP_MS)}ms` }}
          >
            <span className="nav-icon-hover" data-motion={motion}>
              <Icon
                className="size-[18px] text-sidebar-icon transition-colors duration-200"
                strokeWidth={isActive ? 2.25 : 2}
              />
            </span>
          </span>
          {count !== undefined && !expanded && count.value > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-1.5 -right-2 min-w-[18px] rounded-full border border-white/10 bg-secondary px-1 text-center font-mono text-caption leading-4 text-foreground tnum"
            >
              {count.value > 99 ? '99+' : count.value}
            </span>
          )}
        </span>

        <span
          className={cn(
            'min-w-0 flex-1 truncate transition-[opacity,transform] duration-200 motion-reduce:transition-none',
            expanded ? 'translate-x-0 opacity-100' : 'sr-only',
          )}
        >
          {label}
        </span>

        {count !== undefined && (
          <span
            className={cn(
              'mr-3 font-mono text-xs text-muted-foreground tnum',
              !expanded && 'sr-only',
            )}
            title={count.describes}
          >
            {count.value}
            <span className="sr-only"> {count.describes}</span>
          </span>
        )}

        {!expanded && <RailTooltip>{label}</RailTooltip>}
      </Link>
    </li>
  );
}

function SectionNav({
  nav,
  expanded,
  onNavigate,
}: {
  readonly nav: ShellNav;
  readonly expanded: boolean;
  readonly onNavigate: (() => void) | undefined;
}) {
  const pathname = usePathname();
  const active = sectionFor(pathname);

  return (
    <nav aria-label="Sections" className="space-y-4 px-3">
      {SECTION_GROUPS.map((group) => {
        const items = SECTIONS.flatMap((section, index) =>
          section.group === group.key ? [{ section, index }] : [],
        );
        const first = items[0];
        if (first === undefined) return null;
        return (
          <div key={group.key} role="group" aria-label={group.label ?? 'Home'}>
            {group.label !== null && <GroupHeading expanded={expanded}>{group.label}</GroupHeading>}
            <div className="relative">
              {group.journey && items.length > 1 && (
                <JourneyLine count={items.length} firstIndex={first.index} />
              )}
              <ul className="relative flex flex-col" style={{ gap: `${String(ITEM_GAP)}px` }}>
                {items.map(({ section, index }) => (
                  <NavItem
                    key={section.href}
                    section={section}
                    index={index}
                    isActive={active?.href === section.href}
                    count={nav.counts[section.href]}
                    expanded={expanded}
                    onNavigate={onNavigate}
                  />
                ))}
              </ul>
            </div>
          </div>
        );
      })}
    </nav>
  );
}

/** "Below its minimum holding" — a downward notch, shape not colour, everywhere it appears. */
function Notch({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 8 6"
      className={cn('w-2 text-muted-foreground', className)}
      aria-hidden="true"
    >
      <path d="M0 0 L8 0 L4 6 Z" fill="currentColor" />
    </svg>
  );
}

/**
 * The collapsed rail's red-cell card: one column per group, one hue, a tick
 * at each minimum and a notch over any group below it. Opens beside the
 * stock tile on hover and on keyboard focus; a tap on the tile goes straight
 * to the filtered inventory. Hidden from assistive technology, because the
 * tile's own text already says all of it.
 */
function StockCard({
  groups,
  ceiling,
  low,
}: {
  readonly groups: readonly GroupHolding[];
  readonly ceiling: number;
  readonly low: number;
}) {
  const PLOT = 52;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 left-full z-50 ml-4 w-[272px] -translate-y-1/2 translate-x-1 rounded-xl border border-primary/20 bg-popover/95 p-3.5 opacity-0 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9),0_0_24px_-8px_var(--cyber-glow-strong)] backdrop-blur-md transition duration-150 group-hover/item:translate-x-0 group-hover/item:opacity-100 group-focus-within/item:translate-x-0 group-focus-within/item:opacity-100 motion-reduce:transition-none"
    >
      <span className="absolute top-1/2 -left-[5px] size-2 -translate-y-1/2 rotate-45 border-b border-l border-primary/20 bg-popover" />
      <p className="mb-3 flex items-center justify-between gap-2 font-mono text-caption tracking-[0.18em] whitespace-nowrap text-muted-foreground uppercase">
        Red cells available
        {low > 0 && (
          <span className="flex items-center gap-1 tracking-normal normal-case">
            <Notch />
            {low} below min
          </span>
        )}
      </p>
      <div className="grid grid-cols-8 gap-1.5">
        {groups.map((g) => {
          const below = g.available < g.minimum;
          const height = Math.max(3, Math.round((g.available / ceiling) * PLOT));
          const minimumAt = Math.round((g.minimum / ceiling) * PLOT);
          return (
            <div key={g.group} className="flex flex-col items-center gap-1">
              <span className="flex h-4 flex-col items-center justify-end font-mono text-caption leading-none text-foreground tnum">
                {below && <Notch className="mb-0.5 w-1.5" />}
                {g.available}
              </span>
              <span className="relative w-full" style={{ height: PLOT }}>
                <span className="absolute inset-x-0 bottom-0 mx-auto h-full w-2.5 rounded-t-[3px] bg-white/[0.04]" />
                <span
                  className="absolute inset-x-0 bottom-0 mx-auto w-2.5 rounded-t-[3px] bg-gradient-to-t from-primary/25 to-primary shadow-[0_0_10px_-2px_var(--cyber-glow-strong)]"
                  style={{ height }}
                />
                <span
                  className="absolute inset-x-0 mx-auto h-px w-4 bg-foreground/50"
                  style={{ bottom: minimumAt }}
                />
              </span>
              <span className="font-mono text-caption font-semibold text-muted-foreground">
                {g.group}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Red-cell holdings, one per group. One hue throughout. A group below its
 * minimum is marked by SHAPE — a notch — and by words for a screen reader,
 * never by a change of colour. Collapsed, a single tile with a card beside
 * it; expanded, a list.
 */
function StockBars({
  groups,
  expanded,
}: {
  readonly groups: readonly GroupHolding[];
  readonly expanded: boolean;
}) {
  if (groups.length === 0) return null;
  const ceiling = Math.max(1, ...groups.map((g) => Math.max(g.available, g.minimum)));
  const low = groups.filter((g) => g.available < g.minimum).length;

  if (!expanded) {
    return (
      <div className="px-3">
        <GroupHeading expanded={false}>Stock</GroupHeading>
        <div className="group/item relative w-fit pl-1.5">
          <Link
            href="/inventory?component=red_cells&status=available"
            className={cn(
              TILE,
              TILE_IDLE,
              'text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
            )}
          >
            <span className="sr-only">
              Red cells available by group:{' '}
              {groups
                .map(
                  (g) =>
                    `${g.group} ${String(g.available)}${g.available < g.minimum ? `, below the minimum of ${String(g.minimum)}` : ''}`,
                )
                .join('; ')}
            </span>
            <BloodBagIcon className="size-[18px] text-sidebar-icon" />
            {low > 0 && (
              <span
                aria-hidden="true"
                className="absolute -top-1.5 -right-2.5 flex h-4 items-center gap-0.5 rounded-full border border-white/10 bg-secondary pr-1.5 pl-1 font-mono text-caption text-foreground tnum"
              >
                <Notch className="w-1.5 text-foreground/70" />
                {low}
              </span>
            )}
          </Link>
          <StockCard groups={groups} ceiling={ceiling} low={low} />
        </div>
      </div>
    );
  }

  return (
    <div className="px-3">
      <GroupHeading expanded>Red cells available</GroupHeading>
      <ul className="space-y-0.5">
        {groups.map((g) => {
          const below = g.available < g.minimum;
          const width = Math.round((g.available / ceiling) * 100);
          const minimumAt = Math.round((g.minimum / ceiling) * 100);
          return (
            <li key={g.group}>
              <Link
                href={`/inventory?component=red_cells&status=available&group=${encodeURIComponent(g.group)}`}
                className="flex h-7 items-center gap-2.5 rounded-lg px-1 text-sm text-muted-foreground transition-colors hover:bg-white/[0.04] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <BloodGroupBadge group={g.group} size="sm" />
                <span
                  className="relative h-1.5 flex-1 rounded-full bg-white/[0.06]"
                  aria-hidden="true"
                >
                  <span
                    className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-primary/30 to-primary/85"
                    style={{ width: `${String(width)}%` }}
                  />
                  {/* The minimum holding, as a tick on the track. */}
                  <span
                    className="absolute -top-1 -bottom-1 w-px bg-foreground/40"
                    style={{ left: `${String(minimumAt)}%` }}
                  />
                </span>
                {below && <Notch className="w-2.5" />}
                <span className="w-6 text-right font-mono text-xs tnum">
                  {g.available}
                  {below && <span className="sr-only">, below the minimum of {g.minimum}</span>}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SidebarBody({
  nav,
  expanded,
  onNavigate,
}: {
  readonly nav: ShellNav;
  readonly expanded: boolean;
  readonly onNavigate: (() => void) | undefined;
}) {
  return (
    <div className={cn('relative flex h-full flex-col', !expanded && 'collapsed-rail')}>
      {/* Structure lines: a corner bracket at the foot, and a faint spine
          with a light travelling down it. Decoration only. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-3 left-3 size-3 border-b border-l border-primary/30"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 w-px bg-white/[0.07]"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 w-px overflow-hidden"
      >
        <span className="absolute inset-x-0 h-28 bg-gradient-to-b from-transparent via-primary/70 to-transparent motion-safe:animate-[rail-sweep_9s_linear_infinite] motion-reduce:hidden" />
      </span>

      <SidebarHeader expanded={expanded} />

      <div className={cn('rail-search pt-4 pb-5', expanded ? 'px-3' : 'px-[14px]')}>
        <ScanSearchTrigger collapsed={!expanded} />
      </div>

      <div
        className={cn(
          'rail-links min-h-0 flex-1 space-y-5 pb-2',
          expanded && 'overflow-x-hidden overflow-y-auto [scrollbar-width:thin]',
        )}
      >
        <SectionNav nav={nav} expanded={expanded} onNavigate={onNavigate} />
        <StockBars groups={nav.groups} expanded={expanded} />
      </div>

      <div className="rail-footer space-y-2 pt-4 pb-5">
        <div className={cn('group/item relative', expanded ? 'px-4' : 'flex justify-center')}>
          {/* The identity this build acts as is a development stub, not a
              login, and the band at the top names the role. This repeats it
              where the reader's eye lands on the rail. */}
          {expanded ? (
            <p className="flex items-start gap-2 rounded-lg border border-caution/15 bg-caution/[0.04] px-2.5 py-2 text-caption leading-snug text-muted-foreground">
              <UserRoundCogIcon
                className="size-6 shrink-0 rounded-md rail-tile bg-[var(--nav-tile)] p-1 text-caution"
                aria-hidden="true"
              />
              <span>
                <span className="font-mono tracking-wide text-caution">DEV IDENTITY</span>
                <span className="block">
                  Acting as a development role — not a login; refused in production.
                </span>
              </span>
            </p>
          ) : (
            <span
              tabIndex={0}
              className="flex size-9 items-center justify-center rounded-[11px] border border-caution/20 rail-tile bg-[var(--nav-tile)] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <UserRoundCogIcon className="size-4 text-caution" aria-hidden="true" />
              <span className="sr-only">
                Development identity: acting as a development role. Not a login; refused in
                production.
              </span>
              <RailTooltip>Dev identity · not a login</RailTooltip>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function TopBar({
  asOf,
  onMenu,
  nav,
}: {
  readonly asOf: string | null;
  readonly onMenu: () => void;
  nav: ShellNav;
}) {
  const pathname = usePathname();
  const section = sectionFor(pathname);
  const Icon = section?.icon;

  // A detail screen adds its record's identifier to the breadcrumb, so the
  // reader always sees which unit, donor or request is on screen.
  const detail =
    section !== undefined && section.href !== '/' && pathname.length > section.href.length + 1
      ? decodeURIComponent(pathname.slice(section.href.length + 1))
      : null;

  return (
    <header className="sticky top-7 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/90 px-3 backdrop-blur-md sm:gap-3 sm:px-6 lg:px-10">
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open navigation"
        className="-ml-1.5 grid size-11 shrink-0 place-items-center rounded-xl text-foreground hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none lg:hidden"
      >
        <MenuIcon className="size-5" aria-hidden="true" />
      </button>

      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
        {section !== undefined && Icon !== undefined && (
          <Link
            href={section.href}
            className={cn(
              'flex min-w-0 items-center gap-2 font-medium transition-colors',
              detail === null ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">{section.label}</span>
          </Link>
        )}
        {detail !== null && (
          <>
            <ChevronRightIcon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span aria-current="page" className="truncate font-mono text-[13px] text-foreground">
              {detail}
            </span>
          </>
        )}
      </nav>

      <svg className="heartbeat-signature hidden lg:block" aria-hidden="true" viewBox="0 0 132 32">
        <path d="M1 17H30L35 12L40 17H51L56 24L62 3L68 29L74 14L78 17H91Q97 7 103 17H131" />
      </svg>
      {asOf !== null && (
        <p className="ml-auto hidden shrink-0 font-mono text-xs text-muted-foreground md:block">
          Read at {asOf}
        </p>
      )}
      <div className={cn('shrink-0 lg:mr-14', asOf !== null ? 'ml-auto md:ml-2' : 'ml-auto')}>
        <Controls light={nav.light ?? false} alerts={nav.alerts} />
      </div>
    </header>
  );
}

const shortcuts = [
  ['/', 'Home'],
  ['/donors', 'Donors'],
  ['/inventory', 'Stock'],
  ['/lab', 'Lab'],
] as const;

function MobileShortcuts() {
  const current = sectionFor(usePathname());
  return (
    <nav aria-label="Quick access" className="mobile-shortcuts lg:hidden">
      {shortcuts.map(([href, label]) => {
        const Icon = SECTIONS.find((item) => item.href === href)?.icon;
        return (
          <Link key={href} href={href} aria-current={current?.href === href ? 'page' : undefined}>
            {Icon && <Icon className="size-5" aria-hidden="true" />}
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function AppShell({
  nav,
  initiallyExpanded,
  children,
}: {
  readonly nav: ShellNav;
  /** From the sidebar cookie, read by the layout on the server. */
  readonly initiallyExpanded: boolean;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // A hidden modal would otherwise keep focus trapped after rotating a tablet.
  useEffect(() => {
    if (!drawerOpen) return;
    const desktop = window.matchMedia('(min-width: 64rem)');
    const closeOnDesktop = () => {
      if (desktop.matches) setDrawerOpen(false);
    };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, [drawerOpen]);

  const toggle = useCallback(() => {
    setExpanded((current) => {
      rememberChoice(!current);
      return !current;
    });
  }, []);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.key !== '[' || event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input, textarea, select, [contenteditable], [role="textbox"], [role="dialog"]',
        )
      )
        return;
      if (window.matchMedia?.('(width < 64rem)').matches) return;
      event.preventDefault();
      toggle();
    }
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, [toggle]);

  return (
    <div className="flex min-h-screen pt-7">
      <aside
        id="haemos-sidebar"
        aria-label="Sidebar"
        style={{ width: `${String(expanded ? PANEL_WIDTH : RAIL_WIDTH)}px` }}
        className="sticky top-7 z-40 hidden h-[calc(100vh-1.75rem)] shrink-0 bg-sidebar transition-[width] duration-300 ease-out motion-reduce:transition-none lg:block"
      >
        <SidebarBody nav={nav} expanded={expanded} onNavigate={undefined} />
        <SidebarToggle expanded={expanded} onToggle={toggle} />
      </aside>

      <div className="min-w-0 flex-1">
        <TopBar
          nav={nav}
          asOf={nav.asOf}
          onMenu={() => {
            setDrawerOpen(true);
          }}
        />
        <main
          onPointerMove={(event) => {
            if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
            const card = event.target.closest<HTMLElement>('.surface, [data-slot="card"]');
            if (!card || !card.matches(':hover')) return;
            const bounds = card.getBoundingClientRect();
            card.style.setProperty('--shine-x', String(event.clientX - bounds.left) + 'px');
            card.style.setProperty('--shine-y', String(event.clientY - bounds.top) + 'px');
          }}
          ref={(node) => {
            if (node) node.dataset['interactive'] = 'true';
          }}
          className="mx-auto w-full max-w-[1400px] px-4 pt-4 pb-28 sm:px-6 sm:pt-6 lg:px-10"
        >
          {children}
        </main>
      </div>

      <MobileShortcuts />
      {/* Below `lg` the sidebar becomes a drawer, always expanded. Radix gives
          it the same focus trap and Escape-to-close as any dialog. */}
      <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 lg:hidden" />
          <DialogPrimitive.Content
            data-slot="dialog-content"
            className="fixed inset-y-0 left-0 z-50 w-[284px] max-w-[85vw] border-r border-border bg-sidebar duration-200 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:animate-in data-[state=open]:slide-in-from-left lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Sections of the blood bank, and red cell stock by group.
            </DialogPrimitive.Description>
            <SidebarBody
              nav={nav}
              expanded
              onNavigate={() => {
                setDrawerOpen(false);
              }}
            />
            <DialogPrimitive.Close
              aria-label="Close navigation"
              className="absolute top-3.5 right-3 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            >
              <XIcon className="size-4" aria-hidden="true" />
            </DialogPrimitive.Close>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
