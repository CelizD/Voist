import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ReportReason, ReportStatus, ReportTarget } from '@prisma/client';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { ModerationService } from './moderation.service';
import { ReportsService } from './reports.service';

type Req_ = { user: { sub: string; role: 'USER' | 'MODERATOR' | 'ADMIN' | 'SUPERADMIN' } };

class CreateReportDto {
  @IsIn(Object.values(ReportTarget)) targetType!: ReportTarget;
  @IsUUID() targetId!: string;
  @IsIn(Object.values(ReportReason)) reason!: ReportReason;
  @IsOptional() @IsString() @MaxLength(500) details?: string;
}

class ReportsQueryDto extends PageDto {
  @IsOptional() @IsIn(Object.values(ReportStatus)) status?: ReportStatus;
}

class ResolveDto {
  @IsIn(['DISMISS', 'REMOVE_CONTENT', 'SUSPEND_USER']) action!: 'DISMISS' | 'REMOVE_CONTENT' | 'SUSPEND_USER';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class RestoreDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

@ApiTags('reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post('reports') @HttpCode(200) @Throttle({ default: { limit: 60, ttl: 60_000 } })
  create(@Req() req: Req_, @Body() dto: CreateReportDto) { return this.reports.create(req.user.sub, dto); }
}

class AccessDto {
  @IsString() @MinLength(15) @MaxLength(500) justification!: string;
}

@ApiTags('moderation')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('MODERATOR')
@Controller('admin')
export class ModerationController {
  constructor(private readonly svc: ModerationService) {}

  @Get('reports')
  list(@Query() q: ReportsQueryDto) { return this.svc.list(q.status, q.cursor, q.limit); }

  @Get('reports/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.svc.detail(id); }

  @Post('reports/:id/resolve') @HttpCode(200)
  resolve(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto) {
    return this.svc.resolve({ id: req.user.sub, role: req.user.role }, id, dto.action, dto.note);
  }

  @Post('reports/:id/access') @HttpCode(200) @Throttle({ default: { limit: 30, ttl: 60_000 } })
  access(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AccessDto) {
    return this.svc.accessPrivate({ id: req.user.sub }, id, dto.justification);
  }

  @Post('users/:id/restore') @HttpCode(204) @Roles('ADMIN')
  async restore(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RestoreDto) {
    await this.svc.restoreUser({ id: req.user.sub, role: req.user.role }, id, dto.note);
  }
}
