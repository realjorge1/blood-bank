/**
 * Development facility setup: the storage a blood bank needs before anything
 * else works, and the external-receipt capability switched on so the
 * supplier path (FR-RCV) can be exercised.
 *
 * This is facility CONFIGURATION, not clinical data — fridges, freezers and
 * agitators with their temperature ranges — so it does not breach the
 * seeder's rule against fabricating records. No donor, donation, unit or
 * patient is created here, and the seed test still asserts those tables stay
 * empty. Refused in production, like the development users.
 */

import type { SeedClient } from '../db/seed/index.js';

interface DeviceSpec {
  readonly code: string;
  readonly name: string;
  readonly deviceKind: string;
  readonly minC: number;
  readonly maxC: number;
  readonly quarantine: boolean;
}

/**
 * One quarantine device and one issue device per storage band. Codes are
 * plain so a location label (LOC-QFRIDGE) is readable on a printed sheet.
 */
const DEVICES: readonly DeviceSpec[] = [
  {
    code: 'QFRIDGE',
    name: 'Quarantine fridge',
    deviceKind: 'quarantine_store',
    minC: 2,
    maxC: 6,
    quarantine: true,
  },
  {
    code: 'QFREEZER',
    name: 'Quarantine plasma freezer',
    deviceKind: 'quarantine_store',
    minC: -40,
    maxC: -25,
    quarantine: true,
  },
  {
    code: 'QAGITATOR',
    name: 'Quarantine platelet agitator',
    deviceKind: 'quarantine_store',
    minC: 20,
    maxC: 24,
    quarantine: true,
  },
  {
    code: 'FRIDGE1',
    name: 'Issue fridge 1',
    deviceKind: 'refrigerator',
    minC: 2,
    maxC: 6,
    quarantine: false,
  },
  {
    code: 'FRIDGE2',
    name: 'Issue fridge 2',
    deviceKind: 'refrigerator',
    minC: 2,
    maxC: 6,
    quarantine: false,
  },
  {
    code: 'FREEZER1',
    name: 'Plasma freezer 1',
    deviceKind: 'plasma_freezer',
    minC: -40,
    maxC: -25,
    quarantine: false,
  },
  {
    code: 'AGITATOR1',
    name: 'Platelet agitator 1',
    deviceKind: 'platelet_incubator',
    minC: 20,
    maxC: 24,
    quarantine: false,
  },
];

export interface DevLocations {
  readonly site: string;
  readonly byCode: ReadonlyMap<string, string>;
}

export async function seedDevFacilitySetup(
  client: SeedClient,
  facilityId: string,
  log: (message: string) => void = () => undefined,
): Promise<DevLocations> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('refusing to create development storage locations in production');
  }

  // Collect AND receive: the configuration that exercises both release gates
  // side by side, as the probe fixture does.
  await client.query(
    `UPDATE facilities SET receives_external_units = true, collects_donations = true WHERE id = $1`,
    [facilityId],
  );

  const site = await client.query<{ id: string }>(
    `INSERT INTO storage_locations (facility_id, kind, code, name)
     VALUES ($1, 'site', 'MAIN', 'Main site')
     ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [facilityId],
  );
  const siteId = site.rows[0]?.id;
  if (siteId === undefined) throw new Error('failed to create the development site');

  const lab = await client.query<{ id: string }>(
    `INSERT INTO storage_locations (facility_id, parent_id, kind, code, name)
     VALUES ($1, $2, 'room', 'LAB', 'Blood bank laboratory')
     ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [facilityId, siteId],
  );
  const labId = lab.rows[0]?.id;
  if (labId === undefined) throw new Error('failed to create the development laboratory');

  const byCode = new Map<string, string>([
    ['MAIN', siteId],
    ['LAB', labId],
  ]);

  for (const device of DEVICES) {
    const row = await client.query<{ id: string }>(
      `INSERT INTO storage_locations
         (facility_id, parent_id, kind, code, name, device_kind, temp_min_c, temp_max_c,
          monitoring_interval_minutes, is_quarantine_store)
       VALUES ($1, $2, 'device', $3, $4, $5::device_kind, $6, $7, 240, $8)
       ON CONFLICT (facility_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [
        facilityId,
        labId,
        device.code,
        device.name,
        device.deviceKind,
        device.minC,
        device.maxC,
        device.quarantine,
      ],
    );
    const id = row.rows[0]?.id;
    if (id !== undefined) byCode.set(device.code, id);
  }

  log(
    `development storage: ${String(DEVICES.length)} devices under MAIN/LAB; external receipt enabled`,
  );
  return { site: siteId, byCode };
}
