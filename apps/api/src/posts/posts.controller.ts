import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard, OptionalJwtGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { CloseCircleService } from './close-circle.service';
import { CreateEchoDto, CreatePostDto, UpdatePostDto } from './dto/posts.dto';
import { PostsService } from './posts.service';

type Req_ = { user?: { sub: string } };

@ApiTags('posts')
@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  // Rutas fijas antes que :id.
  @Get('categories')
  categories() { return this.posts.categories(); }

  @Get('hashtag/:tag') @UseGuards(OptionalJwtGuard)
  byHashtag(@Req() req: Req_, @Param('tag') tag: string, @Query() q: PageDto) {
    return this.posts.listByHashtag(req.user?.sub, tag, q.cursor, q.limit);
  }

  @Post() @ApiBearerAuth() @UseGuards(JwtAuthGuard) @Throttle({ default: { limit: 30, ttl: 60_000 } })
  create(@Req() req: Req_, @Body() dto: CreatePostDto) { return this.posts.create(req.user!.sub, dto); }

  @Get(':id') @UseGuards(OptionalJwtGuard)
  get(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { return this.posts.get(req.user?.sub, id); }

  @Get(':id/echoes') @UseGuards(OptionalJwtGuard)
  echoes(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageDto) {
    return this.posts.listEchoes(req.user?.sub, id, q.cursor, q.limit);
  }

  @Post(':id/echo') @ApiBearerAuth() @UseGuards(JwtAuthGuard) @Throttle({ default: { limit: 20, ttl: 60_000 } })
  echo(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateEchoDto) {
    return this.posts.echo(req.user!.sub, id, dto);
  }

  @Patch(':id') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  update(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePostDto) {
    return this.posts.update(req.user!.sub, id, dto);
  }

  @Delete(':id') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async remove(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.posts.remove(req.user!.sub, id); }

  @Post(':id/pin') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async pin(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.posts.pin(req.user!.sub, id); }

  @Delete(':id/pin') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async unpin(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.posts.unpin(req.user!.sub, id); }
}

@ApiTags('users')
@Controller('users')
export class UserPostsController {
  constructor(private readonly posts: PostsService, private readonly circle: CloseCircleService) {}

  @Get('me/close-circle') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  listCircle(@Req() req: Req_) { return this.circle.list(req.user!.sub); }

  @Post('me/close-circle/:username') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async addCircle(@Req() req: Req_, @Param('username') u: string) { await this.circle.add(req.user!.sub, u); }

  @Delete('me/close-circle/:username') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async removeCircle(@Req() req: Req_, @Param('username') u: string) { await this.circle.remove(req.user!.sub, u); }

  @Get(':username/posts') @UseGuards(OptionalJwtGuard)
  byUser(@Req() req: Req_, @Param('username') u: string, @Query() q: PageDto) {
    return this.posts.listByUser(req.user?.sub, u, q.cursor, q.limit);
  }
}
