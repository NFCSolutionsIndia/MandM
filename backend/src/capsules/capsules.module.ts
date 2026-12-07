import { Module } from '@nestjs/common';

import {
  CapsuleOpenController,
  CapsulesController,
  ReceivedCapsulesController,
} from './capsules.controller.js';
import { CapsulesService } from './capsules.service.js';
import { OpenUploadsService } from './open-uploads.service.js';
import { ReceivedCapsulesService } from './received-capsules.service.js';

@Module({
  controllers: [CapsulesController, CapsuleOpenController, ReceivedCapsulesController],
  providers: [CapsulesService, OpenUploadsService, ReceivedCapsulesService],
})
export class CapsulesModule {}
