import { MappingError } from './survey-client.mapper';
import { hashSurveyProject, normalizeSurveyProject, projectToSurvey, surveyProjectToPatch } from './survey-project.mapper';

const project = (over: Record<string, unknown> = {}) =>
  ({
    name: 'Porkcolombia',
    description: '<p>Estudio</p>',
    sample: 300,
    fieldClosed: false,
    fieldClosedAt: null,
    surveyStatus: 1,
    hasCoordination: true,
    coordinationValue: '5000',
    coordinationDescription: null,
    settlementConfigId: 2,
    contractIndependent: '<p>A</p>',
    contractCoordinated: null,
    contractCoordinator: null,
    welcomeEmail: null,
    pricesIndependent: '10000',
    pricesCoordinated: null,
    bonuses: null,
    driveId: 'abc',
    sheetIndex: '0',
    whatsappCountry: 'co',
    whatsappNumber: '3001112222',
    ...over,
  }) as any;

describe('projectToSurvey', () => {
  it('mapea todos los campos editables', () => {
    expect(projectToSurvey(project(), 7)).toEqual({
      nombre: 'Porkcolombia',
      cliente_id: 7,
      muestra: 300,
      campo_cerrado: 0,
      fecha_cierre_campo: null,
      descripcion: '<p>Estudio</p>',
      tiene_coordinacion: 1,
      valor_coordinacion: '5000',
      descripcion_coordinacion: null,
      configuracion_id: 2,
      content_contract: '<p>A</p>',
      content_contract_enc: null,
      content_contract_coor: null,
      email_welcome: null,
      precios_enc_independiente: '10000',
      precios_enc_coordinado: null,
      bonos: null,
      id_drive: 'abc',
      sheet_index: '0',
      whatsapp_pais: 'CO',
      whatsapp_numero: '3001112222',
      estado: 1,
    });
  });

  it('campo cerrado lleva su fecha en UTC y sin milisegundos', () => {
    const p = projectToSurvey(project({ fieldClosed: true, fieldClosedAt: new Date('2026-03-01T15:04:05.678Z') }), 7);
    expect(p).toMatchObject({ campo_cerrado: 1, fecha_cierre_campo: '2026-03-01 15:04:05' });
  });

  it('exige cliente, muestra y nombre, y valida el WhatsApp', () => {
    expect(() => projectToSurvey(project(), null)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ sample: null }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ name: ' ' }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ hasCoordination: null }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ coordinationValue: 'abc' }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ whatsappNumber: '12' }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ whatsappCountry: null }), 7)).toThrow(MappingError);
    expect(() => projectToSurvey(project({ description: 'é'.repeat(40000) }), 7)).toThrow(MappingError);
  });
});

describe('desde Survey', () => {
  const raw = {
    id: '12',
    nombre: 'Porkcolombia',
    cliente_id: '7',
    muestra: '300',
    muestra_restante: '120.5',
    campo_cerrado: '1',
    fecha_cierre_campo: '2026-03-01 15:04:05',
    descripcion: '<p>Estudio</p>',
    tiene_coordinacion: '1',
    valor_coordinacion: '5000',
    descripcion_coordinacion: '',
    configuracion_id: '2',
    content_contract: '<p>A</p>',
    content_contract_enc: null,
    content_contract_coor: null,
    email_welcome: null,
    precios_enc_independiente: '10000',
    precios_enc_coordinado: null,
    bonos: null,
    id_drive: 'abc',
    sheet_index: '0',
    whatsapp_pais: 'CO',
    whatsapp_numero: '3001112222',
    estado: '2',
    contrato_version: '1',
    version: '1',
  };

  it('normaliza, separa los campos de solo lectura y arma el patch', () => {
    const { fields, readOnly } = normalizeSurveyProject(raw);
    expect(readOnly).toEqual({ muestra_restante: 120.5, contrato_version: 1, version: 1 });
    const patch = surveyProjectToPatch(fields, readOnly, 'org-1');
    expect(patch).toMatchObject({
      name: 'Porkcolombia',
      clientOrganizationId: 'org-1',
      sample: 300,
      sampleRemaining: 120.5,
      fieldClosed: true,
      hasCoordination: true,
      coordinationDescription: null,
      settlementConfigId: 2,
      surveyStatus: 2,
      whatsappCountry: 'CO',
    });
    expect(patch.fieldClosedAt?.toISOString()).toBe('2026-03-01T15:04:05.000Z');
  });

  it('el hash coincide en ambos sentidos para el mismo estado', () => {
    const { fields, readOnly } = normalizeSurveyProject(raw);
    const patch = surveyProjectToPatch(fields, readOnly, 'org-1');
    const back = projectToSurvey({ ...project(), ...patch } as any, 7);
    expect(hashSurveyProject(back)).toBe(hashSurveyProject(fields));
    // Un campo de solo lectura no cambia el hash.
    expect(hashSurveyProject(normalizeSurveyProject({ ...raw, muestra_restante: '1' }).fields)).toBe(hashSurveyProject(fields));
    expect(hashSurveyProject(normalizeSurveyProject({ ...raw, bonos: 'x' }).fields)).not.toBe(hashSurveyProject(fields));
  });

  it('rechaza lo que no cabe en Smarter', () => {
    const { fields, readOnly } = normalizeSurveyProject({ ...raw, nombre: 'x'.repeat(121) });
    expect(() => surveyProjectToPatch(fields, readOnly, null)).toThrow(MappingError);
  });
});
