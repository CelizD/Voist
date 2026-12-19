import { Module } from '@nestjs/common';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProfilesController } from './profiles.controller';
import { ProfilesService } from './profiles.service';

@Module({ imports: [AuthModule, AudioModule, NotificationsModule], controllers: [ProfilesController], providers: [ProfilesService] })
export class ProfilesModule {}
