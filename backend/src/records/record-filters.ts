import { BadRequestException } from '@nestjs/common';


/**
 * Filtros avanzados de contactos: validación de lo que llega del cliente y los
 * operadores permitidos.
 */
export interface RecordFilter {
  field: string;
  operator: string;
  value: string;
}

export const MAX_RECORD_FILTERS = 30;
/** Filtro virtual de las cuentas de reclutamiento: contratados (firmado o activo) sin ninguna encuesta. */
export const RECRUITMENT_CONTRACTED_IDLE_FILTER = 'recruitment.contractedIdle';

export const FILTER_OPERATORS = new Set([
  'equals',
  'not_equals',
  'contains',
  'starts_with',
  'greater_than',
  'less_than',
  'is_empty',
  'is_not_empty',

]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_RE = /^[\p{L}\p{N}_\- .]{1,100}$/u;

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/**
 * Normaliza los filtros (query string en JSON o cuerpo ya parseado). Rechaza
 * con 400 lo que no se puede evaluar, en lugar de responder 500.
 */
export function parseRecordFilters(raw: unknown): RecordFilter[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      throw new BadRequestException('Filtros inválidos');
    }
  }
  if (!Array.isArray(list)) throw new BadRequestException('Filtros inválidos');
  if (list.length > MAX_RECORD_FILTERS) throw new BadRequestException(`Máximo ${MAX_RECORD_FILTERS} filtros`);
  const out = list.map((f: any) => {
    const field = typeof f?.field === 'string' ? f.field.trim() : '';
    const operator = typeof f?.operator === 'string' ? f.operator : '';
    if (!FIELD_RE.test(field)) throw new BadRequestException('Campo inválido en el filtro');
    if (!FILTER_OPERATORS.has(operator)) throw new BadRequestException('Operador inválido en el filtro');
    const value = f?.value === undefined || f?.value === null ? '' : String(f.value).slice(0, 500);
    return { field, operator, value };
  });
  return out.length ? out : undefined;
}
