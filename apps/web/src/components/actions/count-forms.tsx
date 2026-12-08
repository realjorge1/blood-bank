'use client';

import { ClipboardCheckIcon, ClipboardListIcon, ScanLineIcon, XCircleIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { StateBadge } from '@/components/domain/state-badge';
import {
  abandonStockCount,
  completeStockCount,
  reconcileStockCount,
  scanIntoCount,
  startStockCount,
} from '@/lib/data/actions';
import { countOutcomeState } from '@/lib/presentation';

import {
  ActionForm,
  ChoiceField,
  Disclosure,
  Field,
  TextField,
  useActionOutcome,
} from './action-form';

type Option = { readonly value: string; readonly label: string };

export function StartCountForm({ scopes }: { readonly scopes: readonly Option[] }) {
  return (
    <ActionForm
      action={startStockCount}
      submitLabel={
        <>
          <ClipboardListIcon className="size-4" aria-hidden="true" />
          Start count
        </>
      }
    >
      <ChoiceField
        name="scopeLocationId"
        label="What to count"
        options={[{ value: 'all', label: 'The whole facility' }, ...scopes]}
        className="max-w-md"
      />
      <p className="text-xs text-muted-foreground">
        Everyone counting scans into the same count, so only one runs at a time. A narrower area is
        quicker; the whole facility also finds bags whose location is already unknown.
      </p>
    </ActionForm>
  );
}

function ScanFields({ locations }: { readonly locations: readonly Option[] }) {
  const outcome = useActionOutcome();
  const [scanned, setScanned] = useState('');
  const [note, setNote] = useState('');
  const [locationId, setLocationId] = useState(locations[0]?.value ?? '');
  const scanRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const seen = useRef(outcome);

  // The server asks for a note before it records a variance. Until then the
  // scanned value stays in its field, so pressing record again re-sends it.
  const needsNote = outcome.status === 'error' && outcome.code === 'COUNT_VARIANCE_UNEXPLAINED';

  useEffect(() => {
    if (outcome === seen.current) return;
    seen.current = outcome;
    if (outcome.status === 'ok') {
      // Recorded: ready for the next bag.
      setScanned('');
      setNote('');
      scanRef.current?.focus();
    } else if (needsNote) {
      noteRef.current?.focus();
    } else if (outcome.status === 'error') {
      // A misread or a repeat: select it so the next scan replaces it.
      scanRef.current?.select();
    }
  }, [outcome, needsNote]);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <ChoiceField
          name="locationId"
          label="Where you are counting"
          options={locations}
          value={locationId}
          onChange={(e) => {
            setLocationId(e.target.value);
          }}
          required
        />
        <Field
          ref={scanRef}
          name="scanned"
          label="Scan a bag"
          value={scanned}
          onChange={(e) => {
            setScanned(e.target.value);
          }}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          required
          className="font-mono"
          hint="A barcode reader sends the number and presses Enter for you."
        />
      </div>
      <TextField
        ref={noteRef}
        name="note"
        label={needsNote ? 'What you see — required before this is recorded' : 'What you see'}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
        }}
        onKeyDown={(e) => {
          // Keyboard and scanner only (NFR-28): Enter records, Shift+Enter is a new line.
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        required={needsNote}
        minLength={needsNote ? 10 : undefined}
        hint="Needed for anything but a clean match: where the bag was, its condition, its label."
      />
    </div>
  );
}

/**
 * The bench screen. Scanned values stay inside this block: the app-wide
 * scan finder stands down within `data-scan-scope="local"`, so a bag scanned
 * here is counted rather than opened.
 */
export function ScanStation({
  countId,
  locations,
}: {
  readonly countId: string;
  readonly locations: readonly Option[];
}) {
  return (
    <div data-scan-scope="local">
      <ActionForm
        action={scanIntoCount}
        hidden={{ countId }}
        submitLabel={
          <>
            <ScanLineIcon className="size-4" aria-hidden="true" />
            Record scan
          </>
        }
        render={(data) => {
          const result = data as { outcome: string; requiredAction: string | null };
          const state = countOutcomeState(result.outcome);
          return (
            <div className="space-y-2">
              <StateBadge tone={state.tone} size="md">
                {state.label}
              </StateBadge>
              {result.requiredAction !== null && (
                <p
                  role="alert"
                  className="rounded-lg border border-caution/30 bg-caution/[0.06] px-3 py-2 text-sm text-foreground"
                >
                  <span className="text-xs text-muted-foreground">With the bag&nbsp;</span>
                  <span className="text-caution">{result.requiredAction}</span>
                </p>
              )}
            </div>
          );
        }}
      >
        <ScanFields locations={locations} />
      </ActionForm>
    </div>
  );
}

export function CompleteCountForm({
  countId,
  outstanding,
}: {
  readonly countId: string;
  /** Bags the record places in the area that have not been scanned. */
  readonly outstanding: number;
}) {
  return (
    <ActionForm
      action={completeStockCount}
      hidden={{ countId }}
      submitLabel={
        <>
          <ClipboardCheckIcon className="size-4" aria-hidden="true" />
          Complete count
        </>
      }
      variant={outstanding > 0 ? 'outline' : 'default'}
    >
      {outstanding > 0 ? (
        <>
          <p className="text-sm text-caution">
            {outstanding} bag{outstanding === 1 ? '' : 's'} the record places here{' '}
            {outstanding === 1 ? 'has' : 'have'} not been scanned. Look for{' '}
            {outstanding === 1 ? 'it' : 'them'} first. Completing now withdraws each from issuable
            stock into quarantine, location unknown, until found — and opens a quality review.
          </p>
          <TextField
            name="missingNote"
            label="Where you looked"
            required
            minLength={10}
            hint="Recorded on every bag not found, and read by whoever reconciles the count."
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Every bag the record places here has been scanned.
        </p>
      )}
    </ActionForm>
  );
}

export function ReconcileCountForm({
  countId,
  reference,
}: {
  readonly countId: string;
  readonly reference: string;
}) {
  return (
    <ActionForm
      action={reconcileStockCount}
      hidden={{ countId }}
      submitLabel={`Reconcile ${reference}`}
    >
      <TextField
        name="reason"
        label="Reconciliation note"
        required
        minLength={10}
        hint="What the variance was, what was done about it, and why the count can close."
      />
    </ActionForm>
  );
}

export function AbandonCountForm({
  countId,
  reference,
}: {
  readonly countId: string;
  readonly reference: string;
}) {
  return (
    <Disclosure
      summary={
        <>
          <XCircleIcon className="size-4" aria-hidden="true" />
          Abandon this count…
        </>
      }
    >
      <ActionForm
        action={abandonStockCount}
        hidden={{ countId }}
        submitLabel={`Abandon ${reference}`}
        variant="destructive"
      >
        <p className="text-sm text-muted-foreground">
          Nothing is withdrawn and no unit changes. Every line already scanned is kept.
        </p>
        <TextField name="reason" label="Why" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}
