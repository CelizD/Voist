import { Controller, Get, Header, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

/** Estilo y cabeceras comunes: la página no carga nada externo y el token (en la URL) no se filtra. */
const page = (title: string, body: string, script: string) => `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${title} · voist.</title>
<style>
body{font-family:system-ui,sans-serif;background:#111;color:#f3f3f3;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:360px;width:100%;padding:24px}
h1{font-size:1.4rem}h1 span{color:#8b5cf6}
input,button{width:100%;box-sizing:border-box;padding:12px;margin:6px 0;border-radius:8px;border:1px solid #444;font-size:1rem}
input{background:#1c1c1c;color:#f3f3f3}button{background:#8b5cf6;color:#fff;border:0;cursor:pointer}
button[disabled]{opacity:.5}#msg{min-height:1.5em;margin-top:12px}.err{color:#ff8a8a}.ok{color:#8be28b}
</style></head><body><main><h1>voist<span>.</span></h1>${body}<p id="msg" role="status"></p></main>
<script>${script}</script></body></html>`;

const common = `
const token = new URLSearchParams(location.search).get('token') || '';
history.replaceState(null, '', location.pathname); // el token no queda en el historial
const msg = document.getElementById('msg');
const show = (t, ok) => { msg.textContent = t; msg.className = ok ? 'ok' : 'err'; };
async function call(path, data) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  if (r.ok) return null;
  let m = 'El enlace no es válido o ya caducó. Pide uno nuevo desde la app.';
  try { const j = await r.json(); if (r.status === 429) m = 'Demasiados intentos. Espera un momento.'; else if (Array.isArray(j.message)) m = j.message.join(' '); } catch (e) {}
  return m;
}`;

const VERIFY = page(
  'Confirmar correo',
  '<p>Confirma que este correo es tuyo.</p><button id="go">Confirmar mi correo</button>',
  `${common}
const go = document.getElementById('go');
if (!token) { go.disabled = true; show('Falta el enlace de confirmación. Ábrelo desde tu correo.'); }
go.onclick = async () => {
  go.disabled = true;
  const err = await call('/v1/auth/verify-email', { token });
  if (err) { show(err); go.disabled = false; } else { show('¡Listo! Tu correo está confirmado. Ya puedes volver a la app.', true); go.hidden = true; }
};`,
);

const RESET = page(
  'Nueva contraseña',
  `<p>Elige una contraseña nueva (mínimo 8 caracteres).</p>
<form id="f"><input id="p1" type="password" autocomplete="new-password" minlength="8" placeholder="Contraseña nueva" required>
<input id="p2" type="password" autocomplete="new-password" minlength="8" placeholder="Repite la contraseña" required>
<button id="go" type="submit">Cambiar contraseña</button></form>`,
  `${common}
const f = document.getElementById('f'), go = document.getElementById('go');
if (!token) { go.disabled = true; show('Falta el enlace de recuperación. Ábrelo desde tu correo.'); }
f.onsubmit = async (e) => {
  e.preventDefault();
  const a = document.getElementById('p1').value, b = document.getElementById('p2').value;
  if (a.length < 8) return show('Mínimo 8 caracteres.');
  if (a !== b) return show('Las contraseñas no coinciden.');
  go.disabled = true;
  const err = await call('/v1/auth/reset-password', { token, newPassword: a });
  if (err) { show(err); go.disabled = false; } else { show('Contraseña cambiada. Se cerraron tus otras sesiones: inicia sesión en la app.', true); f.hidden = true; }
};`,
);

/**
 * Páginas a las que llevan los enlaces de los correos (`APP_URL/verify-email?token=`,
 * `APP_URL/reset-password?token=`). Un GET nunca gasta el token (los antivirus de correo abren los
 * enlaces): hay que pulsar el botón, que llama a la API. Requiere que `APP_URL` apunte a este servidor
 * (o a un proxy que lo sirva en la misma ruta).
 */
@ApiExcludeController()
@Controller({ version: VERSION_NEUTRAL })
export class WebController {
  @Get('verify-email')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  verify() { return VERIFY; }

  @Get('reset-password')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  reset() { return RESET; }
}
