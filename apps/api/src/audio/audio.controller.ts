import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/auth.guard';
import { AudioService } from './audio.service';
import { CreateUploadDto } from './dto/audio.dto';

type Req_ = { user: { sub: string } };

@ApiTags('audio')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('audio')
export class AudioController {
  constructor(private readonly audio: AudioService) {}

  @Post('uploads') @Throttle({ default: { limit: 30, ttl: 60_000 } })
  create(@Req() req: Req_, @Body() dto: CreateUploadDto) { return this.audio.createUpload(req.user.sub, dto); }

  @Post('uploads/:id/complete') @HttpCode(200)
  complete(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.audio.complete(req.user.sub, id); }

  @Get(':id')
  get(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.audio.get(req.user.sub, id); }
}
