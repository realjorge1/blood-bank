/**
 * Column-level encryption for donor and patient identity (NFR-08).
 *
 * Names, national identifiers, phone numbers and addresses are stored as
 * ciphertext. The key is held outside the database, so a stolen backup does
 * not disclose who gave blood. Exact-match search works through blind indexes:
 * a keyed HMAC of the normalised value, computed here and compared in SQL, so
 * the plaintext never reaches a query, a query log or a slow-query report.
 *
 * Envelope, version 1:
 *
 *     [0x01][key id][12-byte IV][16-byte GCM tag][ciphertext]
 *
 * The key id travels with every value. That is the whole of the rotation path:
 * add a new key as active, keep the old one as retired, and every existing
 * value stays readable while `reencrypt` moves rows across in the background.
 * Nothing is ever re-keyed by a migration, and no value is ever unreadable
 * mid-rotation (roadmap M2: build this while there are zero rows).
 *
 * WHERE THE KEYS LIVE is OD-10, and it is the one open decision whose
 * mishandling is unrecoverable: lose the active key and every donor name
 * encrypted under it is gone. Until OD-10 is settled the keys come from the
 * environment, which is adequate for development and nothing else.
 */

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const FORMAT_VERSION = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 2;

export interface PhiKeyMaterial {
  /** Key id -> raw key material (at least 32 bytes). */
  readonly encryptionKeys: ReadonlyMap<number, Buffer>;
  readonly activeKeyId: number;
  readonly blindIndexKey: Buffer;
}

/** The fields a blind index is computed for. Each is a separate HMAC domain. */
export type BlindIndexField = 'national_id' | 'phone' | 'identity';

export interface PhiCrypto {
  readonly activeKeyId: number;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
  /** True when the value is under a key other than the active one. */
  needsReencryption(ciphertext: Buffer): boolean;
  /** Decrypt under whichever key it carries, encrypt under the active key. */
  reencrypt(ciphertext: Buffer): Buffer;
  blindIndex(field: BlindIndexField, value: string): Buffer;
}

/**
 * Derive the working key with HKDF rather than using the configured bytes
 * directly, so `openssl rand -base64 32` and `-base64 48` both produce a valid
 * AES-256 key, and the encryption and index keys can never be confused even if
 * someone configures the same material for both.
 */
function deriveKey(material: Buffer, purpose: string): Buffer {
  if (material.length < 32) {
    throw new Error(
      `${purpose}: key material must be at least 32 bytes — generate it with: openssl rand -base64 32`,
    );
  }
  return Buffer.from(hkdfSync('sha256', material, 'haemos-phi-v1', purpose, 32));
}

