# E2EE key and file formats (Backend-51, Backend-53, D-24)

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

## Encrypted files (Backend-53)

A chat photo, video, voice note or document is encrypted on the phone before upload. The file's own key never reaches the server.

1. Make a random 32-byte key and a 16-byte iv. Encrypt the file with **AES-256-CTR**. CTR adds no bytes, so the D-21 sizes apply to the ciphertext as they did to the file.
2. `POST /uploads { purpose: "chat_e2ee", chatId, kind, contentType: "application/octet-stream", bytes, filename: "encrypted", clientId }`. Then PUT the ciphertext to `url` and call `POST /uploads/{uploadId}/complete { kind, contentType: "application/octet-stream" }`.
   - `kind` (`image` | `video` | `audio` | `document`) is the only thing the server learns about the file.
   - The server does not store the filename. Put the real name, type, size, width, height and duration in the encrypted message.
3. For a photo or video, upload a small encrypted thumbnail the same way, as a second `chat_e2ee` upload of kind `image`, with its own key.
4. The encrypted message (Backend-52) carries, for the file and the thumbnail: the asset id, key, iv and the SHA-256 of the ciphertext (standard base64), plus the real metadata.
   - The exact JSON is for Backend-52 / Mobile-40 to fix.
5. The receiver calls `GET /media/{id}/url`, which returns `encrypted: true` and `mime: application/octet-stream`. They download the ciphertext, **check its SHA-256 before decrypting**, then decrypt with the key and iv.

What the server does with these files:

- It never makes a thumbnail, poster, preview, blurhash or transcode of them. The database refuses one (`ck_media_encrypted`).
- Every other rule is the chat-file rule unchanged: who may read a file, expiry, clear chat, and storage usage (which counts the encrypted size). Media Hub never lists them.
- Until Backend-52, an encrypted file cannot be sent in a message in clear: `422 mediaId`.

| Status | When |
| --- | --- |
| 400 `contentType` | `contentType` is not `application/octet-stream` at start, or the store holds something else at complete |
| 404 | Not a current member of `chatId`; or `GET /media/{id}/url` for a file you can't read |
| 409 | The `clientId` was already used for a different upload (e.g. a clear `chat` upload) |
| 422 `bytes` | Over D-21: a photo over 16 MB; a video, audio file or document over 100 MB |
