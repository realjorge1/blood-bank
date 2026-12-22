import { notFound } from 'next/navigation';
import { views } from '../sections';
import { PlanningScreen } from '../screen';
export default async function SectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { section } = await params;
  if (!views.some(([key]) => key === section)) notFound();
  return <PlanningScreen section={section} searchParams={searchParams} />;
}
