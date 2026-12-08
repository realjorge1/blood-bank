import { BoxesIcon, GaugeIcon, ScanLineIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';

/**
 * Nothing at this address.
 *
 * Reached two ways: a URL that matches no screen, and a screen that calls
 * `notFound()` because no record has the identifier it was given. The second
 * is the one that matters at a bench — a unit number typed into the address
 * bar with one character wrong. So the page says how to avoid that next time
 * (scan, which checks the check character first) rather than only "not found".
 */
export default function NotFound() {
  return (
    <div className="container mx-auto px-4 py-12 lg:py-20">
      <div className="relative mx-auto max-w-xl surface p-6">
        <p className="text-xs text-muted-foreground">404 · Not found</p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight">Nothing at this address</h1>

        <p className="mt-3 text-sm text-muted-foreground">
          No screen or record matches this address. If it holds an identifier you typed, compare it
          with the label character by character — or scan the label instead, which checks the check
          character before opening anything.
        </p>

        <div className="mt-5 flex flex-wrap gap-3">
          <Button asChild>
            <Link href="/inventory">
              <BoxesIcon className="size-4" />
              Open inventory
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/">
              <GaugeIcon className="size-4" />
              Overview
            </Link>
          </Button>
        </div>

        <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground">
          <ScanLineIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          Scan a label on any screen to open it, or press Ctrl K to type one.
        </p>
      </div>
    </div>
  );
}
