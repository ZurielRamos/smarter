/**
 * Calidad de las encuestas de la hoja: catálogo de criterios. Cada criterio evalúa cada encuesta y da
 * pasa | alerta | falla | no_aplica, con una explicación. La severidad decide qué estado se sugiere al revisor:
 * una falla bloqueante sugiere «Anulada»; cualquier otra falla o alerta, «Revisar»; si todo pasa, «Aprobada».
 */
export type QualitySeverity = 'bloqueante' | 'alerta' | 'informativo';
export type QualityOutcome = 'pasa' | 'alerta' | 'falla' | 'no_aplica';
export type QualitySuggestion = 'aprobada' | 'revisar' | 'anulada';

/** Columnas de la hoja que usa la calidad (letras). */
export const MAPPING_FIELDS = ['lat', 'lng', 'accuracy', 'municipio', 'estrato', 'encuestador', 'fecha'] as const;
export type MappingField = (typeof MAPPING_FIELDS)[number];
export type QualityMapping = Partial<Record<MappingField, string | null>>;
export const MAPPING_LABELS: Record<MappingField, string> = {
  lat: 'Latitud',
  lng: 'Longitud',
  accuracy: 'Precisión del GPS (metros)',
  municipio: 'Municipio declarado',
  estrato: 'Estrato declarado',
  encuestador: 'Encuestador (cédula o nombre)',
  fecha: 'Fecha y hora de la encuesta',
};
/** Para proponer el mapeo a partir de la cabecera (en minúsculas y sin tildes). */
export const MAPPING_HINTS: Record<MappingField, RegExp[]> = {
  lat: [/latitud/, /latitude/, /^lat$/],
  lng: [/longitud/, /longitude/, /^lng$/, /^lon$/],
  accuracy: [/precision/, /accuracy/],
  municipio: [/^[\d.\s]*municipio\b/, /^[\d.\s]*ciudad\b/, /municipio/, /ciudad/],
  // La cabecera es «Estrato» o «Estrato socioeconómico» (con o sin número de pregunta), no una frase que lo menciona.
  estrato: [/^[\d.\s]*estrato( socioeconomico)?[\s.:]*$/, /^[\d.\s]*estrato\b/],
  encuestador: [/cedula de(l)? encuestador/, /cedula del encuestador/, /nombre del encuestador/, /encuestador/],
  fecha: [/added time/, /fecha/, /respuesta iniciada/, /timestamp/],
};

export interface CriterionDef {
  type: string;
  label: string;
  description: string;
  group: 'geolocalizacion' | 'encuestador' | 'tiempo' | 'personalizado';
  /** Columnas que necesita (si falta alguna, el criterio no aplica). */
  needs: MappingField[];
  defaultSeverity: QualitySeverity;
  params: { key: string; label: string; unit?: string; default: number; min: number; max: number }[];
}

