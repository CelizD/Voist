import * as Sentry from '@sentry/node';

/** Destino de los errores inesperados (Sentry en producción; un doble en las pruebas). */
export interface ErrorReporter {
  capture(error: unknown, context: { requestId?: string; userId?: string; method?: string; path?: string }): void;
}

export const ERROR_REPORTER = Symbol('ERROR_REPORTER');

export class SentryErrorReporter implements ErrorReporter {
  capture(error: unknown, ctx: { requestId?: string; userId?: string; method?: string; path?: string }) {
    if (!Sentry.isInitialized()) return;
    Sentry.withScope((scope) => {
      if (ctx.requestId) scope.setTag('request_id', ctx.requestId);
      if (ctx.userId) scope.setUser({ id: ctx.userId });
      if (ctx.method && ctx.path) scope.setTag('route', `${ctx.method} ${ctx.path}`);
      Sentry.captureException(error);
    });
  }
}
