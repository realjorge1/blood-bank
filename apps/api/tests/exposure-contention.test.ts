/**
 * Exposure under contention, on a REAL PostgreSQL server.
 *
 * Migration 0014 makes a placement into a device and an out-of-range reading
 * on it wait for each other (FOR SHARE against FOR NO KEY UPDATE on the device
 * row) and re-read afterwards, so whichever commits second sees the first. The
 * failure it prevents is silent: a bag placed in the same instant a fridge goes
 * out of range, missed by both checks, sitting in an excursion nobody recorded
 * it in.
 *
 * That needs two connections at once, which PGlite cannot give, so this file
 * is skipped in the normal suite. It runs in CI's "Schema against PostgreSQL
 * 16" job, and anywhere HAEMOS_CONTENTION_DATABASE_URL names a server whose
 * user may CREATE DATABASE. It creates its own throwaway database, migrates
 * it, builds the probes' fixture facility in it, and drops it afterwards — it
 * never writes to the database named in the URL.
 *
 * Both scenarios go through the database alone (no API), so they prove the
 * triggers serialise whatever code path writes.
 */

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.js';
import { buildFixture, type Fixture } from '../src/db/verify.js';

const ADMIN_URL = process.env['HAEMOS_CONTENTION_DATABASE_URL'];

// Skipping is right in the normal suite, but `npm run test:contention` exists
// only to run these. A skip there would be a green tick that tested nothing —
// in CI, a lost or misspelt variable would look exactly like a pass.
if (process.env['npm_lifecycle_event'] === 'test:contention' && ADMIN_URL === undefined) {
  throw new Error(
    'npm run test:contention needs HAEMOS_CONTENTION_DATABASE_URL (a PostgreSQL server whose user may CREATE DATABASE). Refusing to skip silently.',
  );
}

