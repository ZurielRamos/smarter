import { parsePortal } from './portal';

describe('ficha pública del estudio (portal)', () => {
  it('normaliza los campos y las listas', () => {
    expect(
      parsePortal({
        visible: true,
        status: 'abierto',
        title: ' Hábitos de consumo de bebidas ',
        summary: 'Encuestas en hogares',
        sector: 'Consumo masivo',
        modality: 'presencial',
        durationMinutes: '15',
        startDate: '2026-03-02',
        endDate: '2026-03-27',
        about: 'Estudio…',
        audience: 'Personas de 18 a 65 años',
        tasks: ['Abordar a las personas', '  ', 'Subir los formularios'],
        requirements: ['Mayor de 18 años'],
      }),
    ).toMatchObject({ visible: true, title: 'Hábitos de consumo de bebidas', durationMinutes: 15, tasks: ['Abordar a las personas', 'Subir los formularios'], requirements: ['Mayor de 18 años'] });
  });
  it('rechaza datos inválidos', () => {
    expect(() => parsePortal({ modality: 'otra' })).toThrow('Modalidad');
    expect(() => parsePortal({ durationMinutes: 0 })).toThrow('duración');
    expect(() => parsePortal({ startDate: '2026-03-10', endDate: '2026-03-01' })).toThrow('cierre');
    expect(() => parsePortal({ startDate: '10/03/2026' })).toThrow('fecha de inicio');
  });
  it('vacío: valores por defecto', () => {
    expect(parsePortal(undefined)).toMatchObject({ visible: false, status: 'abierto', modality: null, tasks: [] });
  });
});
