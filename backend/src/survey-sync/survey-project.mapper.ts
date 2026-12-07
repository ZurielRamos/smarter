import { createHash } from 'crypto';
import type { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { MappingError, clean } from './survey-client.mapper';

/**
 * Proyecto de Survey (tabla `proyectos`) en su forma canónica: los campos que se editan en
 * ambos sistemas. Ver .kiro/specs/survey-sync/design.md.
 * Fechas en UTC con formato `YYYY-MM-DD HH:MM:SS`.
 */
export interface SurveyProject {
  nombre: string;
  cliente_id: number | null;
  muestra: number | null;
  campo_cerrado: 0 | 1;
  fecha_cierre_campo: string | null;
  descripcion: string | null;
  tiene_coordinacion: 0 | 1 | null;
  valor_coordinacion: string | null;
  descripcion_coordinacion: string | null;
  configuracion_id: number | null;
  content_contract: string | null;
  content_contract_enc: string | null;
  content_contract_coor: string | null;
  email_welcome: string | null;
  precios_enc_independiente: string | null;
  precios_enc_coordinado: string | null;
  bonos: string | null;
  id_drive: string | null;
  sheet_index: string | null;
  whatsapp_pais: string | null;
  whatsapp_numero: string | null;
  estado: 0 | 1 | 2;
}

/** Campos que solo calcula Survey. Smarter los muestra pero no los envía. */
export interface SurveyProjectReadOnly {
  muestra_restante: number | null;
  contrato_version: number | null;
  version: number | null;
}

/** Proyecto leído de Survey: canónico, solo lectura, id y fecha de modificación (UTC). */
export interface SurveyProjectRecord {
  id: number;
  modified: string;
  fields: SurveyProject;
  readOnly: SurveyProjectReadOnly;
}

/** Campos de `recruitment_project` que vienen de Survey. */
export type ProjectPatch = Pick<
  RecruitmentProject,
  | 'name'
  | 'clientOrganizationId'
  | 'sample'
  | 'fieldClosed'
  | 'fieldClosedAt'
  | 'description'
  | 'hasCoordination'
  | 'coordinationValue'
  | 'coordinationDescription'
  | 'settlementConfigId'
  | 'contractIndependent'
  | 'contractCoordinated'
  | 'contractCoordinator'
  | 'welcomeEmail'
  | 'pricesIndependent'
  | 'pricesCoordinated'
  | 'bonuses'
  | 'driveId'
  | 'sheetIndex'
  | 'whatsappCountry'
  | 'whatsappNumber'
  | 'surveyStatus'
  | 'sampleRemaining'
  | 'contractVersion'
  | 'surveyVersion'
>;

/** Columnas varchar(255) de Survey. */
const SURVEY_VARCHAR: (keyof SurveyProject)[] = ['nombre', 'valor_coordinacion', 'id_drive', 'sheet_index'];
/** Columnas TEXT de Survey (65535 bytes). Las demás de texto son LONGTEXT. */
const SURVEY_TEXT: (keyof SurveyProject)[] = ['descripcion', 'descripcion_coordinacion'];
const TEXT_BYTES = 65535;
/** Límites de Smarter para lo que llega de Survey. */
const SMARTER_LIMITS = { name: 120, coordinationValue: 255, driveId: 255, sheetIndex: 255, whatsappNumber: 20 } as const;

export const SETTLEMENT_CONFIGS = [
  { id: 1, label: 'Strategee LLC' },
  { id: 2, label: 'Research Control' },
] as const;

const toNumber = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const toInt = (v: unknown): number | null => {
  const n = toNumber(v);
  return n === null ? null : Math.trunc(n);
};

/** Date → `YYYY-MM-DD HH:MM:SS` en UTC (sin milisegundos, que Survey no guarda). */
export function toSurveyDate(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 19).replace('T', ' ') : null;
}
function fromSurveyDate(v: unknown): Date | null {
  const s = clean(v);
  if (!s || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) || s.startsWith('0000')) return null;
  return new Date(s.replace(' ', 'T') + 'Z');
}

/**
 * Proyecto de Smarter → proyecto de Survey. `clientSurveyId` es el id en Survey del cliente
 * del proyecto. Falla si falta algo que Survey exige o si un valor no cabe.
 */
