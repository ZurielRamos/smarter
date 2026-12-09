/**
 * Campos de contacto de las cuentas reclutadoras: el estado de cada persona en el proyecto. Se crean al
 * activar el módulo Reclutamiento y los llena la red de contactos desde la membresía (no se editan a mano).
 */
export const RECRUITMENT_FIELDS = {
  status: 'estado_proyecto',
  contractType: 'tipo_contrato',
  acceptedAt: 'fecha_aceptacion_contrato',
  /** Id del usuario (encuestador) en Survey. Lo escribe quien crea el usuario en Survey; con él se liga la persona. */
  surveyUserId: 'survey_user_id',
} as const;

/** Score del encuestador en el proyecto (los calcula Smarter con sus encuestas; solo lectura). */
export const SCORE_FIELDS = {
  general: 'score_general',
  quality: 'score_calidad',
  integrity: 'score_integridad',
  productivity: 'score_productividad',
  quotas: 'score_cuotas',
  level: 'nivel_encuestador',
  total: 'encuestas_total',
  valid: 'encuestas_validas',
} as const;
/** Niveles del encuestador (bandas del score general, con tope por integridad). */
export const SCORE_LEVELS = ['A · Excelente', 'B · Bueno', 'C · Aceptable', 'D · En mejora', 'E · Crítico', 'Datos insuficientes'];
export const MEMBER_STATUS_LABELS: Record<string, string> = {
  invited: 'Invitado',
  registered: 'Registrado',
  contract_sent: 'Contrato enviado',
  contract_signed: 'Contrato firmado',
  active: 'Activo',
  withdrawn: 'Retirado',
};
/**
 * Estado de los encuestados (contactos creados por la validación telefónica para escribirles). No son personas del
 * proyecto: nunca van a la base central ni a Survey, y no se ligan con ninguna persona de la red.
 */
export const RESPONDENT_STATUS_LABEL = 'Encuestado (validación)';
export const CONTRACT_TYPE_LABELS: Record<number, string> = {
  1: 'Coordinador',
  2: 'Encuestador coordinado',
  3: 'Encuestador independiente',
};
export const RECRUITMENT_FIELD_DEFS = [
  { fieldKey: RECRUITMENT_FIELDS.status, fieldLabel: 'Estado en el proyecto', fieldType: 'select', options: [...Object.values(MEMBER_STATUS_LABELS), RESPONDENT_STATUS_LABEL], sortOrder: 950 },
  { fieldKey: RECRUITMENT_FIELDS.contractType, fieldLabel: 'Tipo de contrato', fieldType: 'select', options: Object.values(CONTRACT_TYPE_LABELS), sortOrder: 951 },
  { fieldKey: RECRUITMENT_FIELDS.acceptedAt, fieldLabel: 'Fecha de aceptación del contrato', fieldType: 'date', options: null, sortOrder: 952 },
  { fieldKey: RECRUITMENT_FIELDS.surveyUserId, fieldLabel: 'Id del encuestador en Survey', fieldType: 'number', options: null, sortOrder: 953, writable: true },
  { fieldKey: SCORE_FIELDS.level, fieldLabel: 'Nivel del encuestador', fieldType: 'select', options: SCORE_LEVELS, sortOrder: 960, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.general, fieldLabel: 'Score general', fieldType: 'number', options: null, sortOrder: 961, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.quality, fieldLabel: 'Score de calidad', fieldType: 'number', options: null, sortOrder: 962, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.integrity, fieldLabel: 'Score de integridad', fieldType: 'number', options: null, sortOrder: 963, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.productivity, fieldLabel: 'Score de productividad', fieldType: 'number', options: null, sortOrder: 964, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.quotas, fieldLabel: 'Score de aporte a cuotas', fieldType: 'number', options: null, sortOrder: 965, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.total, fieldLabel: 'Encuestas realizadas', fieldType: 'number', options: null, sortOrder: 966, group: 'Desempeño' },
  { fieldKey: SCORE_FIELDS.valid, fieldLabel: 'Encuestas válidas', fieldType: 'number', options: null, sortOrder: 967, group: 'Desempeño' },
] as { fieldKey: string; fieldLabel: string; fieldType: string; options: string[] | null; sortOrder: number; writable?: boolean; group?: string }[];
/** SQL que crea los campos que falten en las cuentas indicadas (o en todas las reclutadoras si `$1` es null). */
export const ENSURE_RECRUITMENT_FIELDS_SQL = `
  INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, options, field_group, sort_order, is_nullable, validations)
  SELECT t.id, d.key, d.label, d.type, d.options, coalesce(d.grp, 'Reclutamiento'), d.sort, true, d.validations
    FROM tenants t CROSS JOIN jsonb_to_recordset($2::jsonb) AS d(key text, label text, type text, options jsonb, sort int, validations jsonb, grp text)
   WHERE (t.features ->> 'reclutamiento') = 'true' AND ($1::uuid IS NULL OR t.id = $1::uuid)
     AND NOT EXISTS (SELECT 1 FROM custom_fields f WHERE f.tenant_id = t.id AND f.field_key = d.key)`;
/** Agrega a los campos ya creados las opciones nuevas (p. ej. el estado de los encuestados). */
export const ENSURE_RECRUITMENT_OPTIONS_SQL = `
  UPDATE custom_fields f SET options = coalesce(f.options, '[]'::jsonb) || to_jsonb(ARRAY[$2::text])
    FROM tenants t
   WHERE t.id = f.tenant_id AND (t.features ->> 'reclutamiento') = 'true' AND ($1::uuid IS NULL OR t.id = $1::uuid)
     AND f.field_key = '${RECRUITMENT_FIELDS.status}' AND NOT (coalesce(f.options, '[]'::jsonb) ? $2::text)`;
export const recruitmentFieldsParam = () =>
  JSON.stringify(
    RECRUITMENT_FIELD_DEFS.map((d) => ({
      key: d.fieldKey,
      label: d.fieldLabel,
      type: d.fieldType,
      options: d.options,
      sort: d.sortOrder,
      grp: d.group ?? null,
      validations: d.writable ? { source: 'reclutamiento' } : { readOnly: true, source: 'reclutamiento' },
    })),
  );
