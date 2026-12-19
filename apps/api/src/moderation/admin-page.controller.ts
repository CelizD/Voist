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
  if (r.status === 403 && j.code === 'MFA_REQUIRED' && !path.startsWith('/admin/mfa')) { mfa(); throw new Error(j.message); }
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
      mfa();
    } catch (e) { msg.textContent = e.message; go.disabled = false; }
  } }, 'Entrar');
  app.append($('div', { class: 'card' }, $('div', { class: 'row' }, id), $('div', { class: 'row' }, pw), go, msg));
}
document.getElementById('out').onclick = () => { token = null; me = null; document.getElementById('who').textContent = ''; document.getElementById('out').hidden = true; login(); };
const fmtB = (n) => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n + ' B';
const NAV = [['Resumen', () => home()], ['Reportes', () => list('OPEN')], ['Apelaciones', () => appeals()], ['Usuarios', () => usersView()], ['Publicaciones', () => postsView()],
  ['Audio', () => audioView()], ['Funcionalidades', () => flagsView()], ['Incidencias', () => incidentsView()], ['Auditoría', () => auditView()]];
function nav(...children) {
  const isAdmin = ['ADMIN', 'SUPERADMIN'].includes(me.role);
  const bar = $('div', { class: 'row' }, ...NAV.filter(([n]) => isAdmin || !['Apelaciones', 'Auditoría', 'Funcionalidades'].includes(n)).map(([n, f]) => $('button', { class: 'sec', onclick: f }, n)));
  app.replaceChildren(bar, ...children);
}
const fail = (e) => nav($('p', { class: 'err' }, e.message));
const table = (cols, rows) => $('table', { style: 'width:100%;border-collapse:collapse' }, $('tr', {}, ...cols.map((c) => $('th', { style: 'text-align:left;padding:4px;border-bottom:1px solid #333' }, c))),
  ...rows.map((r) => $('tr', {}, ...r.map((v) => $('td', { style: 'padding:4px;border-bottom:1px solid #222' }, v instanceof Node ? v : String(v ?? '—'))))));