export function projectToSurvey(p: RecruitmentProject, clientSurveyId: number | null): SurveyProject {
  const out: SurveyProject = {
    nombre: clean(p.name) ?? '',
    cliente_id: clientSurveyId,
    muestra: p.sample ?? null,
    campo_cerrado: p.fieldClosed ? 1 : 0,
    fecha_cierre_campo: p.fieldClosed ? toSurveyDate(p.fieldClosedAt ?? null) : null,
    descripcion: clean(p.description),
    tiene_coordinacion: p.hasCoordination == null ? null : p.hasCoordination ? 1 : 0,
    valor_coordinacion: clean(p.coordinationValue),
    descripcion_coordinacion: clean(p.coordinationDescription),
    configuracion_id: p.settlementConfigId ?? null,
    content_contract: clean(p.contractIndependent),
    content_contract_enc: clean(p.contractCoordinated),
    content_contract_coor: clean(p.contractCoordinator),
    email_welcome: clean(p.welcomeEmail),
    precios_enc_independiente: clean(p.pricesIndependent),
    precios_enc_coordinado: clean(p.pricesCoordinated),
    bonos: clean(p.bonuses),
    id_drive: clean(p.driveId),
    sheet_index: clean(p.sheetIndex),
    whatsapp_pais: clean(p.whatsappCountry)?.toUpperCase() ?? null,
    whatsapp_numero: clean(p.whatsappNumber),
    estado: p.surveyStatus === 0 ? 0 : p.surveyStatus === 2 ? 2 : 1,
  };
  if (!out.nombre) throw new MappingError('INVALID_DATA', 'El proyecto no tiene nombre');
  if (out.cliente_id === null) throw new MappingError('INVALID_DATA', 'El proyecto no tiene un cliente enviado a Survey');
  if (out.muestra === null) throw new MappingError('INVALID_DATA', 'El proyecto no tiene muestra');
  // Reglas del modelo Proyecto de Survey.
  if (out.tiene_coordinacion === null) throw new MappingError('INVALID_DATA', 'Falta indicar si el proyecto tiene valor de coordinación');
  if (out.valor_coordinacion !== null && !(Number(out.valor_coordinacion) > 0)) {
    throw new MappingError('INVALID_DATA', 'El valor de coordinación debe ser un número mayor a cero');
  }
  for (const f of SURVEY_VARCHAR) {
    const v = out[f];
    if (typeof v === 'string' && v.length > 255) throw new MappingError('INVALID_DATA', `${f} supera 255 caracteres`);
  }
  for (const f of SURVEY_TEXT) {
    const v = out[f];
    if (typeof v === 'string' && Buffer.byteLength(v, 'utf8') > TEXT_BYTES) throw new MappingError('INVALID_DATA', `${f} es demasiado largo`);
  }
  if (out.whatsapp_numero !== null && !/^\d{4,15}$/.test(out.whatsapp_numero)) {
    throw new MappingError('INVALID_DATA', 'El número de WhatsApp debe tener entre 4 y 15 dígitos');
  }
  if ((out.whatsapp_numero === null) !== (out.whatsapp_pais === null)) {
    throw new MappingError('INVALID_DATA', 'El WhatsApp necesita país y número');
  }
  return out;
}

/** Normaliza un proyecto recibido de Survey. */
export function normalizeSurveyProject(raw: Record<string, unknown>): { fields: SurveyProject; readOnly: SurveyProjectReadOnly } {
  const coord = toInt(raw.tiene_coordinacion);
  const estado = toInt(raw.estado);
  const closed = toInt(raw.campo_cerrado) === 1 ? 1 : 0;
  const fields: SurveyProject = {
    nombre: clean(raw.nombre) ?? '',
    cliente_id: toInt(raw.cliente_id),
    muestra: toNumber(raw.muestra),
    campo_cerrado: closed,
    fecha_cierre_campo: closed ? toSurveyDate(fromSurveyDate(raw.fecha_cierre_campo)) : null,
    descripcion: clean(raw.descripcion),
    tiene_coordinacion: coord === null ? null : coord === 1 ? 1 : 0,
    valor_coordinacion: clean(raw.valor_coordinacion),
    descripcion_coordinacion: clean(raw.descripcion_coordinacion),
    configuracion_id: toInt(raw.configuracion_id),
    content_contract: clean(raw.content_contract),
    content_contract_enc: clean(raw.content_contract_enc),
    content_contract_coor: clean(raw.content_contract_coor),
    email_welcome: clean(raw.email_welcome),
    precios_enc_independiente: clean(raw.precios_enc_independiente),
    precios_enc_coordinado: clean(raw.precios_enc_coordinado),
    bonos: clean(raw.bonos),
    id_drive: clean(raw.id_drive),
    sheet_index: clean(raw.sheet_index),
    whatsapp_pais: clean(raw.whatsapp_pais)?.toUpperCase() ?? null,
    whatsapp_numero: clean(raw.whatsapp_numero),
    estado: estado === 0 ? 0 : estado === 2 ? 2 : 1,
  };
  const readOnly: SurveyProjectReadOnly = {
    muestra_restante: toNumber(raw.muestra_restante),
    contrato_version: toInt(raw.contrato_version),
    version: toInt(raw.version),
  };
  return { fields, readOnly };
}

