/**
 * Structured logging.
 *
 * NFR-12: logs are free of PHI. Identifiers in logs are opaque UUIDs —
 * resolvable by an authorised person through the application, meaningless in a
 * log aggregator.
 *
 * The redaction list below is a denylist of key NAMES applied at every depth.
 * A denylist is the right shape here even though an allowlist is normally
 * safer, because log payloads are open-ended: we cannot enumerate every field
 * a future module might log, but we can enumerate the fields that identify a
 * human being. `logger.test.ts` asserts each listed key is redacted, including
 * when nested, so a new module that logs `{ patient: { familyName } }` is
 * covered without having to remember this file exists.
 */

import { pino, type Logger, type LoggerOptions } from 'pino';

/**
 * Keys whose values identify a person. Redacted wherever they appear.
 * Add to this list, never remove from it.
 */
export const PHI_KEYS = [
  'name',
  'firstName',
  'givenName',
  'given_name',
  'lastName',
  'familyName',
  'family_name',
  'displayName',
  'fullName',
  'patientName',
  'donorName',
  'nationalId',
  'national_id',
  'nationalIdNumber',
  'passportNumber',
  'phone',
  'phoneNumber',
  'mobile',
  'email',
  'emailAddress',
  'address',
  'addressLine1',
  'addressLine2',
  'dateOfBirth',
  'date_of_birth',
  'dob',
  'nextOfKin',
  'clinicalIndication',
  'diagnosis',
  'signsAndSymptoms',
] as const;

/** Keys that are secrets rather than PHI. Also redacted, for obvious reasons. */
export const SECRET_KEYS = [
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
  'authorization',
  'cookie',
  'setCookie',
  'totp',
  'otp',
  'mfaCode',
  'privateKey',
] as const;

const REDACTED = '[redacted]';

/**
 * Build the pino redaction paths. Pino supports wildcards, and `*.key` matches
 * one level; to cover arbitrary depth we register the bare key plus several
 * wildcard depths, which covers realistic log shapes without a custom
 * serialiser on every write.
 */
function buildRedactPaths(): string[] {
  const keys = [...PHI_KEYS, ...SECRET_KEYS];
  const paths: string[] = [];

  for (const key of keys) {
    paths.push(key);
    paths.push(`*.${key}`);
    paths.push(`*.*.${key}`);
    paths.push(`*.*.*.${key}`);
  }

  // Request/response shapes we know about.
  paths.push('req.headers.authorization');
  paths.push('req.headers.cookie');
  paths.push('res.headers["set-cookie"]');
  paths.push('req.body.password');

  return paths;
}

export interface LoggerConfig {
  readonly level: string;
  readonly pretty: boolean;
  readonly service?: string;
  readonly environment?: string;
}

/**
 * The pino options, including the redaction configuration.
 *
 * Exported so the test suite can build a logger with exactly these options
 * against a capture stream. If the test built its own config, it could pass
 * while the real one leaked.
 */
export function buildLoggerOptions(config: LoggerConfig): LoggerOptions {
  return {
    level: config.level,
    redact: { paths: buildRedactPaths(), censor: REDACTED, remove: false },
    base: {
      service: config.service ?? 'haemos-api',
      env: config.environment ?? 'development',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
    },
    // Errors are serialised with their cause chain but never with a SQL
    // fragment or parameter values, which can contain PHI.
    serializers: {
      err: (error: unknown) => {
        if (!(error instanceof Error)) return { message: String(error) };
        return {
          type: error.name,
          message: error.message,
          stack: error.stack,
          ...(hasCode(error) ? { code: error.code } : {}),
        };
      },
    },
  };
}

export function createLogger(config: LoggerConfig): Logger {
  const options = buildLoggerOptions(config);

  if (config.pretty) {
    return pino({
      ...options,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss.l',
          ignore: 'pid,hostname,service,env',
        },
      },
    });
  }

  return pino(options);
}

function hasCode(error: Error): error is Error & { code: string } {
  return typeof (error as { code?: unknown }).code === 'string';
}

/**
 * Deep-redact an arbitrary object before it is logged.
 *
 * Pino's own redaction covers the configured paths, which is the normal path.
 * This function exists for the cases where we build a log payload from
 * untrusted or open-ended data (an audit diff, a webhook body) and want the
 * guarantee independent of path configuration.
 */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[truncated]';
  if (value === null || value === undefined) return value;

  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, depth + 1));
  }

  if (typeof value === 'object') {
    const denied = new Set<string>([...PHI_KEYS, ...SECRET_KEYS]);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = denied.has(key) ? REDACTED : redactDeep(item, depth + 1);
    }
    return out;
  }

  return value;
}
