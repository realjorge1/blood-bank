/**
 * The single error boundary.
 *
 * Every thrown error becomes exactly one response shape (`ApiErrorSchema`), so
 * clients never have to guess. Three rules:
 *
 *  1. An internal error never leaks a stack trace, a SQL fragment or PHI.
 *  2. Every response carries the correlation id. It is the bridge between what
 *     the operator can read off the screen and what support can find in the
 *     logs — which is the whole mechanism by which a failed issue attempt gets
 *     diagnosed without reproducing it (NFR-34).
 *  3. A safety-gate refusal (422) is logged at `warn`, not `error`. It is the
 *     system working correctly, and burying real faults under a stream of
 *     correct refusals is how alerting gets ignored.
 */

import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import {
  AppError,
  InternalError,
  translateDatabaseError,
  ValidationError,
} from '../core/errors.js';

function fieldErrorsFromZod(error: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    (out[path] ??= []).push(issue.message);
  }
  return out;
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new ValidationError('The request did not pass validation.', {
      fieldErrors: fieldErrorsFromZod(error),
    });
  }

  // Fastify's own validation errors, and anything carrying a PostgreSQL code.
  if (error instanceof Error) {
    const withCode = error as Error & { code?: string; statusCode?: number; validation?: unknown };

    if (withCode.validation !== undefined) {
      return new ValidationError('The request did not pass validation.');
    }

    if (typeof withCode.code === 'string' && /^[0-9A-Z]{5}$/.test(withCode.code)) {
      return translateDatabaseError(error);
    }

    if (withCode.statusCode === 429) {
      return new AppError('RATE_LIMIT_EXCEEDED', 'Too many requests.');
    }
  }

  return new InternalError('An unexpected error occurred.', { cause: error });
}

export const errorHandlerPlugin = fp(
  (app: FastifyInstance, _options: FastifyPluginOptions, done: (error?: Error) => void) => {
    app.setErrorHandler((rawError, request: FastifyRequest, reply: FastifyReply) => {
      const error = toAppError(rawError);
      const correlationId = request.correlationId || 'unknown';

      // For an internal fault, what PostgreSQL actually said. The SQLSTATE,
      // constraint, table and routine carry no patient data; the message can
      // echo a submitted value, so it is logged outside production only.
      const rawCause: unknown = error.cause;
      const cause =
        typeof rawCause === 'object' && rawCause !== null
          ? (rawCause as Record<string, unknown>)
          : null;
      const dbCause =
        error.category === 'INTERNAL' && cause !== null && typeof cause['code'] === 'string'
          ? {
              sqlstate: cause['code'],
              constraint: cause['constraint'],
              table: cause['table'],
              column: cause['column'],
              routine: cause['routine'],
              ...(process.env['NODE_ENV'] === 'production' ? {} : { detail: cause['message'] }),
            }
          : undefined;

      const logPayload = {
        ...(dbCause !== undefined ? { dbCause } : {}),
        err: rawError,
        code: error.code,
        category: error.category,
        correlationId,
        route: request.routeOptions.url ?? request.url,
        method: request.method,
        userId: request.ctx?.userId,
        facilityId: request.ctx?.facilityId,
      };

      switch (error.category) {
        case 'INTERNAL':
          request.log.error(logPayload, 'request failed');
          break;
        case 'INVARIANT':
          // A safety gate did its job. Operationally interesting, not a fault.
          request.log.warn(logPayload, 'safety gate refused the operation');
          break;
        case 'AUTHENTICATION':
        case 'AUTHORIZATION':
          request.log.warn(logPayload, 'request denied');
          break;
        default:
          request.log.info(logPayload, 'request rejected');
          break;
      }

      const body = {
        error: {
          code: error.code,
          message: error.exposeMessage
            ? error.message
            : 'An internal error occurred. Quote the correlation id when reporting this.',
          ...(error.details !== undefined ? { details: error.details } : {}),
          ...(error.fieldErrors !== undefined ? { fieldErrors: error.fieldErrors } : {}),
          correlationId,
          timestamp: new Date().toISOString(),
        },
      };

      void reply.status(error.httpStatus).send(body);
    });

    app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
      void reply.status(404).send({
        error: {
          code: 'RESOURCE_NOT_FOUND',
          message: `No route matches ${request.method} ${request.url}.`,
          correlationId: request.correlationId || 'unknown',
          timestamp: new Date().toISOString(),
        },
      });
    });

    done();
  },
  { name: 'haemos-error-handler' },
);
