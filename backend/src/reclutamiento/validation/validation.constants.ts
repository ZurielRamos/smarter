import type { QualitySuggestion } from '../quality/quality.constants';

/**
 * Validación telefónica de las encuestas: se contacta al encuestado (WhatsApp con una plantilla que dispara un
 * flujo, y/o llamada de un agente) para confirmar que fue encuestado. No es un criterio de calidad: no falla ni
 * bloquea; solo si hay resultado puede cambiar la sugerencia (lo que diga la configuración).
 */
export const VALIDATION_STATUSES = [
  'pendiente', // en cola para enviar
  'enviada', // se envió la plantilla (espera respuesta)
  'por_llamar', // espera la llamada de un agente
  'confirmada', // el encuestado confirmó la encuesta
  'negada', // el encuestado dijo que no lo encuestaron
  'sin_respuesta', // se agotaron los intentos
  'numero_invalido', // el teléfono no sirve (o no es de esa persona)
  'error', // no se pudo enviar (canal, plantilla…)
] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

/** Resultados: los que cierran la validación (y pueden cambiar la sugerencia). */
export const VALIDATION_RESULTS = ['confirmada', 'negada', 'sin_respuesta', 'numero_invalido'] as const;
export type ValidationResult = (typeof VALIDATION_RESULTS)[number];
export const isValidationResult = (v: unknown): v is ValidationResult => VALIDATION_RESULTS.includes(v as ValidationResult);

/** Lo que puede marcar un flujo o un agente: un resultado o pasar a llamada. */
export const SETTABLE_STATUSES: ValidationStatus[] = [...VALIDATION_RESULTS, 'por_llamar'];

export const VALIDATION_LABELS: Record<ValidationStatus, string> = {
  pendiente: 'En cola',
  enviada: 'Enviada',
  por_llamar: 'Por llamar',
  confirmada: 'Confirmada',
  negada: 'Negada',
  sin_respuesta: 'Sin respuesta',
  numero_invalido: 'Número inválido',
  error: 'Error de envío',
};

export type ValidationChannels = 'whatsapp_llamada' | 'whatsapp' | 'llamada';
export const VALIDATION_CHANNELS: ValidationChannels[] = ['whatsapp_llamada', 'whatsapp', 'llamada'];

/** Qué encuestas se validan. manual: solo las que se envían a mano; el resto, automático para las nuevas. */
export type ValidationSelectionMode = 'manual' | 'todas' | 'muestra' | 'filtro';
export const SELECTION_MODES: ValidationSelectionMode[] = ['manual', 'todas', 'muestra', 'filtro'];

/** Efecto de cada resultado en la sugerencia (null: no la cambia). */
export type ValidationEffects = Partial<Record<ValidationResult, QualitySuggestion | null>>;
export const DEFAULT_EFFECTS: ValidationEffects = { confirmada: 'aprobada', negada: null, sin_respuesta: null, numero_invalido: null };

export const DEFAULT_SCHEDULE = { from: '08:00', to: '19:00', days: [1, 2, 3, 4, 5, 6] };

/**
 * Variables de la validación: van al flujo (como variables de la conversación) y a la plantilla. Además, en las
 * variables de la plantilla, {{campo:CLAVE}} es el valor de un campo de la encuesta.
 */
export const VALIDATION_VARIABLES: { key: string; label: string }[] = [
  { key: 'validacion_id', label: 'Id de la validación' },
  { key: 'validacion_fila', label: 'Fila o número de la encuesta' },
  { key: 'encuestado_nombre', label: 'Nombre del encuestado' },
  { key: 'encuestado_telefono', label: 'Teléfono del encuestado' },
  { key: 'encuesta_fecha', label: 'Fecha de la encuesta' },
  { key: 'encuesta_municipio', label: 'Municipio de la encuesta' },
  { key: 'encuestador_nombre', label: 'Nombre del encuestador' },
  { key: 'encuestador_cedula', label: 'Cédula del encuestador' },
  { key: 'proyecto', label: 'Proyecto' },
];

/**
 * Marca en el contacto creado para el encuestado: no entra a la base central (ni, por ella, a Survey), no se liga con
 * ninguna persona de la red y no entra al embudo del proyecto.
 */
export const RESPONDENT_FLAG = 'validacion_encuestado';
/** SQL: el contacto `alias` no es un encuestado de la validación. */
export const NOT_RESPONDENT_SQL = (alias: string) => `coalesce(${alias}.custom_data ->> '${RESPONDENT_FLAG}', '') <> 'true'`;

/**
 * Teléfono para WhatsApp (solo dígitos con indicativo). Colombia: 10 dígitos que empiezan por 3 → 57…; con 57
 * adelante se deja; otros con 11 a 15 dígitos se toman como internacionales. Fijos y cortos: null.
 */
export function whatsappPhone(raw: unknown): string | null {
  const d = String(raw ?? '').replace(/\D/g, '').replace(/^00/, '');
  if (/^3\d{9}$/.test(d)) return `57${d}`;
  if (/^573\d{9}$/.test(d)) return d;
  if (d.length >= 11 && d.length <= 15 && !d.startsWith('57')) return d;
  return null;
}
