import {
  MappingError,
  hashSurveyClient,
  normalizeSurveyClient,
  organizationToSurveyClient,
  parseSurveyDate,
  surveyClientToOrganizationPatch,
} from './survey-client.mapper';
import { SIGNATURE_WINDOW_SECONDS, signBody, verifySignature } from './survey-sync.signature';

const org = (over: Record<string, unknown> = {}) =>
  ({ name: 'Acme', phones: null, email: null, address: null, documentNumber: null, notes: null, status: 'active', deletedAt: null, ...over }) as any;

describe('organizationToSurveyClient', () => {
  it('mapea los campos y usa el primer teléfono', () => {
    const c = organizationToSurveyClient(
      org({ name: ' Acme ', phones: [{ number: '' }, { number: '3001112222', label: 'oficina' }, { number: '555' }], email: 'a@acme.co', address: 'Calle 1', documentNumber: '900123', notes: 'vip' }),
    );
    expect(c).toEqual({ nombre: 'Acme', telefono: '3001112222', correo: 'a@acme.co', direccion: 'Calle 1', nit: '900123', observaciones: 'vip', state: 1 });
  });

  it('inactiva o eliminada es state 0, y el texto vacío es null', () => {
    expect(organizationToSurveyClient(org({ status: 'inactive', email: '  ' })).state).toBe(0);
    expect(organizationToSurveyClient(org({ deletedAt: new Date() })).state).toBe(0);
    expect(organizationToSurveyClient(org({ email: '  ' })).correo).toBeNull();
  });

  it('rechaza un nombre vacío y un valor que no cabe en Survey', () => {
    expect(() => organizationToSurveyClient(org({ name: '  ' }))).toThrow(MappingError);
    expect(() => organizationToSurveyClient(org({ email: 'x'.repeat(256) }))).toThrow(MappingError);
    // observaciones es TEXT en Survey: las notas largas de Smarter (hasta 2000) caben.
    expect(organizationToSurveyClient(org({ notes: 'x'.repeat(2000) })).observaciones).toHaveLength(2000);
  });
});

describe('surveyClientToOrganizationPatch', () => {
  const base = normalizeSurveyClient({ nombre: 'Acme', telefono: '300', correo: 'a@a.co', direccion: 'Cl 1', nit: '900', observaciones: 'n', state: '1' });

  it('crea el patch con documento NIT y estado', () => {
    expect(surveyClientToOrganizationPatch(base)).toEqual({
      name: 'Acme',
      phones: [{ number: '300' }],
      email: 'a@a.co',
      address: 'Cl 1',
      documentNumber: '900',
      documentType: 'NIT',
      notes: 'n',
      status: 'active',
    });
    expect(surveyClientToOrganizationPatch({ ...base, state: 0 }).status).toBe('inactive');
  });

  it('solo reemplaza el primer teléfono y conserva los demás con su etiqueta', () => {
    const patch = surveyClientToOrganizationPatch(base, { documentType: 'RUC', phones: [{ number: '111', label: 'oficina' }, { number: '222', label: 'WhatsApp' }] } as any);
    expect(patch.phones).toEqual([{ number: '300', label: 'oficina' }, { number: '222', label: 'WhatsApp' }]);
    expect(patch.documentType).toBe('RUC');
  });

  it('quita solo el primer teléfono cuando Survey lo vacía', () => {
    const patch = surveyClientToOrganizationPatch({ ...base, telefono: null }, { documentType: null, phones: [{ number: '111' }, { number: '222' }] } as any);
    expect(patch.phones).toEqual([{ number: '222' }]);
    expect(surveyClientToOrganizationPatch({ ...base, telefono: null }, { documentType: null, phones: [{ number: '111' }] } as any).phones).toBeNull();
  });

  it('falla en vez de truncar cuando no cabe en Smarter', () => {
    expect(() => surveyClientToOrganizationPatch({ ...base, nombre: 'x'.repeat(201) })).toThrow(MappingError);
    expect(() => surveyClientToOrganizationPatch({ ...base, nit: 'x'.repeat(51) })).toThrow(MappingError);
    expect(() => surveyClientToOrganizationPatch({ ...base, nombre: '' })).toThrow(MappingError);
  });
});

describe('hashSurveyClient', () => {
  it('es igual para el mismo estado en ambos sistemas y distinto si cambia un campo', () => {
    const fromSmarter = organizationToSurveyClient(org({ phones: [{ number: '300' }], documentNumber: '900' }));
    const fromSurvey = normalizeSurveyClient({ nombre: 'Acme', telefono: ' 300 ', correo: '', direccion: null, nit: '900', observaciones: '', state: '1' });
    expect(hashSurveyClient(fromSmarter)).toBe(hashSurveyClient(fromSurvey));
    expect(hashSurveyClient({ ...fromSurvey, state: 0 })).not.toBe(hashSurveyClient(fromSurvey));
  });
});

describe('firma', () => {
  const now = 1_800_000_000;
  const body = '{"a":1}';
  it('acepta una firma válida y rechaza cuerpo, secreto o firma alterados', () => {
    const sig = signBody('s3cret', now, body);
    expect(verifySignature('s3cret', now, body, sig, now)).toBe(true);
    expect(verifySignature('s3cret', now, '{"a":2}', sig, now)).toBe(false);
    expect(verifySignature('otro', now, body, sig, now)).toBe(false);
    expect(verifySignature('s3cret', now, body, 'abc', now)).toBe(false);
  });
  it('rechaza una petición fuera de la ventana de tiempo', () => {
    const sig = signBody('s3cret', now, body);
    expect(verifySignature('s3cret', now, body, sig, now + SIGNATURE_WINDOW_SECONDS + 1)).toBe(false);
    expect(verifySignature('s3cret', now, body, sig, now - SIGNATURE_WINDOW_SECONDS - 1)).toBe(false);
  });
});

describe('parseSurveyDate', () => {
  it('interpreta la fecha de Survey como UTC', () => {
    expect(parseSurveyDate('2026-03-01 12:30:00').toISOString()).toBe('2026-03-01T12:30:00.000Z');
  });
});
