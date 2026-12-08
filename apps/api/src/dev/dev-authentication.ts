/**
 * Development identity stub.
 *
 * Lets UI and module work proceed before module M1 (Identity & Access) exists,
 * without a login screen.
 *
 * ## What this is NOT
 *
 * It is not an authentication bypass. A bypass — skipping the request context
 * entirely — would actively break the rest of the system, because a large part
 * of the schema's guarantees are keyed off that context:
 *
 *   - Row-level security reads `app.current_facility_id` / `current_hospital_id`
 *     from session variables. With no context, every facility-scoped query
 *     returns zero rows.
 *   - Separation of duties compares actor identities. With no actor, SOD-1
 *     through SOD-10 cannot be evaluated.
 *   - `audit_logs.actor_user_id` is a foreign key to a real user, and
 *     `audit_logs_actor_present` requires it unless the entry is
 *     system-generated. With no actor, no audit entry can be written, so no
 *     state change can commit.
 *
 * Modules built against a null context would have to be rewritten when login
 * lands. So instead of removing the context, this supplies a real one for a
 * seeded development user. Every request still runs authenticate → authorize →
 * facility scoping. Only the *credential check* is stubbed.
 *
 * ## Why this is safe to have in the repository
 *
 * Three independent barriers, because one is not enough for something that
 * would make an unauthenticated caller able to issue blood:
 *
 *   1. `loadConfig()` refuses to parse a production environment with
 *      DEV_AUTH_STUB set — the process will not start.
 *   2. This plugin throws on registration if NODE_ENV is production, even if
 *      the config guard were somehow bypassed.
 *   3. `server.ts` only registers it when the flag is set, and logs a warning
 *      banner on every boot.
 *
 * Plus an `X-Dev-Auth: active` response header on every request, so any HTTP
 * client — including a browser devtools pane — can see the mode is on.
 *
 * ## Replacing it
 *
 * When M1 lands, delete the `DEV_AUTH_STUB` branch in `server.ts` and this
 * directory. Nothing else changes: the real `authenticationPlugin` decorates
 * the same `app.authenticate` with the same `RequestContext` shape.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ROLE_BY_KEY, resolvePermissions, type UserAudience } from '@haemos/contracts';
import { AuthenticationError } from '../core/errors.js';
import type { RequestContext } from '../core/request-context.js';

/** A seeded development user, resolved from the database at startup. */
export interface DevUser {
  readonly id: string;
  readonly displayName: string;
  readonly roleKey: string;
  readonly audience: UserAudience;
  readonly facilityId: string | null;
  readonly hospitalId: string | null;
}

export interface DevAuthenticationOptions {
  /** The audience this plugin scope serves, matching the real plugin. */
  readonly audience: UserAudience;
  /** Role key used when the request does not specify one. */
  readonly defaultRoleKey: string;
  /**
   * Resolves a seeded development user for a role key. Returns null when no
   * such user is seeded, which is an error the caller must see rather than a
   * reason to fall back to something more permissive.
   */
  readonly resolveUser: (roleKey: string, audience: UserAudience) => Promise<DevUser | null>;
  readonly nodeEnv: string;
}

/**
 * Fixed session id for the stub, so audit entries correlate recognisably.
 * It must be a valid UUID: it is written to audit_logs.session_id. The first
 * value, ending "dev1", was not ("v" is not hex) and went unnoticed until the
 * first audited write.
 */
const DEV_SESSION_ID = '00000000-0000-4000-8000-000000000de5';

