import { Module } from '@nestjs/common';

import {
  CapsuleOpenController,
  CapsulesController,
} from './capsules.controller.js';
import { CapsulesService } from './capsules.service.js';
import { OpenUploadsService } from './open-uploads.service.js';

@Module({
  controllers: [CapsulesController, CapsuleOpenController],
  providers: [CapsulesService, OpenUploadsService],
})
export class CapsulesModule {}
