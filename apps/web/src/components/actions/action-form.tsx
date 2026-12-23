'use client';

import { ChevronDownIcon, CircleAlertIcon, CircleCheckIcon, LoaderCircleIcon } from 'lucide-react';
import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useFormStatus } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import type { ActionState } from '@/lib/data/actions';
import { cn } from '@/lib/utils';

/**
 * The form every act in the app is made through.
 *
 * - It posts to a server action, which posts to the API. Nothing is decided
 *   here: the server re-checks every gate at the moment of the write.
 * - It carries a fresh idempotency key, so a double-click or a retry after a
 *   dropped connection does not act twice. A new key is minted after each
 *   success, because the next submission is a new act.
 * - It shows the outcome in words. A refusal shows what is wrong AND what to
 *   do, every finding the server gave, and the field each problem belongs
 *   to — as `role="alert"`, because the person may be looking at the bag.
 */

export type ServerAction = (state: ActionState, form: FormData) => Promise<ActionState>;

const IDLE: ActionState = { status: 'idle' };

const FormStateContext = createContext<ActionState>(IDLE);

function SubmitButton({
  label,
  variant,
}: {
  readonly label: ReactNode;
  readonly variant: 'default' | 'outline' | 'destructive' | 'secondary';
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending} aria-disabled={pending}>
      {pending && (
        <LoaderCircleIcon className="size-4 motion-safe:animate-spin" aria-hidden="true" />
      )}
      {label}
    </Button>
  );
}

export function Outcome({ state }: { readonly state: ActionState }) {
  if (state.status === 'idle') return null;

  if (state.status === 'ok') {
    return (
      <p
        role="status"
        className="flex items-start gap-2 rounded-lg border border-cleared/25 bg-cleared/[0.06] px-3 py-2 text-sm text-foreground"
      >
        <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-cleared" aria-hidden="true" />
        <span>
          <span className="sr-only">Done: </span>
          {state.message}
        </span>
      </p>
    );
  }

  const fieldEntries = Object.entries(state.fieldErrors);
  return (
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-blocked/30 bg-blocked/[0.06] px-3 py-2.5 text-sm"
    >
      <p className="flex items-start gap-2 text-foreground">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-blocked" aria-hidden="true" />
        <span>
          <span className="sr-only">Refused: </span>
          {state.message}
        </span>
      </p>
      {state.findings.length > 0 && (
        <ul className="space-y-1.5 pl-6">
          {state.findings.map((finding) => (
            <li key={`${finding.code}:${finding.reason}`}>
              <span className="text-foreground">{finding.reason}</span>{' '}
              <span className="text-caution">{finding.requiredAction}</span>
            </li>
          ))}
        </ul>
      )}
      {state.findings.length === 0 && state.requiredAction !== null && (
        <p className="pl-6">
          <span className="text-xs text-muted-foreground">Required action&nbsp;</span>
          <span className="text-caution">{state.requiredAction}</span>
        </p>
      )}
      {state.records.length > 0 && (
        <ul className="space-y-1 pl-6">
          {state.records.map((record) => (
            <li key={record.href}>
              {/* New tab: the half-filled form stays here while it is checked. */}
              <a
                href={record.href}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-xs text-foreground underline underline-offset-2 hover:text-primary"
              >
                {record.label}
              </a>
            </li>
          ))}
        </ul>
      )}
      {fieldEntries.length > 0 && (
        <ul className="pl-6 text-xs text-muted-foreground">
          {fieldEntries.map(([field, messages]) => (
            <li key={field}>
              <span className="font-mono">{field}</span>: {messages.join('; ')}
            </li>
          ))}
        </ul>
      )}
      <p className="pl-6 font-mono text-caption text-muted-foreground">{state.code}</p>
    </div>
  );
}

