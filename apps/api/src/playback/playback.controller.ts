import {
  Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards, NotFoundException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/auth.guard';
import { DeviceDto, HeartbeatDto, PlayDto } from './playback.dto';
import { PlaybackService } from './playback.service';

type Req_ = { user: { sub: string } };
type Res_ = { set(h: Record<string, string>): unknown; end(b: Buffer): unknown };

@ApiTags('playback')
@Controller()
export class PlaybackController {
  constructor(private readonly playback: PlaybackService) {}

  @Post('posts/:id/play') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  play(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PlayDto) {
    return this.playback.play(req.user.sub, id, dto);
  }

  @Get('posts/:id/listen-state') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  state(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.playback.state(req.user.sub, id); }

  @Get('playback/history') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  history(@Req() req: Req_, @Query('limit') limit?: string) { return this.playback.history(req.user.sub, Number(limit)); }

  // El reproductor del sistema no envía cabeceras propias: la credencial temporal viaja en `t`.
  @Get('playback/:sid/index.m3u8') @SkipThrottle()
  @Header('Content-Type', 'application/vnd.apple.mpegurl') @Header('Cache-Control', 'no-store')
  playlist(@Param('sid', ParseUUIDPipe) sid: string, @Query('t') t?: string) { return this.playback.playlist(sid, t); }

  @Get('playback/:sid/seg/:file') @SkipThrottle()
  async segment(
    @Param('sid', ParseUUIDPipe) sid: string, @Param('file') file: string, @Query('t') t: string | undefined,
    @Res() res: Res_,
  ) {
    const m = /^(\d{1,5})\.ts$/.exec(file);
    if (!m) throw new NotFoundException('Fragmento inexistente');
    const bytes = await this.playback.segment(sid, t, Number(m[1]));
    res.set({ 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'Content-Length': String(bytes.length) });
    res.end(bytes);
  }

  @Post('playback/:sid/heartbeat') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard) @SkipThrottle()
  heartbeat(@Req() req: Req_, @Param('sid', ParseUUIDPipe) sid: string, @Body() dto: HeartbeatDto) {
    return this.playback.heartbeat(req.user.sub, sid, dto);
  }

  @Post('playback/:sid/pause') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  pause(@Req() req: Req_, @Param('sid', ParseUUIDPipe) sid: string, @Body() dto: DeviceDto) {
    return this.playback.pause(req.user.sub, sid, dto);
  }

  @Post('playback/:sid/finish') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  finish(@Req() req: Req_, @Param('sid', ParseUUIDPipe) sid: string, @Body() dto: DeviceDto) {
    return this.playback.finish(req.user.sub, sid, dto);
  }
}
