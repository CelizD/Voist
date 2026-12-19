import { Module } from '@nestjs/common';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import { ProfilesController } from './profiles.controller';
import { ProfilesService } from './profiles.service';

@Module({ imports: [AuthModule, AudioModule], controllers: [ProfilesController], providers: [ProfilesService] })
export class ProfilesModule {}
