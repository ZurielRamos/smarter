import { BadRequestException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import type { RuleCondition } from '../quality/quality.constants';

/**
 * Carga masiva de segmentos desde Excel/CSV: cada fila es un segmento; las columnas son dimensiones (Ciudad,
 * Estrato, Género, Edad…), la meta y, opcional, la tarifa y el nombre. Cada dimensión se asigna a un campo y se
 * compara por igualdad (con equivalencias: «ESE 1» → 1) o como rango numérico («18 a 25», «65+»).
 */
export const MAX_IMPORT_ROWS = 2000;
export type DimensionMode = 'igual' | 'rango';

export interface ParsedFile {
  headers: string[];
  rows: string[][];
}

const norm = (v: unknown) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Primera hoja del archivo: cabecera (fila 1) y filas con algún valor, como texto. */
export function parseQuotaFile(buffer: Buffer): ParsedFile {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', cellDates: false, raw: false });
  } catch {
    throw new BadRequestException('No se pudo leer el archivo: usa Excel (.xlsx) o CSV');
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new BadRequestException('El archivo no tiene hojas');
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: false });
  const [head = [], ...body] = matrix;
  const headers = head.map((h) => String(h ?? '').replace(/\s+/g, ' ').trim());
  const width = headers.length;
  const rows = body
    .map((r) => Array.from({ length: width }, (_, i) => String((r as unknown[])[i] ?? '').trim()))
    .filter((r) => r.some((v) => v !== ''));
  if (!headers.some(Boolean)) throw new BadRequestException('La primera fila debe tener los títulos de las columnas');
  if (!rows.length) throw new BadRequestException('El archivo no tiene filas de segmentos');
  if (rows.length > MAX_IMPORT_ROWS) throw new BadRequestException(`Máximo ${MAX_IMPORT_ROWS} segmentos por archivo`);
  return { headers, rows };
}

/** Rango numérico de un texto: «18 a 25», «18-25», «65+», «65 o más», «más de 65», «menos de 18», «hasta 25». */
export function parseRange(text: string): { min: number | null; max: number | null; minStrict?: boolean; maxStrict?: boolean } | null {
  const t = norm(text).replace(/\banos?\b/g, '').replace(/,/g, '.').trim();
  const n = '(\\d+(?:\\.\\d+)?)';
  let m = t.match(new RegExp(`^(?:de |entre )?${n}\\s*(?:a|-|–|—|al|y|hasta)\\s*${n}$`));
  if (m) return { min: Number(m[1]), max: Number(m[2]) };
  m = t.match(new RegExp(`^${n}\\s*(?:\\+|o mas|y mas|en adelante)$`)) ?? t.match(new RegExp(`^(?:mayor(?:es)? o igual a|desde|minimo) ${n}$`));
  if (m) return { min: Number(m[1]), max: null };
  m = t.match(new RegExp(`^(?:mas de|mayor(?:es)? de|mayor(?:es)? que|>)\\s*${n}$`));
  if (m) return { min: Number(m[1]), max: null, minStrict: true };
  m = t.match(new RegExp(`^(?:menos de|menor(?:es)? de|menor(?:es)? que|<)\\s*${n}$`));
  if (m) return { min: null, max: Number(m[1]), maxStrict: true };
  m = t.match(new RegExp(`^(?:hasta|maximo|menor(?:es)? o igual a)\\s*${n}$`));
  if (m) return { min: null, max: Number(m[1]) };
  return null;
}

/** Condiciones de una dimensión para un valor de la fila. */
export function dimensionConditions(field: string, mode: DimensionMode, value: string): RuleCondition[] {
  if (mode === 'rango') {
    const r = parseRange(value);
    if (!r) throw new BadRequestException(`«${value}» no es un rango (usa «18 a 25», «65+», «menos de 18»…)`);
    const out: RuleCondition[] = [];
    if (r.min !== null) out.push({ column: field, op: r.minStrict ? 'mayor' : 'mayor_igual', value: String(r.min) });
    if (r.max !== null) out.push({ column: field, op: r.maxStrict ? 'menor' : 'menor_igual', value: String(r.max) });
    return out;
  }
  return [{ column: field, op: 'en_lista', value }];
}

/** Valor a comparar propuesto para una etiqueta: en estratos, el número («ESE 1» → «1»); si no, la misma etiqueta. */
export function suggestValue(header: string, label: string): string {
  if (/estrato|ese\b/.test(norm(header)) || /^ese\s*\d$/i.test(label.trim())) return label.match(/\d/)?.[0] ?? label;
  return label;
}

