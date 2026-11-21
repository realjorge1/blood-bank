/**
 * Fastify type augmentation.
 *
 * Declaring the decorators here means a handler that reads `request.ctx` is
 * type-checked rather than casting, which is how facility scoping stays
 * verifiable at compile time.
 */

import type { preHandlerHookHandler } from 'fastify';
import type { RequestContext } from '../core/request-context.js';
import type { AuthorizeOptions } from '../plugins/authorization.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the request-context plugin on every request. */
    correlationId: string;
    /** Set by the authentication plugin. Undefined on public routes. */
    ctx: RequestContext | undefined;
  }

  interface FastifyInstance {
    /** Asserts the caller holds `permission`. See plugins/authorization.ts. */
    authorize: (permission: string, options?: AuthorizeOptions) => preHandlerHookHandler;
    /** Verifies the access token and builds the request context. */
    authenticate: preHandlerHookHandler;
  }

  interface FastifyContextConfig {
    /** The permission this route requires. */
    permission?: string;
    /** Further permissions, all required. */
    alsoRequires?: readonly string[];
    /** Explicitly unauthenticated. */
    public?: true;
    /** Permits a cross-facility read. */
    crossFacility?: true;
  }
}
