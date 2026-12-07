import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { translatingPgErrors } from '../common/pg-errors.js';
import { DbService } from '../db/db.service.js';
import type { RegisterDeviceDto } from './devices.dto.js';

/**
 * A phone that can be told a capsule arrived (BE-31).
 *
 * Registering goes through `app_register_device` (0032): a token is one
 * install, so registering it moves it to the signed-in user even if another
 * account held it before. Removing is an ordinary DELETE under `devices_own`,
 * so a user can only remove their own.
 */
@Injectable()
export class DevicesService {
  constructor(private readonly db: DbService) {}

  async register(body: RegisterDeviceDto) {
    const result = await translatingPgErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ id: string }>(sql`
          SELECT app_register_device(
                   ${body.token}, ${body.pushProvider}, ${body.platform},
                   ${body.bundleId ?? null}, ${body.deviceModel ?? null},
                   ${body.appVersion ?? null}) AS id
        `),
      ),
    );

    return { id: result.rows[0]!.id };
  }

  async remove(deviceId: string) {
    const gone = await this.db.tx((tx) =>
      tx.execute<{ id: string }>(sql`DELETE FROM devices WHERE id = ${deviceId} RETURNING id`),
    );
    if (!gone.rows[0]) throw new NotFoundException();
  }
}
