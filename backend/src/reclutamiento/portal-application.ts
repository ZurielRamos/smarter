import { BadRequestException } from '@nestjs/common';
import { COLOMBIA_DEPARTMENTS, findDepartment } from '../geo/colombia-municipios';

/**
 * Formulario de registro de encuestadores (mini encuesta del portal). Este esquema es la única fuente: el portal lo
 * pide por API y lo dibuja, y aquí mismo se valida lo que llega. Los campos con `column` van a una columna del contacto;
 * el resto, a sus datos personalizados (`customData`) con la clave `reg_<key>`.
 */
/**
 * `department`: departamento de Colombia (opciones en `options`). `municipality`: municipio del departamento elegido en
 * `dependsOn` (opciones por departamento en `optionsBy`). Ambos se escriben con autocompletar.
 */
export type ApplicationFieldType = 'text' | 'textarea' | 'email' | 'tel' | 'date' | 'select' | 'radio' | 'multiselect' | 'consent' | 'department' | 'municipality';
export type ApplicationColumn = 'firstName' | 'lastName' | 'documentType' | 'documentNumber' | 'gender' | 'birthDate' | 'phone' | 'email' | 'region' | 'city';

export interface ApplicationField {
  key: string;
  label: string;
  /** Pregunta conversacional que se muestra en el formulario (si falta, la etiqueta). */
  question?: string;
  type: ApplicationFieldType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
  help?: string;
  maxLength?: number;
  column?: ApplicationColumn;
  dependsOn?: string;
  optionsBy?: Record<string, string[]>;
  /** Solo se muestra (y se exige) si otra respuesta tiene este valor. */
  showIf?: { key: string; equals: string };
}

export interface ApplicationSection {
  id: string;
  title: string;
  description?: string;
  fields: ApplicationField[];
}

const YES_NO = ['Sí', 'No'];

const DEPARTMENTS = COLOMBIA_DEPARTMENTS.map((d) => d.name);
const MUNICIPALITIES = Object.fromEntries(COLOMBIA_DEPARTMENTS.map((d) => [d.name, d.municipalities]));

/** Lo mínimo para contactar y asignar a una persona: datos básicos, ubicación, transporte y disponibilidad. */
export const APPLICATION_FORM: ApplicationSection[] = [
  {
    id: 'personal',
    title: 'Datos personales',
    fields: [
      { key: 'firstName', question: '¿Cuáles son tus nombres?', column: 'firstName', label: 'Nombres', type: 'text', required: true, maxLength: 80 },
      { key: 'lastName', question: '¿Y tus apellidos?', column: 'lastName', label: 'Apellidos', type: 'text', required: true, maxLength: 80 },
      { key: 'documentType', question: '¿Qué tipo de documento tienes?', column: 'documentType', label: 'Tipo de documento', type: 'radio', required: true, options: ['CC', 'CE', 'PPT', 'Pasaporte'] },
      { key: 'documentNumber', question: '¿Cuál es tu número de documento?', column: 'documentNumber', label: 'Número de documento', type: 'text', required: true, maxLength: 20, help: 'Sin puntos ni espacios.' },
      { key: 'birthDate', question: '¿Cuál es tu fecha de nacimiento?', column: 'birthDate', label: 'Fecha de nacimiento', type: 'date', required: true, help: 'Debes ser mayor de 18 años.' },
      { key: 'gender', question: '¿Con qué género te identificas?', column: 'gender', label: 'Género', type: 'radio', required: true, options: ['Femenino', 'Masculino', 'Otro', 'Prefiero no decir'] },
    ],
  },
  {
    id: 'contact',
    title: 'Contacto y ubicación',
    fields: [
      { key: 'phone', question: '¿A qué celular te escribimos por WhatsApp?', column: 'phone', label: 'Celular (WhatsApp)', type: 'tel', required: true, placeholder: '3001234567', help: '10 dígitos, sin indicativo.' },
      { key: 'email', question: '¿Cuál es tu correo electrónico?', column: 'email', label: 'Correo electrónico', type: 'email', required: true, maxLength: 120 },
      { key: 'region', question: '¿En qué departamento vives?', column: 'region', label: 'Departamento', type: 'department', required: true, options: DEPARTMENTS, placeholder: 'Escribe para buscar' },
      { key: 'city', question: '¿En qué municipio vives?', column: 'city', label: 'Municipio', type: 'municipality', required: true, dependsOn: 'region', optionsBy: MUNICIPALITIES, placeholder: 'Escribe para buscar' },
    ],
  },
  {
    id: 'work',
    title: 'Tu trabajo',
    fields: [
      { key: 'hasExperience', question: '¿Has trabajado antes como encuestador?', label: 'Experiencia como encuestador', type: 'radio', required: true, options: YES_NO },
      { key: 'transport', question: '¿Qué medios de transporte usas para moverte?', label: 'Medios de transporte', type: 'multiselect', required: true, options: ['A pie', 'Transporte público', 'Moto', 'Carro', 'Bicicleta'] },
      { key: 'travel', question: '¿Puedes desplazarte a otros municipios para trabajar?', label: 'Disponible para viajar a otros municipios', type: 'radio', required: true, options: YES_NO },
      { key: 'availability', question: '¿Qué disponibilidad tienes?', label: 'Disponibilidad', type: 'radio', required: true, options: ['Tiempo completo', 'Medio tiempo', 'Solo fines de semana', 'Por proyectos'] },
      { key: 'consent', label: 'Autorizo el tratamiento de mis datos personales para procesos de selección y contacto, según la política de tratamiento de datos.', type: 'consent', required: true },
    ],
  },
];

