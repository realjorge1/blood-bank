import { PageHeader } from '@/components/layout/page-header';

import { M6Placeholder } from './m6-placeholder';

export default function RequestsPage() {
  return (
    <div className="container mx-auto px-4 pb-12">
      <PageHeader eyebrow="Requests" title="Blood requests" />
      <M6Placeholder />
    </div>
  );
}
