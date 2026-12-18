import { ApiProperty } from '@nestjs/swagger';
import { AudioPurpose } from '@prisma/client';
import { IsEnum, IsIn, IsInt, Max, Min } from 'class-validator';
import { ALLOWED_CONTENT_TYPES, MAX_UPLOAD_BYTES } from '../audio.constants';

export class CreateUploadDto {
  @ApiProperty({ enum: AudioPurpose }) @IsEnum(AudioPurpose) purpose!: AudioPurpose;
  @ApiProperty({ enum: ALLOWED_CONTENT_TYPES }) @IsIn(ALLOWED_CONTENT_TYPES) contentType!: string;
  @ApiProperty({ description: 'Tamaño exacto en bytes del archivo a subir' })
  @IsInt() @Min(1) @Max(MAX_UPLOAD_BYTES) sizeBytes!: number;
}
