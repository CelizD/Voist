import { Body, Controller, Delete, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './auth.guard';
import {
  ForgotPasswordDto, LoginDto, RefreshDto, RegisterDto, ResetPasswordDto, TokenDto,
} from './dto/auth.dto';

// F02.10: límite estricto de intentos por IP en los endpoints sensibles.
const STRICT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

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
  me(@Req() req: { user: { sub: string; role: string } }) { return req.user; }

  @Get('sessions') @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  sessions(@Req() req: { user: { sub: string } }) { return this.auth.listSessions(req.user.sub); }

  @Post('logout-all') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async logoutAll(@Req() req: { user: { sub: string } }) { await this.auth.logoutAll(req.user.sub); }

  @Delete('account') @HttpCode(204) @ApiBearerAuth() @UseGuards(JwtAuthGuard)
  async deleteAccount(@Req() req: { user: { sub: string } }) { await this.auth.deleteAccount(req.user.sub); }
}
