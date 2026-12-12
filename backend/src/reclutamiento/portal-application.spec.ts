import { APPLICATION_FIELDS, matchOption, parseApplication, prefillApplication, PROFILE_FIELD_DEFS } from './portal-application';
import { COLOMBIA_DEPARTMENTS } from '../geo/colombia-municipios';

const valid = {
  firstName: ' Ana ', lastName: 'Pérez', documentType: 'CC', documentNumber: '1020304050', birthDate: '1995-05-10', gender: 'Femenino',
  phone: '+57 300 123 4567', email: 'ANA@mail.com', region: 'Antioquia', city: 'Medellín',
  hasExperience: 'No', transport: ['Moto', 'Transporte público'], travel: 'Sí', availability: 'Medio tiempo', consent: true,
};

describe('registro de encuestadores', () => {
  it('es corto: 15 preguntas como máximo y siempre pregunta el medio de transporte', () => {
    expect(APPLICATION_FIELDS.length).toBeLessThanOrEqual(15);
    expect(APPLICATION_FIELDS.find((f) => f.key === 'transport')).toMatchObject({ required: true, type: 'multiselect' });
  });
  it('normaliza, separa columnas de datos del perfil y guarda las listas como texto', () => {
    const r = parseApplication({ ...valid, unknown: 'x' });
    expect(r.columns).toMatchObject({ firstName: 'Ana', phone: '3001234567', email: 'ana@mail.com', region: 'Antioquia', city: 'Medellín' });
    expect(r.customData).toMatchObject({ reg_transport: 'Moto, Transporte público', reg_travel: 'Sí', reg_consent: true });
    expect((r.customData as any).unknown).toBeUndefined();
  });
  it('el departamento y el municipio deben ser del catálogo (y el municipio, de ese departamento)', () => {
    expect(parseApplication({ ...valid, region: 'antioquia', city: 'MEDELLIN' }).columns).toMatchObject({ region: 'Antioquia', city: 'Medellín' });
    expect(() => parseApplication({ ...valid, region: 'Texas' })).toThrow('departamento');
    expect(() => parseApplication({ ...valid, city: 'Cali' })).toThrow('municipio');
    expect(parseApplication({ ...valid, region: 'Bogotá D.C.', city: 'Bogota' }).columns.city).toBe('Bogotá D.C.');
  });
  it('exige la autorización, la mayoría de edad y un celular válido', () => {
    expect(() => parseApplication({ ...valid, consent: false })).toThrow('obligatoria');
    expect(() => parseApplication({ ...valid, birthDate: '2015-01-01' })).toThrow('mayor de 18');
    expect(() => parseApplication({ ...valid, phone: '12345' })).toThrow('celular');
    expect(() => parseApplication({ ...valid, transport: [] })).toThrow('Medios de transporte');
  });
  it('precarga solo lo válido de un contacto existente', () => {
    const a = prefillApplication({
      firstName: 'Ana', phone: '573001234567', gender: 'female', region: 'CUNDINAMARCA', city: 'Chía', birthDate: new Date('1995-05-10T00:00:00Z'),
      customData: { reg_transport: 'Moto, Avión', reg_availability: 'Medio tiempo', reg_consent: true },
    });
    expect(a).toMatchObject({ firstName: 'Ana', phone: '3001234567', region: 'Cundinamarca', city: 'Chía', birthDate: '1995-05-10', transport: ['Moto'], availability: 'Medio tiempo', consent: true });
    expect(a.gender).toBeUndefined();
    expect(prefillApplication({ region: 'Antioquia', city: 'Cali' } as any).city).toBeUndefined();
  });
  it('define un campo personalizado por respuesta que no es columna', () => {
    expect(PROFILE_FIELD_DEFS.map((d) => d.key).sort()).toEqual(['reg_availability', 'reg_consent', 'reg_consent_at', 'reg_hasExperience', 'reg_transport', 'reg_travel']);
  });
  it('el catálogo tiene los 33 departamentos y 1.122 municipios', () => {
    expect(COLOMBIA_DEPARTMENTS).toHaveLength(33);
    expect(COLOMBIA_DEPARTMENTS.reduce((n, d) => n + d.municipalities.length, 0)).toBe(1122);
    expect(matchOption(['Norte de Santander'], 'NORTE DE SANTANDER')).toBe('Norte de Santander');
  });
});
