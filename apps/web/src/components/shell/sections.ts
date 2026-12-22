import {
  BoxesIcon,
  ChartNoAxesCombinedIcon,
  ClipboardListIcon,
  DropletIcon,
  FlaskConicalIcon,
  LayoutGridIcon,
  type LucideIcon,
  ThermometerIcon,
  UsersIcon,
} from 'lucide-react';

/**
 * The app's sections, in the order a unit travels: donor, donation,
 * laboratory, shelf, request, and the cold chain that watches the shelf. The
 * sidebar and the breadcrumb both read this, so they cannot disagree.
 */
export interface Section {
  readonly href: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /**
   * How the icon moves on hover and in the rail's periodic wave: a tilt for
   * things that swing (a flask, a clipboard, a thermometer), a bob for things
   * that rise or drip, a pop for things that are a collection. Decoration.
   */
  readonly motion: IconMotion;
  /** Which group of the rail the section sits in. See `SECTION_GROUPS`. */
  readonly group: SectionGroupKey;
}

export type IconMotion = 'tilt' | 'bob' | 'pop';

export type SectionGroupKey = 'home' | 'journey' | 'watch';

/**
 * The rail's groups, top to bottom. "Unit journey" is the path a unit takes
 * — donor to request — and the rail draws it as one line through those
 * icons, so the order of the work is visible without the names. `label`
 * null: the group has no heading.
 */
export const SECTION_GROUPS: readonly {
  readonly key: SectionGroupKey;
  readonly label: string | null;
  /** Draw the line through this group's icons. */
  readonly journey: boolean;
}[] = [
  { key: 'home', label: null, journey: false },
  { key: 'journey', label: 'Unit journey', journey: true },
  { key: 'watch', label: 'Monitoring', journey: false },
];

export const SECTIONS: readonly Section[] = [
  { href: '/', label: 'Overview', icon: LayoutGridIcon, motion: 'pop', group: 'home' },
  { href: '/donors', label: 'Donors', icon: UsersIcon, motion: 'bob', group: 'journey' },
  { href: '/donations', label: 'Donations', icon: DropletIcon, motion: 'bob', group: 'journey' },
  { href: '/lab', label: 'Laboratory', icon: FlaskConicalIcon, motion: 'tilt', group: 'journey' },
  { href: '/inventory', label: 'Inventory', icon: BoxesIcon, motion: 'pop', group: 'journey' },
  {
    href: '/requests',
    label: 'Requests',
    icon: ClipboardListIcon,
    motion: 'tilt',
    group: 'journey',
  },
  {
    href: '/cold-chain',
    label: 'Cold chain',
    icon: ThermometerIcon,
    motion: 'tilt',
    group: 'watch',
  },
  {
    href: '/planning',
    label: 'Planning & reports',
    icon: ChartNoAxesCombinedIcon,
    motion: 'pop',
    group: 'watch',
  },
];

export function sectionFor(pathname: string): Section | undefined {
  return [...SECTIONS]
    .reverse()
    .find((s) => (s.href === '/' ? pathname === '/' : pathname.startsWith(s.href)));
}

/**
 * The sidebar's expanded/collapsed choice. Here rather than in the client
 * shell so the server layout can read it: a constant exported from a
 * 'use client' module reaches a server component as a reference, not a value.
 */
export const SIDEBAR_COOKIE = 'haemos_sidebar';
