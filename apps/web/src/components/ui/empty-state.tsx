import { InboxIcon } from 'lucide-react';
import type * as React from 'react';

/**
 * An empty list says WHY it is empty.
 *
 * "No results" leaves the reader unsure whether they filtered everything out
 * or whether the shelf is genuinely bare — and on an inventory screen those
 * two have very different consequences.
 */
export function EmptyState({
  title,
  description,
  icon: Icon = InboxIcon,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly icon?: React.ComponentType<{ className?: string }>;
  readonly action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 px-6 py-12 text-center">
      <Icon className="mb-3 size-6 text-muted-foreground" />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-md text-xs text-muted-foreground">{description}</p>
      {action !== undefined && <div className="mt-4">{action}</div>}
    </div>
  );
}
