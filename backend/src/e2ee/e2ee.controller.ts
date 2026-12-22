import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  claimSchema,
  oneTimeKeysSchema,
  putKeysSchema,
  type ClaimDto,
  type OneTimeKeysDto,
  type PutKeysDto,
} from './e2ee.dto.js';
import { E2eeService } from './e2ee.service.js';

/** The E2EE key directory (Backend-51, D-24). Formats: Docs/development/E2EE_KEYS.md. */
@Controller('e2ee')
export class E2eeController {
  constructor(private readonly e2ee: E2eeService) {}

  /**
   * `PUT /e2ee/keys { deviceId, identityKey, signingKey, signature, fallbackKey { keyId, key, signature } }`
   * → 200 `{ deviceId, changed, keysChangedAt }`. 400 a key or signature that does not check.
   */
  @Put('keys')
  async putKeys(@Body(new ZodValidationPipe(putKeysSchema)) body: PutKeysDto) {
    return this.e2ee.putKeys(body);
  }

  /** `POST /e2ee/one-time-keys { deviceId, keys: [{ keyId, key, signature }] }` (≤ 100) → 200 `{ count }`. */
  @Post('one-time-keys')
  @HttpCode(HttpStatus.OK)
  async addOneTimeKeys(@Body(new ZodValidationPipe(oneTimeKeysSchema)) body: OneTimeKeysDto) {
    return this.e2ee.addOneTimeKeys(body);
  }

  /** `GET /e2ee/one-time-keys/count` → `{ count }`. */
  @Get('one-time-keys/count')
  async count() {
    return this.e2ee.oneTimeKeyCount();
  }

  /** `POST /e2ee/claim { userIds }` → 200 `{ keys: [...] }`. 403 anyone I may not message; nothing claimed then. */
  @Post('claim')
  @HttpCode(HttpStatus.OK)
  async claim(@Body(new ZodValidationPipe(claimSchema)) body: ClaimDto) {
    return this.e2ee.claim(body);
  }

  /** `GET /e2ee/keys/{userId}` → `{ userId, device }`. 404 someone I may not message. */
  @Get('keys/:userId')
  async keys(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.e2ee.keys(userId);
  }
}
