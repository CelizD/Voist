/**
 * Normas de la comunidad (F11.20). El texto es una primera versión para poder mostrarlas en la app y la web;
 * `legalReview: 'PENDING'` recuerda que el Plan Maestro exige revisión legal antes del lanzamiento.
 */
export const POLICIES_VERSION = '2026-12-19';

export interface PolicySection { id: string; title: string; body: string }

export const COMMUNITY_POLICIES: { version: string; legalReview: 'PENDING'; sections: PolicySection[] } = {
  version: POLICIES_VERSION,
  legalReview: 'PENDING',
  sections: [
    { id: 'respect', title: 'Respeto', body: 'Voist es para conversar con la voz. No se permite el acoso, las amenazas ni el discurso de odio hacia personas o grupos.' },
    { id: 'safety', title: 'Seguridad', body: 'No se permite la violencia, el contenido ilegal ni incitar a hacerse daño. Si estás pasando por un mal momento, busca ayuda de una persona de confianza o de los servicios de emergencia de tu país.' },
    { id: 'sexual', title: 'Contenido sexual', body: 'No se permite el contenido sexual explícito ni sexualizar a menores.' },
    { id: 'spam', title: 'Spam y engaños', body: 'No se permite el spam, la publicidad masiva, hacerse pasar por otra persona ni los bots que simulan ser personas.' },
    { id: 'privacy', title: 'Privacidad', body: 'No publiques datos personales de otras personas ni audios privados sin su permiso. Los mensajes privados no se revisan: solo se oyen si alguien los denuncia y con autorización y registro.' },
    { id: 'minors', title: 'Menores', body: 'Hace falta una edad mínima para tener cuenta. A las personas menores de edad no les pueden escribir por primera vez personas adultas que no siguen.' },
    { id: 'consequences', title: 'Qué pasa si se incumplen', body: 'Según la gravedad: ocultamos o retiramos el contenido, enviamos una advertencia, suspendemos la cuenta de forma temporal o la damos de baja. Todo queda en tu historial de sanciones.' },
    { id: 'appeals', title: 'Apelaciones', body: 'Puedes apelar cualquier sanción durante 30 días. Otra persona del equipo distinta de quien decidió revisa tu caso y te avisamos del resultado. Si tu cuenta está suspendida, puedes apelar con tus credenciales.' },
    { id: 'reports', title: 'Denuncias', body: 'Puedes denunciar publicaciones, respuestas, mensajes y cuentas. Revisamos primero lo más grave: lo crítico se oculta de inmediato y se revisa en menos de una hora.' },
  ],
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export function policiesHtml(): string {
  const body = COMMUNITY_POLICIES.sections.map((s) => `<section id="${s.id}"><h2>${esc(s.title)}</h2><p>${esc(s.body)}</p></section>`).join('\n');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Normas de la comunidad · voist.</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#f3f3f3;max-width:720px;margin:0 auto;padding:24px;line-height:1.5}h1 span{color:#8b5cf6}.note{color:#9a9a9a;font-size:.85rem}</style></head>
<body><h1>voist<span>.</span> Normas de la comunidad</h1>
<p class="note">Versión ${esc(POLICIES_VERSION)}. Borrador pendiente de revisión legal.</p>
${body}
</body></html>`;
}
