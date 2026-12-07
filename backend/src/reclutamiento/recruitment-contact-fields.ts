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
export const MEMBER_STATUS_LABELS: Record<string, string> = {
  invited: 'Invitado',
  registered: 'Registrado',
  contract_sent: 'Contrato enviado',
  contract_signed: 'Contrato firmado',
  active: 'Activo',
  withdrawn: 'Retirado',
};
export const CONTRACT_TYPE_LABELS: Record<number, string> = {
  1: 'Coordinador',
  2: 'Encuestador coordinado',
  3: 'Encuestador independiente',
};
export const RECRUITMENT_FIELD_DEFS = [
  { fieldKey: RECRUITMENT_FIELDS.status, fieldLabel: 'Estado en el proyecto', fieldType: 'select', options: Object.values(MEMBER_STATUS_LABELS), sortOrder: 950 },
  { fieldKey: RECRUITMENT_FIELDS.contractType, fieldLabel: 'Tipo de contrato', fieldType: 'select', options: Object.values(CONTRACT_TYPE_LABELS), sortOrder: 951 },
  { fieldKey: RECRUITMENT_FIELDS.acceptedAt, fieldLabel: 'Fecha de aceptación del contrato', fieldType: 'date', options: null, sortOrder: 952 },
  { fieldKey: RECRUITMENT_FIELDS.surveyUserId, fieldLabel: 'Id del encuestador en Survey', fieldType: 'number', options: null, sortOrder: 953, writable: true },
] as { fieldKey: string; fieldLabel: string; fieldType: string; options: string[] | null; sortOrder: number; writable?: boolean }[];
/** SQL que crea los campos que falten en las cuentas indicadas (o en todas las reclutadoras si `$1` es null). */
export const ENSURE_RECRUITMENT_FIELDS_SQL = `
  INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, options, field_group, sort_order, is_nullable, validations)
  SELECT t.id, d.key, d.label, d.type, d.options, 'Reclutamiento', d.sort, true, d.validations
    FROM tenants t CROSS JOIN jsonb_to_recordset($2::jsonb) AS d(key text, label text, type text, options jsonb, sort int, validations jsonb)
   WHERE (t.features ->> 'reclutamiento') = 'true' AND ($1::uuid IS NULL OR t.id = $1::uuid)
     AND NOT EXISTS (SELECT 1 FROM custom_fields f WHERE f.tenant_id = t.id AND f.field_key = d.key)`;
export const recruitmentFieldsParam = () =>
  JSON.stringify(
    RECRUITMENT_FIELD_DEFS.map((d) => ({
      key: d.fieldKey,
      label: d.fieldLabel,
      type: d.fieldType,
      options: d.options,
      sort: d.sortOrder,
      validations: d.writable ? { source: 'reclutamiento' } : { readOnly: true, source: 'reclutamiento' },
    })),
  );
