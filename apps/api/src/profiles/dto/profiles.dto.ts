import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateProfileDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(50) displayName?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) bio?: string;
  @ApiProperty({ required: false }) @IsOptional()
  @Matches(/^[a-z0-9_]{3,20}$/, { message: 'username: 3-20 caracteres a-z, 0-9 o _' })
  username?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() isPrivate?: boolean;
  @ApiProperty({ required: false, nullable: true, description: 'AudioAsset (VOICE_BIO, READY) propio; null la quita' })
  @IsOptional() @IsUUID() voiceBioAssetId?: string | null;
}

export class AvatarUploadDto {
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] }) @IsIn(['image/jpeg', 'image/png', 'image/webp'])
  contentType!: string;
  @ApiProperty({ description: 'Bytes exactos (máx. 2 MB)' }) @Type(() => Number) @IsInt() @Min(1) @Max(2 * 1024 * 1024)
  sizeBytes!: number;
}

export class AvatarCompleteDto {
  @ApiProperty() @IsString() @MaxLength(200) key!: string;
}

export class PageDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() cursor?: string;
  @ApiProperty({ required: false, default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number;
}

export class SearchDto extends PageDto {
  @ApiProperty() @IsString() @MaxLength(50) q!: string;
}