export const CRITERIA: CriterionDef[] = [
  {
    type: 'geo_presente',
    label: 'Tiene ubicación',
    description: 'La encuesta trae latitud y longitud válidas dentro de Colombia.',
    group: 'geolocalizacion',
    needs: ['lat', 'lng'],
    defaultSeverity: 'bloqueante',
    params: [],
  },
  {
    type: 'geo_precision',
    label: 'Precisión del GPS',
    description: 'El margen de error del GPS no supera el máximo. Con más margen, la manzana puede no ser la correcta.',
    group: 'geolocalizacion',
    needs: ['lat', 'lng', 'accuracy'],
    defaultSeverity: 'alerta',
    params: [{ key: 'maxM', label: 'Máximo', unit: 'm', default: 50, min: 5, max: 500 }],
  },
  {
    type: 'geo_cobertura',
    label: 'Cobertura DANE',
    description: 'El punto cae dentro de una manzana del censo o a menos de la distancia máxima (calles y andenes).',
    group: 'geolocalizacion',
    needs: ['lat', 'lng'],
    defaultSeverity: 'alerta',
    params: [{ key: 'maxM', label: 'Distancia máxima a la manzana', unit: 'm', default: 50, min: 0, max: 200 }],
  },
  {
    type: 'geo_municipio',
    label: 'Municipio',
    description: 'El municipio donde cae el punto es el municipio declarado en la encuesta.',
    group: 'geolocalizacion',
    needs: ['lat', 'lng', 'municipio'],
    defaultSeverity: 'bloqueante',
    params: [],
  },
  {
    type: 'geo_estrato',
    label: 'Estrato',
    description:
      'El estrato declarado existe en la manzana. Pasa si es el predominante o si al menos el % mínimo de las viviendas es de ese estrato; alerta si difiere en un nivel y la manzana es mixta; falla en otro caso.',
    group: 'geolocalizacion',
    needs: ['lat', 'lng', 'estrato'],
    defaultSeverity: 'bloqueante',
    params: [
      { key: 'minPct', label: 'Viviendas del estrato declarado para aceptarlo', unit: '%', default: 20, min: 1, max: 100 },
      { key: 'mixedPct', label: 'Manzana mixta si el predominante tiene menos de', unit: '%', default: 80, min: 50, max: 100 },
    ],
  },
  {
    type: 'geo_residencial',
    label: 'Zona residencial',
    description: 'La manzana tiene viviendas (no es solo parque, comercio, industria o lote).',
    group: 'geolocalizacion',
    needs: ['lat', 'lng'],
    defaultSeverity: 'alerta',
    params: [{ key: 'minViviendas', label: 'Viviendas mínimas', default: 1, min: 1, max: 100 }],
  },
  {
    type: 'geo_saturacion',
    label: 'Saturación de manzana',
    description: 'La manzana no tiene más encuestas de las que permiten sus hogares.',
    group: 'geolocalizacion',
    needs: ['lat', 'lng'],
    defaultSeverity: 'alerta',
    params: [{ key: 'maxPct', label: 'Encuestas por cada 100 hogares', default: 50, min: 1, max: 200 }],
  },
  {
    type: 'geo_duplicada',
    label: 'Coordenadas repetidas',
    description: 'No hay otra encuesta en el mismo punto (a menos de la distancia mínima).',
    group: 'geolocalizacion',
    needs: ['lat', 'lng'],
    defaultSeverity: 'alerta',
    params: [{ key: 'minM', label: 'Distancia mínima entre encuestas', unit: 'm', default: 5, min: 1, max: 100 }],
  },
  {
    type: 'geo_velocidad',
    label: 'Desplazamiento imposible',
    description: 'Un encuestador no aparece en dos puntos lejanos en muy poco tiempo (velocidad entre encuestas seguidas).',
    group: 'geolocalizacion',
    needs: ['lat', 'lng', 'encuestador', 'fecha'],
    defaultSeverity: 'bloqueante',
    params: [{ key: 'maxKmh', label: 'Velocidad máxima', unit: 'km/h', default: 80, min: 5, max: 300 }],
  },
];
CRITERIA.push({
  type: 'tiempo_entre_encuestas',
  label: 'Tiempo entre encuestas',
  description:
    'La hora registrada es la de finalización. Entre dos encuestas seguidas del mismo encuestador debe pasar al menos la duración mínima de una encuesta más el tiempo de desplazamiento entre los dos puntos (distancia ÷ velocidad). Si no hay ubicación, solo se exige la duración mínima.',
  group: 'tiempo',
  needs: ['encuestador', 'fecha'],
  defaultSeverity: 'alerta',
  params: [
    { key: 'minMin', label: 'Duración mínima de una encuesta', unit: 'min', default: 15, min: 1, max: 240 },
    { key: 'kmh', label: 'Velocidad de desplazamiento', unit: 'km/h', default: 20, min: 1, max: 120 },
    { key: 'tolPct', label: 'Tolerancia', unit: '%', default: 10, min: 0, max: 90 },
  ],
});
CRITERIA.push({
  type: 'encuestador_registrado',
  label: 'Encuestador registrado',
  description:
    'La cédula del encuestador es de un contacto del proyecto. Falla si no hay cédula o no está en el proyecto (aunque esté en la base central) o si se retiró; con «Exigir contrato firmado», alerta si aún no lo firmó.',
  group: 'encuestador',
  needs: ['encuestador'],
  defaultSeverity: 'bloqueante',
  params: [{ key: 'contrato', label: 'Exigir contrato firmado (1 = sí, 0 = no)', default: 1, min: 0, max: 1 }],
});
CRITERIA.push({
  type: 'regla',
  label: 'Regla personalizada',
  description: 'Marca la encuesta cuando se cumplen las condiciones sobre las columnas de la hoja (todas o alguna).',
  group: 'personalizado',
  needs: [],
  defaultSeverity: 'alerta',
  params: [],
});
export const CRITERIA_BY_TYPE = new Map(CRITERIA.map((c) => [c.type, c]));

