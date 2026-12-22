import { z } from 'zod';

import { DEVICE_ID, isPublicKey, isSignature, KEY_ID } from './e2ee-keys.js';

const publicKey = z.string().refine(isPublicKey, 'must be a 32-byte key in unpadded base64 (43 characters)');
const signature = z.string().refine(isSignature, 'must be a 64-byte Ed25519 signature in unpadded base64 (86 characters)');
const deviceId = z.string().regex(DEVICE_ID, 'must be 1-64 letters, digits, - or _');
const keyId = z.string().regex(KEY_ID, 'must be 1-64 base64 or URL-safe characters');

const signedKey = z.object({ keyId, key: publicKey, signature });

/** `PUT /e2ee/keys` (Backend-51). */
export const putKeysSchema = z.object({
  deviceId,
  /** Curve25519, the Olm identity key. */
  identityKey: publicKey,
  /** Ed25519, which signs everything below. */
  signingKey: publicKey,
  /** Over `devicePayload(...)`. */
  signature,
  /** Over `fallbackKeyPayload(...)`. */
  fallbackKey: signedKey,
});

/** `POST /e2ee/one-time-keys`: up to 100 at a time. */
export const oneTimeKeysSchema = z.object({
  deviceId,
  keys: z
    .array(signedKey)
    .min(1)
    .max(100)
    .refine((keys) => new Set(keys.map((k) => k.keyId)).size === keys.length, 'keyIds must be different'),
});

/** `POST /e2ee/claim`. */
export const claimSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(50),
});

export type PutKeysDto = z.infer<typeof putKeysSchema>;
export type OneTimeKeysDto = z.infer<typeof oneTimeKeysSchema>;
export type ClaimDto = z.infer<typeof claimSchema>;
