import { Body, Controller, Delete, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { JwtAuthGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { NotificationsService } from './notifications.service';

type Req_ = { user: { sub: string } };

class ReadDto {
  @ApiProperty({ required: false, description: 'Sin ids marca todos' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) ids?: string[];
}

class DeviceDto {
  @ApiProperty() @IsString() @Length(20, 4096) token!: string;
  @ApiProperty({ enum: ['ANDROID', 'IOS'] }) @IsIn(['ANDROID', 'IOS']) platform!: 'ANDROID' | 'IOS';
}

class DeviceTokenQuery {
  @ApiProperty() @IsString() @Length(20, 4096) token!: string;
}

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  @Get() list(@Req() req: Req_, @Query() q: PageDto) { return this.svc.list(req.user.sub, q.cursor, q.limit); }

  @Get('unread-count') unread(@Req() req: Req_) { return this.svc.unreadCount(req.user.sub); }

  @Post('read') @HttpCode(204)
  async read(@Req() req: Req_, @Body() dto: ReadDto) { await this.svc.markRead(req.user.sub, dto.ids); }

  @Post('devices') @HttpCode(204)
  async register(@Req() req: Req_, @Body() dto: DeviceDto) { await this.svc.registerDevice(req.user.sub, dto.token, dto.platform); }

  @Delete('devices') @HttpCode(204)
  async remove(@Req() req: Req_, @Query() q: DeviceTokenQuery) { await this.svc.removeDevice(req.user.sub, q.token); }
}
