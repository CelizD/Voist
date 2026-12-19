import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ProcessingStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AudioJobResult, MAX_SECONDS, MAX_UPLOAD_BYTES, MIN_TRIM_MS } from './audio.constants';
import { AudioQueue } from './audio.queue';
import { SNIFF_BYTES, sniffAudio } from './sniff';
import { CreateUploadDto } from './dto/audio.dto';
import { StorageService } from './storage.service';

@Injectable()
export class AudioService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly queue: AudioQueue,
  ) {}

  onModuleInit() {
    if (process.env.DISABLE_AUDIO_QUEUE === '1') return;
    this.queue.listen({
      completed: (id, r) => this.applyResult(id, r),
      failed: (id, reason) => this.applyFailure(id, reason),
    });
  }

  /** F04.10: la app sube directo al almacenamiento con una URL firmada de un solo objeto y tamaño exacto. */
  async createUpload(ownerId: string, dto: CreateUploadDto) {
    const { trimStartMs, trimEndMs } = dto;
    if ((trimStartMs === undefined) !== (trimEndMs === undefined)) {
      throw new BadRequestException('El recorte necesita inicio y fin');
    }
    if (trimStartMs !== undefined && trimEndMs! - trimStartMs < MIN_TRIM_MS) {
      throw new BadRequestException('El recorte debe durar al menos 1 s');
    }
    if (trimStartMs !== undefined && trimEndMs! - trimStartMs > MAX_SECONDS[dto.purpose] * 1000) {
      throw new BadRequestException(`El audio recortado no puede pasar de ${MAX_SECONDS[dto.purpose]} s`);
    }
    const asset = await this.prisma.audioAsset.create({
      data: { ownerId, purpose: dto.purpose, rawKey: 'pending', sizeBytes: dto.sizeBytes, trimStartMs, trimEndMs },
    });
    const rawKey = `raw/${ownerId}/${asset.id}`;
    await this.prisma.audioAsset.update({ where: { id: asset.id }, data: { rawKey } });
    const uploadUrl = await this.storage.presignPut(rawKey, dto.contentType, dto.sizeBytes);
    return {
      id: asset.id,
      uploadUrl,
      headers: { 'Content-Type': dto.contentType },
      maxSeconds: MAX_SECONDS[dto.purpose],
    };
  }

  /** La app avisa que terminó de subir; se comprueba el objeto y se encola el procesamiento. */
  async complete(ownerId: string, id: string) {
    const asset = await this.owned(ownerId, id);
    if (asset.status !== ProcessingStatus.UPLOADING) return this.view(asset); // idempotente
    const size = await this.storage.size(asset.rawKey);
    if (size === null) throw new BadRequestException('El archivo aún no está subido');
    if (size > MAX_UPLOAD_BYTES || (asset.sizeBytes && size !== asset.sizeBytes)) {
      throw new BadRequestException('El tamaño del archivo no coincide');
    }
    // F11.05: el tipo declarado no basta; el archivo tiene que empezar como un contenedor de audio conocido.
    if (!sniffAudio(await this.storage.head(asset.rawKey, SNIFF_BYTES))) {
      await this.prisma.audioAsset.update({ where: { id }, data: { status: ProcessingStatus.FAILED, error: 'El archivo no es un audio válido' } });
      await this.storage.remove(asset.rawKey); // no se conserva nada de lo rechazado
      throw new BadRequestException('El archivo no es un audio válido');
    }
    const updated = await this.prisma.audioAsset.update({
      where: { id },
      data: { status: ProcessingStatus.PROCESSING },
    });
    await this.queue.enqueue({
      assetId: id,
      rawKey: asset.rawKey,
      outKey: `audio/${ownerId}/${id}.m4a`,
      maxSeconds: MAX_SECONDS[asset.purpose],
      // Solo las publicaciones se sirven por fragmentos (OneListen, F06).
      ...(asset.purpose === 'POST' ? { segment: true } : {}),
      ...(asset.trimStartMs !== null && asset.trimEndMs !== null
        ? { trimStartMs: asset.trimStartMs, trimEndMs: asset.trimEndMs }
        : {}),
    });
    return this.view(updated);
  }

  async get(ownerId: string, id: string) {
    return this.view(await this.owned(ownerId, id));
  }

  async applyResult(assetId: string, r: AudioJobResult) {
    await this.prisma.audioAsset.updateMany({
      where: { id: assetId },
      data: { status: ProcessingStatus.READY, key: r.key, durationMs: r.durationMs, waveform: r.waveform, segmentsMs: r.segmentsMs ?? [], error: null },
    });
  }

  async applyFailure(assetId: string, reason: string) {
    await this.prisma.audioAsset.updateMany({
      where: { id: assetId },
      data: { status: ProcessingStatus.FAILED, error: reason.slice(0, 200) },
    });
  }

  private async owned(ownerId: string, id: string) {
    const asset = await this.prisma.audioAsset.findUnique({ where: { id } });
    // Mismo error si no existe o es de otro usuario.
    if (!asset || asset.ownerId !== ownerId) throw new NotFoundException('Audio no encontrado');
    return asset;
  }

  private view(a: { id: string; status: ProcessingStatus; durationMs: number | null; waveform: unknown; error: string | null }) {
    return { id: a.id, status: a.status, durationMs: a.durationMs, waveform: a.waveform, error: a.error };
  }
}
