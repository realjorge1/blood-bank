'use client';
import { BellIcon, SunIcon, MoonIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';

export type AlertItem = { label: string; href: string; count: number };
export function Controls({ alerts, light }: { alerts: AlertItem[] | undefined; light: boolean }) {
  const [day, setDay] = useState(light);
  const [open, setOpen] = useState(false);
  const active = alerts?.filter((item) => item.count > 0);
  return (
    <div className="flex shrink-0 items-center rounded-2xl border border-border bg-popover/80 p-0.5 shadow-sm [&>button]:grid [&>button]:size-11 [&>button]:place-items-center [&>button]:rounded-xl lg:[&>button]:size-9">
      <button
        type="button"
        aria-label={day ? 'Use dark theme' : 'Use light theme'}
        className="rounded-md p-2 hover:bg-muted"
        onClick={() => {
          document.documentElement.classList.toggle('light', !day);
          document.cookie =
            'haemos_theme=' + (day ? 'dark' : 'light') + '; Path=/; Max-Age=31536000; SameSite=Lax';
          setDay(!day);
        }}
      >
        {day ? <MoonIcon size={18} /> : <SunIcon size={18} />}
      </button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger
          className="relative rounded-md p-2 hover:bg-muted"
          aria-label={
            'Notifications' +
            (active ? ' · ' + String(active.length) + ' active categories' : ' unavailable')
          }
        >
          <BellIcon size={18} />
          {!!active?.length && (
            <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />
          )}
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/40" />
          <Dialog.Content className="fixed right-3 top-20 z-[91] max-h-[75dvh] w-[min(24rem,92vw)] overflow-auto surface p-5">
            <Dialog.Title className="text-lg font-medium">Notifications</Dialog.Title>
            <Dialog.Description className="my-3 text-sm text-muted-foreground">
              Inventory alerts at the last page refresh
            </Dialog.Description>
            {active?.map((a) => (
              <Link
                key={a.href}
                className="flex items-center justify-between gap-2 border-t py-4 hover:underline"
                href={a.href}
                onClick={() => setOpen(false)}
              >
                {a.label}
                <strong>{a.count}</strong>
              </Link>
            ))}
            {active === undefined ? (
              <p>Inventory alerts unavailable</p>
            ) : active.length === 0 ? (
              <p>No current alerts</p>
            ) : null}
            <Dialog.Close className="mt-4 rounded-md border px-4 py-2">Close</Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
