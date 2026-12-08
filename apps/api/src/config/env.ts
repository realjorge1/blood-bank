/**
 * Environment configuration.
 *
 * Parsed once, at startup, through a Zod schema. The process refuses to boot on
 * a missing or implausible value rather than failing later at the first request
 * that happens to need it.
 *
 * Two rules, enforced below rather than documented and hoped for:
 *  1. No secret has a default. A missing secret is a startup failure (NFR-09).
 *  2. In production, a secret that looks like a placeholder is rejected. The
 *     common real-world failure is not a missing secret, it is a development
 *     placeholder reaching production.
 */

import { z } from 'zod';

const PLACEHOLDER_PATTERNS = [
  /^change[-_ ]?me/i,
  /^changeme/i,
  /^placeholder/i,
  /^secret$/i,
  /^password$/i,
  /^test$/i,
  /^dev$/i,
  /^xxx+$/i,
  /^todo/i,
  /^your[-_]/i,
];

function looksLikePlaceholder(value: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Boolean from an environment variable.
 *
 * NOT `z.coerce.boolean()`: that applies JavaScript truthiness, under which the
 * string "false" is `true`. `DATABASE_SSL=false` would then silently enable
 * TLS, and `LOG_PRETTY=false` would silently enable pretty logging in
 * production. Environment variables are strings, so the parse must be explicit.
 */
function envBoolean(defaultValue: boolean) {
  return z
    .union([z.boolean(), z.string()])
    .default(defaultValue)
    .transform((value, ctx) => {
      if (typeof value === 'boolean') return value;

      const normalised = value.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(normalised)) return true;
      if (['false', '0', 'no', 'off', ''].includes(normalised)) return false;

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `expected a boolean (true/false, 1/0, yes/no, on/off), got "${value}"`,
      });
      return z.NEVER;
    });
}

/** A secret must be long enough to be a real secret, and not a placeholder. */
function secret(minLength: number) {
  return z
    .string()
    .min(
      minLength,
      `must be at least ${String(minLength)} characters — generate one with: openssl rand -base64 48`,
    )
    .refine(
      (value) => !looksLikePlaceholder(value),
      'looks like a placeholder; generate a real secret',
    );
}

const EnvObject = z.object({
  // --- Runtime ----------------------------------------------------------
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 3001, not 3000: the web app owns 3000 (Next.js convention) and the two
  // are routinely run side by side in development.
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().default('127.0.0.1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  LOG_PRETTY: envBoolean(false),

  // --- Database ---------------------------------------------------------
  // 'pg' is PostgreSQL over the network: production, and any environment
  // with a real server. 'pglite' is PostgreSQL compiled to WebAssembly and
  // embedded in the process, so `npm run dev` needs no database server. It
  // runs the same migrations, triggers and row-level security, as the same
  // haemos_app role; it is single-connection, and it is refused in
  // production below.
  DATABASE_DRIVER: z.enum(['pg', 'pglite']).default('pg'),
  // Where PGlite keeps its files. Omitted means in memory, gone on exit.
  PGLITE_DATA_DIR: z.string().min(1).optional(),
  // Connects as haemos_app, never as the owner or a superuser: the runtime
  // role has no DDL and cannot rewrite the audit log (migration 0009).
  DATABASE_URL: z.string().url().startsWith('postgres'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
  DATABASE_SSL: envBoolean(true),

  // --- Authentication ---------------------------------------------------
  // Ed25519 PKCS#8 PEM, base64-encoded. Asymmetric so that a future
  // verifier-only service never needs the signing key.
  JWT_PRIVATE_KEY_B64: secret(64),
  JWT_PUBLIC_KEY_B64: z.string().min(32),
  JWT_ISSUER: z.string().min(3).default('haemos'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(60 * 60 * 24 * 30)
    .default(60 * 60 * 24 * 7),
  SESSION_ABSOLUTE_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(600)
    .default(60 * 60 * 12),

  MAX_FAILED_LOGINS: z.coerce.number().int().min(3).max(20).default(5),
  ACCOUNT_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),

  // --- Column-level encryption -----------------------------------------
  // Protects directly identifying donor and patient attributes. Held outside
  // the database, so a database backup alone does not disclose identities
  // (NFR-08).
  PHI_ENCRYPTION_KEY_B64: secret(44),
  // Separate key for deterministic blind indexes. Separate because a blind
  // index is deterministic by design and therefore weaker; compromising it
  // must not compromise the encryption key.
  PHI_BLIND_INDEX_KEY_B64: secret(44),
  // Which key encrypts new values. Every stored value carries the id of the
  // key it was encrypted under, so rotation is: configure a new key under a
  // new id, move the old one to PHI_ENCRYPTION_RETIRED_KEYS, and re-encrypt
  // in the background. Nothing becomes unreadable at any point.
  PHI_ENCRYPTION_KEY_ID: z.coerce.number().int().min(1).max(255).default(1),
  // Keys that may still decrypt but never encrypt: "id:base64,id:base64".
  // A key leaves this list only after no row is encrypted under it.
  PHI_ENCRYPTION_RETIRED_KEYS: z.string().optional(),

  // --- Object storage ---------------------------------------------------
  STORAGE_DRIVER: z.enum(['s3', 'filesystem']).default('filesystem'),
  STORAGE_BUCKET: z.string().default('haemos-documents'),
  STORAGE_ENDPOINT: z.string().url().optional(),
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  STORAGE_LOCAL_PATH: z.string().default('./.local-storage'),
  STORAGE_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),

  // --- Redis / queue ----------------------------------------------------
  REDIS_URL: z.string().url().startsWith('redis').optional(),

  // --- Notifications ----------------------------------------------------
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().email().optional(),
  SMS_PROVIDER: z.enum(['none', 'africastalking', 'twilio']).default('none'),
  SMS_API_KEY: z.string().optional(),
  SMS_SENDER_ID: z.string().optional(),

  // --- CORS -------------------------------------------------------------
  // Explicit allowlist. A wildcard origin is never acceptable on an
  // authenticated, cookie-bearing API.
  CORS_INTERNAL_ORIGINS: z.string().default('http://localhost:3000'),
  // The hospital portal is deferred; this is the origin it will take when it
  // returns as its own deployable. It is deliberately NOT the internal
  // origin — the two are a trust boundary, not a convenience.
  CORS_PORTAL_ORIGINS: z.string().default('http://localhost:5174'),

  // --- Operational ------------------------------------------------------
  DEFAULT_RESERVATION_TTL_MINUTES: z.coerce.number().int().min(15).max(10080).default(1440),
  EXPIRY_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(30).default(300),
  // Requests per minute per caller on the internal API. The portal scope has
  // its own, tighter limit.
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).max(100_000).default(600),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),

  // --- Development identity stub ----------------------------------------
  // Replaces token verification with a seeded development user so that UI and
  // module work can proceed before module M1 (Identity & Access) exists.
  //
  // It is NOT an authentication bypass. Every request still builds a full
  // RequestContext, still passes through authorize(), and still sets the
  // row-level-security session variables. Only the *credential check* is
  // stubbed. See apps/api/src/dev/dev-authentication.ts.
  //
  // Cannot be enabled in production: the guard below makes the process refuse
  // to start, and the plugin itself throws on registration.
  DEV_AUTH_STUB: envBoolean(false),
  // Which seeded development user to act as by default. Overridable per
  // request with the X-Dev-Role header, which is how the permission matrix
  // gets exercised without a login screen.
  DEV_AUTH_ROLE: z.string().default('bb_admin'),
});

