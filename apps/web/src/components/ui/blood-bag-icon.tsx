import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A blood bag, drawn on lucide's 24-unit grid with its 2-unit round stroke so
 * it sits beside lucide icons as one family. lucide has no blood bag.
 *
 * The liquid is filled in the icon's own colour at low opacity: it is the
 * picture of a bag, not a gauge, and its level never moves with stock.
 */
export function BloodBagIcon({
  className,
  strokeWidth = 2,
  ...props
}: React.SVGProps<SVGSVGElement> & { readonly strokeWidth?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn('size-6', className)}
      {...props}
    >
      {/* Hanger */}
      <path d="M10 2.5h4" />
      <path d="M12 2.5V5" />
      {/* Liquid, under a moving surface */}
      <path
        d="M5.5 12.2c2.2-1.1 4.3 1.1 6.5 0s4.3-1.1 6.5 0V16a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3z"
        fill="currentColor"
        fillOpacity={0.28}
        stroke="none"
      />
      <path d="M5.5 12.2c2.2-1.1 4.3 1.1 6.5 0s4.3-1.1 6.5 0" />
      {/* Bag */}
      <rect x="5" y="5" width="14" height="14" rx="3.5" />
      {/* Line out */}
      <path d="M12 19v2.5" />
    </svg>
  );
}
