import { demo, local, configured, sessionCookie } from '@/lib/data/runtime';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Geist, Geist_Mono } from 'next/font/google';

import { IdentityBand } from '@/components/dev/identity-band';
import { ScanFab, ScanFinderProvider } from '@/components/domain/scan-finder';
import { AppShell, type ShellNav } from '@/components/shell/app-shell';
import { SIDEBAR_COOKIE } from '@/components/shell/sections';
import KineticGrid from '@/components/ui/kinetic-grid';
import { devRole } from '@/lib/data/api';
import { type Me, me, overview, stockLevels } from '@/lib/data/gateway';
import { formatInstant } from '@/lib/format';

import './globals.css';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'HeartBeat — Blood Banking Management',
  description:
    'Donor, donation, laboratory, inventory and cold-chain management for a blood bank, with a release gate that refuses by default.',
};

/**
 * The sidebar's counts, from the live stock position.
 *
 * A failure here — the API not running, or a role that cannot read stock —
 * degrades to a sidebar without numbers rather than taking the whole app
 * down: the counts are wayfinding, and the screen underneath reads its own
 * data and reports its own failure through `error.tsx`, in words.
 *
 * Requests carries no count: request and issue arrive with M6, and a zero
 * there would claim something the system cannot yet know.
 */
async function loadShellNav(): Promise<ShellNav> {
  try {
    const [summary, levels] = await Promise.all([overview(), stockLevels()]);
    return {
      counts: {
        '/lab': { value: summary.unitsQuarantined, describes: 'units in quarantine' },
        '/inventory': { value: summary.unitsAvailable, describes: 'units available' },
        '/cold-chain': { value: summary.openExcursions, describes: 'open excursions' },
      },
      groups: levels.map((l) => ({ group: l.group, available: l.available, minimum: l.minimum })),
      asOf: formatInstant(summary.now),
      alerts: [
        {
          label: 'Red-cell groups below minimum',
          href: '/planning/stock',
          count: levels.filter((l) => l.available < l.minimum).length,
        },
        {
          label: 'Expiring within 48 hours, including reservations',
          href: '/planning/expiry',
          count: summary.expiringWithin48h,
        },
        {
          label: 'Open temperature excursions',
          href: '/cold-chain',
          count: summary.openExcursions,
        },
        { label: 'Units in quarantine', href: '/lab', count: summary.unitsQuarantined },
      ],
    };
  } catch {
    return { counts: {}, groups: [], asOf: null };
  }
}

async function whoAmI(): Promise<Me | null> {
  try {
    return await me();
  } catch {
    return null;
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const ready = local || configured();
  const identity = ready && (local || cookieStore.has(sessionCookie)) ? await whoAmI() : null;
  if (!local && !demo && !identity)
    return (
      <html lang="en">
        <body>
          <main className="mx-auto max-w-lg space-y-5 px-6 py-24">
            <h1 className="text-3xl font-bold">HeartBeat</h1>
            {ready ? (
              <>
                {cookieStore.has(sessionCookie) && (
                  <p>Your session has ended or the database is unavailable.</p>
                )}
                <a
                  className="inline-block rounded-lg bg-rose-700 px-5 py-3 text-white"
                  href="/auth/login"
                >
                  Sign in with your staff account
                </a>
              </>
            ) : (
              <p>
                Setup incomplete. Ask the administrator to configure PostgreSQL, staff sign-in and
                the server secrets before opening HeartBeat.
              </p>
            )}
          </main>
        </body>
      </html>
    );
  const [nav, role] = await Promise.all([loadShellNav(), devRole()]);
  // Collapsed to the icon rail unless the reader chose otherwise.
  const sidebarExpanded = cookieStore.get(SIDEBAR_COOKIE)?.value === 'expanded';

  const light = cookieStore.get('haemos_theme')?.value === 'light';
  return (
    <html lang="en" className={light ? 'light' : ''}>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <KineticGrid globalColor="graphite">
          <ScanFinderProvider>
            {demo ? (
              <div className="bg-amber-100 px-3 py-2 text-center text-xs font-semibold text-amber-950">
                Read-only demo · Fictional records · Do not enter personal data or use for clinical
                decisions
              </div>
            ) : local ? (
              <IdentityBand
                displayName={identity?.displayName ?? null}
                roleKey={role}
                facility={identity?.facility?.name ?? null}
              />
            ) : (
              <form
                action="/auth/logout"
                method="post"
                className="flex justify-end gap-4 p-2 text-sm"
              >
                <span>{identity?.displayName}</span>
                <button type="submit">Sign out</button>
              </form>
            )}

            <AppShell nav={{ ...nav, light }} initiallyExpanded={sidebarExpanded}>
              {children}
            </AppShell>
            <ScanFab />
          </ScanFinderProvider>
        </KineticGrid>
      </body>
    </html>
  );
}
