const SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

/**
 * Quita de un evento de Sentry lo que no debe salir del servidor: cabeceras con credenciales,
 * cuerpo de la petición (contraseñas, tokens) y query string (los enlaces de correo llevan el token).
 */
export function scrubEvent<T extends { request?: Record<string, any>; user?: Record<string, any> }>(event: T): T {
  const req = event.request;
  if (req) {
    if (req.headers) {
      for (const h of Object.keys(req.headers)) {
        if (SENSITIVE_HEADERS.includes(h.toLowerCase())) req.headers[h] = '[filtrado]';
      }
    }
    delete req.data;
    delete req.cookies;
    delete req.query_string;
    if (typeof req.url === 'string') req.url = req.url.split('?')[0];
  }
  if (event.user) {
    // Solo el id: nada de correo ni IP.
    event.user = event.user.id ? { id: event.user.id } : {};
  }
  return event;
}
