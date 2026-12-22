import { Module } from '@nestjs/common';

import { ChatsModule } from '../chats/chats.module.js';
import { E2eeController } from './e2ee.controller.js';
import { E2eeService } from './e2ee.service.js';

/**
 * End-to-end encryption (UserStory-22, D-24). Backend-51: the public key
 * directory phones use to start vodozemac Olm sessions. Encrypted messages
 * and to-device key messages are Backend-52.
 */
@Module({
  imports: [ChatsModule],
  controllers: [E2eeController],
  providers: [E2eeService],
})
export class E2eeModule {}
