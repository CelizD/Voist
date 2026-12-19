import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard, OptionalJwtGuard } from '../auth/auth.guard';
import { AvatarCompleteDto, AvatarUploadDto, PageDto, SearchDto, UpdateProfileDto } from './dto/profiles.dto';
import { ProfilesService } from './profiles.service';

type Req_ = { user?: { sub: string } };

@ApiTags('users')
@Controller('users')
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  // Rutas fijas (me, search) antes que :username.
  @Patch('me') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  updateMe(@Req() req: Req_, @Body() dto: UpdateProfileDto) { return this.profiles.updateMe(req.user!.sub, dto); }

  @Post('me/avatar/upload-url') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  avatarUpload(@Req() req: Req_, @Body() dto: AvatarUploadDto) {
    return this.profiles.createAvatarUpload(req.user!.sub, dto.contentType, dto.sizeBytes);
  }

  @Post('me/avatar/complete') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  avatarComplete(@Req() req: Req_, @Body() dto: AvatarCompleteDto) { return this.profiles.completeAvatar(req.user!.sub, dto.key); }

  @Delete('me/avatar') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async avatarRemove(@Req() req: Req_) { await this.profiles.removeAvatar(req.user!.sub); }

  @Get('me/follow-requests') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  requests(@Req() req: Req_) { return this.profiles.listRequests(req.user!.sub); }

  @Post('me/follow-requests/:followerId/accept') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async accept(@Req() req: Req_, @Param('followerId') id: string) {
    await this.profiles.resolveRequest(req.user!.sub, id, true);
  }

  @Delete('me/follow-requests/:followerId') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async reject(@Req() req: Req_, @Param('followerId') id: string) {
    await this.profiles.resolveRequest(req.user!.sub, id, false);
  }

  @Get('me/suggestions') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  suggestions(@Req() req: Req_, @Query() q: PageDto) { return this.profiles.suggestions(req.user!.sub, q.limit); }

  @Get('search') @UseGuards(OptionalJwtGuard)
  search(@Req() req: Req_, @Query() q: SearchDto) { return this.profiles.search(req.user?.sub, q.q, q.limit); }

  @Get(':username') @UseGuards(OptionalJwtGuard)
  profile(@Req() req: Req_, @Param('username') u: string) { return this.profiles.getProfile(req.user?.sub, u); }

  @Get(':username/followers') @UseGuards(OptionalJwtGuard)
  followers(@Req() req: Req_, @Param('username') u: string, @Query() q: PageDto) {
    return this.profiles.listFollowers(req.user?.sub, u, q.cursor, q.limit);
  }

  @Get(':username/following') @UseGuards(OptionalJwtGuard)
  following(@Req() req: Req_, @Param('username') u: string, @Query() q: PageDto) {
    return this.profiles.listFollowing(req.user?.sub, u, q.cursor, q.limit);
  }

  @Post(':username/follow') @HttpCode(200) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  follow(@Req() req: Req_, @Param('username') u: string) { return this.profiles.follow(req.user!.sub, u); }

  @Delete(':username/follow') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async unfollow(@Req() req: Req_, @Param('username') u: string) { await this.profiles.unfollow(req.user!.sub, u); }

  @Post(':username/block') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async block(@Req() req: Req_, @Param('username') u: string) { await this.profiles.block(req.user!.sub, u); }

  @Delete(':username/block') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async unblock(@Req() req: Req_, @Param('username') u: string) { await this.profiles.unblock(req.user!.sub, u); }

  @Post(':username/mute') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async mute(@Req() req: Req_, @Param('username') u: string) { await this.profiles.mute(req.user!.sub, u); }

  @Delete(':username/mute') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async unmute(@Req() req: Req_, @Param('username') u: string) { await this.profiles.unmute(req.user!.sub, u); }
}
