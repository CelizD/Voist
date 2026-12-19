import { Module } from '@nestjs/common';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import { InteractionsModule } from '../interactions/interactions.module';
import { AdminPageController } from './admin-page.controller';
import { ModerationController, ReportsController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { ReportsService } from './reports.service';

@Module({
  imports: [AuthModule, AudioModule, InteractionsModule],
  controllers: [ReportsController, ModerationController, AdminPageController],
  providers: [ReportsService, ModerationService],
})
export class ModerationModule {}
