import { emailFor, templateComponents } from './portal-messages';
import { metaError } from './portal-account.service';

const v = { name: 'Ana', organization: 'Research Control', url: 'https://x.co/portal/contrasena?token=abc', token: 'abc', code: '123456' };

describe('mensajes de la plataforma', () => {
  it('llena las plantillas de código: cuerpo y botón de copiar con el código', () => {
    const c = templateComponents('code', [{ type: 'BODY', text: 'Tu código es {{1}}' }, { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] }], v);
    expect(c).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '123456' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '123456' }] },
    ]);
  });
  it('llena las plantillas de enlace: {{1}} nombre, {{2}} enlace y el token en el botón de URL dinámica', () => {
    const c = templateComponents('link', [
      { type: 'BODY', text: 'Hola {{1}}, crea tu contraseña: {{2}}' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY' }, { type: 'URL', url: 'https://x.co/portal/contrasena?token={{1}}' }] },
    ], v);
    expect(c).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: 'Ana' }, { type: 'text', text: v.url }] },
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'abc' }] },
    ]);
  });
  it('no envía parámetros a una plantilla sin variables ni botones dinámicos', () => {
    expect(templateComponents('notice', [{ type: 'BODY', text: 'Gracias por registrarte' }, { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.co' }] }], v)).toEqual([]);
  });
  it('el correo de confirmación lleva el enlace y escapa el HTML', () => {
    const m = emailFor('accountConfirmation', { ...v, name: '<b>Ana</b>' })!;
    expect(m.subject).toContain('Research Control');
    expect(m.html).toContain('href="https://x.co/portal/contrasena?token=abc"');
    expect(m.html).not.toContain('<b>Ana</b>');
    expect(m.text).toContain(v.url);
    expect(emailFor('loginCode', v)).toBeNull();
  });
  it('explica el error de permisos sobre la cuenta de mensajes de Meta', () => {
    expect(metaError({ code: 10, message: '(#10) Viewer cannot access the provided Paid Message Account 1153115034290922' }, 400)).toContain('control total');
    expect(metaError(undefined, 500)).toBe('Meta respondió 500');
  });
});
