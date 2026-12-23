import snapshot from './demo.json';

const records: Record<string, unknown> = snapshot;
export const demoTime = snapshot['/me'].serverTime;

export function demoRead(path: string): unknown {
  const { pathname, searchParams: q } = new URL(path, 'https://demo.invalid');
  const search = q.get('search')?.trim().toLowerCase() ?? '';
  const matches = (...values: unknown[]) => values.join(' ').toLowerCase().includes(search);
  if (pathname === '/units') {
    const page = snapshot['/units'];
    const data = page.data.filter((u) => {
      const fields: Record<string, string | undefined> = {
        status: u.status,
        component: u.componentClass,
        abo: u.group.abo,
        rh: u.group.rh,
        origin: u.origin,
        locationId: u.location.id,
      };
      return (
        Object.entries(fields).every(([k, v]) => !q.has(k) || q.get(k) === v) &&
        matches(u.unitNumber, u.din, u.productName)
      );
    });
    return { ...page, data };
  }
  if (pathname === '/donors') {
    const page = snapshot['/donors'];
    return {
      ...page,
      data: page.data.filter(({ donor: d }) =>
        matches(d.donorNumber, d.identity.givenName, d.identity.familyName, d.identity.nationalId),
      ),
    };
  }
  if (pathname === '/inventory/planning') return records[path];
  if (pathname.endsWith('/temperature-readings') || pathname === '/reference/reason-codes')
    return [];
  const [, type, ref, suffix] = pathname.split('/');
  if (ref && ['donors', 'donations', 'units'].includes(type ?? '')) {
    const id =
      snapshot['/units'].data.find((u) => u.unitNumber === ref)?.id ??
      snapshot['/donations'].data.find((d) => d.din === ref)?.id ??
      snapshot['/donors'].data.find((d) => d.donor.donorNumber === ref)?.donor.id ??
      ref;
    return records['/' + type + '/' + id + (suffix ? '/' + suffix : '')];
  }
  return records[pathname];
}
