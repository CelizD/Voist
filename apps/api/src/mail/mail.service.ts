import { Injectable, Logger } from '@nestjs/common';

/** F02: envío de correo pendiente de proveedor. En desarrollo registra el token en el log. */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  async send(to: string, subject: string, body: string) {
    this.logger.log(`[mail dev] to=${to} subject="${subject}" body=${body}`);
  }
}
