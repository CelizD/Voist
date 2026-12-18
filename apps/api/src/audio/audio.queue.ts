import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, QueueEvents } from 'bullmq';
import { AUDIO_QUEUE, AudioJob, AudioJobResult } from './audio.constants';

function connection() {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  return { host: url.hostname, port: Number(url.port || 6379), maxRetriesPerRequest: null as null };
}

/** Cola BullMQ hacia el worker de audio. La API no procesa audio: solo encola y recibe el resultado. */
@Injectable()
export class AudioQueue implements OnModuleDestroy {
  private readonly logger = new Logger(AudioQueue.name);
  private queue?: Queue<AudioJob, AudioJobResult>;
  private events?: QueueEvents;

  private get q() {
    return (this.queue ??= new Queue(AUDIO_QUEUE, {
      connection: connection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    }));
  }

  /** jobId = assetId: encolar dos veces el mismo audio no lo procesa dos veces. */
  async enqueue(job: AudioJob) {
    await this.q.add('process', job, { jobId: job.assetId });
  }

  listen(handlers: {
    completed: (assetId: string, result: AudioJobResult) => Promise<void>;
    failed: (assetId: string, reason: string) => Promise<void>;
  }) {
    this.events = new QueueEvents(AUDIO_QUEUE, { connection: connection() });
    this.events.on('error', (err) => this.logger.error(`Redis/cola: ${err.message}`));
    this.events.on('completed', ({ jobId, returnvalue }) => {
      const result = (typeof returnvalue === 'string' ? JSON.parse(returnvalue) : returnvalue) as AudioJobResult;
      void handlers.completed(jobId, result);
    });
    // QueueEvents emite 'failed' solo cuando el trabajo falla de forma definitiva (sin reintentos pendientes).
    this.events.on('failed', ({ jobId, failedReason }) => {
      void handlers.failed(jobId, failedReason);
    });
  }

  async onModuleDestroy() {
    await this.events?.close();
    await this.queue?.close();
  }
}
