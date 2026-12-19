import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ReportReason, ReportStatus, ReportTarget } from '@prisma/client';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AppealStatus } from '@prisma/client';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/auth.guard';
import { PageDto } from '../profiles/dto/profiles.dto';
import { AppealsService } from './appeals.service';
import { ModerationService, ResolveAction } from './moderation.service';
import { MAX_SUSPENSION_DAYS, SanctionsService } from './sanctions.service';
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
  @IsIn(['DISMISS', 'REMOVE_CONTENT', 'WARN_USER', 'SUSPEND_USER', 'BAN_USER']) action!: ResolveAction;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  /** Solo con SUSPEND_USER: días de suspensión. Sin él, es indefinida hasta que un administrador la levante. */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_SUSPENSION_DAYS) days?: number;
}

class AppealDto {
  @IsUUID() sanctionId!: string;
  @IsString() @MinLength(10) @MaxLength(1000) message!: string;
}

class CredentialAppealDto extends AppealDto {
  @IsString() @MaxLength(254) identifier!: string;
  @IsString() @MaxLength(200) password!: string;
}

class CredentialsDto {
  @IsString() @MaxLength(254) identifier!: string;
  @IsString() @MaxLength(200) password!: string;
}

class AppealsQueryDto extends PageDto {
  @IsOptional() @IsIn(Object.values(AppealStatus)) status?: AppealStatus;
}

class ResolveAppealDto {
  @IsIn(['UPHELD', 'OVERTURNED']) decision!: 'UPHELD' | 'OVERTURNED';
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

/** Lo que la persona ve de su propio historial de sanciones y cómo apela. */
@ApiTags('sanctions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class SanctionsController {
  constructor(private readonly sanctions: SanctionsService, private readonly appeals: AppealsService) {}

  @Get('sanctions/me')
  async mine(@Req() req: Req_) { return { items: await this.sanctions.history(req.user.sub) }; }

  @Post('appeals') @HttpCode(200) @Throttle({ default: { limit: 10, ttl: 60_000 } })
  appeal(@Req() req: Req_, @Body() dto: AppealDto) { return this.appeals.create(req.user.sub, dto.sanctionId, dto.message); }
}

/** Para quien tiene la cuenta suspendida o dada de baja y no puede iniciar sesión: se identifica con sus credenciales. */
@ApiTags('sanctions')
@Controller('appeals')
export class SuspendedAppealsController {
  constructor(private readonly appeals: AppealsService) {}

  @Post('history') @HttpCode(200) @Throttle({ default: { limit: 5, ttl: 60_000 } })
  history(@Body() dto: CredentialsDto) { return this.appeals.historyWithCredentials(dto.identifier, dto.password); }

  @Post('by-credentials') @HttpCode(200) @Throttle({ default: { limit: 5, ttl: 60_000 } })
  appeal(@Body() dto: CredentialAppealDto) { return this.appeals.createWithCredentials(dto.identifier, dto.password, dto.sanctionId, dto.message); }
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
  constructor(private readonly svc: ModerationService, private readonly sanctions: SanctionsService, private readonly appeals: AppealsService) {}

  @Get('reports')
  list(@Query() q: ReportsQueryDto) { return this.svc.list(q.status, q.cursor, q.limit); }

  @Get('reports/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.svc.detail(id); }

  @Post('reports/:id/resolve') @HttpCode(200)
  resolve(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto) {
    return this.svc.resolve({ id: req.user.sub, role: req.user.role }, id, dto.action, dto.note, dto.days);
  }

  @Post('reports/:id/access') @HttpCode(200) @Throttle({ default: { limit: 30, ttl: 60_000 } })
  access(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AccessDto) {
    return this.svc.accessPrivate({ id: req.user.sub }, id, dto.justification);
  }

  @Get('users/:id/sanctions')
  async userSanctions(@Param('id', ParseUUIDPipe) id: string) { return { items: await this.sanctions.history(id, true) }; }

  @Get('appeals')
  listAppeals(@Query() q: AppealsQueryDto) { return this.appeals.list(q.status, q.cursor, q.limit); }

  @Post('appeals/:id/resolve') @HttpCode(200) @Roles('ADMIN')
  resolveAppeal(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveAppealDto) {
    return this.appeals.resolve({ id: req.user.sub }, id, dto.decision, dto.note);
  }

  @Post('users/:id/restore') @HttpCode(204) @Roles('ADMIN')
  async restore(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RestoreDto) {
    await this.svc.restoreUser({ id: req.user.sub, role: req.user.role }, id, dto.note);
  }
}
