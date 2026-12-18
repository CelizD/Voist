import { Body, Controller, Delete, Get, HttpCode, NotImplementedException, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Inject } from '@nestjs/common';
import { AuthProvider } from '@prisma/client';
import { AuthService } from './auth.service';
import { OIDC_VERIFIERS, OidcVerifier } from './oidc.verifier';
import { JwtAuthGuard } from './auth.guard';
import {
  ForgotPasswordDto, LoginDto, RefreshDto, RegisterDto, ResetPasswordDto, SocialLoginDto, TokenDto,
} from './dto/auth.dto';

// F02.10: límite estricto de intentos por IP en los endpoints sensibles.
const STRICT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(OIDC_VERIFIERS) private readonly verifiers: Partial<Record<AuthProvider, OidcVerifier>>,
  ) {}

  private async social(provider: AuthProvider, dto: SocialLoginDto) {
    const verifier = this.verifiers[provider];
    if (!verifier) throw new NotImplementedException(`Inicio de sesión con ${provider} no configurado`);
    let claims;
    try {
      claims = await verifier.verify(dto.idToken);
    } catch {
      throw new UnauthorizedException('Token del proveedor inválido');
    }
    return this.auth.socialLogin(provider, claims, dto);
  }

  @Post('google') @HttpCode(200) @Throttle(STRICT)
  google(@Body() dto: SocialLoginDto) { return this.social('GOOGLE', dto); }

  @Post('apple') @HttpCode(200) @Throttle(STRICT)
  apple(@Body() dto: SocialLoginDto) { return this.social('APPLE', dto); }


  @Post('register') @Throttle(STRICT)
  register(@Body() dto: RegisterDto) { return this.auth.register(dto); }

  @Post('login') @HttpCode(200) @Throttle(STRICT)
  login(@Body() dto: LoginDto) { return this.auth.login(dto); }

  @Post('refresh') @HttpCode(200) @Throttle(STRICT)
  refresh(@Body() dto: RefreshDto) { return this.auth.refresh(dto.refreshToken); }

  @Post('logout') @HttpCode(204)
  async logout(@Body() dto: RefreshDto) { await this.auth.logout(dto.refreshToken); }

  @Post('verify-email') @HttpCode(204) @Throttle(STRICT)
  async verifyEmail(@Body() dto: TokenDto) { await this.auth.verifyEmail(dto.token); }

  @Post('forgot-password') @HttpCode(204) @Throttle(STRICT)
  async forgot(@Body() dto: ForgotPasswordDto) { await this.auth.forgotPassword(dto.email); }

  @Post('reset-password') @HttpCode(204) @Throttle(STRICT)
  async reset(@Body() dto: ResetPasswordDto) { await this.auth.resetPassword(dto.token, dto.newPassword); }

  @Get('me') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  me(@Req() req: { user: { sub: string } }) { return this.auth.me(req.user.sub); }

  @Get('sessions') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  sessions(@Req() req: { user: { sub: string } }) { return this.auth.listSessions(req.user.sub); }

  @Post('logout-all') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async logoutAll(@Req() req: { user: { sub: string } }) { await this.auth.logoutAll(req.user.sub); }

  @Delete('account') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async deleteAccount(@Req() req: { user: { sub: string } }) { await this.auth.deleteAccount(req.user.sub); }
}
