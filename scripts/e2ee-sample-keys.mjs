// Backend-51: signed request bodies for the E2EE key directory, for trying the
// endpoints in Postman ("1r · Mobile API — E2EE key directory"). Postman cannot
// make Ed25519 signatures; the app makes them with vodozemac. This makes them
// the same way (Docs/development/E2EE_KEYS.md), with throwaway keys.
//
// Usage:  node scripts/e2ee-sample-keys.mjs <userId> [deviceId] [oneTimeKeyCount]
//   prints two JSON bodies: PUT /e2ee/keys and POST /e2ee/one-time-keys.
// The userId must be the account you send them as, or the signatures fail (400).
// Test keys only: the private keys are thrown away, so nothing can decrypt with them.

import { generateKeyPairSync, sign } from 'node:crypto';

const [userId, deviceId = `POSTMAN_${Date.now().toString(36).toUpperCase()}`, n = '5'] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(userId ?? '')) {
  console.error('usage: node scripts/e2ee-sample-keys.mjs <userId> [deviceId] [oneTimeKeyCount]');
  process.exit(2);
}

const b64 = (buf) => buf.toString('base64').replace(/=+$/, '');
const raw = (publicKey) => b64(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url'));
const curveKey = () => raw(generateKeyPairSync('x25519').publicKey);

const ed = generateKeyPairSync('ed25519');
const signingKey = raw(ed.publicKey);
const identityKey = curveKey();
const signLines = (...lines) => b64(sign(null, Buffer.from(lines.join('\n'), 'utf8'), ed.privateKey));

let next = 1;
const keyId = () => {
  const id = Buffer.alloc(8);
  id.writeBigUInt64BE(BigInt(next++));
  return b64(id);
};

const fbId = keyId();
const fbKey = curveKey();
const keysBody = {
  deviceId,
  identityKey,
  signingKey,
  signature: signLines('mm-e2ee-device-v1', userId, deviceId, identityKey, signingKey),
  fallbackKey: { keyId: fbId, key: fbKey, signature: signLines('mm-e2ee-fallback-v1', userId, deviceId, fbId, fbKey) },
};

const oneTimeKeysBody = {
  deviceId,
  keys: Array.from({ length: Math.min(100, Math.max(1, Number(n) || 5)) }, () => {
    const id = keyId();
    const key = curveKey();
    return { keyId: id, key, signature: signLines('mm-e2ee-otk-v1', userId, deviceId, id, key) };
  }),
};

console.log('PUT /api/v1/e2ee/keys');
console.log(JSON.stringify(keysBody, null, 2));
console.log('\nPOST /api/v1/e2ee/one-time-keys');
console.log(JSON.stringify(oneTimeKeysBody, null, 2));
