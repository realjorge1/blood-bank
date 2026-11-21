/**
 * Correlation id and request context assembly.
 *
 * Runs early, before authentication, so that even a rejected request is
 * traceable. The correlation id is accepted from the client when it looks
 * well-formed (so a queued offline write keeps the id it was created with) and
 * generated otherwise.
 */

import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ulid } from 'ulid';
import { CORRELATION_HEADER } from '@haemos/contracts';

const CORRELATION_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

export const requestContextPlugin = fp(
  (app: FastifyInstance, _options: FastifyPluginOptions, done: (error?: Error) => void) => {
    app.decorateRequest('correlationId', '');
    app.decorateRequest('ctx', undefined);

    app.addHook(
      'onRequest',
      (request: FastifyRequest, reply: FastifyReply, hookDone: () => void) => {
        const supplied = firstHeader(request.headers[CORRELATION_HEADER]);

        // Accept a client id only if it is plausible; otherwise generate one.
        // A ULID is used rather than a UUID because it sorts by time, which makes
        // log scans around an incident far easier to read.
        request.correlationId =
          supplied !== undefined && CORRELATION_PATTERN.test(supplied) ? supplied : ulid();

        void reply.header(CORRELATION_HEADER, request.correlationId);

        // Bind the id to this request's logger so every line carries it without
        // each call site remembering.
        request.log = request.log.child({ correlationId: request.correlationId });

        hookDone();
      },
    );

    done();
  },
  { name: 'haemos-request-context' },
);
