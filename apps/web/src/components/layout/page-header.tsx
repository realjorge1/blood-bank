import type * as React from 'react';

/**
 * A screen's title block.
 *
 * The section name already sits in the top bar's breadcrumb, so `eyebrow` is
 * kept for callers but no longer drawn twice; the title carries the screen.
 * Large and light, so the figures and states below it are what draw the eye.
 */
export function PageHeader({
  title,
  description,
  action,
}: {
  readonly eyebrow?: string;
  readonly title: string;
  readonly description?: string;
  readonly action?: React.ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-2.5">
        <h1 className="text-3xl font-normal tracking-tight text-foreground md:text-4xl">{title}</h1>
        {description !== undefined && (
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      {action}
    </header>
  );
}

export function SectionTitle({
  children,
  hint,
}: {
  readonly children: React.ReactNode;
  readonly hint?: string;
}) {
  return (
    <div className="mb-4 space-y-1">
      <h2 className="text-sm font-medium text-foreground">{children}</h2>
      {hint !== undefined && (
        <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/** A small mono label with a lit lead-in, for naming a panel. */
export function Kicker({ children }: { readonly children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-2 font-mono text-[10px] tracking-[0.2em] text-muted-foreground uppercase">
      <span className="h-px w-3 bg-primary/70" aria-hidden="true" />
      {children}
    </p>
  );
}
