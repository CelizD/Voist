import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateProfileDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(50) displayName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) bio?: string;
  @ApiProperty({ required: false }) @IsOptional()
  @Matches(/^[a-z0-9_]{3,20}$/, { message: 'username: 3-20 caracteres a-z, 0-9 o _' })
  username?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() isPrivate?: boolean;
  @ApiProperty({ required: false, description: 'Clave de archivo (tras subirlo, F04)' })
  @IsOptional() @IsString() @MaxLength(200) avatarKey?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(200) voiceBioKey?: string;
}

export class PageDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() cursor?: string;
  @ApiProperty({ required: false, default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number;
}

export class SearchDto extends PageDto {
  @ApiProperty() @IsString() @MaxLength(50) q!: string;
}
