import { Module } from '@nestjs/common';

import { StatusesController } from './statuses.controller.js';
import { StatusesService } from './statuses.service.js';

/** Status (Backend-45). Storage and the database are global. */
@Module({
  controllers: [StatusesController],
  providers: [StatusesService],
})
export class StatusesModule {}