/** Operadores de las reglas personalizadas. */
export const RULE_OPERATORS = [
  { op: 'vacio', label: 'está vacía', needsValue: false },
  { op: 'no_vacio', label: 'no está vacía', needsValue: false },
  { op: 'igual', label: 'es igual a', needsValue: true },
  { op: 'distinto', label: 'es distinta de', needsValue: true },
  { op: 'contiene', label: 'contiene', needsValue: true },
  { op: 'no_contiene', label: 'no contiene', needsValue: true },
  { op: 'en_lista', label: 'es una de (separadas por coma)', needsValue: true },
  { op: 'no_en_lista', label: 'no es ninguna de (separadas por coma)', needsValue: true },
  { op: 'mayor', label: 'es mayor que', needsValue: true },
  { op: 'mayor_igual', label: 'es mayor o igual a', needsValue: true },
  { op: 'menor', label: 'es menor que', needsValue: true },
  { op: 'menor_igual', label: 'es menor o igual a', needsValue: true },
] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number]['op'];
export interface RuleCondition {
  /** Letra de una columna de la hoja o un dato del DANE («dane:estrato»). */
  column: string;
  op: RuleOperator;
  /** Valor fijo con el que se compara. */
  value?: string;
  /** O bien, otra columna u otro dato del DANE con el que se compara (en lugar de value). */
  ref?: string;
}
/** Regla personalizada: la encuesta queda marcada cuando se cumplen todas (all) o alguna (any) de las condiciones. */
export interface QualityRule {
  match: 'all' | 'any';
  conditions: RuleCondition[];
}
export const MAX_RULE_CONDITIONS = 10;

/** Datos del cruce con el DANE que pueden usar las reglas (se leen de la manzana donde cae el GPS). */
export const DANE_FIELDS = [
  { key: 'dane:cruce', label: 'Tipo de cruce (exacto, cercano_50m, sin_cobertura)' },
  { key: 'dane:distancia_m', label: 'Distancia a la manzana (m)' },
  { key: 'dane:departamento', label: 'Departamento' },
  { key: 'dane:municipio', label: 'Municipio' },
  { key: 'dane:municipio_codigo', label: 'Código del municipio' },
  { key: 'dane:clase', label: 'Clase (cabecera, centro_poblado, resto = rural)' },
  { key: 'dane:comuna', label: 'Comuna o localidad' },
  { key: 'dane:manzana', label: 'Código de la manzana' },
  { key: 'dane:estrato', label: 'Estrato predominante' },
  { key: 'dane:estrato_pct', label: '% de viviendas del estrato predominante' },
  { key: 'dane:viviendas', label: 'Viviendas de la manzana' },
  { key: 'dane:hogares', label: 'Hogares de la manzana' },
  { key: 'dane:personas', label: 'Personas de la manzana' },
  { key: 'dane:pct_internet', label: '% de viviendas con internet' },
] as const;
export const DANE_FIELD_KEYS = new Set<string>(DANE_FIELDS.map((f) => f.key));
/** Operadores que admiten comparar contra otra columna o dato. */
export const REF_OPERATORS = new Set<string>(['igual', 'distinto', 'contiene', 'no_contiene', 'mayor', 'mayor_igual', 'menor', 'menor_igual']);

/** Plantillas: paquetes de criterios que se agregan de una vez (cada criterio se puede ajustar o quitar después). */
export const TEMPLATES = [
  {
    key: 'geo_dane',
    label: 'Geolocalización DANE',
    description: 'Cruza las coordenadas de cada encuesta con las manzanas del censo: ubicación, municipio, estrato, saturación, repetidas y desplazamientos.',
    types: ['geo_presente', 'geo_precision', 'geo_cobertura', 'geo_municipio', 'geo_estrato', 'geo_residencial', 'geo_saturacion', 'geo_duplicada', 'geo_velocidad'],
  },
];

/** Estado final que pone el revisor a cada encuesta de la hoja. */
export type ReviewEstado = 'aprobada' | 'anulada';
export const REVIEW_ESTADOS: ReviewEstado[] = ['aprobada', 'anulada'];
