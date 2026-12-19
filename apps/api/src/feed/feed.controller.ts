import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { JwtAuthGuard, OptionalJwtGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { CATEGORIES } from '../posts/posts.util';
import { FeedService } from './feed.service';

type Req_ = { user?: { sub: string } };

class DiscoverDto extends PageDto {
  @IsOptional() @IsIn([...CATEGORIES]) category?: string;
}

@ApiTags('feed')
@Controller('feed')
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @Get('following') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  following(@Req() req: Req_, @Query() q: PageDto) { return this.feed.following(req.user!.sub, q.cursor, q.limit); }

  @Get('discover') @UseGuards(OptionalJwtGuard)
  discover(@Req() req: Req_, @Query() q: DiscoverDto) { return this.feed.discover(req.user?.sub, q.cursor, q.limit, q.category); }
}
