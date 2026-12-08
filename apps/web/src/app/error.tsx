'use client';

import { GaugeIcon, RotateCwIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';

/**
 * A screen failed to render.
 *
 * Like every refusal in this app it says what is wrong and what to do. It does
 * not show the error's message: in production a server error arrives as a
 * generic message plus a digest, and the digest is what support needs to find
 * the server log. Nothing is logged from here — `console` bypasses the PHI
 * redaction in the logger, which is why it is a lint error.
 *
 * It does not claim "nothing was changed". Drawing a screen only reads, but
 * the person may have submitted a form just before it failed, and that write
 * either committed or did not. The honest instruction is to check the record
 * before doing it again.
 */
export default function ErrorPage({
  error,
  retry,
}: {
  readonly error: unknown;
  readonly retry: () => void;
}) {
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string'
      ? error.digest
      : null;

  return (
    <div className="container mx-auto px-4 py-12 lg:py-20">
      <div
        role="alert"
        className="relative mx-auto max-w-xl rounded-xl border border-blocked/40 bg-card p-6"
      >
        <p className="text-xs text-muted-foreground">Screen error</p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight">This screen failed to load</h1>

        <p className="mt-3 text-sm text-muted-foreground">
          Loading a screen changes nothing. If you had just submitted something, it either completed
          or it did not: open the record and check before doing it again. Try again; if it fails a
          second time, note the reference below and report it — do not act on anything this screen
          showed before it failed. The API being unreachable looks like this too.
        </p>

        {digest !== null && (
          <p className="mt-4 font-mono text-xs text-muted-foreground">
            Reference <span className="text-foreground">{digest}</span>
          </p>
        )}

        <div className="mt-5 flex flex-wrap gap-3">
          <Button onClick={retry}>
            <RotateCwIcon className="size-4" />
            Try again
          </Button>
          <Button variant="outline" asChild>
            <Link href="/">
              <GaugeIcon className="size-4" />
              Overview
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
