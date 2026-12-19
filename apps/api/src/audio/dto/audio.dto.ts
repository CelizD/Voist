import { ApiProperty } from '@nestjs/swagger';
import { AudioPurpose } from '@prisma/client';
import { IsEnum, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ALLOWED_CONTENT_TYPES, MAX_UPLOAD_BYTES } from '../audio.constants';

export class CreateUploadDto {
  @ApiProperty({ enum: AudioPurpose }) @IsEnum(AudioPurpose) purpose!: AudioPurpose;
  @ApiProperty({ enum: ALLOWED_CONTENT_TYPES }) @IsIn(ALLOWED_CONTENT_TYPES) contentType!: string;
  @ApiProperty({ description: 'Tamaño exacto en bytes del archivo a subir' })
  @IsInt() @Min(1) @Max(MAX_UPLOAD_BYTES) sizeBytes!: number;

  @ApiProperty({ required: false, description: 'Recorte: inicio en ms (se aplica al procesar)' })
  @IsOptional() @IsInt() @Min(0) @Max(3_600_000) trimStartMs?: number;

  @ApiProperty({ required: false, description: 'Recorte: fin en ms; debe dejar al menos 1 s' })
  @IsOptional() @IsInt() @Min(1) @Max(3_600_000) trimEndMs?: number;
}
