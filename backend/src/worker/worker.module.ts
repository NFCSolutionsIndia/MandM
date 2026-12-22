import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { validateEnv } from '../config/env.schema.js';
import { DbModule } from '../db/db.module.js';
import { MailModule } from '../mail/mail.module.js';
import { LiveKitService } from '../calls/livekit.service.js';
import { ChatEvents } from '../chats/chat-events.js';
import { ChatRedis } from '../chats/chat-redis.js';
import { CallMissedPushHandler, CallRingPushHandler } from './call-push.handler.js';
import { CallTimeoutHandler } from './call-timeout.handler.js';
import { CapsuleDeliveryHandler } from './capsule-delivery.handler.js';
import { ChatPushHandler, ChatRequestPushHandler } from './chat-push.handler.js';
import { DeliveryGateway } from './delivery.gateway.js';
import { JobQueueService } from './job-queue.service.js';
import { JobWaker } from './job-waker.js';
import { CapsuleNotices } from './notifications/capsule-notices.js';
import { CapsuleRepliesProducer } from './notifications/capsule-replies.producer.js';
import { NotificationDispatcher } from './notifications/notification-dispatcher.js';
import { NotificationSweeps } from './notifications/notification-sweeps.service.js';
import { NotificationWriter } from './notifications/notification-writer.js';
import { OccasionRemindersProducer } from './notifications/occasion-reminders.producer.js';
import { PushService } from './push/push.service.js';
import { StatusCleanup } from './status-cleanup.js';
import { StorageModule } from '../storage/storage.module.js';
import { WorkerService } from './worker.service.js';

/**
 * The delivery engine as its own application.
 *
 * It imports `DbModule` and nothing of the API: no controllers, no guards, no
 * HTTP. The worker is a separate ECS service in production and this module is
 * the reason that is a deployment decision rather than a rewrite.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: '.env',
    }),
    DbModule,
    // Notification emails (BE-15). Global, but the worker is its own app.
    MailModule,
    // Status files are removed at expiry (Backend-45).
    StorageModule,
  ],
  providers: [
    JobQueueService,
    DeliveryGateway,
    CapsuleDeliveryHandler,
    // Push to recipients with the app (BE-31).
    PushService,
    // Push for new chat messages (Backend-38).
    ChatPushHandler,
    ChatRequestPushHandler,
    // Notification producers (BE-15).
    NotificationWriter,
    CapsuleNotices,
    CapsuleRepliesProducer,
    OccasionRemindersProducer,
    NotificationDispatcher,
    NotificationSweeps,
    // Status expiry, every 15 minutes (Backend-45).
    StatusCleanup,
    // Ring timeout: a call nobody answers in 45 s is missed (Backend-48).
    LiveKitService,
    CallTimeoutHandler,
    // Calls ring at once (Backend-49): the ringing push, the missed-call push,
    // call.* events through the same Redis channel as the API, and a LISTEN
    // on mm_jobs that wakes the loop instead of waiting out its idle sleep.
    ChatRedis,
    ChatEvents,
    CallRingPushHandler,
    CallMissedPushHandler,
    JobWaker,
    WorkerService,
  ],
  exports: [
    WorkerService,
    JobQueueService,
    CapsuleDeliveryHandler,
    PushService,
    NotificationSweeps,
    OccasionRemindersProducer,
    CapsuleRepliesProducer,
    NotificationDispatcher,
    StatusCleanup,
    CallTimeoutHandler,
    CallRingPushHandler,
    CallMissedPushHandler,
    JobWaker,
  ],
})
export class WorkerModule {}
