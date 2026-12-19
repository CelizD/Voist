import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { JwtAuthGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { InteractionsService } from './interactions.service';

type Req_ = { user: { sub: string } };

class RepliesQueryDto extends PageDto {
  /** `oldest` (por defecto, cronológico) o `top` (más gustadas primero). */
  @IsOptional() @IsIn(['oldest', 'top']) sort?: 'oldest' | 'top';
}

class CreateReplyDto {
  @IsUUID() assetId!: string;
}

@ApiTags('interactions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class InteractionsController {
  constructor(private readonly svc: InteractionsService) {}

  @Post('posts/:id/like') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  like(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.like(req.user.sub, id); }

  @Delete('posts/:id/like') @Throttle({ default: { limit: 60, ttl: 60_000 } })
  unlike(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.unlike(req.user.sub, id); }

  @Post('posts/:id/save') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  save(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.save(req.user.sub, id); }

  @Delete('posts/:id/save') @Throttle({ default: { limit: 60, ttl: 60_000 } })
  unsave(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.unsave(req.user.sub, id); }

  @Get('users/me/saved')
  mySaved(@Req() req: Req_, @Query() q: PageDto) { return this.svc.mySaved(req.user.sub, q.cursor, q.limit); }

  @Get('users/me/likes')
  myLikes(@Req() req: Req_, @Query() q: PageDto) { return this.svc.myLikes(req.user.sub, q.cursor, q.limit); }

  @Post('posts/:id/replies') @Throttle({ default: { limit: 30, ttl: 60_000 } })
  reply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateReplyDto) {
    return this.svc.createReply(req.user.sub, id, dto.assetId);
  }

  @Get('posts/:id/replies')
  replies(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Query() q: RepliesQueryDto) {
    return this.svc.listReplies(req.user.sub, id, q.cursor, q.limit, q.sort);
  }

  @Get('replies/:id')
  replyContext(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.replyContext(req.user.sub, id); }

  @Post('replies/:id/replies') @Throttle({ default: { limit: 30, ttl: 60_000 } })
  threadReply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateReplyDto) {
    return this.svc.createThreadReply(req.user.sub, id, dto.assetId);
  }

  @Get('replies/:id/replies')
  thread(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageDto) {
    return this.svc.listThread(req.user.sub, id, q.cursor, q.limit);
  }

  @Post('replies/:id/like') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  likeReply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.likeReply(req.user.sub, id); }

  @Delete('replies/:id/like') @Throttle({ default: { limit: 60, ttl: 60_000 } })
  unlikeReply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.unlikeReply(req.user.sub, id); }

  @Delete('replies/:id') @HttpCode(204)
  async removeReply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.svc.deleteReply(req.user.sub, id); }

  @Post('replies/:id/play') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  playReply(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.playReply(req.user.sub, id); }
}
