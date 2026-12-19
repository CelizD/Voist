import { ArgumentsHost, Catch, HttpException, Inject, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { ERROR_REPORTER, ErrorReporter } from './error-reporter';

/**
 * Los errores inesperados (no `HttpException`, o 5xx) se registran con el id de la petición y se
 * envían al reportero; los 4xx son del cliente y no se reportan. La respuesta la sigue dando Nest.
 */
@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('exceptions');

  constructor(@Inject(ERROR_REPORTER) private readonly reporter: ErrorReporter) {
    super();
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) {
      const req = host.switchToHttp().getRequest<{ id?: string; method?: string; originalUrl?: string; url?: string; user?: { sub?: string } }>();
      const path = (req?.originalUrl ?? req?.url ?? '').split('?')[0];
      this.logger.error(`[${req?.id ?? '-'}] ${req?.method ?? ''} ${path}: ${(exception as Error)?.message ?? exception}`, (exception as Error)?.stack);
      try {
        this.reporter.capture(exception, { requestId: req?.id, userId: req?.user?.sub, method: req?.method, path });
      } catch {
        // reportar nunca debe empeorar el error original
      }
    }
    super.catch(exception, host);
  }
}
