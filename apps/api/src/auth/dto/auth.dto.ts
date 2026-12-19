import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsBoolean, IsEmail, IsOptional, IsString, Length, Matches, MinLength } from 'class-validator';

export class RegisterDto {
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty() @Matches(/^[a-z0-9_]{3,20}$/, { message: 'username: 3-20 caracteres a-z, 0-9 o _' })
  username!: string;
  @ApiProperty() @IsString() @MinLength(8) password!: string;
  @ApiProperty() @Equals(true, { message: 'Debes aceptar los términos y la política de privacidad' })
  acceptTerms!: boolean;
  @ApiProperty({ example: '1995-04-23', description: 'Fecha de nacimiento (YYYY-MM-DD). Solo se usa para comprobar la edad mínima y proteger a menores.' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate: formato YYYY-MM-DD' })
  birthDate!: string;
}

export class LoginDto {
  @ApiProperty({ description: 'Correo o nombre de usuario' }) @IsString() identifier!: string;
  @ApiProperty() @IsString() password!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() deviceId?: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() @Length(20, 200) refreshToken!: string;
}

export class TokenDto {
  @ApiProperty() @IsString() @Length(20, 200) token!: string;
}

export class ForgotPasswordDto {
  @ApiProperty() @IsEmail() email!: string;
}

export class ResetPasswordDto extends TokenDto {
  @ApiProperty() @IsString() @MinLength(8) newPassword!: string;
}

export class SocialLoginDto {
  @ApiProperty({ description: 'id_token OIDC entregado por Google o Apple en el dispositivo' })
  @IsString() @Length(20, 4096) idToken!: string;
  @ApiProperty({ required: false, description: 'Obligatorio solo al crear una cuenta nueva' })
  @IsOptional() @IsBoolean() acceptTerms?: boolean;
  @ApiProperty({ required: false, description: 'Obligatoria solo al crear una cuenta nueva (YYYY-MM-DD)' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate: formato YYYY-MM-DD' }) birthDate?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() deviceId?: string;
}
