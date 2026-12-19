import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CloseCircleService } from './close-circle.service';
import { PostsController, UserPostsController } from './posts.controller';
import { PostsService } from './posts.service';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [PostsController, UserPostsController],
  providers: [PostsService, CloseCircleService],
  exports: [PostsService],
})
export class PostsModule {}
