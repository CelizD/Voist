import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { UPLOAD_URL_TTL_S } from './audio.constants';

/** Almacenamiento S3 compatible (MinIO en local). El bucket es privado: solo se entregan URLs firmadas. */
@Injectable()
export class StorageService {
  private readonly bucket = process.env.S3_BUCKET ?? 'voist-audio';
  private readonly s3 = new S3Client({
    region: process.env.S3_REGION ?? 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: !!process.env.S3_ENDPOINT,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? '',
      secretAccessKey: process.env.S3_SECRET_KEY ?? '',
    },
  });

  presignPut(key: string, contentType: string, contentLength: number) {
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType, ContentLength: contentLength }),
      { expiresIn: UPLOAD_URL_TTL_S },
    );
  }

  presignGet(key: string, ttlSeconds: number) {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttlSeconds });
  }

  /** Lee un objeto del bucket (la API lo reenvía: el cliente nunca recibe una URL de los fragmentos OneListen). */
  async getBuffer(key: string): Promise<Buffer> {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  /** Los primeros `n` bytes del objeto (lectura por rango: no baja el archivo entero). */
  async head(key: string, n: number): Promise<Buffer> {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${n - 1}` }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }

  /** Borra un objeto; un fallo no debe romper la operación del usuario (queda huérfano). */
  async remove(key: string): Promise<void> {
    try {
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch {
      /* se ignora */
    }
  }

  /** Tamaño del objeto, o null si no existe. */
  async size(key: string): Promise<number | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return r.ContentLength ?? 0;
    } catch {
      return null;
    }
  }
}
