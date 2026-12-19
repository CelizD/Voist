import { Module } from '@nestjs/common';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatsController } from './chats.controller';
import { ChatsService } from './chats.service';
import { RealtimeService } from './realtime.service';

@Module({
  imports: [AuthModule, AudioModule, NotificationsModule], // AuthModule trae JwtService
  controllers: [ChatsController],
  providers: [ChatsService, RealtimeService],
})
export class ChatsModule {}
