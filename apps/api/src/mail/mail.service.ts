import { Injectable, Logger } from '@nestjs/common';

export interface MailMessage { to: string; subject: string; text: string; html?: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Envío por Resend (API HTTP). Sin RESEND_API_KEY (desarrollo/CI) solo se registra en el log.
 * Un fallo de envío nunca rompe el flujo del usuario: se registra y el usuario puede reintentar.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  async send(msg: MailMessage): Promise<boolean> {
    const key = process.env.RESEND_API_KEY;
    if (!key) {
      this.logger.log(`[mail dev] to=${msg.to} subject="${msg.subject}"\n${msg.text}`);
      return false;
    }
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: process.env.MAIL_FROM ?? 'Voist <no-reply@voist.app>',
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          html: msg.html,
        }),
      });
      if (!res.ok) {
        this.logger.error(`Resend respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return false;
      }
      return true;
    } catch (e) {
      this.logger.error(`No se pudo enviar el correo: ${(e as Error).message}`);
      return false;
    }
  }

  sendVerification(to: string, token: string) {
    const url = `${process.env.APP_URL ?? 'https://voist.app'}/verify-email?token=${token}`;
    return this.send({
      to,
      subject: 'Verifica tu correo en Voist',
      text: `Bienvenido a Voist.\n\nVerifica tu correo abriendo este enlace (válido 24 horas):\n${url}\n\nCódigo: ${token}\n\nSi no creaste una cuenta, ignora este mensaje.`,
      html: `<p>Bienvenido a Voist.</p><p><a href="${esc(url)}">Verificar mi correo</a> (válido 24 horas)</p><p>Código: <code>${esc(token)}</code></p><p>Si no creaste una cuenta, ignora este mensaje.</p>`,
    });
  }

  sendPasswordReset(to: string, token: string) {
    const url = `${process.env.APP_URL ?? 'https://voist.app'}/reset-password?token=${token}`;
    return this.send({
      to,
      subject: 'Recupera tu contraseña de Voist',
      text: `Recibimos una solicitud para cambiar tu contraseña.\n\nAbre este enlace (válido 1 hora):\n${url}\n\nCódigo: ${token}\n\nSi no fuiste tú, ignora este mensaje: tu contraseña no cambiará.`,
      html: `<p>Recibimos una solicitud para cambiar tu contraseña.</p><p><a href="${esc(url)}">Cambiar mi contraseña</a> (válido 1 hora)</p><p>Código: <code>${esc(token)}</code></p><p>Si no fuiste tú, ignora este mensaje: tu contraseña no cambiará.</p>`,
    });
  }
}
