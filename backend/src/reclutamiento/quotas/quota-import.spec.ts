import * as XLSX from 'xlsx';
import { dimensionConditions, parseQuotaFile, parseRange, quotaTemplate, suggestImport, suggestValue } from './quota-import';

const xlsx = (rows: unknown[][]) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Hoja 1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};

describe('Carga masiva de segmentos', () => {
  it('lee rangos en sus formas habituales', () => {
    expect(parseRange('18 a 25')).toEqual({ min: 18, max: 25 });
    expect(parseRange('18-25 años')).toEqual({ min: 18, max: 25 });
    expect(parseRange('65+')).toEqual({ min: 65, max: null });
    expect(parseRange('65 o más')).toEqual({ min: 65, max: null });
    expect(parseRange('Más de 65')).toEqual({ min: 65, max: null, minStrict: true });
    expect(parseRange('menos de 18')).toEqual({ min: null, max: 18, maxStrict: true });
    expect(parseRange('Hombres')).toBeNull();
    expect(dimensionConditions('E', 'rango', '26 a 35')).toEqual([
      { column: 'E', op: 'mayor_igual', value: '26' },
      { column: 'E', op: 'menor_igual', value: '35' },
    ]);
    expect(dimensionConditions('dane:estrato', 'igual', '1')).toEqual([{ column: 'dane:estrato', op: 'en_lista', value: '1' }]);
    expect(() => dimensionConditions('E', 'rango', 'joven')).toThrow('no es un rango');
    expect(suggestValue('Estrato', 'ESE 3')).toBe('3');
    expect(suggestValue('Género', 'Hombres')).toBe('Hombres');
  });

  it('lee el archivo y propone: meta, dimensiones con su campo y modo, y equivalencias', () => {
    const file = parseQuotaFile(
      xlsx([
        ['Ciudad', 'Estrato', 'Género', 'Edad', 'Meta (encuestas)', ''],
        ['Bogotá', 'ESE 1', 'Hombres', '18 a 25', 14],
        ['Bogotá', 'ESE 1', 'Mujeres', '26 a 35', 18],
        [],
        ['Bogotá', 'ESE 2', 'Mujeres', '26 a 35', 20],
      ]),
    );
    expect(file.headers).toEqual(['Ciudad', 'Estrato', 'Género', 'Edad', 'Meta (encuestas)', '']);
    expect(file.rows).toHaveLength(3);
    const s = suggestImport(file, [
      { key: 'CT', label: 'La variedad de preparaciones' },
      { key: 'GW', label: '41. Municipio' },
      { key: 'D', label: '3. Género' },
      { key: 'F', label: '4. Edad' },
    ]);
    expect(s).toMatchObject({ goalColumn: 4, tariffColumn: null, nameColumn: null });
    expect(s.dimensions.map((d) => [d.name, d.field, d.mode])).toEqual([
      ['Ciudad', 'dato:municipio', 'igual'],
      ['Estrato', 'dane:estrato', 'igual'],
      ['Género', 'D', 'igual'],
      ['Edad', 'F', 'rango'],
    ]);
    expect(s.dimensions[1].values).toEqual([
      { label: 'ESE 1', value: '1', count: 2 },
      { label: 'ESE 2', value: '2', count: 1 },
    ]);
  });

  it('la plantilla se puede volver a leer', () => {
    const file = parseQuotaFile(quotaTemplate());
    expect(file.headers).toEqual(['Ciudad', 'Estrato', 'Género', 'Edad', 'Meta', 'Tarifa']);
    expect(suggestImport(file, [])).toMatchObject({ goalColumn: 4, tariffColumn: 5 });
  });
});
