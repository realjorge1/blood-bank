import { createHmac, timingSafeEqual } from 'node:crypto';
import { withSystemTransaction } from './db/client.js';
import type { Database } from './db/database.js';
import type { AuthenticationDeps } from './plugins/authentication.js';

// Only current grants at the user's primary facility or global grants apply.
const staff = `SELECT u.id,u.display_name,u.permissions_version,u.primary_facility_id,
 array_agg(DISTINCT r.key) roles,
 coalesce(array_agg(DISTINCT p.permission_key) FILTER (WHERE p.permission_key IS NOT NULL), ARRAY[]::text[]) permissions,
 bool_or(u.mfa_required OR r.requires_mfa) needs_mfa,
 min(r.session_idle_minutes) idle
 FROM users u JOIN user_role_assignments a ON a.user_id=u.id
 JOIN roles r ON r.id=a.role_id AND r.audience='internal'
 LEFT JOIN role_permissions p ON p.role_id=r.id AND p.grant_mode='grant'
 WHERE u.id=$1 AND u.audience='internal' AND u.status='active'
 AND u.principal_kind='human' AND NOT u.must_change_password
 AND (u.locked_until IS NULL OR u.locked_until<=now())
 AND u.email NOT LIKE '%@haemos.invalid'
 AND (u.primary_facility_id IS NULL OR EXISTS (SELECT 1 FROM facilities f WHERE f.id=u.primary_facility_id AND f.status='active'))
 AND a.revoked_at IS NULL AND a.effective_from<=now() AND (a.effective_to IS NULL OR a.effective_to>now())
 AND ((r.is_global AND a.facility_id IS NULL) OR (NOT r.is_global AND a.facility_id=u.primary_facility_id))
 GROUP BY u.id`;
type Staff = {
  id: string;
  display_name: string;
  permissions_version: number;
  primary_facility_id: string | null;
  roles: string[];
  permissions: string[];
  needs_mfa: boolean;
  idle: number;
};

export function webSessions(db: Database, secret: string, ttl: number) {
  if (secret.length < 44) throw new Error('Set a strong WEB_SESSION_SECRET');
  const sign = (value: string) => createHmac('sha256', secret).update(value).digest('base64url');
  function read(token: string) {
    const [sid, user, pv, signature, ...rest] = token.split('.');
    if (!sid || !user || !pv || !signature || rest.length) throw new Error('Invalid session');
    const expected = Buffer.from(sign([sid, user, pv].join('.')));
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error('Invalid session');
    return { sid, user, pv: Number(pv) };
  }
  const auth: AuthenticationDeps = {
    async verifyAccessToken(token) {
      const { sid, user, pv } = read(token);
      return withSystemTransaction(db, async (tx) => {
        const row = (await tx.query<Staff>(staff, [user])).rows[0];
        if (!row || pv !== row.permissions_version) throw new Error('Staff access changed');
        const session = (
          await tx.query<{ mfa_satisfied: boolean; expiry: number }>(
            `UPDATE sessions SET last_seen_at=now(),
 idle_expires_at=least(absolute_expires_at,now()+$3::int*interval '1 minute')
 WHERE id=$1 AND user_id=$2 AND audience='internal' AND revoked_at IS NULL
 AND active_facility_id IS NOT DISTINCT FROM $4::uuid AND idle_expires_at>now() AND absolute_expires_at>now()
 AND (NOT $5::boolean OR mfa_satisfied)
 RETURNING mfa_satisfied,floor(extract(epoch from absolute_expires_at))::int AS expiry`,
            [sid, user, row.idle, row.primary_facility_id, row.needs_mfa],
          )
        ).rows[0];
        if (!session) throw new Error('Session expired');
        return {
          sub: user,
          sid,
          pv,
          iss: 'heartbeat',
          aud: 'internal',
          fac: row.primary_facility_id,
          hos: null,
          rol: row.roles,
          per: row.permissions,
          nam: row.display_name,
          amr: session.mfa_satisfied ? ['oidc', 'mfa'] : ['oidc'],
          iat: Math.floor(Date.now() / 1000),
          exp: session.expiry,
          jti: sid,
        };
      });
    },
    async loadSession(sid) {
      return withSystemTransaction(db, async (tx) => {
        const row = (
          await tx.query<{
            user_id: string;
            idle_expires_at: string;
            absolute_expires_at: string;
            mfa_satisfied: boolean;
            permissions_version: number;
          }>(
            `SELECT s.user_id,s.idle_expires_at,s.absolute_expires_at,s.mfa_satisfied,u.permissions_version FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.id=$1 AND s.revoked_at IS NULL AND u.status='active'`,
            [sid],
          )
        ).rows[0];
        return row
          ? {
              id: sid,
              userId: row.user_id,
              revokedAt: null,
              idleExpiresAt: new Date(row.idle_expires_at),
              absoluteExpiresAt: new Date(row.absolute_expires_at),
              mfaSatisfied: row.mfa_satisfied,
              permissionsVersion: row.permissions_version,
              userStatus: 'active' as const,
            }
          : null;
      });
    },
  };
  return {
    auth,
    async create(user: string, mfa: boolean) {
      return withSystemTransaction(db, async (tx) => {
        const row = (await tx.query<Staff>(staff, [user])).rows[0];
        if (!row || (row.needs_mfa && !mfa)) throw new Error('Staff access denied');
        const session = (
          await tx.query<{ id: string }>(
            `INSERT INTO sessions(user_id,audience,active_facility_id,amr,mfa_satisfied,idle_expires_at,absolute_expires_at)
 VALUES($1,'internal',$2,$3,$4,now()+$5::int*interval '1 minute',now()+$6::int*interval '1 second') RETURNING id`,
            [row.id, row.primary_facility_id, mfa ? ['oidc', 'mfa'] : ['oidc'], mfa, row.idle, ttl],
          )
        ).rows[0];
        if (!session) throw new Error('Session creation failed');
        const value = [session.id, row.id, row.permissions_version].join('.');
        return value + '.' + sign(value);
      });
    },
    async revoke(token: string) {
      const { sid, user } = read(token);
      await withSystemTransaction(db, (tx) =>
        tx.query(
          "UPDATE sessions SET revoked_at=now(),revoked_by=$2,revoke_reason='Signed out' WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL",
          [sid, user],
        ),
      );
    },
  };
}
