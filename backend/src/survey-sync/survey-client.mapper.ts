import { createHash } from 'crypto';
import { Organization, OrganizationPhone } from '../companies/entities/organization.entity';

/**
 * Cliente de Survey (tabla `clientes`) en su forma canónica. `state` es 1 (activo) o 0.
 * Este es el contrato de datos entre Smarter y Survey: ver .kiro/specs/survey-sync/design.md.
 */
export interface SurveyClient {
  nombre: string;
  telefono: string | null;
  correo: string | null;
  direccion: string | null;
  nit: string | null;
  observaciones: string | null;
  state: 0 | 1;
}

/** Cliente leído de Survey: la forma canónica más su id y fecha de modificación (UTC). */
export interface SurveyClientRecord extends SurveyClient {
  id: number;
  /** `YYYY-MM-DD HH:MM:SS` en UTC. */
  modified: string;
}

/** Campos de la organización que se escriben al recibir un cliente de Survey. */
export interface OrganizationPatch {
  name: string;
  phones: OrganizationPhone[] | null;
  email: string | null;
  address: string | null;
  documentNumber: string | null;
  documentType: string | null;
  notes: string | null;
  status: 'active' | 'inactive';
}

/** Límites de Smarter (`organizations`) para los campos que llegan de Survey. */
const SMARTER_LIMITS = { name: 200, email: 200, address: 300, documentNumber: 50 } as const;
/** Límite de Survey para las columnas varchar(255) de `clientes`. `observaciones` es TEXT y no lo tiene. */
const SURVEY_LIMIT = 255;
const SURVEY_VARCHAR_FIELDS = ['nombre', 'telefono', 'correo', 'direccion', 'nit'] as const;

export class MappingError extends Error {
  constructor(
    public readonly code: 'INVALID_DATA',
    message: string,
  ) {
    super(message);
  }
}

/** Recorta y convierte el texto vacío en null. Así "" y null son el mismo valor en ambos sistemas. */
export function clean(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function tooLong(field: string, value: string | null, max: number) {
  if (value !== null && value.length > max) {
    throw new MappingError('INVALID_DATA', `${field} supera ${max} caracteres (${value.length})`);
  }
}

/** Organización de Smarter → cliente de Survey. */
export function organizationToSurveyClient(org: Pick<Organization, 'name' | 'phones' | 'email' | 'address' | 'documentNumber' | 'notes' | 'status' | 'deletedAt'>): SurveyClient {
  const phone = org.phones?.find((p) => clean(p?.number))?.number;
  const client: SurveyClient = {
    nombre: clean(org.name) ?? '',
    telefono: clean(phone),
    correo: clean(org.email),
    direccion: clean(org.address),
    nit: clean(org.documentNumber),
    observaciones: clean(org.notes),
    state: org.status === 'active' && !org.deletedAt ? 1 : 0,
  };
  for (const field of SURVEY_VARCHAR_FIELDS) tooLong(field, client[field], SURVEY_LIMIT);
  if (!client.nombre) throw new MappingError('INVALID_DATA', 'El nombre es obligatorio');
  return client;
}

/** Normaliza un cliente recibido de Survey (valores sueltos, `state` como texto o número). */
export function normalizeSurveyClient(raw: Record<string, unknown>): SurveyClient {
  const state = Number(raw.state);
  return {
    nombre: clean(raw.nombre) ?? '',
    telefono: clean(raw.telefono),
    correo: clean(raw.correo),
    direccion: clean(raw.direccion),
    nit: clean(raw.nit),
    observaciones: clean(raw.observaciones),
    state: state === 0 ? 0 : 1,
  };
}

/**
 * Cliente de Survey → campos de la organización. Conserva lo que Smarter tiene y
 * Survey no: del teléfono solo se reemplaza el primero, y los demás teléfonos y sus
 * etiquetas se mantienen. Falla si un valor no cabe en Smarter, en vez de truncarlo.
 */
export function surveyClientToOrganizationPatch(
  client: SurveyClient,
  existing?: Pick<Organization, 'phones' | 'documentType'> | null,
): OrganizationPatch {
  if (!client.nombre) throw new MappingError('INVALID_DATA', 'El cliente de Survey no tiene nombre');
  tooLong('nombre', client.nombre, SMARTER_LIMITS.name);
  tooLong('correo', client.correo, SMARTER_LIMITS.email);
  tooLong('direccion', client.direccion, SMARTER_LIMITS.address);
  tooLong('nit', client.nit, SMARTER_LIMITS.documentNumber);

  const others = (existing?.phones ?? []).slice();
  const firstIdx = others.findIndex((p) => clean(p?.number));
  let phones: OrganizationPhone[] | null;
  if (client.telefono) {
    if (firstIdx >= 0) others[firstIdx] = { ...others[firstIdx], number: client.telefono };
    else others.unshift({ number: client.telefono });
    phones = others;
  } else {
    if (firstIdx >= 0) others.splice(firstIdx, 1);
    phones = others.length ? others : null;
  }

  return {
    name: client.nombre,
    phones,
    email: client.correo,
    address: client.direccion,
    documentNumber: client.nit,
    documentType: client.nit ? (existing?.documentType ?? 'NIT') : null,
    notes: client.observaciones,
    status: client.state === 1 ? 'active' : 'inactive',
  };
}

/** Hash estable de un cliente canónico. Dos estados iguales dan el mismo hash en ambos sistemas. */
export function hashSurveyClient(client: SurveyClient): string {
  const ordered = [client.nombre, client.telefono, client.correo, client.direccion, client.nit, client.observaciones, client.state];
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

/** Convierte `YYYY-MM-DD HH:MM:SS` (UTC) en Date. */
export function parseSurveyDate(value: string): Date {
  return new Date(value.replace(' ', 'T') + 'Z');
}
