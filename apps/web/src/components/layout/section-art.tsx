'use client';

import { useCallback } from 'react';
import { usePathname } from 'next/navigation';
import {
  Boxes,
  ChartColumn,
  ClipboardList,
  Clock,
  Droplet,
  HeartPulse,
  Package,
  TestTubes,
  Thermometer,
} from 'lucide-react';
import { BloodBagIcon } from '@/components/ui/blood-bag-icon';
import { makeModel } from './section-model';
import { useFloatingModel } from './use-floating-model';

const scenes = {
  donors: ['donor', HeartPulse],
  donations: ['collection', BloodBagIcon],
  lab: ['sample', TestTubes],
  inventory: ['stock', Boxes],
  'inventory/counts': ['count', ClipboardList],
  'inventory/receive': ['delivery', Package],
  requests: ['request', ClipboardList],
  'cold-chain': ['temperature', Thermometer],
  'cold-chain/excursions': ['excursion', Thermometer],
  planning: ['planning', ChartColumn],
  'planning/stock': ['stock-gap', ChartColumn],
  'planning/expiry': ['expiry', Clock],
  'planning/loss': ['loss', Droplet],
  'planning/forecast': ['forecast', ChartColumn],
  'planning/plan': ['plan', Package],
  'planning/report': ['report', ClipboardList],
} as const;

function findScene(pathname: string) {
  const [section, detail] = pathname.slice(1).split('/');
  return (
    Object.entries(scenes).find(([path]) => path === section + '/' + detail)?.[1] ??
    Object.entries(scenes).find(([path]) => path === section)?.[1]
  );
}

function Miniature({ scene }: { scene: NonNullable<ReturnType<typeof findScene>> }) {
  const [model, Icon] = scene;
  const create = useCallback((gl: WebGLRenderingContext) => makeModel(gl, model), [model]);
  const { ref, ready } = useFloatingModel(create);
  return (
    <div className="section-art" data-model={model} aria-hidden="true">
      {!ready && <Icon className="absolute size-1/2 text-primary" />}
      <canvas ref={ref} width={256} height={256} />
    </div>
  );
}

export function SectionArt() {
  const scene = findScene(usePathname());
  return scene ? <Miniature key={scene[0]} scene={scene} /> : null;
}