export const devAuthenticationPlugin = fp<DevAuthenticationOptions>(
  (app: FastifyInstance, options: DevAuthenticationOptions, done: (error?: Error) => void) => {
    // Barrier 2. Independent of the config guard, on purpose.
    if (options.nodeEnv === 'production') {
      done(
        new Error(
          'devAuthenticationPlugin must never be registered in production. ' +
            'It replaces credential verification; an unauthenticated caller could issue blood units.',
        ),
      );
      return;
    }

    app.addHook(
      'onRequest',
      (_request: FastifyRequest, reply: FastifyReply, hookDone: () => void) => {
        // Visible to any HTTP client, including browser devtools.
        void reply.header('x-dev-auth', 'active');
        hookDone();
      },
    );

    app.decorate(
      'authenticate',
      async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
        // The role may be switched per request. This is how the permission
        // matrix gets exercised without a login screen: send X-Dev-Role:
        // issuing_officer and the request carries exactly that role's grants,
        // so a 403 in development is a real 403.
        const header = request.headers['x-dev-role'];
        const requestedRole =
          typeof header === 'string' && header.trim().length > 0
            ? header.trim()
            : options.defaultRoleKey;

        const role = ROLE_BY_KEY.get(requestedRole);

        if (role === undefined) {
          throw new AuthenticationError(
            'TOKEN_INVALID',
            `Unknown development role "${requestedRole}". Known roles: ${[...ROLE_BY_KEY.keys()].join(', ')}.`,
          );
        }

        if (role.audience !== options.audience) {
          // A hospital role on an internal route, or the reverse. The real
          // plugin rejects this on token audience; the stub rejects it here, so
          // the behaviour under development matches production.
          throw new AuthenticationError(
            'TOKEN_AUDIENCE_MISMATCH',
            `Development role "${requestedRole}" is a ${role.audience} role and cannot be used on a ${options.audience} route.`,
          );
        }

        const user = await options.resolveUser(requestedRole, options.audience);

        if (user === null) {
          // Deliberately an error rather than a fabricated identity. An audit
          // entry needs a real users row, and inventing one would produce a
          // foreign key violation later with a far worse message.
          throw new AuthenticationError(
            'CREDENTIALS_INVALID',
            `No development user is seeded for role "${requestedRole}". Run: npm run db:seed -- --dev-users`,
          );
        }

        const reasonHeader = request.headers['x-reason'];

        const ctx: RequestContext = {
          correlationId: request.correlationId,
          userId: user.id,
          displayName: user.displayName,
          audience: user.audience,
          sessionId: DEV_SESSION_ID,
          facilityId: user.facilityId,
          hospitalId: user.hospitalId,
          roleKeys: [role.key],
          // The role's real grants, not a wildcard. authorize() still enforces.
          permissions: resolvePermissions([role.key]),
          // The stub asserts MFA was satisfied so that MFA-gated flows are
          // reachable in development. Noted because it is the one security
          // property the stub asserts rather than verifies.
          mfaSatisfied: true,
          crossFacility: request.routeOptions.config.crossFacility === true,
          ipAddress: request.ip,
          userAgent:
            typeof request.headers['user-agent'] === 'string'
              ? request.headers['user-agent']
              : null,
          requestedAt: new Date(),
          reason: typeof reasonHeader === 'string' ? reasonHeader : null,
        };

        request.ctx = ctx;

        request.log = request.log.child({
          userId: ctx.userId,
          facilityId: ctx.facilityId,
          audience: ctx.audience,
          devAuth: true,
          devRole: role.key,
        });
      },
    );

    done();
  },
  { name: 'haemos-dev-authentication' },
);

/**
 * Loads the seeded development users once at startup and serves them from
 * memory.
 *
 * Cached because this runs on every request in development and the set does not
 * change while the process is up. `refresh()` exists for the case where the
 * seeder is re-run against a live dev server.
 */
export function createDevUserResolver(deps: {
  query: <T extends Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: T[] }>;
}): {
  resolveUser: (roleKey: string, audience: UserAudience) => Promise<DevUser | null>;
  refresh: () => void;
} {
  let cache: Map<string, DevUser> | null = null;

  async function load(): Promise<Map<string, DevUser>> {
    const result = await deps.query<{
      id: string;
      display_name: string;
      audience: UserAudience;
      role_key: string;
      facility_id: string | null;
      hospital_id: string | null;
    }>(
      `SELECT u.id,
              u.display_name,
              u.audience,
              r.key          AS role_key,
              ura.facility_id,
              u.hospital_id
         FROM users u
         JOIN user_role_assignments ura ON ura.user_id = u.id AND ura.revoked_at IS NULL
         JOIN roles r ON r.id = ura.role_id
        WHERE u.email LIKE 'dev.%@haemos.invalid'
          AND u.status = 'active'`,
    );

    const map = new Map<string, DevUser>();
    for (const row of result.rows) {
      map.set(row.role_key, {
        id: row.id,
        displayName: row.display_name,
        roleKey: row.role_key,
        audience: row.audience,
        facilityId: row.facility_id,
        hospitalId: row.hospital_id,
      });
    }
    return map;
  }

  return {
    resolveUser: async (roleKey, audience) => {
      cache ??= await load();
      const user = cache.get(roleKey);
      if (user === undefined || user.audience !== audience) return null;
      return user;
    },
    refresh: () => {
      cache = null;
    },
  };
}
