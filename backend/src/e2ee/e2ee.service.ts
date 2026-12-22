import { BadRequestException, ConflictException, HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { ActorContext } from '../db/actor-context.js';
import { DbService } from '../db/db.service.js';
import { ChatEvents } from '../chats/chat-events.js';
import { chatErrors } from '../chats/chats.errors.js';
import {
  devicePayload,
  fallbackKeyPayload,
  oneTimeKeyPayload,
  verifySignature,
} from './e2ee-keys.js';
import type { ClaimDto, OneTimeKeysDto, PutKeysDto } from './e2ee.dto.js';

type ClaimRow = {
  user_id: string;
  device_id: string | null;
  identity_key: string | null;
  signing_key: string | null;
  signature: string | null;
  key_id: string | null;
  key: string | null;
  key_signature: string | null;
  fallback: boolean | null;
  keys_changed_at: Date | string | null;
};

type KeysRow = {
  device_id: string;
  identity_key: string;
  signing_key: string;
  signature: string;
  keys_changed_at: Date | string;
};

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

/** `{a,b}`: Drizzle would spread a JS array into `($1, $2)`. */
const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;

const badSignature = (field: string) =>
  new BadRequestException({
    message: 'Validation failed',
    errors: [{ field, message: 'signature does not verify with signingKey' }],
  });

/**
 * The E2EE key directory (Backend-51, UserStory-22, D-24).
 *
 * Phones publish PUBLIC keys here so others can start a vodozemac Olm session
 * with them; the server never sees a private key or a message. Signatures
 * are checked here (PostgreSQL has no Ed25519); everything else, who may use
 * whose keys and that a one-time key goes out once, is in the 0048 functions.
 * The formats: Docs/development/E2EE_KEYS.md (src/e2ee/e2ee-keys.ts).
 */
@Injectable()
export class E2eeService {
  constructor(
    private readonly db: DbService,
    private readonly events: ChatEvents,
  ) {}

  /** `PUT /e2ee/keys`: my phone's keys. A new phone replaces the old one; my chats hear of it. */
  async putKeys(dto: PutKeysDto) {
    const me = this.me();
    if (!verifySignature(dto.signingKey, devicePayload(me, dto.deviceId, dto.identityKey, dto.signingKey), dto.signature)) {
      throw badSignature('signature');
    }
    const fb = dto.fallbackKey;
    if (!verifySignature(dto.signingKey, fallbackKeyPayload(me, dto.deviceId, fb.keyId, fb.key), fb.signature)) {
      throw badSignature('fallbackKey.signature');
    }

    const { row, audience } = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ changed: boolean; first_keys: boolean; keys_changed_at: Date | string }>(sql`
          SELECT * FROM app_e2ee_put_keys(${dto.deviceId}, ${dto.identityKey}, ${dto.signingKey}, ${dto.signature},
                                          ${fb.keyId}, ${fb.key}, ${fb.signature})
        `);
        const row = r.rows[0]!;
        const audience = row.changed
          ? (await tx.execute<{ ids: string[] }>(sql`SELECT app_e2ee_key_audience() AS ids`)).rows[0]?.ids ?? []
          : [];
        return { row, audience };
      }),
    );

    const keysChangedAt = iso(row.keys_changed_at)!;
    if (row.changed && audience.length) {
      // New keys: start a new session; changed keys: "security code changed".
      this.events.publish({ type: 'e2ee.keys_changed', userIds: audience, userId: me, firstKeys: row.first_keys, keysChangedAt });
    }
    return { deviceId: dto.deviceId, changed: row.changed, keysChangedAt };
  }

  /** `POST /e2ee/one-time-keys` → `{ count }`, how many I have now. */
  async addOneTimeKeys(dto: OneTimeKeysDto) {
    const me = this.me();
    const device = (
      await this.db.tx((tx) =>
        tx.execute<{ device_id: string; signing_key: string }>(sql`SELECT * FROM app_e2ee_my_device()`),
      )
    ).rows[0];
    if (!device || device.device_id !== dto.deviceId) throw deviceMismatch();

    dto.keys.forEach((k, i) => {
      if (!verifySignature(device.signing_key, oneTimeKeyPayload(me, dto.deviceId, k.keyId, k.key), k.signature)) {
        throw badSignature(`keys.${i}.signature`);
      }
    });

    const count = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ count: number }>(sql`
          SELECT app_e2ee_add_one_time_keys(${dto.deviceId}, ${device.signing_key}, ${JSON.stringify(dto.keys)}::jsonb) AS count
        `);
        return Number(r.rows[0]!.count);
      }),
    );
    return { count };
  }

  /** `GET /e2ee/one-time-keys/count`: upload more when it runs low. */
  async oneTimeKeyCount() {
    const r = await this.db.tx((tx) =>
      tx.execute<{ count: number }>(sql`SELECT app_e2ee_one_time_key_count() AS count`),
    );
    return { count: Number(r.rows[0]?.count ?? 0) };
  }

  /**
   * `POST /e2ee/claim { userIds }`: per person, their device keys and one
   * one-time key (or the fallback key when none are left). All or nothing:
   * one person I may not use → 403 and nothing is claimed.
   */
  async claim(dto: ClaimDto) {
    const rows = (
      await chatErrors(() =>
        this.db.tx((tx) =>
          tx.execute<ClaimRow>(sql`SELECT * FROM app_e2ee_claim(${uuidArray(dto.userIds)}::uuid[])`),
        ),
      )
    ).rows;
    return {
      keys: rows.map((r) =>
        r.device_id === null
          ? { userId: r.user_id, device: null, oneTimeKey: null }
          : {
              userId: r.user_id,
              device: {
                deviceId: r.device_id,
                identityKey: r.identity_key,
                signingKey: r.signing_key,
                signature: r.signature,
                keysChangedAt: iso(r.keys_changed_at),
              },
              oneTimeKey: { keyId: r.key_id, key: r.key, signature: r.key_signature, fallback: r.fallback },
            },
      ),
    };
  }

  /** `GET /e2ee/keys/{userId}`: identity keys, for the security code. `device: null` before they set up. */
  async keys(userId: string) {
    const r = await chatErrors(() =>
      this.db.tx((tx) => tx.execute<KeysRow>(sql`SELECT * FROM app_e2ee_keys(${userId}::uuid)`)),
    );
    const d = r.rows[0];
    return {
      userId,
      device: d
        ? {
            deviceId: d.device_id,
            identityKey: d.identity_key,
            signingKey: d.signing_key,
            signature: d.signature,
            keysChangedAt: iso(d.keys_changed_at),
          }
        : null,
    };
  }

  private me(): string {
    const id = ActorContext.userId();
    if (!id) throw new BadRequestException('No user');
    return id;
  }
}

/** The keys are not for my current device (a new phone replaced it, or no PUT /e2ee/keys yet). */
export function deviceMismatch(): ConflictException {
  return new ConflictException({
    statusCode: HttpStatus.CONFLICT,
    code: 'device_mismatch',
    message: 'deviceId is not your current device; upload its keys with PUT /e2ee/keys first',
  });
}
