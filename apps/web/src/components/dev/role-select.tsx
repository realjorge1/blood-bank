'use client';

/** Submits its form on change, so switching identity is one movement. */
export function RoleSelect({
  id,
  roles,
  value,
}: {
  readonly id: string;
  readonly roles: ReadonlyArray<{ readonly key: string; readonly name: string }>;
  readonly value: string;
}) {
  return (
    <select
      id={id}
      name="role"
      defaultValue={value}
      onChange={(event) => {
        event.currentTarget.form?.requestSubmit();
      }}
      className="h-5 rounded border border-caution/30 bg-transparent px-1 text-[11px] text-caution outline-none focus-visible:ring-2 focus-visible:ring-caution/50"
    >
      {roles.map((role) => (
        <option key={role.key} value={role.key} className="bg-[var(--dev-band)]">
          {role.name}
        </option>
      ))}
    </select>
  );
}
