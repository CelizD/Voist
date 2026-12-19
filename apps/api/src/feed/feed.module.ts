import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InteractionsModule } from '../interactions/interactions.module';
import { PostsModule } from '../posts/posts.module';
import { FeedController } from './feed.controller';
import { FeedService } from './feed.service';

@Module({ imports: [AuthModule, PostsModule, InteractionsModule], controllers: [FeedController], providers: [FeedService] })
export class FeedModule {}
