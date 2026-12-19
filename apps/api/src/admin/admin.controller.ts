import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IncidentSeverity, IncidentStatus, Role } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/auth.guard';
import { AdminService } from './admin.service';

type Req_ = { user: { sub: string; role: Role } };
const actor = (r: Req_) => ({ id: r.user.sub, role: r.user.role });
const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : undefined);

class CodeDto { @IsString() @Matches(/^\d{6}$/, { message: 'El código son 6 dígitos' }) code!: string; }
class Page { @IsOptional() @IsUUID() cursor?: string; @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(100) limit?: number; }
class UsersQuery extends Page {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(Object.values(Role)) role?: Role;
  @IsOptional() @Transform(bool) @IsBoolean() suspended?: boolean;
}
class PostsQuery extends Page {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(['visible', 'hidden', 'removed']) state?: 'visible' | 'hidden' | 'removed';
  @IsOptional() @IsUUID() authorId?: string;
}
class AuditQuery extends Page {
  @IsOptional() @IsIn(['admin', 'moderation']) source?: 'admin' | 'moderation';
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @IsString() @MaxLength(60) action?: string;
}
class MetricsQuery { @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(90) days?: number; }
class RoleDto { @IsIn(Object.values(Role)) role!: Role; }
class PostActionDto { @IsOptional() @IsString() @MaxLength(500) note?: string; }
class FlagDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsString() @MaxLength(100) value?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
class IncidentDto {
  @IsString() @MinLength(3) @MaxLength(120) title!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsIn(Object.values(IncidentSeverity)) severity!: IncidentSeverity;
}
class IncidentPatchDto {
  @IsOptional() @IsIn(Object.values(IncidentStatus)) status?: IncidentStatus;
  @IsOptional() @IsIn(Object.values(IncidentSeverity)) severity?: IncidentSeverity;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
class IncidentsQuery { @IsOptional() @IsIn(Object.values(IncidentStatus)) status?: IncidentStatus; }

/** Segundo factor del personal. Solo exige sesión: es lo que da acceso al resto del panel. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('admin/mfa')
export class AdminMfaController {
  constructor(private readonly svc: AdminService) {}

  @Get() status(@Req() r: Req_) { return this.svc.mfaStatus(r.user.sub); }
  @Post('setup') @HttpCode(200) @Throttle({ default: { limit: 10, ttl: 60_000 } }) setup(@Req() r: Req_) { return this.svc.mfaSetup(r.user.sub); }
  @Post('enable') @HttpCode(200) @Throttle({ default: { limit: 10, ttl: 60_000 } }) enable(@Req() r: Req_, @Body() d: CodeDto) { return this.svc.mfaEnable(r.user.sub, d.code); }
  @Post('verify') @HttpCode(200) @Throttle({ default: { limit: 10, ttl: 60_000 } }) verify(@Req() r: Req_, @Body() d: CodeDto) { return this.svc.mfaVerify(r.user.sub, d.code); }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('MODERATOR')
@Controller('admin')
export class AdminController {
  constructor(private readonly svc: AdminService) {}

  @Get('dashboard') dashboard() { return this.svc.dashboard(); }
  @Get('metrics') metrics(@Query() q: MetricsQuery) { return this.svc.metrics(q.days); }
  @Get('audio') audio() { return this.svc.audio(); }
  @Get('storage') storage() { return this.svc.storage(); }
  @Get('audit') @Roles('ADMIN') audit(@Query() q: AuditQuery) { return this.svc.auditList(q); }

  @Get('users') users(@Query() q: UsersQuery) { return this.svc.users(q); }
  @Get('users/:id') user(@Param('id', ParseUUIDPipe) id: string) { return this.svc.user(id); }
  @Post('users/:id/role') @HttpCode(200) @Roles('SUPERADMIN')
  role(@Req() r: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() d: RoleDto) { return this.svc.setRole(actor(r), id, d.role); }
  @Post('users/:id/mfa/reset') @HttpCode(204) @Roles('SUPERADMIN')
  async resetMfa(@Req() r: Req_, @Param('id', ParseUUIDPipe) id: string) { await this.svc.mfaReset(actor(r), id); }

  @Get('posts') posts(@Query() q: PostsQuery) { return this.svc.posts(q); }
  @Post('posts/:id/:action') @HttpCode(200) @Roles('ADMIN')
  postAction(@Req() r: Req_, @Param('id', ParseUUIDPipe) id: string, @Param('action') action: string, @Body() d: PostActionDto) {
    if (!['hide', 'unhide', 'remove', 'restore'].includes(action)) throw new BadRequestException('Acción no válida');
    return this.svc.postAction(actor(r), id, action as 'hide', d.note);
  }

  @Get('flags') @Roles('ADMIN') flags() { return this.svc.flags(); }
  @Put('flags/:key') @Roles('ADMIN')
  setFlag(@Req() r: Req_, @Param('key') key: string, @Body() d: FlagDto) { return this.svc.setFlag(actor(r), validKey(key), d); }
  @Delete('flags/:key') @HttpCode(204) @Roles('ADMIN')
  async delFlag(@Req() r: Req_, @Param('key') key: string) { await this.svc.deleteFlag(actor(r), validKey(key)); }

  @Get('incidents') incidents(@Query() q: IncidentsQuery) { return this.svc.incidents(q.status); }
  @Post('incidents') @Roles('ADMIN') create(@Req() r: Req_, @Body() d: IncidentDto) { return this.svc.createIncident(actor(r), d); }
  @Patch('incidents/:id') @Roles('ADMIN')
  patch(@Req() r: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() d: IncidentPatchDto) { return this.svc.updateIncident(actor(r), id, d); }
}

const validKey = (k: string) => {
  if (!/^[a-z0-9][a-z0-9_.-]{1,48}$/.test(k)) throw new BadRequestException('Clave no válida (a-z, 0-9, _ . -)');
  return k;
};

/** Configuración pública para la app (F12.10): qué funcionalidades están habilitadas y la versión mínima. */
@ApiTags('config')
@Controller('config')
export class ConfigController {
  constructor(private readonly svc: AdminService) {}
  @Get() config() { return this.svc.publicConfig(); }
}
