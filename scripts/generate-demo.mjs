// Run with node --import tsx scripts/generate-demo.mjs. The harness always
// creates a fresh in-memory database and never reads the production database.
import { writeFile } from 'node:fs/promises';
import { createHarness } from '../apps/api/tests/support/harness.ts';

const h = await createHarness();
async function post(role, path, body) {
  const res = await h.as(role).post(path, body);
  if (res.status >= 400) throw new Error(path + JSON.stringify(res.body));
  return res.body;
}
const snapshot = {};
async function get(path, key = path) {
  const result = await h.as('bb_admin').get(path);
  if (result.status >= 400) throw new Error(path + JSON.stringify(result.body));
  snapshot[key] = result.body;
  return result.body;
}
async function sample(index, abo) {
  const officer = 'bb_officer',
    lab = 'lab_scientist';
  const { donor } = await post(officer, '/donors', {
    givenName: ['Ada', 'Tunde', 'Amara', 'Chidi', 'Maya', 'Emeka', 'Zara', 'Bola', 'Kemi', 'Ayo'][
      index
    ],
    familyName: 'Example',
    dateOfBirth: 1982 + index + '-04-12',
    sexAtBirth: index % 2 ? 'male' : 'female',
    nationalId: 'DEMO-000' + index,
    consentVersion: 'DEMO',
    confirmNotDuplicate: true,
  });
  const { screening } = await post(officer, '/donors/' + donor.id + '/screenings', {
    questionnaireVersion: 'DEMO',
    vitals: { haemoglobinGdl: '14.2' },
    passed: true,
  });
  const { id } = await post(officer, '/donations', {
    donorId: donor.id,
    screeningId: screening.id,
  });
  await post(officer, '/donations/' + id + '/complete', { volumeMl: 450 });
  for (const code of ['ABO_RH', 'HIV_AG_AB', 'HBSAG', 'HCV_AB', 'SYPHILIS', 'MALARIA']) {
    const { result } = await post(lab, '/test-results', {
      donationId: id,
      testCode: code,
      ...(code === 'ABO_RH'
        ? {
            grouping: {
              forwardAbo: abo,
              reverseAbo: abo,
              rhD: index % 3 ? 'positive' : 'negative',
            },
          }
        : { outcome: 'non_reactive' }),
    });
    if (index !== 9 || code !== 'MALARIA')
      await post('bb_admin', '/test-results/' + result.id + '/verify', { decision: 'verify' });
  }
  const [unit] = await post(lab, '/donations/' + id + '/components', {
    components: [{ productCode: 'RBCLR', locationId: h.locations.get('QFRIDGE') }],
  });
  await post(lab, '/units/' + unit.id + '/label');
  await post(lab, '/units/' + unit.id + '/label/verify', { scanned: unit.unitNumber });
  if (index < 8)
    await post('quality_officer', '/units/' + unit.id + '/release', {
      locationId: h.locations.get('FRIDGE1'),
    });
}
try {
  for (const [i, abo] of ['O', 'A', 'B', 'AB', 'O', 'O', 'A', 'AB', 'O', 'B'].entries())
    await sample(i, abo);
  const me = await get('/me');
  me.permissions = me.permissions.filter((p) => p.endsWith(':read'));
  me.roleKeys = [];
  me.displayName = 'Demo visitor';
  for (const path of [
    '/inventory/summary',
    '/testing/worklist',
    '/testing/assays',
    '/locations',
    '/excursions',
    '/stock-counts',
    '/discard-requests',
    '/suppliers',
    '/consignments',
    '/reference/products',
  ])
    await get(path);
  await get('/inventory/wastage?days=30', '/inventory/wastage');
  for (const days of [7, 30, 90, 365]) await get('/inventory/planning?days=' + days);
  for (const type of ['units', 'donors', 'donations']) {
    const { data } = await get('/' + type + '?limit=200', '/' + type);
    for (const item of data) {
      const record = item.donor && type === 'donors' ? item.donor : item;
      const path = '/' + type + '/' + record.id;
      await get(path);
      if (type !== 'donors') await get(path + '/testing');
      if (type === 'units') await get(path + '/release-status');
    }
  }
  await writeFile(
    new URL('../apps/web/src/lib/data/demo.json', import.meta.url),
    JSON.stringify(snapshot) + '\n',
  );
} finally {
  await h.close();
}
