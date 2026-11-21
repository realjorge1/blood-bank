/**
 * NFR-12: logs must be free of PHI.
 *
 * This suite is the guard on that requirement. It builds a logger with the
 * REAL production options (via `buildLoggerOptions`, so the test cannot pass
 * against a config the application does not use), writes payloads containing
 * every denylisted key, and asserts the sensitive VALUE never appears in the
 * emitted JSON — including nested and inside arrays.
 *
 * A test that only checked the top level would pass while a module logging
 * `{ patient: { familyName } }` leaked a name into the log aggregator.
 */

import { describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import {
  PHI_KEYS,
  SECRET_KEYS,
  buildLoggerOptions,
  createLogger,
  redactDeep,
} from '../src/core/logger.js';

const SENTINEL = 'ZZ-SENSITIVE-VALUE-ZZ';

/** A logger using the production options, writing into a captured array. */
function captured(): { log: (payload: object, message: string) => void; output: () => string } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });

  const logger = pino(buildLoggerOptions({ level: 'info', pretty: false }), stream);

  return {
    log: (payload, message) => {
      logger.info(payload, message);
    },
    output: () => lines.join('\n'),
  };
}

describe('pino redaction with the production configuration', () => {
  it('redacts every denylisted key logged at the top level', () => {
    const sink = captured();
    const payload: Record<string, unknown> = {};
    for (const key of [...PHI_KEYS, ...SECRET_KEYS]) payload[key] = SENTINEL;

    sink.log(payload, 'top level');

    const output = sink.output();
    expect(output).not.toContain(SENTINEL);
    expect(output).toContain('[redacted]');
  });

  it('redacts denylisted keys one level down', () => {
    const sink = captured();
    sink.log({ patient: { familyName: SENTINEL, nationalId: SENTINEL } }, 'one deep');
    expect(sink.output()).not.toContain(SENTINEL);
  });

  it('redacts denylisted keys two and three levels down', () => {
    const sink = captured();
    sink.log({ request: { patient: { phone: SENTINEL } } }, 'two deep');
    sink.log({ a: { b: { c: { email: SENTINEL } } } }, 'three deep');
    expect(sink.output()).not.toContain(SENTINEL);
  });

  it('redacts the authorization header', () => {
    const sink = captured();
    sink.log({ req: { headers: { authorization: `Bearer ${SENTINEL}` } } }, 'request');
    expect(sink.output()).not.toContain(SENTINEL);
  });

  it('keeps non-sensitive identifiers so logs stay diagnosable', () => {
    const sink = captured();
    sink.log(
      {
        unitId: '0f1c2d3e-0000-0000-0000-000000000001',
        status: 'available',
        correlationId: '01JD5MZ9',
        familyName: SENTINEL,
      },
      'unit released',
    );

    const output = sink.output();
    expect(output).not.toContain(SENTINEL);
    // The opaque identifiers are what make a log line useful; they must survive.
    expect(output).toContain('0f1c2d3e-0000-0000-0000-000000000001');
    expect(output).toContain('available');
    expect(output).toContain('01JD5MZ9');
  });
});

describe('redactDeep — for open-ended payloads', () => {
  it('redacts at arbitrary depth', () => {
    const payload = {
      request: {
        patient: {
          familyName: SENTINEL,
          details: { nationalId: SENTINEL, contact: { phone: SENTINEL } },
        },
      },
    };
    expect(JSON.stringify(redactDeep(payload))).not.toContain(SENTINEL);
  });

  it('redacts inside arrays', () => {
    const payload = { donors: [{ givenName: SENTINEL }, { phone: SENTINEL }] };
    expect(JSON.stringify(redactDeep(payload))).not.toContain(SENTINEL);
  });

  it('terminates on a deeply nested structure rather than recursing forever', () => {
    let nested: Record<string, unknown> = { familyName: SENTINEL };
    for (let i = 0; i < 50; i += 1) nested = { child: nested };

    const safe = JSON.stringify(redactDeep(nested));
    expect(safe).toContain('[truncated]');
    expect(safe).not.toContain(SENTINEL);
  });

  it('passes through primitives and null', () => {
    expect(redactDeep(null)).toBeNull();
    expect(redactDeep(undefined)).toBeUndefined();
    expect(redactDeep(42)).toBe(42);
    expect(redactDeep('plain')).toBe('plain');
  });
});

describe('the denylist covers what the schema stores', () => {
  it('includes every conventional name for an identifying column', () => {
    const required = [
      'givenName',
      'familyName',
      'nationalId',
      'phone',
      'email',
      'address',
      'dateOfBirth',
      'clinicalIndication',
      'signsAndSymptoms',
    ];
    for (const key of required) {
      expect(PHI_KEYS as readonly string[], `${key} must be on the PHI denylist`).toContain(key);
    }
  });

  it('includes snake_case variants, since database rows arrive that way', () => {
    for (const key of ['national_id', 'date_of_birth', 'family_name', 'given_name']) {
      expect(PHI_KEYS as readonly string[]).toContain(key);
    }
  });

  it('includes credential field names', () => {
    for (const key of ['password', 'passwordHash', 'token', 'refreshToken', 'privateKey']) {
      expect(SECRET_KEYS as readonly string[]).toContain(key);
    }
  });
});

describe('logger construction', () => {
  it('creates a logger at the requested level', () => {
    expect(createLogger({ level: 'warn', pretty: false }).level).toBe('warn');
  });

  it('serialises an Error without throwing', () => {
    const logger = createLogger({ level: 'info', pretty: false });
    expect(() => logger.error({ err: new Error('boom') }, 'failed')).not.toThrow();
  });
});
