import { AdminModule } from './admin/admin.module';
import { ModerationModule } from './moderation/moderation.module';
import { ChatsModule } from './chats/chats.module';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AudioModule } from './audio/audio.module';
import { AuthModule } from './auth/auth.module';
import { FeedModule } from './feed/feed.module';
import { InteractionsModule } from './interactions/interactions.module';
import { HealthModule } from './health/health.module';
import { MailModule } from './mail/mail.module';
import { ProfilesModule } from './profiles/profiles.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PlaybackModule } from './playback/playback.module';
import { PostsModule } from './posts/posts.module';
import { PrismaModule } from './prisma/prisma.module';
import { AllExceptionsFilter } from './observability/all-exceptions.filter';
import { ERROR_REPORTER, SentryErrorReporter } from './observability/error-reporter';
import { RequireHttpsMiddleware, SecurityHeadersMiddleware } from './security/security.middleware';
import { RequestIdMiddleware } from './observability/request-id.middleware';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    MailModule,
    AuthModule,
    ProfilesModule,
    AudioModule,
    PostsModule,
    PlaybackModule,
    FeedModule,
    InteractionsModule,
    NotificationsModule,
    ChatsModule,
    ModerationModule,
    AdminModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: ERROR_REPORTER, useClass: SentryErrorReporter },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequireHttpsMiddleware, SecurityHeadersMiddleware, RequestIdMiddleware).forRoutes('*');
  }
}
