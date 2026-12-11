import { Module } from '@nestjs/common';

import { StorageModule } from '../storage/storage.module.js';
import { ArchiveController, MediaHubController } from './archive.controller.js';
import { ArchiveService } from './archive.service.js';
import { MediaHubService } from './media-hub.service.js';

@Module({
  imports: [StorageModule],
  controllers: [ArchiveController, MediaHubController],
  providers: [ArchiveService, MediaHubService],
})
export class ArchiveModule {}
