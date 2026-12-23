import { UserRoundCogIcon } from 'lucide-react';

import { setDevRole } from '@/lib/data/actions';

import { RoleSelect } from './role-select';

/**
 * The development identity band. On every screen, at the very top, while
 * login does not exist.
 *
 * It says plainly who the app is acting as, and lets a developer switch, so a
 * unit can be taken through record → verify → release by the different people
 * separation of duties requires. It is NOT a login: there is no password, and
 * the API refuses to run its identity stub in production. Every act is still
 * authorised by the API as the role shown, so a refusal is a real refusal.
 */

export const DEV_ROLES: ReadonlyArray<{ readonly key: string; readonly name: string }> = [
  { key: 'bb_admin', name: 'Blood bank administrator' },
  { key: 'quality_officer', name: 'Quality officer' },
  { key: 'lab_scientist', name: 'Laboratory scientist' },
  { key: 'bb_officer', name: 'Blood bank officer' },
  { key: 'inventory_officer', name: 'Inventory officer' },
  { key: 'issuing_officer', name: 'Issuing officer' },
  { key: 'auditor', name: 'Auditor' },
];

export function IdentityBand({
  displayName,
  roleKey,
  facility,
}: {
  readonly displayName: string | null;
  readonly roleKey: string;
  readonly facility: string | null;
}) {
  return (
    <div className="fixed inset-x-0 top-0 z-50 flex h-7 items-center justify-center gap-3 border-b border-caution/25 bg-[var(--dev-band)] px-3 font-mono text-caption tracking-wide text-caution">
      <UserRoundCogIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="hidden sm:inline">DEV IDENTITY — not a login ·</span>
      <form action={setDevRole} className="flex items-center gap-2">
        <label htmlFor="dev-role" className="whitespace-nowrap">
          acting as
        </label>
        <RoleSelect id="dev-role" roles={DEV_ROLES} value={roleKey} />
        <noscript>
          <button type="submit" className="rounded border border-caution/30 px-1.5">
            switch
          </button>
        </noscript>
      </form>
      {displayName !== null && (
        <span className="hidden truncate text-caution/70 lg:inline">
          {displayName}
          {facility !== null ? ` · ${facility}` : ''}
        </span>
      )}
    </div>
  );
}
