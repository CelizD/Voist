import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, IsUUID, Length } from 'class-validator';
import { JwtAuthGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { ChatsService } from './chats.service';

type Req_ = { user: { sub: string } };

class OpenDto {
  @IsString() @Length(1, 64) username!: string;
}

class SendDto {
  @IsUUID() assetId!: string;
}

@ApiTags('chats')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class ChatsController {
  constructor(private readonly svc: ChatsService) {}

  @Post('conversations') @HttpCode(200) @Throttle({ default: { limit: 30, ttl: 60_000 } })
  open(@Req() req: Req_, @Body() dto: OpenDto) { return this.svc.open(req.user.sub, dto.username); }

  @Get('conversations')
  list(@Req() req: Req_, @Query() q: PageDto) { return this.svc.list(req.user.sub, q.cursor, q.limit); }

  @Get('conversations/requests')
  requests(@Req() req: Req_, @Query() q: PageDto) { return this.svc.requests(req.user.sub, q.cursor, q.limit); }

  @Get('conversations/unread-count')
  unread(@Req() req: Req_) { return this.svc.unreadCount(req.user.sub); }

  @Get('conversations/:id/messages')
  messages(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageDto) {
    return this.svc.messages(req.user.sub, id, q.cursor, q.limit);
  }

  @Post('conversations/:id/messages') @Throttle({ default: { limit: 60, ttl: 60_000 } })
  send(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendDto) {
    return this.svc.send(req.user.sub, id, dto.assetId);
  }

  @Post('conversations/:id/accept') @HttpCode(200)
  accept(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.accept(req.user.sub, id); }

  @Post('conversations/:id/decline') @HttpCode(200)
  decline(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.decline(req.user.sub, id); }

  @Post('conversations/:id/read') @HttpCode(204)
  async read(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.svc.markRead(req.user.sub, id); }

  @Delete('messages/:id') @HttpCode(204)
  async remove(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.svc.remove(req.user.sub, id); }

  @Post('messages/:id/play') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  play(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.svc.play(req.user.sub, id); }
}
