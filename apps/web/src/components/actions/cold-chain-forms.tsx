'use client';

import { ThermometerIcon } from 'lucide-react';

import { closeExcursion, dispositionUnit, recordReading } from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';

type Option = { readonly value: string; readonly label: string };

/**
 * A manual reading. An out-of-range value opens an excursion and holds every
 * unit in the device — the server does that in the same transaction.
 */
export function ReadingForm({ locationId }: { readonly locationId: string }) {
  return (
    <Disclosure
      summary={
        <>
          <ThermometerIcon className="size-4 text-primary" aria-hidden="true" />
          Record a reading
        </>
      }
    >
      <ActionForm action={recordReading} hidden={{ locationId }} submitLabel="Record reading">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="temperatureC" label="Temperature (°C)" inputMode="decimal" required />
          <Field name="recordedAt" label="Taken at" type="datetime-local" hint="Empty: now." />
        </div>
      </ActionForm>
    </Disclosure>
  );
}

/**
 * What happens to one exposed unit. A person decides — nothing is retained
 * or discarded automatically — and the decision is theirs on the record.
 */
export function DispositionForm({
  excursionId,
  unitId,
  quarantineStores,
}: {
  readonly excursionId: string;
  readonly unitId: string;
  readonly quarantineStores: readonly Option[];
}) {
  return (
    <ActionForm
      action={dispositionUnit}
      hidden={{ excursionId, unitId }}
      submitLabel="Record disposition"
      variant="outline"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <ChoiceField
          name="disposition"
          label="Decision"
          options={[
            { value: 'retained', label: 'Retain — exposure within tolerance' },
            { value: 'quarantined_pending_test', label: 'Quarantine pending assessment' },
            { value: 'discarded', label: 'Discard' },
          ]}
          placeholder="Choose"
          required
        />
        <ChoiceField
          name="quarantineLocationId"
          label="If quarantined: store"
          options={quarantineStores}
          placeholder="—"
        />
      </div>
      <TextField name="reason" label="Basis for the decision" required minLength={10} />
    </ActionForm>
  );
}

export function CloseExcursionForm({ excursionId }: { readonly excursionId: string }) {
  return (
    <ActionForm action={closeExcursion} hidden={{ excursionId }} submitLabel="Close excursion">
      <TextField name="rootCause" label="Root cause" required minLength={10} />
      <TextField name="correctiveAction" label="Corrective action" required minLength={5} />
      <p className="text-xs text-muted-foreground">
        Refused until every exposed unit has a disposition.
      </p>
    </ActionForm>
  );
}
