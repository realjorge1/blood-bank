'use client';

import { PrinterIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';

/**
 * A label as the server issued it, ready for the printer. The barcode value
 * is exactly what the server returned — nothing added, nothing trimmed — and
 * the printed label must be scanned back before the gate accepts it.
 *
 * Shown as text in a monospace face: a real label printer driver (ZPL or
 * similar) replaces this, and until it does the eye-readable line is the
 * honest thing to show.
 */
export function PrintableLabel({
  barcode,
  eyeReadable,
  lines,
  warning,
}: {
  readonly barcode: string;
  readonly eyeReadable: string;
  readonly lines: readonly string[];
  readonly warning?: string;
}) {
  return (
    <div className="space-y-3 rounded-lg border border-white/10 bg-white/[0.03] p-4">
      <div className="mx-auto w-fit rounded-md border border-white/20 bg-white px-5 py-3 text-center text-black print:border-black">
        <p className="font-mono text-lg font-bold tracking-[0.15em]">{barcode}</p>
        <p className="font-mono text-xs">{eyeReadable}</p>
        {lines
          .filter((l) => l !== '')
          .map((line) => (
            <p key={line} className="text-xs uppercase">
              {line}
            </p>
          ))}
        {warning !== undefined && <p className="mt-1 text-xs font-bold uppercase">{warning}</p>}
      </div>
      <div className="flex justify-center">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            window.print();
          }}
        >
          <PrinterIcon className="size-4" aria-hidden="true" />
          Print
        </Button>
      </div>
    </div>
  );
}
