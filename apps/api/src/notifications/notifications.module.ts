import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { buildPushSenderFromEnv, PUSH_SENDER } from './push';

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, { provide: PUSH_SENDER, useFactory: buildPushSenderFromEnv }],
  exports: [NotificationsService],
})
export class NotificationsModule {}