export interface ImportSuggestion {
  nameColumn: number | null;
  goalColumn: number | null;
  tariffColumn: number | null;
  dimensions: { column: number; name: string; field: string; mode: DimensionMode; values: { label: string; value: string; count: number }[] }[];
}

/** Qué es cada columna (por su título) y, para cada dimensión, el campo, el modo y sus valores. */
export function suggestImport(file: ParsedFile, fields: { key: string; label: string }[]): ImportSuggestion {
  const h = file.headers.map(norm);
  const find = (re: RegExp, skip: Set<number>) => {
    const i = h.findIndex((x, k) => !skip.has(k) && re.test(x));
    return i >= 0 ? i : null;
  };
  const used = new Set<number>();
  const goalColumn = find(/\bmeta\b|cuota|^n$|cantidad|^encuestas/, used);
  if (goalColumn !== null) used.add(goalColumn);
  const tariffColumn = find(/tarifa|valor|precio|pago/, used);
  if (tariffColumn !== null) used.add(tariffColumn);
  const nameColumn = find(/^(nombre|segmento)/, used);
  if (nameColumn !== null) used.add(nameColumn);
  const fieldFor = (header: string): string => {
    const x = norm(header);
    if (/ciudad|municipio/.test(x)) return 'dato:municipio';
    if (/estrato|\bese\b|nse/.test(x)) return 'dane:estrato';
    // Palabras completas: «Edad» no es «La variedad de preparaciones».
    const words = (v: string) => norm(v).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    const want = words(header);
    if (!want.length) return '';
    const f = fields.find((ff) => want.every((w) => words(ff.label).includes(w)));
    return f?.key ?? '';
  };
  const dimensions = file.headers
    .map((name, column) => ({ name, column }))
    .filter((d) => d.name && !used.has(d.column))
    .map((d) => {
      const counts = new Map<string, number>();
      for (const r of file.rows) if (r[d.column]) counts.set(r[d.column], (counts.get(r[d.column]) ?? 0) + 1);
      const labels = [...counts.keys()];
      const mode: DimensionMode = labels.length > 0 && labels.every((l) => parseRange(l)) ? 'rango' : 'igual';
      return {
        column: d.column,
        name: d.name,
        field: fieldFor(d.name),
        mode,
        values: labels.slice(0, 300).map((label) => ({ label, value: mode === 'rango' ? label : suggestValue(d.name, label), count: counts.get(label)! })),
      };
    });
  return { nameColumn, goalColumn, tariffColumn, dimensions };
}

/** Plantilla de ejemplo (Excel): dimensiones, meta y tarifa, más una hoja de instrucciones. */
export function quotaTemplate(): Buffer {
  const rows = [
    ['Ciudad', 'Estrato', 'Género', 'Edad', 'Meta', 'Tarifa'],
    ['Bogotá', 'ESE 1', 'Hombres', '18 a 25', 14, 12000],
    ['Bogotá', 'ESE 1', 'Hombres', '26 a 35', 18, 12000],
    ['Bogotá', 'ESE 1', 'Mujeres', '18 a 25', 14, 12000],
    ['Medellín', 'ESE 2', 'Mujeres', '51 a 65', 20, 12000],
  ];
  const help = [
    ['Cómo llenar la plantilla'],
    ['Cada fila es un segmento: la combinación de valores de sus columnas y su meta.'],
    ['Columnas de dimensión (Ciudad, Estrato, Género, Edad…): puedes cambiarlas, quitarlas o agregar otras. Al importar eliges con qué dato de las encuestas se compara cada una.'],
    ['Estrato: se compara con el estrato del DANE donde se hizo la encuesta. «ESE 1», «Estrato 1» o «1» sirven.'],
    ['Rangos (edad u otros números): «18 a 25», «65+», «65 o más», «menos de 18».'],
    ['Varios valores en una celda, separados por coma, cuentan como uno solo: «1, 2».'],
    ['Meta: número de encuestas válidas que se necesitan (obligatoria).'],
    ['Tarifa: valor de referencia por encuesta (opcional).'],
    ['Nombre (opcional): si no está, el nombre del segmento son los valores de la fila («Bogotá · ESE 1 · Hombres · 18 a 25»).'],
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Segmentos');
  const hs = XLSX.utils.aoa_to_sheet(help);
  hs['!cols'] = [{ wch: 120 }];
  XLSX.utils.book_append_sheet(wb, hs, 'Instrucciones');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
