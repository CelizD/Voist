import { Module } from '@nestjs/common';
import { AudioModule } from '../audio/audio.module';
import { AuthModule } from '../auth/auth.module';
import { InteractionsModule } from '../interactions/interactions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminPageController } from './admin-page.controller';
import { AppealsService } from './appeals.service';
import { ModerationController, ReportsController, SanctionsController, SuspendedAppealsController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { PoliciesController, PoliciesPageController } from './policies.controller';
import { ReportsService } from './reports.service';
import { SanctionsService } from './sanctions.service';

@Module({
  imports: [AuthModule, AudioModule, InteractionsModule, NotificationsModule],
  controllers: [PoliciesController, PoliciesPageController, ReportsController, SanctionsController, SuspendedAppealsController, ModerationController, AdminPageController],
  providers: [ReportsService, ModerationService, SanctionsService, AppealsService],
})
export class ModerationModule {}
