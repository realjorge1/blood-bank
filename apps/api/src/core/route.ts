/**
 * Declaring a route.
 *
 * API conventions §14 has every route state its permission twice: once in
 * `config.permission`, which the deny-by-default hook inspects at
 * registration, and once in `preHandler: [authorize(...)]`, which enforces at
 * request time. Written by hand on every route, the two can drift — a route
 * that declares `unit:release` but authorises `unit:read` passes the boot
 * check and enforces the wrong thing. This helper takes the permission once
 * and writes both, so they cannot disagree.
 *
 * It also parses params, query and body through Zod before the handler runs
 * (a failure becomes a 400 with per-field messages), and owns the request's
 * Idempotency-Key from end to end: peek before, claim inside the write
 * transaction (via the context), complete after. See db/idempotency.ts.
 */

import { IdempotencyKeySchema, IDEMPOTENCY_HEADER } from '@haemos/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodType, ZodTypeDef } from 'zod';
import { withReadOnlyTransaction, withTransaction } from '../db/client.js';
import type { Database } from '../db/database.js';
import {
  completeIdempotencyKey,
  hashRequest,
  IdempotentReplay,
  peekIdempotencyKey,
  type IdempotencyClaim,
} from '../db/idempotency.js';
import { AuthorizationError, ValidationError } from './errors.js';
import type { RequestContext } from './request-context.js';

type Method = 'GET' | 'POST' | 'PATCH';

type Schema<T> = ZodType<T, ZodTypeDef, unknown>;

export interface RouteInput<P, Q, B> {
  readonly ctx: RequestContext;
  readonly params: P;
  readonly query: Q;
  readonly body: B;
}

export interface RouteSpec<P, Q, B, R> {
  readonly method: Method;
  /** Relative to the scope's prefix, e.g. `/units/:id/release`. */
  readonly url: string;
  readonly permission: string;
  /** Further permissions, all required. */
  readonly alsoRequires?: readonly string[];
  readonly params?: Schema<P>;
  readonly query?: Schema<Q>;
  readonly body?: Schema<B>;
  /** 201 for a create, 200 for a read or a transition (conventions §3). */
  readonly status?: number;
  readonly handler: (input: RouteInput<P, Q, B>) => Promise<R>;
}

function parse<T>(schema: Schema<T> | undefined, value: unknown, part: string): T {
  if (schema === undefined) return undefined as T;
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;

  const fieldErrors: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : part;
    (fieldErrors[path] ??= []).push(issue.message);
  }
  throw new ValidationError('The request did not pass validation.', { fieldErrors });
}

function idempotencyKey(request: FastifyRequest): string | undefined {
  const raw = request.headers[IDEMPOTENCY_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === '') return undefined;

  const parsed = IdempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError('The Idempotency-Key header is malformed.', {
      fieldErrors: { [IDEMPOTENCY_HEADER]: parsed.error.issues.map((i) => i.message) },
    });
  }
  return parsed.data;
}

export type RouteFn = <P, Q, B, R>(spec: RouteSpec<P, Q, B, R>) => void;

/** A `route` function for one scope, bound to the database it writes through. */
export function routeBuilder(app: FastifyInstance, db: Database): RouteFn {
  return function route<P, Q, B, R>(spec: RouteSpec<P, Q, B, R>): void {
    const status = spec.status ?? (spec.method === 'POST' ? 201 : 200);
    const also = spec.alsoRequires ?? [];

    app.route({
      method: spec.method,
      url: spec.url,
      config: {
        permission: spec.permission,
        ...(also.length > 0 ? { alsoRequires: also } : {}),
      },
      preHandler: [app.authenticate, app.authorize(spec.permission, { all: also })],
      handler: async (request, reply) => {
        const base = request.ctx;
        if (base === undefined) {
          // authenticate ran, so this is a wiring defect; fail closed.
          throw new AuthorizationError(
            'PERMISSION_DENIED',
            'No request context was established; this is a server configuration defect.',
          );
        }

        const params = parse(spec.params, request.params, 'params');
        const query = parse(spec.query, request.query, 'query');
        const body = parse(spec.body, request.body, 'body');

        const key = spec.method === 'GET' ? undefined : idempotencyKey(request);
        const claim: IdempotencyClaim | undefined =
          key === undefined
            ? undefined
            : {
                key,
                route: `${spec.method} ${request.routeOptions.url ?? spec.url}`,
                requestHash: hashRequest({ params, body }),
                successStatus: status,
              };

        try {
          if (claim !== undefined) {
            await withReadOnlyTransaction(db, base, (tx) =>
              peekIdempotencyKey(tx, base.userId, claim),
            );
          }

          const ctx: RequestContext = claim === undefined ? base : { ...base, idempotency: claim };
          const result = await spec.handler({ ctx, params, query, body });

          if (claim !== undefined) {
            await withTransaction(db, base, (tx) =>
              completeIdempotencyKey(tx, base.userId, claim, result),
            );
          }
          return reply.status(status).send(result);
        } catch (error) {
          if (error instanceof IdempotentReplay) {
            return reply.status(error.status).send(error.body);
          }
          throw error;
        }
      },
    });
  };
}
