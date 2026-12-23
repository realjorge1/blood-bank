'use client';

import { ArrowRightIcon, ScanLineIcon, ScanTextIcon, SearchIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  type FormEvent,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { StateBadge } from '@/components/domain/state-badge';
import { SCAN_ACCEPTED_EVENT } from '@/components/ui/kinetic-grid';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { IDENTIFIER_KIND_LABELS } from '@/lib/domain/identifiers';
import {
  LOCAL_SCAN_SCOPE_SELECTOR,
  type ScanRejection,
  useBarcodeScanner,
} from '@/lib/hooks/use-barcode-scanner';
import { type ScanDestination, scanDestination } from '@/lib/scan-destination';
import { cn } from '@/lib/utils';

/**
 * Scan anything, from any screen, to open it.
 *
 * The bench works with a scanner in one hand. Reading a label should put that
 * unit, donor or request on screen without a menu in between, so a
 * keyboard-wedge scan is caught wherever focus is and routed by what was
 * scanned. The same lookup opens on Ctrl K (or "/") for a typed identifier.
 *
 * What it will not do:
 *
 *  - Open a misread label. Every value goes through `resolveScan`, so a failed
 *    check character or a value that fits two kinds is refused in words and
 *    nothing is opened. Free text is offered as a search, but a value that
 *    LOOKS like an identifier and fails its check is not — a substring search
 *    on a misread number is a second way to land on the wrong unit.
 *  - Take a scan meant for a field. Inside `[data-scan-scope="local"]` this
 *    listener stands down, so a scan into an issue window stays there.
 *
 * A successful scan also sends a ripple through the background grid from this
 * control. That is decoration — the navigation is the confirmation — and it is
 * skipped under reduced motion along with the rest of the grid's movement.
 */

interface SearchOption {
  readonly href: string;
  readonly label: string;
}

/** Free-text fallbacks, most likely first. */
function searchOptions(query: string): readonly SearchOption[] {
  const q = query.trim();
  if (q.length < 2) return [];

  const inventory = {
    href: `/inventory?q=${encodeURIComponent(q)}`,
    label: `Search inventory for “${q}”`,
  };
  const donors = { href: `/donors?q=${encodeURIComponent(q)}`, label: `Search donors for “${q}”` };

  // A fragment with digits is most likely part of a unit or donation number;
  // letters alone are most likely a name.
  return /\d/.test(q) ? [inventory, donors] : [donors, inventory];
}

interface ScanFinderContextValue {
  /** Open the lookup. `origin` is where an accepted scan's ripple starts. */
  readonly open: (origin: HTMLElement | null) => void;
}

const ScanFinderContext = createContext<ScanFinderContextValue | null>(null);

export function useScanFinder(): ScanFinderContextValue {
  const context = useContext(ScanFinderContext);
  if (context === null) {
    throw new Error('useScanFinder must be used inside <ScanFinderProvider>.');
  }
  return context;
}

/**
 * Mount once, around the whole app. Owns the screen-wide scanner, the
 * keyboard shortcuts and the dialog; triggers anywhere below open it.
 */
export function ScanFinderProvider({ children }: { readonly children?: ReactNode }) {
  const router = useRouter();
  const originRef = useRef<HTMLElement | null>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scanRejection, setScanRejection] = useState<ScanRejection | null>(null);

  const context = useMemo<ScanFinderContextValue>(
    () => ({
      open: (origin) => {
        originRef.current = origin;
        setOpen(true);
      },
    }),
    [],
  );

  const go = useCallback(
    (href: string) => {
      setOpen(false);
      setQuery('');
      setScanRejection(null);

      // The ripple starts from whatever opened the lookup; for a scan that
      // arrived with nothing open, from the floating scan button.
      const origin = originRef.current ?? document.querySelector('[data-scan-fab]');
      originRef.current = null;
      const rect = origin?.getBoundingClientRect();
      window.dispatchEvent(
        new CustomEvent(SCAN_ACCEPTED_EVENT, {
          detail:
            rect === undefined
              ? { x: window.innerWidth / 2, y: window.innerHeight / 2 }
              : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        }),
      );

      router.push(href);
    },
    [router],
  );

  // --- A scan from anywhere ------------------------------------------------
  const onScan = useCallback(
    (value: string) => {
      const destination = scanDestination(value);
      if (destination.ok) {
        go(destination.href);
        return;
      }
      // Valid, but no screen opens it: say so in the dialog rather than
      // dropping the scan on the floor.
      setScanRejection({ code: destination.code, message: destination.message, raw: value });
      setQuery('');
      setOpen(true);
    },
    [go],
  );

  const onReject = useCallback((rejection: ScanRejection) => {
    // A refused scan must be seen. Opening the dialog over the current screen
    // is the loudest thing available that does not lose the reader's place.
    setScanRejection(rejection);
    setQuery('');
    setOpen(true);
  }, []);

  useBarcodeScanner({
    expect: 'any',
    onScan,
    onReject,
    enabled: !open,
    ignoreWithin: LOCAL_SCAN_SCOPE_SELECTOR,
  });

  // --- Ctrl K, ⌘K and "/" ------------------------------------------------------
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setOpen(true);
        return;
      }

      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target;
        const typing =
          target instanceof HTMLElement &&
          (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
        if (!typing) {
          event.preventDefault();
          setOpen(true);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // --- Typed lookup -----------------------------------------------------------
  const trimmed = query.trim();
  const destination: ScanDestination | null = trimmed === '' ? null : scanDestination(trimmed);
  const isFreeText =
    destination !== null && !destination.ok && destination.code === 'UNRECOGNISED_IDENTIFIER';
  const options = isFreeText ? searchOptions(trimmed) : [];

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (destination?.ok === true) {
      go(destination.href);
      return;
    }
    const [first] = options;
    if (first !== undefined) go(first.href);
  }

  function onOpenChange(next: boolean): void {
    setOpen(next);
    if (!next) {
      setQuery('');
      setScanRejection(null);
      originRef.current = null;
    }
  }

  return (
    <ScanFinderContext.Provider value={context}>
      {children}

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ScanLineIcon className="size-4 text-primary" aria-hidden="true" />
              Scan or find
            </DialogTitle>
            <DialogDescription>
              Scan a label on any screen, at any time, to open it. Or type an identifier here.
            </DialogDescription>
          </DialogHeader>

          {scanRejection !== null && (
            <div
              role="alert"
              className={cn(
                'space-y-2 rounded-lg border p-3',
                scanRejection.code === 'NO_SCREEN_FOR_KIND'
                  ? 'border-caution/30 bg-caution/5'
                  : 'border-blocked/30 bg-blocked/5',
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                {scanRejection.code === 'NO_SCREEN_FOR_KIND' ? (
                  <StateBadge tone="caution">No screen</StateBadge>
                ) : (
                  <StateBadge tone="blocked">Scan refused</StateBadge>
                )}
                <span className="font-mono text-xs break-all text-muted-foreground">
                  {scanRejection.raw}
                </span>
              </div>
              <p className="text-sm text-foreground">{scanRejection.message}</p>
            </div>
          )}

          <form onSubmit={onSubmit} className="space-y-3">
            <label htmlFor="scan-finder-input" className="sr-only">
              Identifier or search text
            </label>
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="scan-finder-input"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                placeholder="Unit label, donor card, request or donation number"
                className="pl-9 font-mono"
              />
            </div>

            <div aria-live="polite" className="min-h-10">
              {destination === null ? (
                <p className="text-xs text-muted-foreground">
                  Opens a blood unit, donor, request, or every unit from a donation. A unit or
                  donation number is checked against its check character before anything opens.
                </p>
              ) : destination.ok ? (
                <button
                  type="submit"
                  className="flex w-full items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-left transition-colors hover:bg-primary/10 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <StateBadge tone="cleared">Recognised</StateBadge>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-foreground">{destination.label}</span>
                    <span className="block font-mono text-xs break-all text-muted-foreground">
                      {IDENTIFIER_KIND_LABELS[destination.kind]} · {destination.value}
                    </span>
                  </span>
                  <ArrowRightIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                </button>
              ) : isFreeText ? (
                <ul className="space-y-1.5">
                  {options.map((option, index) => (
                    <li key={option.href}>
                      <button
                        type={index === 0 ? 'submit' : 'button'}
                        onClick={
                          index === 0
                            ? undefined
                            : () => {
                                go(option.href);
                              }
                        }
                        className="flex w-full items-center gap-3 rounded-lg border border-border p-2.5 text-left text-sm transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        <SearchIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {index === 0 && (
                          <kbd className="rounded border border-border bg-muted/60 px-1.5 font-mono text-caption text-muted-foreground">
                            Enter
                          </kbd>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="space-y-2">
                  {destination.valid ? (
                    <StateBadge tone="caution">No screen</StateBadge>
                  ) : (
                    <StateBadge tone="blocked">Refused</StateBadge>
                  )}
                  <p className="text-sm text-foreground">{destination.message}</p>
                </div>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </ScanFinderContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Triggers. Any number of them may open the one lookup; the provider owns the
// listeners, so a scan is handled exactly once however many are on screen.
// ---------------------------------------------------------------------------

/** The search box at the top of the sidebar. */
export function ScanSearchTrigger({ collapsed = false }: { readonly collapsed?: boolean }) {
  const { open } = useScanFinder();
  const ref = useRef<HTMLButtonElement>(null);

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => {
        open(ref.current);
      }}
      title={collapsed ? 'Scan or find (Ctrl K)' : undefined}
      className={cn(
        'flex h-10 w-full items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.03] text-sm text-muted-foreground transition-colors hover:border-white/[0.12] hover:bg-white/[0.05] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
        collapsed ? 'justify-center px-0' : 'px-3',
      )}
    >
      <SearchIcon className="size-4 shrink-0 text-sidebar-icon" aria-hidden="true" />
      <span className={cn('flex-1 text-left', collapsed && 'sr-only')}>Scan or find</span>
      {!collapsed && (
        <span aria-hidden="true" className="flex gap-1">
          <kbd className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-caption">
            Ctrl
          </kbd>
          <kbd className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-caption">
            K
          </kbd>
        </span>
      )}
    </button>
  );
}

/**
 * The fixed scanner sits beside the desktop toolbar or in the centre of
 * the mobile shortcuts. Keeping one button preserves the focus return target.
 */
export function ScanFab() {
  const { open } = useScanFinder();
  const ref = useRef<HTMLButtonElement>(null);

  return (
    <button
      ref={ref}
      type="button"
      data-scan-fab=""
      aria-label="Scan or find"
      title="Scan or find (Ctrl K)"
      onClick={() => {
        open(ref.current);
      }}
      className="fixed right-5 bottom-5 z-40 flex size-14 items-center justify-center rounded-full border border-white/[0.1] bg-popover/80 text-foreground shadow-[0_8px_30px_-6px_rgba(0,0,0,0.7),inset_0_1px_0_0_rgba(255,255,255,0.06)] backdrop-blur-md transition-[transform,border-color] hover:scale-[1.04] hover:border-primary/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <ScanTextIcon className="size-6" aria-hidden="true" />
    </button>
  );
}
