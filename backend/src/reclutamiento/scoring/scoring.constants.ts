/**
 * Scorecard del encuestador: cuatro dimensiones de 0 a 100 y un score general ponderado, con nivel A–E.
 *
 * - Calidad: valor medio de sus encuestas. Revisor aprobada = 1, anulada = 0; sin revisión, la sugerencia de Calidad
 *   (aprobada 1, revisar 0,6, anulada 0). La severidad de los criterios ya está en la sugerencia.
 * - Integridad: 1 − señales de fraude por encuesta (falla 1, alerta 0,5) en los criterios de fraude.
 * - Productividad: encuestas válidas por día trabajado frente a la mediana del proyecto (la mediana = 75).
 * - Aporte a cuotas: % de sus encuestas válidas que cuentan en algún segmento (sin sobrecuota).
 *
 * Muestras pequeñas: promedio bayesiano hacia el promedio del proyecto (peso de 10 encuestas; 3 días en
 * productividad). Con menos de 10 encuestas el nivel es «Datos insuficientes».
 */
export const DEFAULT_WEIGHTS = { calidad: 40, integridad: 30, productividad: 15, cuotas: 15 };
export type ScoreWeights = typeof DEFAULT_WEIGHTS;
export const SCORE_DIMENSIONS = ['calidad', 'integridad', 'productividad', 'cuotas'] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];

export const MIN_SAMPLE = 10;
export const PRIOR_SURVEYS = 10;
export const PRIOR_DAYS = 3;
/** Score de productividad de quien produce como la mediana del proyecto. */
export const MEDIAN_PRODUCTIVITY = 75;

/** Criterios cuya falla es señal de fraude (no solo descuido). */
export const FRAUD_CRITERIA = new Set(['geo_duplicada', 'geo_velocidad', 'tiempo_entre_encuestas', 'geo_saturacion', 'geo_municipio', 'geo_estrato']);

export const LEVELS = [
  { key: 'A', label: 'A · Excelente', min: 90 },
  { key: 'B', label: 'B · Bueno', min: 80 },
  { key: 'C', label: 'C · Aceptable', min: 70 },
  { key: 'D', label: 'D · En mejora', min: 60 },
  { key: 'E', label: 'E · Crítico', min: 0 },
] as const;
export const INSUFFICIENT = 'Datos insuficientes';

/** Nivel por bandas del score general; con integridad < 70 el máximo es D y con < 50 es E. */
export function levelOf(general: number | null, integridad: number | null, n: number): string {
  if (n < MIN_SAMPLE || general === null) return INSUFFICIENT;
  let idx: number = LEVELS.findIndex((l) => general >= l.min);
  if (integridad !== null && integridad < 50) idx = 4;
  else if (integridad !== null && integridad < 70) idx = Math.max(idx, 3);
  return LEVELS[idx].label;
}

/** Pesos válidos (enteros ≥ 0 que suman 100). */
export function parseWeights(raw: unknown): ScoreWeights {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const w = Object.fromEntries(SCORE_DIMENSIONS.map((d) => [d, Number(r[d])])) as ScoreWeights;
  if (SCORE_DIMENSIONS.some((d) => !Number.isInteger(w[d]) || w[d] < 0 || w[d] > 100)) throw new Error('Cada peso debe ser un entero entre 0 y 100');
  if (SCORE_DIMENSIONS.reduce((a, d) => a + w[d], 0) !== 100) throw new Error('Los pesos deben sumar 100');
  return w;
}
