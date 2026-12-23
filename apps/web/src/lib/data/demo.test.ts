// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { demoRead } from './demo';
import snapshot from './demo.json';

vi.mock('./runtime', () => ({
  demo: true,
  local: false,
  runtime: vi.fn(),
}));

it('filters synthetic stock and resolves record links', () => {
  const unit = snapshot['/units'].data[0];
  if (!unit) throw new Error('Missing sample unit');
  expect(demoRead('/units/' + unit.unitNumber)).toEqual(demoRead('/units/' + unit.id));
  expect(demoRead('/units?status=available')).toMatchObject({
    data: snapshot['/units'].data.filter((u) => u.status === 'available'),
  });
  expect(demoRead('/donors?search=missing')).toMatchObject({ data: [] });
  expect(demoRead('/donors/unknown')).toBeUndefined();
});

it('rejects writes and unknown reads without contacting the database', async () => {
  const { apiPost, apiGet } = await import('./api');
  const { runtime } = await import('./runtime');
  await expect(apiPost('/donors', {})).rejects.toMatchObject({ code: 'DEMO_READ_ONLY' });
  await expect(apiGet('/unknown')).rejects.toMatchObject({ status: 404 });
  await expect(apiGet('/me')).resolves.toMatchObject({ displayName: 'Demo visitor' });
  expect(runtime).not.toHaveBeenCalled();
});