/** Nombre del catálogo que corresponde a un texto (sin importar mayúsculas, tildes ni «D.C.»), o null. */
const plain = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/ d c$/, '');
export function matchOption(options: string[], value: string): string | null {
  const key = plain(value);
  return options.find((o) => plain(o) === key) ?? null;
}

export const APPLICATION_FIELDS = APPLICATION_FORM.flatMap((s) => s.fields);
/** Prefijo de las claves de datos personalizados del registro. */
export const APPLICATION_PREFIX = 'reg_';
export const APPLICATION_GROUP = 'Perfil del encuestador';
export const MULTI_SEPARATOR = ', ';
/** Marca de los campos personalizados que crea el registro (para actualizar sus opciones y etiquetas). */
export const APPLICATION_FIELD_SOURCE = 'portal-registro';

/** Campos personalizados del perfil (las respuestas que no van a una columna del contacto). */
export const PROFILE_FIELD_DEFS = APPLICATION_FIELDS.filter((f) => !f.column).flatMap((f, i) => {
  const key = `${APPLICATION_PREFIX}${f.key}`;
  const choice = f.type === 'select' || f.type === 'radio' || f.type === 'department';
  const base = { key, label: f.type === 'consent' ? 'Autoriza tratamiento de datos' : f.label.slice(0, 100), sort: 800 + i * 2 };
  if (f.type === 'consent') return [{ ...base, type: 'boolean', options: null }, { key: `${key}_at`, label: 'Fecha de autorización de datos', type: 'text', options: null, sort: base.sort + 1 }];
  return [{ ...base, type: choice ? 'select' : 'text', options: choice ? f.options! : null }];
});

/** Cuentas que llevan los campos del perfil: organizaciones Research y sus cuentas reclutadoras. */
const PROFILE_TENANTS_SQL = `
  t.deleted_at IS NULL AND ($2::uuid IS NULL OR t.id = $2::uuid) AND (
    (t.is_organization AND (t.features ->> 'research') = 'true')
    OR EXISTS (SELECT 1 FROM recruitment_project p JOIN tenants o ON o.id = p.organization_tenant_id
                WHERE p.tenant_id = t.id AND o.is_organization AND (o.features ->> 'research') = 'true' AND o.deleted_at IS NULL))`;

