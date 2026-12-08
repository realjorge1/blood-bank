import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';

import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';

import { M6Placeholder } from '../m6-placeholder';

/**
 * A scanned request number lands here. It is not a 404: the number may be
 * perfectly valid, and "not found" would read as "no such request".
 */
export default async function RequestDetailPage({
  params,
}: {
  readonly params: Promise<{ requestNumber: string }>;
}) {
  const { requestNumber } = await params;
  const number = decodeURIComponent(requestNumber);
  return (
    <div className="container mx-auto px-4 pb-12">
      <Button variant="ghost" size="sm" asChild className="mb-4">
        <Link href="/requests">
          <ArrowLeftIcon className="size-4" />
          Back to requests
        </Link>
      </Button>
      <PageHeader eyebrow="Requests" title={number} />
      <M6Placeholder requestNumber={number} />
    </div>
  );
}
