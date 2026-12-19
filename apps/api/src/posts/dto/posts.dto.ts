import { ApiProperty } from '@nestjs/swagger';
import { Audience, ListenMode, ReplyPolicy } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CATEGORIES, MAX_HASHTAGS } from '../posts.util';

export class CreatePostDto {
  @ApiProperty({ description: 'AudioAsset propio (purpose POST) ya procesado (READY)' }) @IsUUID() assetId!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) title?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiProperty({ required: false, enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES) category?: string;
  @ApiProperty({ required: false, type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_HASHTAGS * 2)
  @IsString({ each: true }) hashtags?: string[];
  @ApiProperty({ required: false, enum: Audience }) @IsOptional() @IsEnum(Audience) audience?: Audience;
  @ApiProperty({ required: false, enum: ListenMode }) @IsOptional() @IsEnum(ListenMode) listenMode?: ListenMode;
  @ApiProperty({ required: false, enum: ReplyPolicy }) @IsOptional() @IsEnum(ReplyPolicy) replyPolicy?: ReplyPolicy;
}

export class CreateEchoDto extends CreatePostDto {}

/** El modo de escucha (OneListen/ilimitado) no se cambia tras publicar. */
export class UpdatePostDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) title?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiProperty({ required: false, enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES) category?: string;
  @ApiProperty({ required: false, type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_HASHTAGS * 2)
  @IsString({ each: true }) hashtags?: string[];
  @ApiProperty({ required: false, enum: Audience }) @IsOptional() @IsEnum(Audience) audience?: Audience;
  @ApiProperty({ required: false, enum: ReplyPolicy }) @IsOptional() @IsEnum(ReplyPolicy) replyPolicy?: ReplyPolicy;
}
