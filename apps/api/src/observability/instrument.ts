import * as Sentry from '@sentry/node';
import { scrubEvent } from './scrub';

export interface ObservabilityState {
  sentry: boolean;
  otel: boolean;
  shutdown: () => Promise<void>;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : d;
};

/**
 * F00.07: Sentry (errores) y OpenTelemetry (trazas) se activan solo si hay configuración:
 *  - `SENTRY_DSN` (+ `SENTRY_TRACES_SAMPLE_RATE`, 0 por defecto).
 *  - `OTEL_EXPORTER_OTLP_ENDPOINT` (p. ej. http://collector:4318; se añade /v1/traces).
 * Sin ellas no hace nada. Debe ejecutarse antes de cargar el resto de la aplicación.
 */
export function initObservability(env: NodeJS.ProcessEnv = process.env): ObservabilityState {
  const shutdowns: Array<() => Promise<void>> = [];
  let sentry = false;
  let otel = false;
  const environment = env.APP_ENV ?? env.NODE_ENV ?? 'development';

  if (env.SENTRY_DSN) {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment,
      release: env.APP_RELEASE,
      tracesSampleRate: num(env.SENTRY_TRACES_SAMPLE_RATE, 0),
      beforeSend: (e) => scrubEvent(e as any) as any,
    });
    sentry = true;
    shutdowns.push(async () => { await Sentry.close(2000); });
  }

  if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    // Se cargan aquí para no pagar su arranque cuando no se usan.
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
    const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
    const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
    const { resourceFromAttributes } = require('@opentelemetry/resources');
    const base = env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/+$/, '');
    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        'service.name': env.OTEL_SERVICE_NAME ?? 'voist-api',
        'deployment.environment.name': environment,
      }),
      traceExporter: new OTLPTraceExporter({ url: `${base}/v1/traces` }),
      instrumentations: [
        // Sin cabeceras ni query en los atributos; el health check no se traza.
        new HttpInstrumentation({ ignoreIncomingRequestHook: (r: { url?: string }) => /^\/(v1\/)?health/.test(r.url ?? '') }),
        new ExpressInstrumentation(),
      ],
    });
    sdk.start();
    otel = true;
    shutdowns.push(() => sdk.shutdown());
  }

  return { sentry, otel, shutdown: async () => { await Promise.allSettled(shutdowns.map((s) => s())); } };
}

export const observability: ObservabilityState = initObservability();
