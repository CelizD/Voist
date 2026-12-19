import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtPayload } from './auth.service';

export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw new UnauthorizedException();
    try {
      req.user = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException();
    }
    return true;
  }
}

/** Jerarquía de roles (F02.11): cada rol incluye los de menor rango. */
const RANK: Record<Role, number> = { USER: 0, MODERATOR: 1, ADMIN: 2, SUPERADMIN: 3 };

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext) {
    // El del método manda sobre el de la clase (p. ej. un controlador de moderadores con una ruta solo de administradores).
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>('roles', [ctx.getHandler(), ctx.getClass()]);
    if (!roles?.length) return true;
    const user = ctx.switchToHttp().getRequest().user as JwtPayload | undefined;
    if (!user) return false;
    if (!roles.some((r) => RANK[user.role] >= RANK[r])) return false;
    // Las rutas del personal exigen el segundo factor (F12.01); `ADMIN_MFA=off` solo para desarrollo y pruebas.
    if (process.env.ADMIN_MFA !== 'off' && !user.mfa) {
      throw new ForbiddenException({ code: 'MFA_REQUIRED', message: 'Confirma tu segundo factor para usar el panel' });
    }
    return true;
  }
}

/** Como JwtAuthGuard, pero permite peticiones anónimas (req.user queda undefined). */
@Injectable()
export class OptionalJwtGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type === 'Bearer' && token) {
      try {
        req.user = await this.jwt.verifyAsync<JwtPayload>(token);
      } catch {
        /* token inválido: se trata como anónimo */
      }
    }
    return true;
  }
}
