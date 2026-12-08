import { ClipboardListIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/**
 * Requests, crossmatch, reservation and issue are module M6, not built yet.
 *
 * This screen says so instead of showing a list. An empty table here would
 * read as "no open requests", which at a blood bank is a statement about
 * patients — so the page names what is missing rather than implying nothing
 * is waiting.
 */
export function M6Placeholder({ requestNumber }: { readonly requestNumber?: string }) {
  return (
    <EmptyState
      icon={ClipboardListIcon}
      title={
        requestNumber === undefined
          ? 'Requests arrive with module M6'
          : `Request ${requestNumber} cannot be opened yet`
      }
      description={
        requestNumber === undefined
          ? 'Hospital requests, sample receipt, crossmatch, reservation and issue are module M6, built after inventory. Until then this screen holds no requests, and none are invented to fill it. Released stock is under Inventory.'
          : 'That is a valid request number, but requests are module M6 and are not built yet, so there is no record behind it here. Check the request on paper or in the system it came from.'
      }
      action={
        <Button variant="outline" asChild>
          <Link href="/inventory?status=available">See available stock</Link>
        </Button>
      }
    />
  );
}
