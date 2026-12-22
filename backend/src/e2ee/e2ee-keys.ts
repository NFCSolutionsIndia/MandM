import { createPublicKey, verify } from 'node:crypto';

/**
 * The E2EE key formats (Backend-51, D-24). The contract with the phones:
 * Docs/development/E2EE_KEYS.md. Change it only with a new version prefix.
 *
 * Keys and signatures are vodozemac's own encoding: unpadded standard base64
 * (Curve25519 / Ed25519 public keys 32 bytes = 43 characters, Ed25519
 * signatures 64 bytes = 86 characters). Every signature is made with the
 * device's Ed25519 signing key (vodozemac `Account::sign`) over a UTF-8
 * string of lines that names the account and the device, so a key can never
 * be replayed for another person or another phone.
 */

export const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const KEY_ID = /^[A-Za-z0-9+/=_-]{1,64}$/;

/** What the device signature covers. */
export function devicePayload(userId: string, deviceId: string, identityKey: string, signingKey: string): string {
  return ['mm-e2ee-device-v1', userId, deviceId, identityKey, signingKey].join('\n');
}

/** What a one-time key's signature covers. */
export function oneTimeKeyPayload(userId: string, deviceId: string, keyId: string, key: string): string {
  return ['mm-e2ee-otk-v1', userId, deviceId, keyId, key].join('\n');
}

/** What the fallback key's signature covers (its own prefix: never valid as a one-time key). */
export function fallbackKeyPayload(userId: string, deviceId: string, keyId: string, key: string): string {
  return ['mm-e2ee-fallback-v1', userId, deviceId, keyId, key].join('\n');
}

/** Exactly `bytes` bytes in canonical unpadded standard base64, or null. */
export function decodeKey(value: string, bytes: number): Buffer | null {
  if (!/^[A-Za-z0-9+/]+$/.test(value)) return null;
  const raw = Buffer.from(value, 'base64');
  if (raw.length !== bytes) return null;
  // Canonical only: one key, one spelling (no stray bits in the last character).
  return raw.toString('base64').replace(/=+$/, '') === value ? raw : null;
}

export const isPublicKey = (value: string) => decodeKey(value, 32) !== null;
export const isSignature = (value: string) => decodeKey(value, 64) !== null;

/** DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows. */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/** Is `signature` the Ed25519 signature of `payload` by `signingKey` (both base64)? */
export function verifySignature(signingKey: string, payload: string, signature: string): boolean {
  const key = decodeKey(signingKey, 32);
  const sig = decodeKey(signature, 64);
  if (!key || !sig) return false;
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI, key]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(payload, 'utf8'), publicKey, sig);
  } catch {
    return false;
  }
}
