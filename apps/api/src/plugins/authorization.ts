/**
 * Route-level authorisation.
 *
 * Two things happen here, and the second matters as much as the first.
 *
 * 1. `app.authorize('unit:release')` returns a preHandler that asserts the
 *    permission server-side on every request. The UI hiding a button is a
 *    courtesy; this is the control (RBAC principle P4).
 *
 * 2. Deny-by-default is made structural. An `onRoute` hook inspects every route
 *    as it is registered and requires it to declare, in its `config`, either a
 *    permission or an explicit `public: true`. A route that declares neither
 *    throws at registration, so the application cannot boot with an endpoint
 *    whose access decision nobody made (RBAC principle P6).
 */

import type {
  FastifyInstance,
  FastifyPluginOptions,
  FastifyReply,
  FastifyRequest,
  preHandlerHookHandler,
  RouteOptions,
} from 'fastify';
import fp from 'fastify-plugin';
import { assertPermissionKey, REASON_REQUIRED_PERMISSIONS } from '@haemos/contracts';
import { AuthorizationError, ValidationError } from '../core/errors.js';

/** What a route must declare in its `config`. */
export interface RouteAuthConfig {
  /** The permission required, or undefined for a public route. */
  readonly permission?: string;
  /** Additional permissions, all of which are required. */
  readonly alsoRequires?: readonly string[];
  /** Explicitly unauthenticated. Must be set deliberately. */
  readonly public?: true;
  /** Permits a cross-facility read; the request is audited as such. */
  readonly crossFacility?: true;
}

const REASON_REQUIRED = new Set(REASON_REQUIRED_PERMISSIONS);

/** Methods for which an access decision is not meaningful. */
const EXEMPT_METHODS = new Set(['HEAD', 'OPTIONS']);

export interface AuthorizeOptions {
  /**
   * Require ALL of several permissions. Deliberately no `anyOf`: "any of
   * these" is nearly always a sign a route is doing two jobs and should be two
   * routes with two decisions.
   */
  readonly all?: readonly string[];
}

export const authorizationPlugin = fp(
  (app: FastifyInstance, _options: FastifyPluginOptions, done: (error?: Error) => void) => {
    // --- Deny by default, enforced at registration time -------------------
    app.addHook('onRoute', (route: RouteOptions) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      if (methods.every((method) => EXEMPT_METHODS.has(method))) return;

      const config = (route.config ?? {}) as RouteAuthConfig;

      const hasPermission = typeof config.permission === 'string';
      const isPublic = config.public === true;

      if (hasPermission && isPublic) {
        throw new Error(
          `route ${methods.join(',')} ${route.url} declares both a permission and public: true; choose one`,
        );
      }

      if (!hasPermission && !isPublic) {
        throw new Error(
          `route ${methods.join(',')} ${route.url} declares no access decision.\n` +
            "  Add config: { permission: 'some:permission' } or config: { public: true }.\n" +
            '  Deny by default (RBAC principle P6): a route without a decision is a defect, not a default.',
        );
      }

      if (config.permission !== undefined) assertPermissionKey(config.permission);
      for (const extra of config.alsoRequires ?? []) assertPermissionKey(extra);
    });

    // --- The preHandler factory -------------------------------------------
    app.decorate(
      'authorize',
      function authorize(
        permission: string,
        options: AuthorizeOptions = {},
      ): preHandlerHookHandler {
        assertPermissionKey(permission);
        for (const extra of options.all ?? []) assertPermissionKey(extra);

        const required = [permission, ...(options.all ?? [])];
        const needsReason = required.some((p) => REASON_REQUIRED.has(p));

        return function authorizeHandler(
          request: FastifyRequest,
          _reply: FastifyReply,
          hookDone: (error?: Error) => void,
        ): void {
          const ctx = request.ctx;

          if (ctx === undefined) {
            // authenticate() must have run first. Reaching here is a wiring
            // defect, so it fails loudly rather than defaulting to permit.
            hookDone(
              new AuthorizationError(
                'PERMISSION_DENIED',
                'Authorisation ran before authentication; this is a server configuration defect.',
              ),
            );
            return;
          }

          const missing = required.filter((p) => !ctx.permissions.has(p));

          if (missing.length > 0) {
            hookDone(
              new AuthorizationError(
                'PERMISSION_DENIED',
                'You do not have permission to perform this action.',
                {
                  details: {
                    // Name what is required: an operator told only "denied"
                    // cannot ask for the right thing.
                    requiredPermissions: missing,
                    yourRoles: [...ctx.roleKeys],
                  },
                },
              ),
            );
            return;
          }

          // A reason-requiring action must carry a substantive reason
          // (FR-AUD-03), checked before the handler so no partial work occurs.
          if (needsReason && (ctx.reason === null || ctx.reason.trim().length < 10)) {
            hookDone(
              new ValidationError('This action requires a reason of at least 10 characters.', {
                details: {
                  requiredAction:
                    'Describe why this action is necessary. The reason is stored in the audit trail.',
                },
                fieldErrors: { reason: ['a reason of at least 10 characters is required'] },
              }),
            );
            return;
          }

          hookDone();
        };
      },
    );

    done();
  },
  { name: 'haemos-authorization' },
);
