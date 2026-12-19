import { Controller, Get, Header, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

const PAGE = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Moderación · voist.</title>
<style>
body{font-family:system-ui,sans-serif;background:#111;color:#f3f3f3;margin:0}
header{display:flex;gap:12px;align-items:center;padding:12px 16px;border-bottom:1px solid #333}
header h1{font-size:1.1rem;margin:0;flex:1}h1 span{color:#8b5cf6}
main{max-width:900px;margin:0 auto;padding:16px}
input,select,textarea,button{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid #444;background:#1c1c1c;color:#f3f3f3}
button{background:#8b5cf6;border:0;cursor:pointer}button.sec{background:#2a2a2a;border:1px solid #444}button.bad{background:#c0392b}
button[disabled]{opacity:.5}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0}
.card{border:1px solid #333;border-radius:10px;padding:12px;margin:8px 0;background:#181818}
.card.click{cursor:pointer}.card.click:hover{border-color:#8b5cf6}
.tag{font-size:.75rem;padding:2px 8px;border-radius:999px;background:#2a2a2a}
.err{color:#ff8a8a}.ok{color:#8be28b}.muted{color:#9a9a9a}
audio{width:100%;margin:8px 0}
</style></head><body>
<header><h1>voist<span>.</span> moderación</h1><span id="who" class="muted"></span><button id="out" class="sec" hidden>Salir</button></header>
<main id="app"></main>
<script>
let token = null, me = null;
const app = document.getElementById('app');
const $ = (t, a, ...c) => { const e = document.createElement(t); for (const [k, v] of Object.entries(a || {})) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else e.setAttribute(k, v); } for (const x of c) e.append(x); return e; };
const when = (d) => new Date(d).toLocaleString('es');
async function api(path, opts = {}) {
  const r = await fetch('/v1' + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(Array.isArray(j.message) ? j.message.join(' ') : (j.message || 'Error ' + r.status));
  return j;
}
function login() {
  app.replaceChildren();
  const id = $('input', { placeholder: 'Correo o usuario', autocomplete: 'username' });
  const pw = $('input', { type: 'password', placeholder: 'Contraseña', autocomplete: 'current-password' });
  const msg = $('p', { class: 'err' });
  const go = $('button', { onclick: async () => {
    go.disabled = true; msg.textContent = '';
    try {
      const r = await api('/auth/login', { method: 'POST', body: { identifier: id.value, password: pw.value } });
      if (!['MODERATOR', 'ADMIN', 'SUPERADMIN'].includes(r.user.role)) throw new Error('Esta cuenta no es del equipo de moderación');
      token = r.accessToken; me = r.user;
      document.getElementById('who').textContent = '@' + me.username + ' · ' + me.role;
      document.getElementById('out').hidden = false;
      list('OPEN');
    } catch (e) { msg.textContent = e.message; go.disabled = false; }
  } }, 'Entrar');
  app.append($('div', { class: 'card' }, $('div', { class: 'row' }, id), $('div', { class: 'row' }, pw), go, msg));
}
document.getElementById('out').onclick = () => { token = null; me = null; document.getElementById('who').textContent = ''; document.getElementById('out').hidden = true; login(); };
async function list(status) {
  app.replaceChildren($('p', { class: 'muted' }, 'Cargando…'));
  try {
    const sel = $('select', { onchange: () => list(sel.value) }, ...[['OPEN', 'Abiertas'], ['ACTIONED', 'Con acción'], ['DISMISSED', 'Descartadas']].map(([v, l]) => { const o = $('option', { value: v }, l); if (v === status) o.selected = true; return o; }));
    const data = await api('/admin/reports?status=' + status + '&limit=50');
    app.replaceChildren($('div', { class: 'row' }, sel, ...(['ADMIN', 'SUPERADMIN'].includes(me.role) ? [$('button', { class: 'sec', onclick: () => appeals() }, 'Apelaciones')] : [])), ...(data.items.length ? data.items.map((r) =>
      $('div', { class: 'card click', onclick: () => detail(r.id, status) },
        $('div', { class: 'row' }, $('b', {}, r.targetType + ' · ' + r.reason), $('span', { class: 'tag' }, r.severity), $('span', { class: 'tag' }, r.openReportsOnTarget + ' abiertas sobre lo mismo'), ...(r.overdue ? [$('span', { class: 'tag err' }, 'plazo vencido')] : [])),
        $('div', { class: 'muted' }, 'Denuncia de @' + r.reporter + ' · ' + when(r.createdAt) + (r.owner ? ' · autor @' + r.owner.username : '')))) : [$('p', { class: 'muted' }, 'No hay denuncias.')]));
  } catch (e) { app.replaceChildren($('p', { class: 'err' }, e.message)); }
}
async function appeals() {
  app.replaceChildren($('p', { class: 'muted' }, 'Cargando…'));
  try {
    const data = await api('/admin/appeals?status=OPEN&limit=50');
    const msg = $('p', {});
    const decide = (a, decision, label, cls) => $('button', { class: cls, onclick: async (ev) => {
      const note = prompt(label + ': nota para la persona (opcional)');
      if (note === null) return;
      ev.target.disabled = true;
      try { await api('/admin/appeals/' + a.id + '/resolve', { method: 'POST', body: { decision, note: note || undefined } }); appeals(); }
      catch (e) { msg.className = 'err'; msg.textContent = e.message; ev.target.disabled = false; }
    } }, label);
    app.replaceChildren($('button', { class: 'sec', onclick: () => list('OPEN') }, '← Volver'), msg,
      ...(data.items.length ? data.items.map((a) => $('div', { class: 'card' },
        $('div', { class: 'row' }, $('b', {}, '@' + (a.user.username || '?')), $('span', { class: 'tag' }, a.sanction.type), $('span', { class: 'muted' }, when(a.createdAt))),
        $('div', { class: 'muted' }, 'Sanción: ' + a.sanction.reason),
        $('p', {}, a.message),
        $('div', { class: 'row' }, decide(a, 'OVERTURNED', 'Revocar sanción', 'sec'), decide(a, 'UPHELD', 'Mantener', 'bad')))) : [$('p', { class: 'muted' }, 'No hay apelaciones abiertas.')]));
  } catch (e) { app.replaceChildren($('button', { class: 'sec', onclick: () => list('OPEN') }, '← Volver'), $('p', { class: 'err' }, e.message)); }
}
async function detail(id, back) {
  app.replaceChildren($('p', { class: 'muted' }, 'Cargando…'));
  try {
    const d = await api('/admin/reports/' + id);
    const t = d.target, r = d.report, isAdmin = ['ADMIN', 'SUPERADMIN'].includes(me.role);
    const note = $('textarea', { rows: '2', placeholder: 'Nota (opcional)', style: 'width:100%;box-sizing:border-box' });
    const msg = $('p', {});
    const act = (action, label, cls, askDays) => $('button', { class: cls || '', onclick: async (ev) => {
      if (!confirm(label + '?')) return;
      let days;
      if (askDays) { const v = prompt('¿Cuántos días? (vacío = indefinida hasta que un administrador la levante)'); if (v === null) return; if (v.trim()) days = parseInt(v, 10); }
      ev.target.disabled = true;
      try { await api('/admin/reports/' + id + '/resolve', { method: 'POST', body: { action, note: note.value || undefined, days } }); list(back); }
      catch (e) { msg.className = 'err'; msg.textContent = e.message; ev.target.disabled = false; }
    } }, label);
    const lines = [['Tipo', t.type], ['Motivo', r.reason], ['Detalle', r.details || '—'], ['Denunciante', '@' + r.reporter], ['Fecha', when(r.createdAt)], ['Severidad', r.severity + (r.dueAt ? ' · revisar antes de ' + when(r.dueAt) : '')]];
    if (t.title) lines.push(['Título', t.title]); if (t.description) lines.push(['Descripción', t.description]); if (t.username) lines.push(['Usuario', '@' + t.username + (t.bio ? ' — ' + t.bio : '')]);
    if (t.removed) lines.push(['Estado', 'ya retirado']); if (!t.exists) lines.push(['Estado', 'ya no existe']);
    if (d.owner) lines.push(['Autor', '@' + d.owner.username + ' (' + d.owner.role + ')' + (d.owner.suspendedAt ? ' · SUSPENDIDO' : '')]);
    app.replaceChildren(
      $('button', { class: 'sec', onclick: () => list(back) }, '← Volver'),
      $('div', { class: 'card' }, ...lines.map(([k, v]) => $('div', {}, $('b', {}, k + ': '), String(v))),
        ...(d.previewUrl ? [$('audio', { controls: '', src: d.previewUrl })] : []),
        ...(d.privateAudio && r.status === 'OPEN' ? [$('div', { class: 'muted' }, 'Es un mensaje privado: oírlo exige una justificación y queda registrado a tu nombre.'),
          $('button', { class: 'sec', onclick: async (ev) => {
            const why = prompt('Justifica por qué necesitas oír este mensaje (mín. 15 caracteres):');
            if (!why) return;
            ev.target.disabled = true;
            try { const a = await api('/admin/reports/' + id + '/access', { method: 'POST', body: { justification: why } }); ev.target.replaceWith($('audio', { controls: '', src: a.previewUrl })); }
            catch (e) { msg.className = 'err'; msg.textContent = e.message; ev.target.disabled = false; }
          } }, 'Oír el mensaje (queda auditado)')] : [])),
      ...(d.others.length ? [$('h3', {}, 'Otras denuncias de lo mismo'), ...d.others.map((o) => $('div', { class: 'card' }, $('b', {}, o.reason), ' · @' + o.reporter + ' · ' + o.status + ' · ' + when(o.createdAt) + (o.details ? ' — ' + o.details : '')))] : []),
      ...(r.status === 'OPEN' ? [note, $('div', { class: 'row' }, act('DISMISS', 'Descartar', 'sec'), ...(t.type !== 'USER' ? [act('REMOVE_CONTENT', 'Retirar contenido', 'bad')] : []), act('WARN_USER', 'Advertir', 'sec'), ...(isAdmin ? [act('SUSPEND_USER', 'Suspender cuenta', 'bad', true), act('BAN_USER', 'Dar de baja', 'bad')] : [])), msg]
        : [$('p', { class: 'muted' }, 'Resuelta: ' + r.resolution + ' · ' + (r.resolvedAt ? when(r.resolvedAt) : ''))]),
      ...(isAdmin && d.owner && d.owner.suspendedAt ? [$('button', { class: 'sec', onclick: async () => { if (confirm('¿Restaurar la cuenta?')) { try { await api('/admin/users/' + d.owner.id + '/restore', { method: 'POST', body: {} }); detail(id, back); } catch (e) { msg.className = 'err'; msg.textContent = e.message; } } } }, 'Restaurar cuenta')] : []),
    );
  } catch (e) { app.replaceChildren($('button', { class: 'sec', onclick: () => list(back) }, '← Volver'), $('p', { class: 'err' }, e.message)); }
}
login();
</script></body></html>`;

/**
 * Panel mínimo de moderación en `/admin` (sin dependencias). El acceso lo da la API: solo entran
 * cuentas MODERATOR, ADMIN o SUPERADMIN. El token vive solo en memoria de la pestaña.
 */
@ApiExcludeController()
@Controller({ path: 'admin', version: VERSION_NEUTRAL })
export class AdminPageController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; media-src *; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  page() { return PAGE; }
}