/** Crea los campos que falten. $1 = definiciones (JSON), $2 = una cuenta o null para todas. */
export const ENSURE_PROFILE_FIELDS_SQL = `
  INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, options, field_group, sort_order, is_nullable, validations)
  SELECT t.id, d.key, d.label, d.type, d.options, '${APPLICATION_GROUP}', d.sort, true, '{"source": "${APPLICATION_FIELD_SOURCE}"}'::jsonb
    FROM tenants t CROSS JOIN jsonb_to_recordset($1::jsonb) AS d(key text, label text, type text, options jsonb, sort int)
   WHERE ${PROFILE_TENANTS_SQL}
     AND NOT EXISTS (SELECT 1 FROM custom_fields f WHERE f.tenant_id = t.id AND f.field_key = d.key)`;

/** Pone al día la etiqueta, el tipo y las opciones de los campos ya creados por el registro. */
export const UPDATE_PROFILE_FIELDS_SQL = `
  UPDATE custom_fields f SET field_label = d.label, field_type = d.type, options = d.options, field_group = '${APPLICATION_GROUP}'
    FROM tenants t, jsonb_to_recordset($1::jsonb) AS d(key text, label text, type text, options jsonb, sort int)
   WHERE t.id = f.tenant_id AND ${PROFILE_TENANTS_SQL} AND f.field_key = d.key AND f.validations ->> 'source' = '${APPLICATION_FIELD_SOURCE}'
     AND (f.field_label IS DISTINCT FROM d.label OR f.field_type IS DISTINCT FROM d.type OR f.options IS DISTINCT FROM d.options)`;

export const profileFieldsParam = () => JSON.stringify(PROFILE_FIELD_DEFS);

/** Crea y pone al día los campos del perfil en una cuenta (o en todas las que los llevan). */
export async function ensureProfileFields(ds: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, tenantId: string | null = null) {
  const defs = profileFieldsParam();
  await ds.query(ENSURE_PROFILE_FIELDS_SQL, [defs, tenantId]);
  await ds.query(UPDATE_PROFILE_FIELDS_SQL, [defs, tenantId]);
}

/** Claves del perfil en custom_data: prefijo «reg_». SQL que extrae ese subconjunto de un jsonb (null si no hay). */
export const PROFILE_SUBSET_SQL = (expr: string) =>
  `(SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(coalesce(${expr}, '{}'::jsonb)) e WHERE left(e.key, 4) = 'reg_' AND e.value NOT IN ('null'::jsonb, '""'::jsonb))`;

/** Respuestas del perfil de un custom_data (no vacías). */
export function profileSubset(customData: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(customData ?? {})) if (k.startsWith(APPLICATION_PREFIX) && v !== null && v !== undefined && v !== '') out[k] = v;
  return out;
}

export interface ParsedApplication {
  columns: Partial<Record<ApplicationColumn, string>>;
  customData: Record<string, string | string[] | boolean>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^3\d{9}$/;
const DOC_RE = /^[A-Za-z0-9]{4,20}$/;
const MIN_AGE = 18;

function adult(iso: string) {
  const born = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(born.getTime())) return false;
  const limit = new Date();
  limit.setUTCFullYear(limit.getUTCFullYear() - MIN_AGE);
  return born <= limit && born.getUTCFullYear() > 1900;
}

