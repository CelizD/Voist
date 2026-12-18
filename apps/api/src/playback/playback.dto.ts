import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class PlayDto {
  /** Identificador estable del dispositivo (la app lo genera una vez). */
  @IsString() @Length(8, 100) deviceId!: string;
  /** La reproducción la inicia el autoplay y no una acción explícita de la persona. */
  @IsOptional() @IsBoolean() autoplay?: boolean;
  /** Confirmación explícita (botón, auricular, pantalla de bloqueo) para un OneListen con autoplay. */
  @IsOptional() @IsBoolean() confirmed?: boolean;
}

export class DeviceDto {
  @IsString() @Length(8, 100) deviceId!: string;
}

export class HeartbeatDto extends DeviceDto {
  @IsInt() @Min(0) @Max(3_600_000) positionMs!: number;
}