describe.skipIf(ADMIN_URL === undefined)('exposure under contention (real PostgreSQL)', () => {
  const dbName = `haemos_contention_${String(process.pid)}_${String(Date.now())}`;
  const clients: Client[] = [];
  let admin: Client;
  let url: string;
  let f: Fixture;
  let serial = 900_000;

  async function connect(): Promise<Client> {
    const client = new Client({ connectionString: url });
    await client.connect();
    clients.push(client);
    // The audience the probes' fixture runs in: facility scoping off, every
    // trigger still on.
    await client.query(`SET app.current_audience = 'system'`);
    return client;
  }

  async function backendPid(client: Client): Promise<number> {
    const r = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pid = r.rows[0]?.pid;
    if (pid === undefined) throw new Error('no backend pid');
    return pid;
  }

  /** Until the backend is blocked on a lock — proof the two really collided. */
  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      const r = await admin.query<{ wait_event_type: string | null }>(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
        [pid],
      );
      if (r.rows[0]?.wait_event_type === 'Lock') return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`backend ${String(pid)} never waited on a lock: the two did not contend`);
  }

  /** A fresh quarantine fridge per scenario, so one's excursion cannot touch the other. */
  async function quarantineFridge(setup: Client, code: string): Promise<string> {
    const r = await setup.query<{ id: string }>(
      `INSERT INTO storage_locations
         (facility_id, parent_id, kind, code, name, device_kind,
          temp_min_c, temp_max_c, is_quarantine_store)
       SELECT facility_id, parent_id, 'device', $2, $2, 'quarantine_store', 2.0, 6.0, true
         FROM storage_locations WHERE id = $1
       RETURNING id`,
      [f.quarantineLocationId, code],
    );
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('fridge not created');
    return id;
  }

  async function collectedDonation(setup: Client): Promise<{ id: string; din: string }> {
    serial += 1;
    // Shape only: the schema checks the DIN's shape, not its check character.
    const din = `K000126${String(serial)}X`;
    const r = await setup.query<{ id: string }>(
      `INSERT INTO donations
         (facility_id, din, donor_id, kind, status, collection_started_at,
          collection_ended_at, volume_collected_ml, collected_by, determined_abo, determined_rh)
       VALUES ($1, $2, $3, 'whole_blood', 'collected', now() - interval '3 hours',
               now() - interval '2 hours', 450, $4, 'O', 'negative')
       RETURNING id`,
      [f.facilityId, din, f.donorId, f.scientistA],
    );
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('donation not created');
    return { id, din };
  }

  const placeUnit = (client: Client, donation: { id: string; din: string }, locationId: string) =>
    client.query<{ id: string }>(
      `INSERT INTO blood_units
         (facility_id, unit_number, din, donation_id, blood_product_id, status,
          abo_group, rh_factor, volume_ml, collected_at, prepared_at, expires_at,
          location_id, label_printed_at, label_verified_at, quarantined_at)
       VALUES ($1, $2, $3, $4, $5, 'quarantined', 'O', 'negative', 280,
               now() - interval '3 hours', now(), now() + interval '30 days',
               $6, now(), now(), now())
       RETURNING id`,
      [f.facilityId, `${donation.din}-RBCLR`, donation.din, donation.id, f.productId, locationId],
    );

  /** What the API's reading path does: open the excursion, record the reading. */
  async function goOutOfRange(client: Client, locationId: string, reference: string) {
    const exc = await client.query<{ id: string }>(
      `INSERT INTO temperature_excursions
         (facility_id, location_id, reference, started_at, max_temperature_c)
       VALUES ($1, $2, $3, now(), 9.4)
       RETURNING id`,
      [f.facilityId, locationId, reference],
    );
    const id = exc.rows[0]?.id;
    if (id === undefined) throw new Error('excursion not created');
    // The BEFORE INSERT trigger takes the device lock here; the AFTER trigger
    // records every unit then in the device.
    await client.query(
      `INSERT INTO temperature_readings
         (facility_id, location_id, temperature_c, recorded_at, source, is_out_of_range,
          range_min_c, range_max_c, excursion_id)
       VALUES ($1, $2, 9.4, now(), 'datalogger', true, 2.0, 6.0, $3)`,
      [f.facilityId, locationId, id],
    );
    return id;
  }

  beforeAll(async () => {
    if (ADMIN_URL === undefined) return;
    admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const target = new URL(ADMIN_URL);
    target.pathname = `/${dbName}`;
    url = target.toString();
    await migrate({ databaseUrl: url, log: () => undefined });

    const setup = await connect();
    f = await buildFixture({
      query: async <T>(sql: string) => ({
        rows: (await setup.query<Record<string, unknown>>(sql)).rows as unknown as T[],
      }),
      exec: (sql: string) => setup.query(sql),
    });
  }, 180_000);

  afterAll(async () => {
    for (const client of clients) await client.end().catch(() => undefined);
    if (ADMIN_URL === undefined) return;
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it('a placement that collides with a reading waits for it, then is refused', async () => {
    const setup = await connect();
    const fridge = await quarantineFridge(setup, 'QRACE1');
    const donation = await collectedDonation(setup);
    const reader = await connect();
    const placer = await connect();

    await reader.query('BEGIN');
    await goOutOfRange(reader, fridge, 'EXC-RACE-1');

    await placer.query('BEGIN');
    const placerPid = await backendPid(placer);
    const placing = placeUnit(placer, donation, fridge).then(
      () => null,
      (error: unknown) => error,
    );
    await waitUntilBlocked(placerPid);

    await reader.query('COMMIT');
    const refusal = (await placing) as { message?: string; constraint?: string } | null;
    await placer.query('ROLLBACK');

    expect(
      refusal,
      'the placement went through into a fridge whose excursion it waited on',
    ).not.toBeNull();
    expect(refusal?.constraint).toBe('blood_units_not_into_running_excursion');
  });

  it('a reading that collides with a placement waits for it, then records the unit as exposed', async () => {
    const setup = await connect();
    const fridge = await quarantineFridge(setup, 'QRACE2');
    const donation = await collectedDonation(setup);
    const reader = await connect();
    const placer = await connect();

    await placer.query('BEGIN');
    const placed = await placeUnit(placer, donation, fridge);
    const unitId = placed.rows[0]?.id;
    expect(unitId).toBeDefined();

    await reader.query('BEGIN');
    const readerPid = await backendPid(reader);
    const reading = goOutOfRange(reader, fridge, 'EXC-RACE-2');
    await waitUntilBlocked(readerPid);

    await placer.query('COMMIT');
    const excursionId = await reading;
    await reader.query('COMMIT');

    const exposed = await setup.query(
      `SELECT 1 FROM excursion_affected_units WHERE excursion_id = $1 AND blood_unit_id = $2`,
      [excursionId, unitId],
    );
    expect(exposed.rowCount, 'a unit placed as the fridge went out of range was not recorded').toBe(
      1,
    );
  });
});