export function ActionForm({
  action,
  submitLabel,
  hidden = {},
  children,
  variant = 'default',
  className,
  render,
}: {
  readonly action: ServerAction;
  readonly submitLabel: ReactNode;
  /** Ids the act is about. Sent with the form, never typed by a person. */
  readonly hidden?: Readonly<Record<string, string>>;
  readonly children?: ReactNode;
  readonly variant?: 'default' | 'outline' | 'destructive' | 'secondary';
  readonly className?: string;
  /** Renders what a successful act returned, e.g. a label to print. */
  readonly render?: (data: unknown) => ReactNode;
}) {
  const [state, formAction] = useActionState(action, IDLE);
  // Minted in the browser after hydration: a key rendered on the server would
  // be shared by every tab that loaded the page.
  const [key, setKey] = useState('');
  const seen = useRef(state);
  useEffect(() => {
    if (key === '') {
      setKey(crypto.randomUUID());
      return;
    }
    // A new key after each success, once: the next submission is a new act.
    if (state !== seen.current) {
      seen.current = state;
      if (state.status === 'ok') setKey(crypto.randomUUID());
    }
  }, [state, key]);

  return (
    <FormStateContext.Provider value={state}>
      <form action={formAction} className={cn('space-y-3', className)}>
        <input type="hidden" name="_key" value={key} />
        {Object.entries(hidden).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {children}
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton label={submitLabel} variant={variant} />
        </div>
        <Outcome state={state} />
        {state.status === 'ok' &&
          render !== undefined &&
          state.data !== undefined &&
          render(state.data)}
      </form>
    </FormStateContext.Provider>
  );
}

/**
 * The latest outcome of the enclosing ActionForm, for fields that must react
 * to it — a scan field that clears after a recorded scan and keeps its value
 * after a refusal. Read it; never act on it as a decision.
 */
export function useActionOutcome(): ActionState {
  return useContext(FormStateContext);
}

function errorsFor(state: ActionState, name: string): readonly string[] {
  if (state.status !== 'error') return [];
  return state.fieldErrors[name] ?? [];
}

/** A labelled input whose server-side field errors appear beneath it. */
export function Field({
  name,
  label,
  hint,
  className,
  ...input
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly className?: string;
} & Omit<React.ComponentProps<'input'>, 'name'>) {
  const state = useContext(FormStateContext);
  const errors = errorsFor(state, name);
  // useId, not the name: two forms on one page share field names, and a
  // label that points at another form's field is a wrong label.
  const id = useId();
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        aria-invalid={errors.length > 0}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        {...input}
      />
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {errors.map((e) => (
        <p key={e} className="text-xs text-blocked">
          {e}
        </p>
      ))}
    </div>
  );
}

export function ChoiceField({
  name,
  label,
  options,
  placeholder,
  className,
  ...select
}: {
  readonly name: string;
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly placeholder?: string;
  readonly className?: string;
} & Omit<React.ComponentProps<'select'>, 'name'>) {
  const state = useContext(FormStateContext);
  const errors = errorsFor(state, name);
  // useId, not the name: two forms on one page share field names, and a
  // label that points at another form's field is a wrong label.
  const id = useId();
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} name={name} aria-invalid={errors.length > 0} {...select}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      {errors.map((e) => (
        <p key={e} className="text-xs text-blocked">
          {e}
        </p>
      ))}
    </div>
  );
}

export function TextField({
  name,
  label,
  hint,
  className,
  ...area
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly className?: string;
} & Omit<React.ComponentProps<'textarea'>, 'name'>) {
  const state = useContext(FormStateContext);
  const errors = errorsFor(state, name);
  // useId, not the name: two forms on one page share field names, and a
  // label that points at another form's field is a wrong label.
  const id = useId();
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        name={name}
        rows={2}
        aria-invalid={errors.length > 0}
        className="w-full rounded-xl border border-white/8 bg-white/3 px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        {...area}
      />
      {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
      {errors.map((e) => (
        <p key={e} className="text-xs text-blocked">
          {e}
        </p>
      ))}
    </div>
  );
}

/**
 * A section that opens to reveal a form. Native <details>, so it works by
 * keyboard and without JavaScript, and a closed form takes no room.
 */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  className,
}: {
  readonly summary: ReactNode;
  readonly children: ReactNode;
  readonly defaultOpen?: boolean;
  readonly className?: string;
}) {
  return (
    <details
      open={defaultOpen}
      className={cn(
        'group surface rounded-xl border border-border [&_summary::-webkit-details-marker]:hidden',
        className,
      )}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
        <span className="flex items-center gap-2">{summary}</span>
        <ChevronDownIcon
          className="size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-border px-4 py-4">{children}</div>
    </details>
  );
}