// Segundo factor: sin él el servidor responde MFA_REQUIRED en todo lo del panel.
async function mfa() {
  app.replaceChildren($('p', { class: 'muted' }, 'Cargando…'));
  try {
    const st = await api('/admin/mfa');
    const code = $('input', { placeholder: 'Código de 6 dígitos', inputmode: 'numeric', maxlength: '6', autocomplete: 'one-time-code' });
    const msg = $('p', { class: 'err' });
    const box = [$('h3', {}, st.enabled ? 'Confirma tu segundo factor' : 'Activa tu segundo factor')];
    if (!st.enabled) {
      const s = await api('/admin/mfa/setup', { method: 'POST' });
      box.push($('p', { class: 'muted' }, 'Añade esta clave a tu app de autenticación (Google Authenticator, Authy, 1Password…) y escribe el código que muestre.'),
        $('p', {}, $('code', {}, s.secret)), $('p', { class: 'muted' }, s.otpauthUrl));
    }
    const go = $('button', { onclick: async () => {
      go.disabled = true; msg.textContent = '';
      try { const r = await api('/admin/mfa/' + (st.enabled ? 'verify' : 'enable'), { method: 'POST', body: { code: code.value.trim() } }); token = r.accessToken; home(); }
      catch (e) { msg.textContent = e.message; go.disabled = false; }
    } }, 'Continuar');
    app.replaceChildren($('div', { class: 'card' }, ...box, $('div', { class: 'row' }, code, go), msg));
  } catch (e) { app.replaceChildren($('p', { class: 'err' }, e.message)); }
}
async function home() {
  try {
    const [d, m] = await Promise.all([api('/admin/dashboard'), api('/admin/metrics?days=14')]);
    const tile = (t, v, sub) => $('div', { class: 'card', style: 'flex:1;min-width:150px' }, $('div', { class: 'muted' }, t), $('div', { style: 'font-size:1.6rem' }, String(v)), $('div', { class: 'muted' }, sub || ''));
    nav($('div', { class: 'row' }, tile('Usuarios', d.users.total, '+' + d.users.last24h + ' en 24 h · ' + d.users.suspended + ' suspendidos'), tile('Publicaciones', d.posts.total, '+' + d.posts.last24h + ' en 24 h · ' + d.posts.hidden + ' ocultas')),
      $('div', { class: 'row' }, tile('Reportes abiertos', d.reports.open, d.reports.critical + ' críticos · ' + d.reports.overdue + ' fuera de plazo'), tile('Apelaciones', d.appeals.open), tile('Incidencias abiertas', d.incidents.open)),
      $('div', { class: 'card' }, $('b', {}, 'Audio'), $('div', {}, 'Subiendo ' + d.audio.uploading + ' · procesando ' + d.audio.processing + ' · listos ' + d.audio.ready + ' · fallidos ' + d.audio.failed + ' · atascados ' + d.audio.stuck)),
      $('h3', {}, 'Últimos 14 días (totales: ' + m.totals.users + ' altas, ' + m.totals.posts + ' publicaciones, ' + m.totals.replies + ' respuestas, ' + m.totals.listens + ' escuchas)'),
      table(['Día', 'Altas', 'Publicaciones', 'Respuestas', 'Escuchas'], m.series.slice().reverse().map((r) => [r.date, r.users, r.posts, r.replies, r.listens])));
  } catch (e) { fail(e); }
}
async function usersView(q = '', cursor) {
  try {
    const search = $('input', { placeholder: 'Buscar usuario o correo', value: q });
    const d = await api('/admin/users?limit=25&q=' + encodeURIComponent(q) + (cursor ? '&cursor=' + cursor : ''));
    nav($('div', { class: 'row' }, search, $('button', { onclick: () => usersView(search.value) }, 'Buscar')),
      table(['Usuario', 'Rol', 'Estado', 'Alta', ''], d.items.map((u) => ['@' + u.username, u.role, u.bannedAt ? 'baja' : u.suspendedAt ? 'suspendido' : u.deletedAt ? 'eliminado' : 'activo', when(u.createdAt), $('button', { class: 'sec', onclick: () => userView(u.id) }, 'Ver')])),
      ...(d.nextCursor ? [$('button', { class: 'sec', onclick: () => usersView(q, d.nextCursor) }, 'Más')] : []));
  } catch (e) { fail(e); }
}
async function userView(id) {
  try {
    const u = await api('/admin/users/' + id);
    const isRoot = me.role === 'SUPERADMIN';
    const msg = $('p', {});
    const role = $('select', {}, ...['USER', 'MODERATOR', 'ADMIN', 'SUPERADMIN'].map((r) => { const o = $('option', { value: r }, r); if (r === u.role) o.selected = true; return o; }));
    nav($('button', { class: 'sec', onclick: () => usersView() }, '← Usuarios'),
      $('div', { class: 'card' }, $('b', {}, '@' + u.username + ' · ' + u.role), $('div', { class: 'muted' }, u.email + ' · alta ' + when(u.createdAt)),
        $('div', {}, 'Publicaciones ' + u.counts.posts + ' · respuestas ' + u.counts.replies + ' · denuncias recibidas ' + u.counts.reportsAgainst + ' · hechas ' + u.counts.reportsMade + ' · sanciones ' + u.counts.sanctions),
        $('div', {}, 'Almacenamiento: ' + fmtB(u.storageBytes) + ' · segundo factor: ' + (u.mfaEnabledAt ? 'sí' : 'no')),
        ...(u.suspendedAt ? [$('div', { class: 'err' }, (u.bannedAt ? 'Baja' : 'Suspendido') + ': ' + (u.suspensionReason || ''))] : [])),
      ...(isRoot ? [$('div', { class: 'row' }, role, $('button', { onclick: async () => { try { await api('/admin/users/' + id + '/role', { method: 'POST', body: { role: role.value } }); userView(id); } catch (e) { msg.className = 'err'; msg.textContent = e.message; } } }, 'Cambiar rol'),
        $('button', { class: 'bad', onclick: async () => { if (confirm('¿Restablecer su segundo factor?')) { try { await api('/admin/users/' + id + '/mfa/reset', { method: 'POST' }); userView(id); } catch (e) { msg.className = 'err'; msg.textContent = e.message; } } } }, 'Restablecer segundo factor'))] : []), msg);
    const sanc = await api('/admin/users/' + id + '/sanctions');
    app.append($('h3', {}, 'Sanciones'), table(['Tipo', 'Motivo', 'Fecha', 'Estado'], sanc.items.map((s) => [s.type, s.reason, when(s.createdAt), s.revokedAt ? 'revocada' : s.active ? 'vigente' : 'registrada'])));
  } catch (e) { fail(e); }
}
async function postsView(state = '', q = '', cursor) {
  try {
    const isAdmin = ['ADMIN', 'SUPERADMIN'].includes(me.role);
    const sel = $('select', { onchange: () => postsView(sel.value, search.value) }, ...[['', 'Todas'], ['visible', 'Visibles'], ['hidden', 'Ocultas'], ['removed', 'Retiradas']].map(([v, l]) => { const o = $('option', { value: v }, l); if (v === state) o.selected = true; return o; }));
    const search = $('input', { placeholder: 'Título o descripción', value: q });
    const d = await api('/admin/posts?limit=25&state=' + state + '&q=' + encodeURIComponent(q) + (cursor ? '&cursor=' + cursor : ''));
    const act = (p, a, l) => $('button', { class: 'sec', onclick: async () => { try { await api('/admin/posts/' + p.id + '/' + a, { method: 'POST', body: {} }); postsView(state, q); } catch (e) { alert(e.message); } } }, l);
    nav($('div', { class: 'row' }, sel, search, $('button', { onclick: () => postsView(sel.value, search.value) }, 'Buscar')),
      table(['Título', 'Autor', 'Estado', 'Fecha', ''], d.items.map((p) => [p.title || '(sin título)', '@' + p.author, p.deletedAt ? 'retirada' : p.hiddenAt ? 'oculta' : 'visible', when(p.createdAt),
        isAdmin ? $('span', {}, ...(p.deletedAt ? [act(p, 'restore', 'Restaurar')] : p.hiddenAt ? [act(p, 'unhide', 'Mostrar'), act(p, 'remove', 'Retirar')] : [act(p, 'hide', 'Ocultar'), act(p, 'remove', 'Retirar')])) : ''])),
      ...(d.nextCursor ? [$('button', { class: 'sec', onclick: () => postsView(state, q, d.nextCursor) }, 'Más')] : []));
  } catch (e) { fail(e); }
}
async function audioView() {
  try {
    const [a, st] = await Promise.all([api('/admin/audio'), api('/admin/storage')]);
    nav($('div', { class: 'card' }, $('b', {}, 'Procesamiento'), $('div', {}, Object.entries(a.counts).map(([k, v]) => k + ': ' + v).join(' · '))),
      $('h3', {}, 'Atascados (más de ' + a.stuckAfterMinutes + ' min)'), table(['Audio', 'Uso', 'Estado', 'Desde'], a.stuck.map((x) => [x.id.slice(0, 8), x.purpose, x.status, when(x.createdAt)])),
      $('h3', {}, 'Fallidos recientes'), table(['Audio', 'Uso', 'Error', 'Fecha'], a.failed.map((x) => [x.id.slice(0, 8), x.purpose, x.error, when(x.createdAt)])),
      $('h3', {}, 'Almacenamiento: ' + fmtB(st.totalBytes) + ' en ' + st.assets + ' audios'), table(['Uso', 'Audios', 'Tamaño'], st.byPurpose.map((b) => [b.purpose, b.assets, fmtB(b.bytes)])),
      $('h3', {}, 'Mayores consumos'), table(['Usuario', 'Audios', 'Tamaño'], st.topOwners.map((o) => ['@' + (o.username || '?'), o.assets, fmtB(o.bytes)])));
  } catch (e) { fail(e); }
}
async function flagsView() {
  try {
    const d = await api('/admin/flags');
    const key = $('input', { placeholder: 'clave (a-z, 0-9, _ . -)' }), val = $('input', { placeholder: 'valor (opcional)' }), on = $('input', { type: 'checkbox' });
    const save = async (k, enabled, value) => { try { await api('/admin/flags/' + k, { method: 'PUT', body: { enabled, value: value || undefined } }); flagsView(); } catch (e) { alert(e.message); } };
    nav(table(['Clave', 'Activa', 'Valor', ''], d.items.map((f) => [f.key, f.enabled ? 'sí' : 'no', f.value, $('span', {}, $('button', { class: 'sec', onclick: () => save(f.key, !f.enabled, f.value) }, f.enabled ? 'Apagar' : 'Encender'),
      $('button', { class: 'bad', onclick: async () => { if (confirm('¿Borrar?')) { await api('/admin/flags/' + f.key, { method: 'DELETE' }); flagsView(); } } }, 'Borrar'))])),
      $('div', { class: 'row' }, key, val, $('label', {}, on, ' activa'), $('button', { onclick: () => save(key.value, on.checked, val.value) }, 'Guardar')));
  } catch (e) { fail(e); }
}
async function incidentsView() {
  try {
    const isAdmin = ['ADMIN', 'SUPERADMIN'].includes(me.role);
    const d = await api('/admin/incidents');
    const title = $('input', { placeholder: 'Título' }), sev = $('select', {}, ...['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((v) => $('option', { value: v }, v)));
    const patch = async (i, body) => { try { await api('/admin/incidents/' + i.id, { method: 'PATCH', body }); incidentsView(); } catch (e) { alert(e.message); } };
    nav(...(isAdmin ? [$('div', { class: 'row' }, title, sev, $('button', { onclick: async () => { try { await api('/admin/incidents', { method: 'POST', body: { title: title.value, severity: sev.value } }); incidentsView(); } catch (e) { alert(e.message); } } }, 'Abrir incidencia'))] : []),
      ...d.items.map((i) => $('div', { class: 'card' }, $('div', { class: 'row' }, $('b', {}, i.title), $('span', { class: 'tag' }, i.severity), $('span', { class: 'tag' }, i.status), $('span', { class: 'muted' }, when(i.createdAt))),
        ...i.timeline.map((t) => $('div', { class: 'muted' }, when(t.at) + ' — ' + t.text)),
        ...(isAdmin && i.status !== 'RESOLVED' ? [$('div', { class: 'row' }, $('button', { class: 'sec', onclick: () => { const n = prompt('Nota'); if (n) patch(i, { note: n }); } }, 'Añadir nota'), ...(i.status === 'OPEN' ? [$('button', { class: 'sec', onclick: () => patch(i, { status: 'MONITORING' }) }, 'En seguimiento')] : []), $('button', { onclick: () => patch(i, { status: 'RESOLVED' }) }, 'Resolver'))] : []))));
  } catch (e) { fail(e); }
}
async function auditView(source = 'admin', cursor) {
  try {
    const sel = $('select', { onchange: () => auditView(sel.value) }, ...[['admin', 'Panel'], ['moderation', 'Moderación']].map(([v, l]) => { const o = $('option', { value: v }, l); if (v === source) o.selected = true; return o; }));
    const d = await api('/admin/audit?limit=50&source=' + source + (cursor ? '&cursor=' + cursor : ''));
    nav($('div', { class: 'row' }, sel), table(['Cuándo', 'Quién', 'Acción', 'Sobre', 'Detalle'], d.items.map((a) => [when(a.at), a.actorId.slice(0, 8), a.action, (a.targetType || '') + ' ' + (a.targetId || '').slice(0, 8), a.note || (a.meta ? JSON.stringify(a.meta) : '')])),
      ...(d.nextCursor ? [$('button', { class: 'sec', onclick: () => auditView(source, d.nextCursor) }, 'Más')] : []));
  } catch (e) { fail(e); }
}
async function list(status) {
  app.replaceChildren($('p', { class: 'muted' }, 'Cargando…'));
  try {
    const sel = $('select', { onchange: () => list(sel.value) }, ...[['OPEN', 'Abiertas'], ['ACTIONED', 'Con acción'], ['DISMISSED', 'Descartadas']].map(([v, l]) => { const o = $('option', { value: v }, l); if (v === status) o.selected = true; return o; }));
    const data = await api('/admin/reports?status=' + status + '&limit=50');
    nav($('div', { class: 'row' }, sel), ...(data.items.length ? data.items.map((r) =>
      $('div', { class: 'card click', onclick: () => detail(r.id, status) },
        $('div', { class: 'row' }, $('b', {}, r.targetType + ' · ' + r.reason), $('span', { class: 'tag' }, r.severity), $('span', { class: 'tag' }, r.openReportsOnTarget + ' abiertas sobre lo mismo'), ...(r.overdue ? [$('span', { class: 'tag err' }, 'plazo vencido')] : [])),
        $('div', { class: 'muted' }, 'Denuncia de @' + r.reporter + ' · ' + when(r.createdAt) + (r.owner ? ' · autor @' + r.owner.username : '')))) : [$('p', { class: 'muted' }, 'No hay denuncias.')]));
  } catch (e) { fail(e); }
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
