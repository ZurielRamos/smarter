/**
 * Revisión de las encuestas del proyecto (fuera de la encuesta: la respuesta queda tal como la llenó el
 * encuestador). Valores y cabeceras tal como los reconoce Survey al importar la hoja.
 */
/** Estado final de una encuesta. Decide el pago en Survey: Aprobada y Apr Espec se pagan; Anulada y Recuperada no. */
export const FINAL_STATUSES = {
  aprobada: 'Aprobada',
  apr_espec: 'Apr Espec',
  anulada: 'Anulada',
  recuperada: 'Recuperada',
} as const;
export type FinalStatus = keyof typeof FINAL_STATUSES;
/** El importador de Survey solo aplica estos dos desde la hoja; los otros se ponen dentro de Survey. */
export const SURVEY_IMPORTABLE_FINAL: FinalStatus[] = ['aprobada', 'anulada'];
/** Criterios de revisión de Survey: cada uno es una observación seguida de su estado. */
export const REVIEW_CRITERIA = {
  contenido: { header: 'Contenido', stateHeader: 'Estado Contenido' },
  telefonico: { header: 'Telefónico', stateHeader: 'Estado Telefónico' },
  localizacion: { header: 'Localización', stateHeader: 'Estado Localización' },
} as const;
export type ReviewCriterion = keyof typeof REVIEW_CRITERIA;
export const REVIEW_CRITERION_KEYS = Object.keys(REVIEW_CRITERIA) as ReviewCriterion[];
/** Estado de un criterio (Survey: Buena = 1, Mala = 2, No define = 3). */
export const CRITERION_STATES = { buena: 'Buena', mala: 'Mala', no_define: 'No define' } as const;
export type CriterionState = keyof typeof CRITERION_STATES;
/** Cabecera de la última columna de la hoja. */
export const FINAL_STATUS_HEADER = 'Estado Final';
/** Cabeceras de control que Survey reconoce por nombre (incluida la antigua «Estado»). */
export const CONTROL_HEADERS = new Set<string>([
  ...REVIEW_CRITERION_KEYS.flatMap((k) => [REVIEW_CRITERIA[k].header, REVIEW_CRITERIA[k].stateHeader]),
  FINAL_STATUS_HEADER,
  'Estado',
]);
export const isControlHeader = (h: string) => CONTROL_HEADERS.has(String(h ?? '').trim());
/** Cabeceras del bloque de control, en orden: criterios activos (observación y estado) y al final «Estado Final». */
export function controlHeaders(criteria: ReviewCriterion[]): string[] {
  const active = REVIEW_CRITERION_KEYS.filter((k) => criteria.includes(k));
  return [...active.flatMap((k) => [REVIEW_CRITERIA[k].header, REVIEW_CRITERIA[k].stateHeader]), FINAL_STATUS_HEADER];
}
export function parseCriteria(raw: unknown): ReviewCriterion[] {
  if (!Array.isArray(raw)) return [];
  return REVIEW_CRITERION_KEYS.filter((k) => raw.includes(k));
}
