import { PlanningScreen } from './screen';
export default function PlanningPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>;
}) {
  return <PlanningScreen searchParams={searchParams} />;
}
