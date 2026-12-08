/**
 * Server assembly.
 *
 * The plugin order in `buildServer` is the pipeline described in architecture
 * §4.2 and it is load-bearing. In particular, authentication and authorisation
 * are registered before body validation so that an unauthenticated caller
 * learns nothing about the shape of a valid request.
 *
 * The internal and portal route trees are registered in SEPARATE plugin scopes,
 * each with its own authentication instance bound to its own audience. Fastify
 * scope encapsulation means an internal handler is not reachable through the
 * portal prefix — not by convention, but because it is not registered there
 * (RBAC §8, layer 2).
 */

import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import { validateRoleCatalogue } from '@haemos/contracts';
import type { AppConfig } from './config/env.js';
import { createLogger } from './core/logger.js';
import { errorHandlerPlugin } from './plugins/error-handler.js';
import { requestContextPlugin } from './plugins/request-context.js';
import { authorizationPlugin } from './plugins/authorization.js';
import { authenticationPlugin, type AuthenticationDeps } from './plugins/authentication.js';
import { devAuthenticationPlugin, type DevUser } from './dev/dev-authentication.js';
import { healthRoutes, type HealthDeps } from './modules/health/routes.js';
import { registerModules } from './modules/registry.js';
import type { ModuleDeps } from './modules/shared.js';

export interface BuildServerDeps {
  readonly config: AppConfig;
  readonly auth: AuthenticationDeps;
  readonly health: HealthDeps;
  /** The database and PHI crypto every operational module is built with. */
  readonly modules: ModuleDeps;
  /**
   * Supplied only when `config.DEV_AUTH_STUB` is set. Resolves a seeded
   * development user for a role key. See dev/dev-authentication.ts.
   */
  readonly devAuth?: {
    readonly resolveUser: (
      roleKey: string,
      audience: 'internal' | 'hospital',
    ) => Promise<DevUser | null>;
  };
}

/**
 * The concrete server type, inferred rather than annotated as
 * `FastifyInstance`: passing a pino `loggerInstance` specialises the logger
 * type parameter, and a widened annotation would discard that.
 */
export type HaemosServer = Awaited<ReturnType<typeof buildServer>>;

export async function buildServer(deps: BuildServerDeps) {
  const { config } = deps;

  // Fails fast on a bad edit to the role catalogue: a hospital role granted a
  // permission outside the portal envelope prevents boot (RBAC §8).
  validateRoleCatalogue();

  // Barrier 3 for the development identity stub. The config guard already
  // refuses to parse a production environment with it set, and the plugin
  // throws on registration; this is the third independent check, because the
  // failure mode is "anyone on the network can issue blood units".
  if (config.DEV_AUTH_STUB && config.isProduction) {
    throw new Error('DEV_AUTH_STUB must never be enabled in production');
  }

  if (config.DEV_AUTH_STUB && deps.devAuth === undefined) {
    throw new Error('DEV_AUTH_STUB is set but no devAuth resolver was supplied to buildServer');
  }

  /**
   * Picks the authentication plugin for a route scope.
   *
   * The real authentication path deliberately contains NO development
   * branches: the choice is made here, once, at wiring time. That keeps the
   * production credential check free of `if (devMode)` conditions, which is
   * exactly the kind of branch that survives into production by accident.
   */
  const registerAuth = async (
    scope: FastifyInstance,
    audience: 'internal' | 'hospital',
  ): Promise<void> => {
    if (config.DEV_AUTH_STUB && deps.devAuth !== undefined) {
      await scope.register(devAuthenticationPlugin, {
        audience,
        defaultRoleKey: config.DEV_AUTH_ROLE,
        resolveUser: deps.devAuth.resolveUser,
        nodeEnv: config.NODE_ENV,
      });
      return;
    }
    await scope.register(authenticationPlugin, { deps: deps.auth, audience });
  };

  const app = Fastify({
    loggerInstance: createLogger({
      level: config.LOG_LEVEL,
      pretty: config.LOG_PRETTY,
      environment: config.NODE_ENV,
    }),
    // Generated ids are replaced by the correlation id in the request-context
    // plugin; this is only the fallback for pre-hook logging.
    genReqId: () => `pre-${String(Date.now())}`,
    trustProxy: true,
    // 1 MiB. File uploads go through a dedicated multipart route with its own,
    // larger limit; a JSON body this large is a mistake or an attack.
    bodyLimit: 1_048_576,
    disableRequestLogging: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  // --- 1. Correlation id and logging -----------------------------------
  await app.register(requestContextPlugin);

  // --- 2. Security headers ----------------------------------------------
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // No 'unsafe-inline': the frontends are built assets, so they do not
        // need it, and permitting it would undo most of the value of a CSP.
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    hsts: config.isProduction
      ? { maxAge: 31_536_000, includeSubDomains: true, preload: true }
      : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // --- 3. CORS: explicit allowlist, never a wildcard --------------------
  const allowedOrigins = new Set([...config.internalOrigins, ...config.portalOrigins]);
  await app.register(cors, {
    origin: (origin, callback) => {
      // A same-origin or server-to-server request has no Origin header.
      if (origin === undefined) {
        callback(null, true);
        return;
      }
      callback(null, allowedOrigins.has(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'idempotency-key',
      'x-correlation-id',
      'x-reason',
    ],
    exposedHeaders: ['x-correlation-id'],
    maxAge: 600,
  });

  await app.register(cookie, {
    hook: 'onRequest',
    parseOptions: {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: 'strict',
      path: '/',
    },
  });

  // --- 4. Rate limiting --------------------------------------------------
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    // Per-user where authenticated, per-IP otherwise. Keying solely on IP
    // would let one busy NAT-ed hospital exhaust the budget for all of them.
    keyGenerator: (request) => request.ctx?.userId ?? request.ip,
  });

  // --- 5. Authorisation decorators and the deny-by-default hook ---------
  await app.register(authorizationPlugin);

  // --- 6. The error boundary --------------------------------------------
  await app.register(errorHandlerPlugin);

  // --- 7. Route trees ----------------------------------------------------
  // Internal: staff. LAN-restricted at the edge in deployment.
  await app.register(
    async (internal) => {
      await registerAuth(internal, 'internal');
      await internal.register(healthRoutes(deps.health));
      // Section 2 modules: M2 donors and donations, M3 testing and
      // components, M4 inventory, cold chain and external receipt. M6
      // (requests, compatibility, reservations, issue) registers here next.
      await registerModules(internal, deps.modules);
    },
    { prefix: '/api/v1' },
  );

  // Portal: hospitals. Internet-facing, so it gets a tighter rate limit and
  // its own authentication instance bound to the hospital audience.
  await app.register(
    async (portal) => {
      await registerAuth(portal, 'hospital');
      await portal.register(rateLimit, {
        max: 120,
        timeWindow: '1 minute',
        keyGenerator: (request) => request.ctx?.userId ?? request.ip,
      });
      // Section 2 registers: availability (aggregate), requests (own),
      // patients (own), issuances (own), users (own).
    },
    { prefix: '/api/v1/portal' },
  );

  await app.ready();
  return app;
}
