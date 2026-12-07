import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import { registerDeviceSchema, type RegisterDeviceDto } from './devices.dto.js';
import { DevicesService } from './devices.service.js';

/**
 * The signed-in user's phones (BE-31). The app (Mobile-16) registers after
 * sign-in and on every token refresh, and removes the device on sign-out.
 */
@Controller('me/devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  /** `POST /me/devices` → 201 `{ id }`. Sending the same token again is safe. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async register(@Body(new ZodValidationPipe(registerDeviceSchema)) body: RegisterDeviceDto) {
    return this.devices.register(body);
  }

  /** `DELETE /me/devices/{id}` → 204, or 404 if it is not one of yours. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.devices.remove(id);
  }
}
