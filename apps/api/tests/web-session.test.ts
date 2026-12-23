import { PGlite } from '@electric-sql/pglite';
import { it, expect } from 'vitest';
import { loadMigrations } from '../src/db/migration-loader.js';
import { createPgliteDatabase, pgliteOwner, PGLITE_PARSERS } from '../src/db/database.js';
import { seedWith } from '../src/db/seed/index.js';
import { webSessions } from '../src/web-session.js';
import { AccessTokenClaimsSchema } from '../src/plugins/authentication.js';

it('binds web access to active staff, MFA, live permissions and revocable sessions', async () => {
  const pg = await PGlite.create({ parsers: PGLITE_PARSERS });
  try {
    for (const migration of await loadMigrations()) await pg.exec(migration.sql);
    await pg.exec("SET app.current_audience='system'");
    await seedWith(pgliteOwner(pg), {
      withFacility: { code: 'KBB01', name: 'Central Blood Bank', dinPrefix: 'K0001' },
      withDevUsers: true,
      log: () => undefined,
    });
    const db = createPgliteDatabase(pg, { role: 'haemos_app' });
    const sessions = webSessions(db, 'x'.repeat(48), 3600);
    const id = (
      await pg.query<{ id: string }>(
        "SELECT id FROM users WHERE email='dev.bb_admin@haemos.invalid'",
      )
    ).rows[0]!.id;
    await expect(sessions.create(id, true)).rejects.toThrow();
    await pg.query("UPDATE users SET email='test@example.org',mfa_required=true WHERE id=$1", [id]);
    await expect(sessions.create(id, false)).rejects.toThrow();
    const token = await sessions.create(id, true);
    const claims = AccessTokenClaimsSchema.parse(await sessions.auth.verifyAccessToken(token));
    expect(claims.rol).toContain('bb_admin');
    expect(claims.per.length).toBeGreaterThan(0);
    expect((await sessions.auth.loadSession(claims.sid))?.userId).toBe(id);
    await expect(sessions.auth.verifyAccessToken(token + 'x')).rejects.toThrow();
    await sessions.revoke(token);
    expect(await sessions.auth.loadSession(claims.sid)).toBeNull();
    await expect(sessions.auth.verifyAccessToken(token)).rejects.toThrow();
    const next = await sessions.create(id, true);
    await pg.query('UPDATE users SET permissions_version=permissions_version+1 WHERE id=$1', [id]);
    await expect(sessions.auth.verifyAccessToken(next)).rejects.toThrow();
  } finally {
    await pg.close();
  }
}, 180000);