/** Proyecto de Survey → campos del proyecto de Smarter. `clientOrganizationId` ya resuelto. */
export function surveyProjectToPatch(fields: SurveyProject, readOnly: SurveyProjectReadOnly, clientOrganizationId: string | null): ProjectPatch {
  const tooLong = (label: string, v: string | null, max: number) => {
    if (v !== null && v.length > max) throw new MappingError('INVALID_DATA', `${label} supera ${max} caracteres (${v.length})`);
  };
  if (!fields.nombre) throw new MappingError('INVALID_DATA', 'El proyecto de Survey no tiene nombre');
  tooLong('nombre', fields.nombre, SMARTER_LIMITS.name);
  tooLong('valor_coordinacion', fields.valor_coordinacion, SMARTER_LIMITS.coordinationValue);
  tooLong('id_drive', fields.id_drive, SMARTER_LIMITS.driveId);
  tooLong('sheet_index', fields.sheet_index, SMARTER_LIMITS.sheetIndex);
  tooLong('whatsapp_numero', fields.whatsapp_numero, SMARTER_LIMITS.whatsappNumber);
  if (fields.whatsapp_pais !== null && !/^[A-Z]{2}$/.test(fields.whatsapp_pais)) {
    throw new MappingError('INVALID_DATA', 'whatsapp_pais no es un código de país');
  }
  return {
    name: fields.nombre,
    clientOrganizationId,
    sample: fields.muestra,
    fieldClosed: fields.campo_cerrado === 1,
    fieldClosedAt: fields.campo_cerrado === 1 ? fromSurveyDate(fields.fecha_cierre_campo) : null,
    description: fields.descripcion,
    hasCoordination: fields.tiene_coordinacion === null ? null : fields.tiene_coordinacion === 1,
    coordinationValue: fields.valor_coordinacion,
    coordinationDescription: fields.descripcion_coordinacion,
    settlementConfigId: fields.configuracion_id,
    contractIndependent: fields.content_contract,
    contractCoordinated: fields.content_contract_enc,
    contractCoordinator: fields.content_contract_coor,
    welcomeEmail: fields.email_welcome,
    pricesIndependent: fields.precios_enc_independiente,
    pricesCoordinated: fields.precios_enc_coordinado,
    bonuses: fields.bonos,
    driveId: fields.id_drive,
    sheetIndex: fields.sheet_index,
    whatsappCountry: fields.whatsapp_pais,
    whatsappNumber: fields.whatsapp_numero,
    surveyStatus: fields.estado,
    ...readOnlyPatch(readOnly),
  };
}

export function readOnlyPatch(r: SurveyProjectReadOnly): Pick<RecruitmentProject, 'sampleRemaining' | 'contractVersion' | 'surveyVersion'> {
  return { sampleRemaining: r.muestra_restante, contractVersion: r.contrato_version, surveyVersion: r.version };
}

const PROJECT_KEYS: (keyof SurveyProject)[] = [
  'nombre', 'cliente_id', 'muestra', 'campo_cerrado', 'fecha_cierre_campo', 'descripcion', 'tiene_coordinacion',
  'valor_coordinacion', 'descripcion_coordinacion', 'configuracion_id', 'content_contract', 'content_contract_enc',
  'content_contract_coor', 'email_welcome', 'precios_enc_independiente', 'precios_enc_coordinado', 'bonos', 'id_drive',
  'sheet_index', 'whatsapp_pais', 'whatsapp_numero', 'estado',
];

/** Hash estable de los campos editables. Igual en ambos sistemas para el mismo estado. */
export function hashSurveyProject(p: SurveyProject): string {
  return createHash('sha256').update(JSON.stringify(PROJECT_KEYS.map((k) => p[k]))).digest('hex');
}
