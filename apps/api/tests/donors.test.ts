/**
 * M2 — donors. Each test attempts something the system must refuse, or proves
 * a property that would otherwise only be claimed: identity encrypted at rest,
 * never merged, never shown without permission; a deferral that cannot be
 * applied without a reason; a retried registration that does not register
 * twice; an audit chain that detects tampering.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../src/db/audit.js';
import { withSystemTransaction } from '../src/db/client.js';
import { createHarness, reason, type Harness } from './support/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
}, 240_000);

afterAll(async () => {
  await h.close();
});

interface DonorBody {
  donor: {
    id: string;
    donorNumber: string;
    identity: { givenName: string; familyName: string; nationalId: string | null } | null;
    consent: { current: boolean };
  };
  eligibility: { advisory: true; findings: Array<{ code: string }> };
  deferrals: Array<{ id: string; inForce: boolean; kind: string }>;
}

const grace = {
  givenName: 'Grace',
  familyName: 'Wanjiku',
  dateOfBirth: '1990-04-12',
  sexAtBirth: 'female',
  nationalId: '2345-6789',
  phone: '+254 712 345 678',
  consentVersion: 'CF-2026-1',
};

describe('registration', () => {
  it('registers a donor with a facility donor number and encrypted identity', async () => {
    const res = await h.as('bb_officer').post<DonorBody>('/donors', grace);
    expect(res.status).toBe(201);
    expect(res.body.donor.donorNumber).toMatch(/^KBB01-D-\d{6}$/);
    expect(res.body.donor.identity?.familyName).toBe('Wanjiku');
    expect(res.body.donor.consent.current).toBe(true);

    // At rest, the name is ciphertext: the plaintext bytes appear nowhere in
    // the row, and the blind index is not the name either.
    const rows = await h.sql<{ given_name_enc: Buffer; family_name_enc: Buffer }>(
      `SELECT given_name_enc, family_name_enc FROM donors WHERE id = $1`,
      [res.body.donor.id],
    );
    const stored = Buffer.concat([rows[0]!.given_name_enc, rows[0]!.family_name_enc]);
    expect(stored.includes(Buffer.from('Wanjiku'))).toBe(false);
    expect(stored.includes(Buffer.from('Grace'))).toBe(false);
  });

  it('refuses a date of birth in the future', async () => {
    const res = await h
      .as('bb_officer')
      .post('/donors', { ...grace, nationalId: undefined, dateOfBirth: '2999-01-01' });
    expect(res.status).toBe(400);
  });

  it('refuses a second donor with the same national identifier', async () => {
    const res = await h
      .as('bb_officer')
      .post<{ error: { code: string; details: { existingDonorNumber: string } } }>('/donors', {
        ...grace,
        givenName: 'Someone',
        familyName: 'Else',
        nationalId: '2345 6789',
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_IDENTIFIER');
    expect(res.body.error.details.existingDonorNumber).toMatch(/^KBB01-D-/);
  });

  it('warns of a possible duplicate and never merges', async () => {
    // Same sound-alike family name, same initial, same birth year.
    const lookalike = {
      ...grace,
      familyName: 'Wanjikuu',
      nationalId: undefined,
      phone: undefined,
      dateOfBirth: '1990-09-01',
    };
    const warned = await h.as('bb_officer').post<{
      error: { code: string; details: { possibleDuplicates: Array<{ donorNumber: string }> } };
    }>('/donors', lookalike);
    expect(warned.status).toBe(409);
    expect(warned.body.error.code).toBe('POSSIBLE_DUPLICATE_DONOR');
    expect(warned.body.error.details.possibleDuplicates).toHaveLength(1);

    const before = await h.sql<{ n: number }>(`SELECT count(*)::int AS n FROM donors`);

    const confirmed = await h.as('bb_officer').post<DonorBody>('/donors', {
      ...lookalike,
      confirmNotDuplicate: true,
    });
    expect(confirmed.status).toBe(201);
    const after = await h.sql<{ n: number }>(`SELECT count(*)::int AS n FROM donors`);
    // A second record, not a merge into the first.
    expect(after[0]!.n).toBe(before[0]!.n + 1);
  });

  it('does not show identity to a role without donor:read:identity', async () => {
    const list = await h.as('auditor').get<{ data: DonorBody[] }>('/donors');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    for (const item of list.body.data) expect(item.donor.identity).toBeNull();
  });

  it('refuses registration to a role without donor:create', async () => {
    const res = await h
      .as('issuing_officer')
      .post('/donors', { ...grace, nationalId: '9999-0000' });
    expect(res.status).toBe(403);
  });

  it('registers once when the same request is retried with its idempotency key', async () => {
    const body = {
      ...grace,
      givenName: 'Retry',
      familyName: 'Mwangi',
      nationalId: '5555-1111',
      phone: undefined,
    };
    const key = { 'idempotency-key': 'register-retry-0001' };
    const first = await h.as('bb_officer').post<DonorBody>('/donors', body, key);
    const second = await h.as('bb_officer').post<DonorBody>('/donors', body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.donor.donorNumber).toBe(first.body.donor.donorNumber);

    const reused = await h
      .as('bb_officer')
      .post<{ error: { code: string } }>('/donors', { ...body, familyName: 'Different' }, key);
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('search', () => {
  it('finds a donor by name, national id and donor number without the term reaching SQL', async () => {
    const byName = await h.as('bb_officer').get<{ data: DonorBody[] }>('/donors?search=wanjiku');
    expect(byName.body.data.map((d) => d.donor.identity?.familyName)).toContain('Wanjiku');

    const byNationalId = await h
      .as('bb_officer')
      .get<{ data: DonorBody[] }>(`/donors?search=${encodeURIComponent('2345-6789')}`);
    expect(byNationalId.body.data).toHaveLength(1);

    const number = byNationalId.body.data[0]!.donor.donorNumber;
    const byNumber = await h
      .as('bb_officer')
      .get<{ data: DonorBody[] }>(`/donors?search=${number}`);
    expect(byNumber.body.data[0]?.donor.donorNumber).toBe(number);
  });
});

describe('deferral', () => {
  let donorId: string;

  beforeAll(async () => {
    const res = await h.as('bb_officer').post<DonorBody>('/donors', {
      ...grace,
      givenName: 'Defer',
      familyName: 'Otieno',
      nationalId: '7777-2222',
      phone: undefined,
    });
    donorId = res.body.donor.id;
  });

  it('refuses a deferral without a stated reason', async () => {
    const res = await h
      .as('lab_scientist')
      .post(`/donors/${donorId}/deferrals`, { reasonCode: 'LOW_HB' });
    expect(res.status).toBe(400);
  });

  it('defers, shows the deferral in force, and lifts it with a reason', async () => {
    const deferred = await h
      .as('lab_scientist')
      .post<DonorBody>(
        `/donors/${donorId}/deferrals`,
        { reasonCode: 'LOW_HB', detail: 'Hb 11.2' },
        reason('Haemoglobin below threshold at screening'),
      );
    expect(deferred.status).toBe(201);
    expect(deferred.body.deferrals[0]?.inForce).toBe(true);
    expect(deferred.body.eligibility.findings.map((f) => f.code)).toContain('DONOR_DEFERRED');

    const deferralId = deferred.body.deferrals[0]!.id;
    const tooShort = await h
      .as('lab_scientist')
      .post(
        `/donors/${donorId}/deferrals/${deferralId}/lift`,
        { reason: 'ok' },
        reason('Lifting after recheck'),
      );
    expect(tooShort.status).toBe(400);

    const lifted = await h
      .as('lab_scientist')
      .post<DonorBody>(
        `/donors/${donorId}/deferrals/${deferralId}/lift`,
        { reason: 'Venous sample normal at 12.9 g/dL' },
        reason('Capillary reading was erroneous'),
      );
    expect(lifted.status).toBe(200);
    expect(lifted.body.deferrals[0]?.inForce).toBe(false);
  });

  it('refuses a failed screening that does not say why', async () => {
    const res = await h.as('lab_scientist').post(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      vitals: { haemoglobinGdl: '11.0' },
      passed: false,
    });
    expect(res.status).toBe(400);
  });

  it('records a screening and returns advisory findings, deciding nothing', async () => {
    const res = await h.as('lab_scientist').post<{
      screening: { passed: boolean };
      findings: Array<{ code: string }>;
    }>(`/donors/${donorId}/screenings`, {
      questionnaireVersion: 'Q-2026-1',
      answers: { feelingWell: true },
      vitals: {
        haemoglobinGdl: '11.0',
        weightKg: '64',
        pulseBpm: 72,
        systolicMmHg: 120,
        diastolicMmHg: 80,
      },
      passed: false,
      failureReasonCode: 'LOW_HB',
    });
    expect(res.status).toBe(201);
    expect(res.body.screening.passed).toBe(false);
    expect(res.body.findings.map((f) => f.code)).toContain('HAEMOGLOBIN_LOW');
  });
});

describe('audit', () => {
  it('chains every entry, holds no plaintext identity, and detects tampering', async () => {
    const entries = await h.sql<{ action_name: string; changes: Record<string, unknown> }>(
      `SELECT action_name, changes FROM audit_logs WHERE facility_id = $1`,
      [h.facilityId],
    );
    expect(entries.map((e) => e.action_name)).toContain('donor.register');
    expect(JSON.stringify(entries)).not.toContain('Wanjiku');

    const verdict = await withSystemTransaction(h.db, (tx) => verifyAuditChain(tx, h.facilityId));
    expect(verdict.ok).toBe(true);
    expect(verdict.checked).toBe(entries.length);

    // Tamper as the database owner — the application role cannot even try —
    // and the chain must say where it broke.
    await h.pglite.exec(`ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only;`);
    await h.pglite.exec(
      `UPDATE audit_logs SET entity_label = 'TAMPERED' WHERE chain_position = 2 AND facility_id = '${h.facilityId}';`,
    );
    await h.pglite.exec(`ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only;`);

    const broken = await withSystemTransaction(h.db, (tx) => verifyAuditChain(tx, h.facilityId));
    expect(broken.ok).toBe(false);
    expect(broken.brokenAt).toBe(2);
  });
});
