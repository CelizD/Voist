import { WebController } from './web.controller';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuthController } from './auth.controller';
import { JwtAuthGuard, OptionalJwtGuard, RolesGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { OIDC_VERIFIERS, buildVerifiersFromEnv } from './oidc.verifier';

@Module({
  imports: [
    NotificationsModule,
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        if (!secret) throw new Error('JWT_SECRET no definido');
        return { secret, signOptions: { expiresIn: '15m' } };
      },
    }),
  ],
  controllers: [AuthController, WebController],
  providers: [{ provide: OIDC_VERIFIERS, useFactory: buildVerifiersFromEnv }, AuthService, JwtAuthGuard, OptionalJwtGuard, RolesGuard],
  exports: [AuthService, JwtAuthGuard, OptionalJwtGuard, RolesGuard],
})
export class AuthModule {}
