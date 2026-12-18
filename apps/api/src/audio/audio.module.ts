import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AudioController } from './audio.controller';
import { AudioQueue } from './audio.queue';
import { AudioService } from './audio.service';
import { StorageService } from './storage.service';

@Module({
  imports: [AuthModule],
  controllers: [AudioController],
  providers: [AudioService, AudioQueue, StorageService],
  exports: [AudioService, StorageService],
})
export class AudioModule {}
