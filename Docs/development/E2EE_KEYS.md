# E2EE key formats (Backend-51, D-24)

The contract between the phones and the key directory (`/api/v1/e2ee/...`). The server checks every signature on upload, and the phone checks them again on every claim.

> **Status: proposed by Backend-51; Mobile-38 to confirm.** The spike was meant to fix these formats first, and has not run yet. They follow vodozemac's own encodings, so a vodozemac binding should produce them with no conversion. If the spike needs a change, change the version prefix (`-v2`) instead of the meaning of `-v1`.

## Encodings

| Value | What | Encoding |
| --- | --- | --- |
| `identityKey` | Curve25519 identity key (`Account::curve25519_key()`) | 32 bytes, **unpadded standard base64** (43 characters), as vodozemac's `to_base64()` |
| `signingKey` | Ed25519 key (`Account::ed25519_key()`) | 32 bytes, unpadded base64 (43) |
| one-time / fallback `key` | Curve25519 (`one_time_keys()`, `fallback_key()`) | 32 bytes, unpadded base64 (43) |
| `keyId` | vodozemac `KeyId` | its `to_base64()` (any 1–64 base64 / URL-safe characters are accepted) |
| `signature` | Ed25519 (`Account::sign(...)`) | 64 bytes, unpadded base64 (86 characters) |
| `deviceId` | chosen by the app at install | 1–64 of `A–Z a–z 0–9 _ -`; a new install chooses a new one |

The server refuses padding (`=`), URL-safe characters (`-`, `_`) in keys, the wrong length, and non-canonical spellings: **400**, naming the field.

## What is signed

Each signature uses the device's Ed25519 key over a UTF-8 string of lines joined by `\n` (no trailing newline). `userId` is the account's id as the API returns it (lower-case UUID).

| Signature | String |
| --- | --- |
| device (`PUT /e2ee/keys` → `signature`) | `mm-e2ee-device-v1` `\n` userId `\n` deviceId `\n` identityKey `\n` signingKey |
| each one-time key | `mm-e2ee-otk-v1` `\n` userId `\n` deviceId `\n` keyId `\n` key |
| the fallback key | `mm-e2ee-fallback-v1` `\n` userId `\n` deviceId `\n` keyId `\n` key |

Example device string for user `0193a1b2-0000-7000-8000-000000000001` on device `PIXEL7_3F2A`:

```text
mm-e2ee-device-v1
0193a1b2-0000-7000-8000-000000000001
PIXEL7_3F2A
<identityKey>
<signingKey>
```

The account and device are inside every signed string, so a key can't be replayed for another person or another phone. The prefix differs between one-time and fallback keys, so one can't pass for the other: the claim says `fallback: true | false`, and the phone verifies with the matching prefix.

## The flow

1. **Install:** create the vodozemac `Account`. `PUT /e2ee/keys` sends the device keys and the fallback key. `POST /e2ee/one-time-keys` sends up to 100 keys per call, with at most 500 stored. Then `mark_keys_as_published()`.
2. **Top up:** check `GET /e2ee/one-time-keys/count` (on app start, and after `e2ee.keys_changed` traffic). When it is low, generate and upload more.
3. **Rotate the fallback key:** `PUT /e2ee/keys` again with the same deviceId and keys and the new fallback key. Contacts are not told.
4. **Start a session with someone:** `POST /e2ee/claim { userIds }`. For each user:
   - Check `device.signature`, then `oneTimeKey.signature` with the right prefix.
   - Compare `identityKey` with the one you stored for them. If it differs, show "security code changed".
   - Then `create_outbound_session(identityKey, oneTimeKey.key)`.
   - `device: null` means they haven't set up encryption yet.
5. **New phone or reinstall:** a new deviceId and new keys. The server deletes the old one-time keys and moves `keysChangedAt`. Everyone in a chat with you gets the WebSocket event `e2ee.keys_changed { userId, firstKeys: false, keysChangedAt }`. A first-ever upload sends `firstKeys: true`, so no "changed" line.
6. **Security code:** `GET /e2ee/keys/{userId}` returns the identity keys to compare (QR / 60 digits, Mobile-42).

## Who may use whose keys

Someone you may message (D-19: family, connected, a direct chat) or someone you are in a chat with now, and never with a block either way:

- A stranger claiming gets **403**. A block either way gets **403 `chat_blocked`**.
- `GET /e2ee/keys/{userId}` for either of them gets **404**, like a profile.
- A claim is all or nothing: one refused user, and nothing is claimed for the others either.

## Errors

| Status | When |
| --- | --- |
| 400 | A key or signature that doesn't verify. `errors[].field` names it, e.g. `signature`, `fallbackKey.signature`, `keys.3.signature`. Also: more than 100 keys in one call, or more than 500 stored. |
| 403 | Claiming someone you may not message; `code: chat_blocked` for a block |
| 404 | `GET /e2ee/keys/{userId}` for someone you may not message |
| 409 `device_mismatch` | One-time keys for a deviceId that isn't your current device (a new phone replaced it), or before `PUT /e2ee/keys` |
| 409 `key_id_taken` | A keyId already used for a different key. Re-sending the same key is fine, and ignored. |
