import { ChevronDownIcon } from 'lucide-react';
import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A native `<select>`, styled.
 *
 * Deliberately not a Radix listbox. A filter control on a bench workstation
 * gets used with a keyboard, sometimes with a glove on, and sometimes by
 * someone driving the browser through assistive technology. The platform
 * control already works in all three cases and cannot drift out of sync with
 * the browser's own behaviour.
 */
function Select({ className, children, ...props }: React.ComponentProps<'select'>) {
  return (
    <div className="relative">
      <select
        data-slot="select"
        className={cn(
          'border-white/8 bg-white/3 h-10 w-full appearance-none rounded-xl border pl-3 pr-9 text-sm shadow-xs outline-none transition-[color,box-shadow]',
          'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
          'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

export { Select };
