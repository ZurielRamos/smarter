/**
 * Fuentes de encuestas del proyecto. Cada una tiene sus campos:
 * - hoja: columnas de la pestaña, por letra (A, B, …, GX).
 * - smarter: preguntas del cuestionario («q:<nombre>») y datos que Smarter conoce de cada respuesta («sys:…»).
 * Las claves no chocan: las letras no llevan «:».
 */
export const RESPONSE_SOURCES = ['hoja', 'smarter'] as const;
export type ResponseSource = (typeof RESPONSE_SOURCES)[number];
export const SOURCE_LABELS: Record<ResponseSource, string> = { hoja: 'Hoja de Google', smarter: 'Cuestionario Smarter' };

export interface ResponseField {
  key: string;
  label: string;
  source: ResponseSource;
}

/** Datos de cada respuesta del cuestionario que no son preguntas. */
export const SMARTER_SYSTEM_FIELDS: ResponseField[] = [
  { key: 'sys:id', label: 'ID de respuesta', source: 'smarter' },
  { key: 'sys:fecha', label: 'Fecha y hora', source: 'smarter' },
  { key: 'sys:encuestador', label: 'Cédula del encuestador', source: 'smarter' },
  { key: 'sys:lat', label: 'Latitud (GPS)', source: 'smarter' },
  { key: 'sys:lng', label: 'Longitud (GPS)', source: 'smarter' },
  { key: 'sys:accuracy', label: 'Precisión del GPS (m)', source: 'smarter' },
  { key: 'sys:canal', label: 'Canal', source: 'smarter' },
];

/**
 * El cuestionario de Smarter está apagado como fuente: por ahora las encuestas llegan solo de la hoja de Google.
 * Se reactiva con SMARTER_QUESTIONNAIRE_SOURCE=true.
 */
export const smarterSourceEnabled = () => process.env.SMARTER_QUESTIONNAIRE_SOURCE === 'true';

export const isResponseSource = (v: unknown): v is ResponseSource => RESPONSE_SOURCES.includes(v as ResponseSource);
/** Fuente a la que pertenece una clave de campo (null si es del DANE u otra). */
export const fieldSource = (key: string): ResponseSource | null =>
  key.startsWith('dane:') ? null : key.startsWith('q:') || key.startsWith('sys:') ? 'smarter' : /^[A-Z]{1,3}$/.test(key) ? 'hoja' : null;
