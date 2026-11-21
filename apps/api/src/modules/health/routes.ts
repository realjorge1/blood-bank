/**
 * Health and readiness.
 *
 * Three endpoints, because they answer different questions and conflating them
 * causes bad deployments:
 *
 *   /health  — is the process alive? Public, no dependency checks. A
 *              load balancer hitting this must not be able to take the service
 *              down by cascading a slow database into a failed health check.
 *   /ready   — can it serve traffic? Public, checks dependencies. This is what
 *              a deployment waits on.
 *   /health/detail — diagnostics. Authenticated and permissioned, because
 *              version numbers and dependency topology are reconnaissance.
 */

import type { FastifyInstance } from 'fastify';

export interface HealthDeps {
  /** Resolves when the database answers; rejects or hangs otherwise. */
  readonly pingDatabase: () => Promise<void>;
  readonly pingRedis?: () => Promise<void>;
  readonly version: string;
  readonly startedAt: Date;
}

const READINESS_TIMEOUT_MS = 2000;

async function withTimeout(promise: Promise<void>, ms: number, label: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} did not respond within ${String(ms)} ms`));
    }, ms);
  });

  try {
    await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function healthRoutes(deps: HealthDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    // Liveness: deliberately does not touch the database.
    app.get('/health', { config: { public: true } }, () => ({
      status: 'ok' as const,
      uptimeSeconds: Math.floor((Date.now() - deps.startedAt.getTime()) / 1000),
    }));

    // Readiness: checks dependencies, with a timeout so a hung dependency
    // produces a fast negative rather than a hung probe.
    app.get('/ready', { config: { public: true } }, async (_request, reply) => {
      const checks: Record<string, 'ok' | 'failed'> = {};

      try {
        await withTimeout(deps.pingDatabase(), READINESS_TIMEOUT_MS, 'database');
        checks['database'] = 'ok';
      } catch {
        checks['database'] = 'failed';
      }

      if (deps.pingRedis !== undefined) {
        try {
          await withTimeout(deps.pingRedis(), READINESS_TIMEOUT_MS, 'redis');
          checks['redis'] = 'ok';
        } catch {
          checks['redis'] = 'failed';
        }
      }

      const ready = Object.values(checks).every((state) => state === 'ok');
      return reply.status(ready ? 200 : 503).send({ ready, checks });
    });

    // Diagnostics: authenticated and permissioned.
    app.get(
      '/health/detail',
      {
        config: { permission: 'system:health:read' },
        preHandler: [app.authenticate, app.authorize('system:health:read')],
      },
      () => ({
        status: 'ok' as const,
        version: deps.version,
        startedAt: deps.startedAt.toISOString(),
        uptimeSeconds: Math.floor((Date.now() - deps.startedAt.getTime()) / 1000),
        node: process.version,
        memory: {
          rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
          heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        },
      }),
    );

    done();
  };
}