export function createPhiCrypto(material: PhiKeyMaterial): PhiCrypto {
  if (
    !Number.isInteger(material.activeKeyId) ||
    material.activeKeyId < 1 ||
    material.activeKeyId > 255
  ) {
    throw new Error('the active PHI key id must be an integer from 1 to 255');
  }

  const keys = new Map<number, Buffer>();
  for (const [id, raw] of material.encryptionKeys) {
    keys.set(id, deriveKey(raw, `aes-256-gcm:${String(id)}`));
  }

  const active = keys.get(material.activeKeyId);
  if (active === undefined) {
    throw new Error(
      `no PHI encryption key is configured for the active key id ${String(material.activeKeyId)}`,
    );
  }

  const indexKey = deriveKey(material.blindIndexKey, 'blind-index');

  function encryptWith(keyId: number, key: Buffer, plaintext: string): Buffer {
    const header = Buffer.from([FORMAT_VERSION, keyId]);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    // The header is authenticated: a value cannot be relabelled with another
    // key id without failing decryption.
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([header, iv, cipher.getAuthTag(), body]);
  }

  function keyIdOf(ciphertext: Buffer): number {
    if (ciphertext.length < HEADER_BYTES + IV_BYTES + TAG_BYTES) {
      throw new Error('ciphertext is too short to be a PHI envelope');
    }
    if (ciphertext[0] !== FORMAT_VERSION) {
      throw new Error(`unsupported PHI envelope version ${String(ciphertext[0])}`);
    }
    const keyId = ciphertext[1];
    if (keyId === undefined) throw new Error('PHI envelope has no key id');
    return keyId;
  }

  function decrypt(ciphertext: Buffer): string {
    const keyId = keyIdOf(ciphertext);
    const key = keys.get(keyId);
    if (key === undefined) {
      // Not a fallback to another key: a value under an unknown key is a
      // configuration fault that must surface, not a string to guess at.
      throw new Error(`PHI value is encrypted under key ${String(keyId)}, which is not configured`);
    }
    const header = ciphertext.subarray(0, HEADER_BYTES);
    const iv = ciphertext.subarray(HEADER_BYTES, HEADER_BYTES + IV_BYTES);
    const tag = ciphertext.subarray(HEADER_BYTES + IV_BYTES, HEADER_BYTES + IV_BYTES + TAG_BYTES);
    const body = ciphertext.subarray(HEADER_BYTES + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  }

  return {
    activeKeyId: material.activeKeyId,
    encrypt: (plaintext) => encryptWith(material.activeKeyId, active, plaintext),
    decrypt,
    needsReencryption: (ciphertext) => keyIdOf(ciphertext) !== material.activeKeyId,
    reencrypt: (ciphertext) => encryptWith(material.activeKeyId, active, decrypt(ciphertext)),
    blindIndex: (field, value) =>
      createHmac('sha256', indexKey).update(`${field}\u0000${value}`, 'utf8').digest(),
  };
}

/**
 * Parse key material from configuration.
 *
 * `retired` is `id:base64,id:base64` — keys that may still decrypt but never
 * encrypt. A key leaves this list only once `reencrypt` has moved every row
 * off it, and never before.
 */
export function phiKeyMaterialFromConfig(config: {
  readonly PHI_ENCRYPTION_KEY_B64: string;
  readonly PHI_ENCRYPTION_KEY_ID: number;
  readonly PHI_ENCRYPTION_RETIRED_KEYS?: string | undefined;
  readonly PHI_BLIND_INDEX_KEY_B64: string;
}): PhiKeyMaterial {
  const keys = new Map<number, Buffer>();
  keys.set(config.PHI_ENCRYPTION_KEY_ID, Buffer.from(config.PHI_ENCRYPTION_KEY_B64, 'base64'));

  for (const entry of (config.PHI_ENCRYPTION_RETIRED_KEYS ?? '').split(',')) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const separator = trimmed.indexOf(':');
    const id = Number(trimmed.slice(0, separator));
    if (separator < 1 || !Number.isInteger(id) || id < 1 || id > 255) {
      throw new Error('PHI_ENCRYPTION_RETIRED_KEYS must be id:base64 pairs with ids from 1 to 255');
    }
    if (keys.has(id)) throw new Error(`PHI key id ${String(id)} is configured twice`);
    keys.set(id, Buffer.from(trimmed.slice(separator + 1), 'base64'));
  }

  return {
    encryptionKeys: keys,
    activeKeyId: config.PHI_ENCRYPTION_KEY_ID,
    blindIndexKey: Buffer.from(config.PHI_BLIND_INDEX_KEY_B64, 'base64'),
  };
}

// ---------------------------------------------------------------------------
// Normalisation for blind indexes
//
// A blind index only matches what normalises identically, so normalisation is
// part of the index's definition. Changing any function below orphans every
// index computed with the old one; it needs a re-index job, not an edit.
// ---------------------------------------------------------------------------

export function normaliseNationalId(value: string): string {
  return value.toUpperCase().replace(/[\s\-./]/g, '');
}

export function normalisePhone(value: string): string {
  // Digits only. A leading international prefix is kept as digits, so
  // "+254 712 345 678" and "254712345678" index identically.
  return value.replace(/\D/g, '');
}

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

/** American Soundex: a coarse phonetic code, so Wanjiku and Wanjikuu collide. */
export function soundex(name: string): string {
  const letters = stripDiacritics(name)
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const first = letters[0];
  if (first === undefined) return '0000';

  const CODES: Readonly<Record<string, string>> = {
    B: '1',
    F: '1',
    P: '1',
    V: '1',
    C: '2',
    G: '2',
    J: '2',
    K: '2',
    Q: '2',
    S: '2',
    X: '2',
    Z: '2',
    D: '3',
    T: '3',
    L: '4',
    M: '5',
    N: '5',
    R: '6',
  };

  let out = first;
  let previous = CODES[first] ?? '';

  for (const char of letters.slice(1)) {
    // H and W do not separate two letters with the same code; vowels do.
    if (char === 'H' || char === 'W') continue;
    const code = CODES[char] ?? '';
    if (code === '') {
      previous = '';
      continue;
    }
    if (code !== previous) out += code;
    previous = code;
    if (out.length === 4) break;
  }

  return out.padEnd(4, '0');
}

/**
 * The deliberately lossy duplicate fingerprint (FR-DNR-02): sounds-like family
 * name, first initial, birth year. It collides on purpose — two records that
 * share it are SHOWN to an operator as possible duplicates, and are never
 * merged by the system.
 */
export function identityFingerprint(
  familyName: string,
  givenName: string,
  dateOfBirth: string,
): string {
  const initial = stripDiacritics(givenName)
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 1);
  return `${soundex(familyName)}|${initial}|${dateOfBirth.slice(0, 4)}`;
}
