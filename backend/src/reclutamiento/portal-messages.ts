/**
 * Procesos de la plataforma de encuestadores que envían mensajes. Cada uno usa una plantilla de WhatsApp que la
 * organización elige en «Portal de la organización»; el correo es fijo (ver `emailFor`).
 */
export const PORTAL_TEMPLATE_KEYS = ['verificationCode', 'loginCode', 'accountConfirmation', 'passwordReset', 'accountActivated', 'profileUpdated'] as const;
export type PortalTemplateKey = (typeof PORTAL_TEMPLATE_KEYS)[number];

/** Qué recibe cada plantilla: `code` = el código va en {{1}} (y en el botón, si la plantilla es de autenticación). */
export const PORTAL_TEMPLATE_KIND: Record<PortalTemplateKey, 'code' | 'link' | 'notice'> = {
  verificationCode: 'code',
  loginCode: 'code',
  accountConfirmation: 'link',
  passwordReset: 'link',
  accountActivated: 'notice',
  profileUpdated: 'notice',
};

export interface MessageVars {
  name: string;
  organization: string;
  /** Enlace completo (crear o restablecer contraseña) o la URL de la plataforma. */
  url?: string;
  /** Solo el token: parámetro del botón de URL dinámica de la plantilla. */
  token?: string;
  code?: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function layout(org: string, title: string, paragraphs: string[], button?: { label: string; url: string }, footer?: string) {
  const p = paragraphs.map((t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151">${esc(t)}</p>`).join('');
  const b = button
    ? `<p style="margin:24px 0"><a href="${esc(button.url)}" style="display:inline-block;padding:12px 24px;border-radius:8px;background:#fd6262;color:#111;font-weight:600;font-size:15px;text-decoration:none">${esc(button.label)}</a></p>
       <p style="margin:0 0 14px;font-size:12px;line-height:1.6;color:#6b7280">Si el botón no funciona, copia y pega este enlace en tu navegador:<br><span style="word-break:break-all">${esc(button.url)}</span></p>`
    : '';
  const f = footer ? `<p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:#9ca3af">${esc(footer)}</p>` : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <div style="max-width:520px;margin:0 auto;padding:32px;border-radius:12px;background:#fff">
    <p style="margin:0 0 20px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#fd6262;font-weight:600">${esc(org)}</p>
    <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:#111827;font-weight:600">${esc(title)}</h1>
    ${p}${b}${f}
  </div></body></html>`;
}

/** Correo de cada proceso (los de código no tienen correo: el código va por WhatsApp). */
export function emailFor(key: PortalTemplateKey, v: MessageVars): { subject: string; html: string; text: string } | null {
  const hi = `Hola, ${v.name || 'encuestador'}:`;
  switch (key) {
    case 'accountConfirmation': {
      const lines = [hi, `Recibimos tu registro como encuestador en ${v.organization}. Para terminar, crea la contraseña de 6 dígitos con la que entrarás a la plataforma.`, 'El enlace vence en 48 horas y solo se puede usar una vez.'];
      return { subject: `Confirma tu cuenta en ${v.organization}`, html: layout(v.organization, 'Confirma tu cuenta', lines, { label: 'Crear mi contraseña', url: v.url! }, 'Si no te registraste, ignora este correo.'), text: `${lines.join('\n\n')}\n\nCrea tu contraseña: ${v.url}` };
    }
    case 'passwordReset': {
      const lines = [hi, 'Recibimos una solicitud para restablecer tu contraseña. Usa el siguiente enlace para crear una nueva contraseña de 6 dígitos.', 'El enlace vence en 2 horas y solo se puede usar una vez.'];
      return { subject: `Restablece tu contraseña de ${v.organization}`, html: layout(v.organization, 'Restablece tu contraseña', lines, { label: 'Crear nueva contraseña', url: v.url! }, 'Si no lo pediste, ignora este correo: tu contraseña no cambia.'), text: `${lines.join('\n\n')}\n\nNueva contraseña: ${v.url}` };
    }
    case 'accountActivated': {
      const lines = [hi, `Tu cuenta en ${v.organization} quedó activa. Ya puedes entrar a la plataforma con tu número de documento y tu contraseña de 6 dígitos.`, 'Te avisaremos cuando haya un estudio que se ajuste a tu perfil.'];
      return { subject: `¡Bienvenido a ${v.organization}!`, html: layout(v.organization, 'Tu cuenta está activa', lines, v.url ? { label: 'Ir a la plataforma', url: v.url } : undefined), text: `${lines.join('\n\n')}${v.url ? `\n\n${v.url}` : ''}` };
    }
    case 'profileUpdated': {
      const lines = [hi, `Gracias por actualizar tus datos en ${v.organization}. Con tu información al día podemos tenerte en cuenta para los próximos estudios.`];
      return { subject: 'Actualizamos tus datos', html: layout(v.organization, 'Gracias por actualizar tus datos', lines, v.url ? { label: 'Ir a la plataforma', url: v.url } : undefined), text: `${lines.join('\n\n')}${v.url ? `\n\n${v.url}` : ''}` };
    }
    default:
      return null;
  }
}

type TemplateComponent = { type: string; text?: string; format?: string; buttons?: { type: string; url?: string; otp_type?: string }[] };

const varCount = (text?: string) => new Set((text ?? '').match(/\{\{\s*\d+\s*\}\}/g) ?? []).size;

/**
 * Parámetros de la plantilla según su estructura en Meta: el cuerpo recibe {{1}} = nombre (o el código) y
 * {{2}} = enlace; un botón de URL dinámica recibe el token (o el código); el de copiar código, el código.
 */
export function templateComponents(kind: 'code' | 'link' | 'notice', components: TemplateComponent[], v: MessageVars) {
  const out: Record<string, unknown>[] = [];
  const body = components.find((c) => c.type === 'BODY');
  const n = varCount(body?.text);
  if (n) {
    const values = kind === 'code' ? [v.code!] : [v.name || 'encuestador', v.url ?? '', v.organization];
    out.push({ type: 'body', parameters: Array.from({ length: n }, (_, i) => ({ type: 'text', text: values[i] ?? values[0] })) });
  }
  const buttons = components.find((c) => c.type === 'BUTTONS')?.buttons ?? [];
  buttons.forEach((b, index) => {
    const dynamicUrl = b.type === 'URL' && /\{\{\s*1\s*\}\}/.test(b.url ?? '');
    if (dynamicUrl || b.type === 'OTP' || b.type === 'COPY_CODE') {
      const text = kind === 'code' ? v.code! : (v.token ?? '');
      out.push({ type: 'button', sub_type: 'url', index: String(index), parameters: [{ type: 'text', text }] });
    }
  });
  return out;
}