/** Valida las respuestas contra el esquema. Ignora claves desconocidas. Lanza 400 con el primer error. */
export function parseApplication(raw: unknown): ParsedApplication {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const columns: ParsedApplication['columns'] = {};
  const customData: ParsedApplication['customData'] = {};
  const answers = new Map<string, string | string[]>();

  for (const f of APPLICATION_FIELDS) {
    const active = !f.showIf || answers.get(f.showIf.key) === f.showIf.equals;
    if (!active) continue;
    const v = r[f.key];
    const fail = (msg: string): never => {
      throw new BadRequestException(`${f.type === 'consent' ? 'Autorización' : f.label}: ${msg}`);
    };

    if (f.type === 'consent') {
      if (v !== true) fail('es obligatoria para registrarte');
      customData[`${APPLICATION_PREFIX}${f.key}`] = true;
      customData[`${APPLICATION_PREFIX}${f.key}_at`] = new Date().toISOString();
      continue;
    }

    if (f.type === 'multiselect') {
      const list = Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()))].filter(Boolean) : [];
      if (list.some((x) => !f.options!.includes(x))) fail('contiene una opción no válida');
      if (f.required && !list.length) fail('elige al menos una opción');
      if (list.length) {
        answers.set(f.key, list);
        // Texto separado por comas: se ve, se edita y se filtra como cualquier campo de texto en Smarter.
        customData[`${APPLICATION_PREFIX}${f.key}`] = list.join(MULTI_SEPARATOR);
      }
      continue;
    }

    let s = v == null ? '' : String(v).trim();
    if (!s) {
      if (f.required) fail('es obligatorio');
      continue;
    }
    if (s.length > (f.maxLength ?? 200)) fail(`máximo ${f.maxLength ?? 200} caracteres`);
    if ((f.type === 'select' || f.type === 'radio') && !f.options!.includes(s)) fail('opción no válida');
    if (f.type === 'department') s = matchOption(f.options!, s) ?? fail('elige un departamento de la lista');
    if (f.type === 'municipality') {
      const dept = findDepartment(String(answers.get(f.dependsOn!) ?? ''));
      s = (dept && matchOption(dept.municipalities, s)) ?? fail('elige un municipio de la lista');
    }
    if (f.type === 'email') {
      s = s.toLowerCase();
      if (!EMAIL_RE.test(s)) fail('no es un correo válido');
    }
    if (f.type === 'tel') {
      s = s.replace(/[\s-]/g, '').replace(/^\+?57/, '');
      if (!PHONE_RE.test(s)) fail('ingresa un celular colombiano de 10 dígitos');
    }
    if (f.key === 'documentNumber' && !DOC_RE.test(s)) fail('solo letras y números, entre 4 y 20 caracteres');
    if (f.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !adult(s)) fail(`debes ser mayor de ${MIN_AGE} años`);
    }
    answers.set(f.key, s);
    if (f.column) columns[f.column] = s;
    else customData[`${APPLICATION_PREFIX}${f.key}`] = s;
  }
  return { columns, customData };
}

/** Respuestas que ya se conocen de un contacto, solo las que son válidas para el formulario actual. */
export function prefillApplication(record: { customData?: Record<string, unknown> | null } & Partial<Record<string, unknown>>): Record<string, string | string[] | boolean> {
  const out: Record<string, string | string[] | boolean> = {};
  const data = record.customData ?? {};
  for (const f of APPLICATION_FIELDS) {
    if (f.type === 'consent') {
      if (data[`${APPLICATION_PREFIX}${f.key}`] === true) out[f.key] = true;
      continue;
    }
    let v: unknown = f.column ? record[f.column] : data[`${APPLICATION_PREFIX}${f.key}`];
    if (v == null || v === '') continue;
    if (f.type === 'date') v = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
    if (f.type === 'tel') v = String(v).replace(/\D/g, '').slice(-10);
    if (f.type === 'multiselect') {
      const list = (Array.isArray(v) ? v.map(String) : String(v).split(',').map((x) => x.trim())).filter((x) => f.options!.includes(x));
      if (list.length) out[f.key] = list;
      continue;
    }
    const str = String(v).trim();
    if (!str) continue;
    if ((f.type === 'select' || f.type === 'radio') && !f.options!.includes(str)) continue;
    if (f.type === 'department') {
      const d = matchOption(f.options!, str);
      if (d) out[f.key] = d;
      continue;
    }
    if (f.type === 'municipality') {
      const dept = findDepartment(String(out[f.dependsOn!] ?? ''));
      const m = dept && matchOption(dept.municipalities, str);
      if (m) out[f.key] = m;
      continue;
    }
    out[f.key] = str;
  }
  return out;
}
