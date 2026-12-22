import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  decodeKey,
  devicePayload,
  fallbackKeyPayload,
  isPublicKey,
  isSignature,
  oneTimeKeyPayload,
  verifySignature,
} from './e2ee-keys.js';

/** As vodozemac encodes: unpadded standard base64. */
const b64 = (buf: Buffer) => buf.toString('base64').replace(/=+$/, '');

function signingPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  return { key: b64(raw), sign: (payload: string) => b64(sign(null, Buffer.from(payload, 'utf8'), privateKey)) };
}

describe('E2EE key formats (Backend-51)', () => {
  it('payloads: one line each, versioned, naming the account and the device', () => {
    expect(devicePayload('u1', 'PHONE1', 'IK', 'SK')).toBe('mm-e2ee-device-v1\nu1\nPHONE1\nIK\nSK');
    expect(oneTimeKeyPayload('u1', 'PHONE1', 'AAAAAQ', 'K')).toBe('mm-e2ee-otk-v1\nu1\nPHONE1\nAAAAAQ\nK');
    expect(fallbackKeyPayload('u1', 'PHONE1', 'AAAAAQ', 'K')).toBe('mm-e2ee-fallback-v1\nu1\nPHONE1\nAAAAAQ\nK');
  });

  it('keys and signatures: exactly 32 / 64 bytes, canonical unpadded base64 only', () => {
    const key = b64(randomBytes(32));
    expect(key).toHaveLength(43);
    expect(isPublicKey(key)).toBe(true);
    expect(isPublicKey(`${key}=`)).toBe(false); // padded
    expect(isPublicKey(b64(randomBytes(31)))).toBe(false);
    expect(isPublicKey(b64(randomBytes(33)))).toBe(false);
    // URL-safe base64 is not vodozemac's encoding.
    const fb = b64(Buffer.alloc(32, 0xfb));
    expect(fb).toMatch(/[+/]/);
    expect(isPublicKey(fb)).toBe(true);
    expect(isPublicKey(fb.replace(/\+/g, '-').replace(/\//g, '_'))).toBe(false);
    expect(isSignature(b64(randomBytes(64)))).toBe(true);
    expect(isSignature(b64(randomBytes(32)))).toBe(false);
    // 32 zero bytes are 43 'A's; a last 'B' sets an unused bit: same bytes, not canonical.
    expect(isPublicKey('A'.repeat(43))).toBe(true);
    expect(decodeKey(`${'A'.repeat(42)}B`, 32)).toBeNull();
  });

  it('verifies an Ed25519 signature made like vodozemac Account::sign, and nothing else', () => {
    const device = signingPair();
    const other = signingPair();
    const payload = devicePayload('u1', 'PHONE1', b64(randomBytes(32)), device.key);
    const sig = device.sign(payload);
    expect(verifySignature(device.key, payload, sig)).toBe(true);
    expect(verifySignature(other.key, payload, sig)).toBe(false);
    expect(verifySignature(device.key, `${payload} `, sig)).toBe(false);
    expect(verifySignature(device.key, payload, other.sign(payload))).toBe(false);
    expect(verifySignature('not-a-key', payload, sig)).toBe(false);
  });

  it('a fallback signature is never valid as a one-time key signature (own prefix)', () => {
    const device = signingPair();
    const key = b64(randomBytes(32));
    const sig = device.sign(fallbackKeyPayload('u1', 'PHONE1', 'AAAAAQ', key));
    expect(verifySignature(device.key, oneTimeKeyPayload('u1', 'PHONE1', 'AAAAAQ', key), sig)).toBe(false);
  });
});
