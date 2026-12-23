import Link from 'next/link';
import { SectionArt } from '@/components/layout/section-art';
import { apiGet } from '@/lib/data/api';
import { demo } from '@/lib/data/runtime';
import { can, me } from '@/lib/data/gateway';
import type { Snapshot } from '@/lib/planning';
import { Planning } from './planning';

import { views } from './sections';
export async function PlanningScreen({
  section = '',
  searchParams,
}: {
  section?: string;
  searchParams: Promise<{ days?: string }>;
}) {
  const who = await me();
  if (!can(who, 'inventory:read') || !can(who, 'unit:read'))
    return <p>Planning requires inventory and unit access.</p>;
  const requested = Number((await searchParams).days);
  const days = [7, 30, 90, 365].includes(requested) ? requested : 30;
  const data = await apiGet<Snapshot>('/inventory/planning?days=' + String(days));
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap justify-between items-center gap-4">
        <div className="illustrated-title">
          <SectionArt />
          <h1 className="text-3xl font-medium tracking-tight">
            {views.find(([key]) => key === section)?.[1] ?? 'Planning & reports'}
          </h1>
          <p className="text-sm text-muted-foreground">
            Shelf snapshot · {new Date(data.cutoff).toUTCString()}
          </p>
        </div>
        <nav aria-label="Reporting period" className="surface flex p-1">
          {[7, 30, 90, 365].map((d) => (
            <Link
              key={d}
              href={'?days=' + String(d)}
              aria-current={days === d ? 'page' : undefined}
              className={
                'rounded-lg px-3 py-2 text-sm ' +
                (days === d ? 'bg-foreground text-background' : '')
              }
            >
              {d}d
            </Link>
          ))}
        </nav>
      </header>
      <Planning
        readOnly={demo}
        data={data}
        days={days}
        section={section}
        manage={can(who, 'facility:threshold:manage')}
        key={who.userId + String(days) + section}
      />
    </div>
  );
}
