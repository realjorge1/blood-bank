/**
 * Authentication.
 *
 * Section 1 scope: the plugin, the pipeline position, the token shape, the
 * audience check and the context assembly. Token minting, password
 * verification, MFA and session persistence are module M1 in Section 2 — this
 * file deliberately contains the structure and the checks, not a half-built
 * credential store.
 *
 * Pipeline order is load-bearing (architecture §4.2):
 *   verify signature -> check expiry -> check AUDIENCE -> load session ->
 *   confirm session live -> confirm permissions_version -> build context
 *
 * The audience check comes before anything expensive and before any
 * authorisation logic: a hospital token presented to an internal route is
 * rejected on audience alone, which is the first of the four independent
 * authorisation layers (RBAC §8).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { z } from 'zod';
import type { UserAudience } from '@haemos/contracts';
import { AuthenticationError } from '../core/errors.js';
import type { RequestContext } from '../core/request-context.js';

/** Access-token claims. Validated, never trusted on shape. */
export const AccessTokenClaimsSchema = z.object({
  sub: z.string().uuid(),
  aud: z.enum(['internal', 'hospital']),
  iss: z.string(),
  sid: z.string().uuid(),
  /** Active facility; absent for a global principal that has not selected one. */
  fac: z.string().uuid().nullable(),
  /** Hospital; present only for the hospital audience. */
  hos: z.string().uuid().nullable(),
  rol: z.array(z.string()),
  per: z.array(z.string()),
  /** Authentication methods satisfied, e.g. ['pwd', 'mfa']. */
  amr: z.array(z.string()),
  /** Bumped when the user's roles change, forcing a refresh. */
  pv: z.number().int(),
  nam: z.string(),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.string(),
});

export type AccessTokenClaims = z.infer<typeof AccessTokenClaimsSchema>;

/**
 * What the plugin needs from the rest of the system. Injected rather than
 * imported so the plugin is testable with a fake, and so Section 2 can supply
 * the real implementations without touching this file.
 */
export interface AuthenticationDeps {
  /** Verify the token signature and return its claims, or throw. */
  verifyAccessToken: (token: string) => Promise<unknown>;
  /** Load the session. Returns null if unknown. */
  loadSession: (sessionId: string) => Promise<SessionRecord | null>;
}

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly revokedAt: Date | null;
  readonly idleExpiresAt: Date;
  readonly absoluteExpiresAt: Date;
  readonly mfaSatisfied: boolean;
  /** Current value; a token minted before a role change will not match. */
  readonly permissionsVersion: number;
  readonly userStatus: 'invited' | 'active' | 'suspended' | 'deactivated';
}

export interface AuthenticationPluginOptions {
  readonly deps: AuthenticationDeps;
  /**
   * The audience this plugin scope accepts. Registered twice: once for the
   * internal route tree and once for /portal, so the two cannot be confused.
   */
  readonly audience: UserAudience;
}

function extractBearerToken(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new AuthenticationError('TOKEN_INVALID', 'An access token is required.');
  }
  const token = header.slice('Bearer '.length).trim();
  if (token.length === 0) {
    throw new AuthenticationError('TOKEN_INVALID', 'An access token is required.');
  }
  return token;
}

export const authenticationPlugin = fp<AuthenticationPluginOptions>(
  (app: FastifyInstance, options: AuthenticationPluginOptions, done: (error?: Error) => void) => {
    const { deps, audience: expectedAudience } = options;

    app.decorate(
      'authenticate',
      async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
        const token = extractBearerToken(request);

        // 1. Signature and structural validity.
        let claims: AccessTokenClaims;
        try {
          claims = AccessTokenClaimsSchema.parse(await deps.verifyAccessToken(token));
        } catch (error) {
          throw new AuthenticationError('TOKEN_INVALID', 'The access token is not valid.', {
            cause: error,
          });
        }

        // 2. Expiry, from the server's clock.
        if (claims.exp * 1000 <= Date.now()) {
          throw new AuthenticationError(
            'TOKEN_EXPIRED',
            'Your session has expired. Sign in again.',
          );
        }

        // 3. Audience — before anything expensive, and before authorisation.
        if (claims.aud !== expectedAudience) {
          // Deliberately uninformative to the caller: a hospital token probing
          // internal routes learns only that it was rejected.
          request.log.warn(
            { userId: claims.sub, tokenAudience: claims.aud, expectedAudience },
            'token audience mismatch',
          );
          throw new AuthenticationError(
            'TOKEN_AUDIENCE_MISMATCH',
            'This credential is not valid for this interface.',
          );
        }

        // 4. The session must still be live. Checked on EVERY request, which is
        //    what makes deactivation take effect immediately (FR-IAM-08).
        const session = await deps.loadSession(claims.sid);

        if (session === null || session.revokedAt !== null) {
          throw new AuthenticationError(
            'SESSION_REVOKED',
            'Your session has ended. Sign in again.',
          );
        }

        if (session.userStatus !== 'active') {
          throw new AuthenticationError(
            session.userStatus === 'suspended' ? 'ACCOUNT_SUSPENDED' : 'SESSION_REVOKED',
            'This account is no longer active.',
          );
        }

        const now = Date.now();
        if (session.idleExpiresAt.getTime() <= now) {
          throw new AuthenticationError(
            'SESSION_IDLE_TIMEOUT',
            'Your session timed out through inactivity. Sign in again.',
          );
        }
        if (session.absoluteExpiresAt.getTime() <= now) {
          throw new AuthenticationError(
            'SESSION_REVOKED',
            'Your session reached its maximum duration. Sign in again.',
          );
        }

        // 5. Permissions carried in the token are valid for the token's
        //    lifetime only. A role change bumps permissions_version, which
        //    invalidates the token on its next use, so a revoked permission
        //    cannot outlive the change (architecture §7.1).
        if (session.permissionsVersion !== claims.pv) {
          throw new AuthenticationError(
            'TOKEN_EXPIRED',
            'Your permissions changed. Refresh your session.',
          );
        }

        const reasonHeader = request.headers['x-reason'];
        const reason = typeof reasonHeader === 'string' ? reasonHeader : null;

        const ctx: RequestContext = {
          correlationId: request.correlationId,
          userId: claims.sub,
          displayName: claims.nam,
          audience: claims.aud,
          sessionId: claims.sid,
          facilityId: claims.fac,
          hospitalId: claims.hos,
          roleKeys: claims.rol,
          permissions: new Set(claims.per),
          mfaSatisfied: claims.amr.includes('mfa'),
          crossFacility: request.routeOptions.config.crossFacility === true,
          ipAddress: request.ip,
          userAgent:
            typeof request.headers['user-agent'] === 'string'
              ? request.headers['user-agent']
              : null,
          requestedAt: new Date(),
          reason,
        };

        request.ctx = ctx;

        request.log = request.log.child({
          userId: ctx.userId,
          facilityId: ctx.facilityId,
          audience: ctx.audience,
        });
      },
    );

    done();
  },
  { name: 'haemos-authentication' },
);
