import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, uuid, varchar } from 'drizzle-orm/pg-core';

import { createdAt, utcTimestamp } from './columns.js';
import { users } from './identity.js';

/**
 * End-to-end encryption, the key directory (Backend-51, D-24, vodozemac Olm).
 *
 * Only PUBLIC keys live here: what another phone needs to start an Olm
 * session with this one. Private keys never leave the phone. Every key and
 * signature is vodozemac's unpadded standard base64 (Curve25519 and Ed25519
 * keys: 32 bytes, 43 characters; signatures: 64 bytes, 86 characters). What
 * each signature covers: Docs/development/E2EE_KEYS.md.
 *
 * No direct table access for the API: every read and write goes through the
 * SECURITY DEFINER functions of migration 0048 (owner writes; others read only
 * through the claim, which hands out each one-time key once).
 */

/** One phone per account (D-24): a new phone replaces the row and its one-time keys. */
export const e2eeDevices = pgTable(
  'e2ee_devices',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Chosen by the phone; a new id means a new phone (or a reinstall). */
    deviceId: varchar('device_id', { length: 64 }).notNull(),
    /** Curve25519: the Olm identity key. */
    identityKey: varchar('identity_key', { length: 64 }).notNull(),
    /** Ed25519: signs the device keys and every one-time / fallback key. */
    signingKey: varchar('signing_key', { length: 64 }).notNull(),
    /** Ed25519 signature over the device keys (E2EE_KEYS.md). */
    signature: varchar('signature', { length: 128 }).notNull(),
    /** Curve25519 fallback key: handed out when the one-time keys run out. */
    fallbackKeyId: varchar('fallback_key_id', { length: 64 }).notNull(),
    fallbackKey: varchar('fallback_key', { length: 64 }).notNull(),
    fallbackSignature: varchar('fallback_signature', { length: 128 }).notNull(),
    createdAt: createdAt(),
    updatedAt: utcTimestamp('updated_at').notNull().default(sql`now()`),
    /** When the identity changed (a new device, or new identity keys): "security code changed". */
    keysChangedAt: utcTimestamp('keys_changed_at').notNull().default(sql`now()`),
  },
  (t) => [
    check('ck_e2ee_devices_device_id', sql`${t.deviceId} ~ '^[A-Za-z0-9_-]{1,64}$'`),
  ],
).enableRLS();

/** Curve25519 one-time keys of the current device; each is claimed (and deleted) once. */
export const e2eeOneTimeKeys = pgTable(
  'e2ee_one_time_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => e2eeDevices.userId, { onDelete: 'cascade' }),
    keyId: varchar('key_id', { length: 64 }).notNull(),
    key: varchar('key', { length: 64 }).notNull(),
    signature: varchar('signature', { length: 128 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_e2ee_one_time_keys', columns: [t.userId, t.keyId] }),
    // Claim the oldest first.
    index('ix_e2ee_one_time_keys_claim').on(t.userId, t.createdAt),
  ],
).enableRLS();