/**
 * DATABASE_URL is required for the pg driver and meaningless for pglite. The
 * variant is chosen before parsing rather than checked in a refinement,
 * because Zod skips an object's refinements while any field is invalid, and
 * "report every problem at once" must still name a missing DATABASE_URL.
 */
const PgliteEnvObject = EnvObject.extend({
  DATABASE_URL: z.string().url().startsWith('postgres').optional(),
});

type ParsedEnv = z.infer<typeof PgliteEnvObject>;

function productionGuards(env: ParsedEnv, ctx: z.RefinementCtx): void {
  if (env.NODE_ENV !== 'production') return;

  // An embedded, single-connection database has no backups, no replicas and
  // no TLS. It is for a developer's laptop.
  if (env.DATABASE_DRIVER === 'pglite') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DATABASE_DRIVER'],
      message: 'the embedded pglite driver is for development and tests only; use pg in production',
    });
  }

  // The most important guard in this file. An authentication stub reaching
  // production would mean anyone on the network can issue blood units.
  if (env.DEV_AUTH_STUB) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DEV_AUTH_STUB'],
      message:
        'the development identity stub can never be enabled in production — ' +
        'it replaces credential verification. Remove DEV_AUTH_STUB from the environment.',
    });
  }

  // Production-only guards. These are the mistakes that actually happen.
  if (env.HOST === '127.0.0.1') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['HOST'],
      message: 'in production HOST must be reachable by the proxy (e.g. 0.0.0.0)',
    });
  }
  if (!env.DATABASE_SSL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DATABASE_SSL'],
      message: 'TLS to the database is mandatory in production',
    });
  }
  if (env.STORAGE_DRIVER === 'filesystem') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['STORAGE_DRIVER'],
      message: 'the filesystem storage driver is for development only',
    });
  }
  if (env.LOG_PRETTY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['LOG_PRETTY'],
      message: 'pretty logging must be off in production; logs are consumed as JSON',
    });
  }
  for (const origin of [
    ...splitOrigins(env.CORS_INTERNAL_ORIGINS),
    ...splitOrigins(env.CORS_PORTAL_ORIGINS),
  ]) {
    if (origin === '*' || origin.startsWith('http://')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_INTERNAL_ORIGINS'],
        message: `origin "${origin}" is not permitted in production: use explicit https origins`,
      });
    }
  }
}

const PgEnvSchema = EnvObject.superRefine(productionGuards);
const PgliteEnvSchema = PgliteEnvObject.superRefine(productionGuards);

function splitOrigins(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export type RawEnv = ParsedEnv;

export interface AppConfig extends RawEnv {
  readonly isProduction: boolean;
  readonly isTest: boolean;
  readonly internalOrigins: readonly string[];
  readonly portalOrigins: readonly string[];
}

let cached: AppConfig | undefined;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed =
    source['DATABASE_DRIVER'] === 'pglite'
      ? PgliteEnvSchema.safeParse(source)
      : PgEnvSchema.safeParse(source);

  if (!parsed.success) {
    // Report every problem at once. Reporting one at a time turns first-time
    // setup into a guessing game.
    const lines = parsed.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(
      `Invalid environment configuration:\n${lines.join('\n')}\n\n` +
        'See .env.example for the full set of variables and docs/07-development-standards.md for setup.',
    );
  }

  const env = parsed.data;
  return {
    ...env,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    internalOrigins: splitOrigins(env.CORS_INTERNAL_ORIGINS),
    portalOrigins: splitOrigins(env.CORS_PORTAL_ORIGINS),
  };
}

export function getConfig(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

/** Test support only. */
export function resetConfigCache(): void {
  cached = undefined;
}
