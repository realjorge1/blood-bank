import { Slot } from '@radix-ui/react-slot';
import { type VariantProps, cva } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A neutral label chip.
 *
 * Note what is NOT here: there is no `success` / `warning` / `danger` variant.
 * Clinical state goes through `StateBadge`, which cannot be rendered without a
 * word and an icon. Keeping the two components separate is what stops someone
 * reaching for `<Badge variant="danger">` and shipping a refusal that a
 * red-green colour-blind reader cannot see.
 */
const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border px-1.5 py-0.5 text-caption font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-white/10 bg-white/6 text-foreground',
        outline: 'border-white/10 text-muted-foreground',
        muted: 'border-transparent bg-muted text-muted-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'span';

  return (
    <Comp data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
