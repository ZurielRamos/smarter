import { BadRequestException } from '@nestjs/common';

/**
 * Ficha pública del estudio (portal de estudios, implementación futura): lo que ve un posible encuestador antes de
 * postularse. La muestra sale de Survey y las ciudades, de los segmentos.
 */
export const PORTAL_MODALITIES = ['presencial', 'telefonica', 'virtual', 'mixta'] as const;
export const PORTAL_STATUSES = ['abierto', 'proximamente', 'cerrado'] as const;
export type PortalModality = (typeof PORTAL_MODALITIES)[number];
export type PortalStatus = (typeof PORTAL_STATUSES)[number];

export interface PortalInfo {
  /** Se publica en el portal. */
  visible: boolean;
  status: PortalStatus;
  /** Título público (vacío: el nombre del proyecto). */
  title: string;
  /** Resumen corto bajo el título. */
  summary: string;
  sector: string;
  modality: PortalModality | null;
  /** Duración de una encuesta, en minutos. */
  durationMinutes: number | null;
  /** Fechas del campo, AAAA-MM-DD. */
  startDate: string | null;
  endDate: string | null;
  about: string;
  audience: string;
  tasks: string[];
  requirements: string[];
}

export const EMPTY_PORTAL: PortalInfo = {
  visible: false,
  status: 'abierto',
  title: '',
  summary: '',
  sector: '',
  modality: null,
  durationMinutes: null,
  startDate: null,
  endDate: null,
  about: '',
  audience: '',
  tasks: [],
  requirements: [],
};

const text = (v: unknown, label: string, max: number) => {
  const s = v == null ? '' : String(v).trim();
  if (s.length > max) throw new BadRequestException(`${label} no puede superar ${max} caracteres`);
  return s;
};
const date = (v: unknown, label: string) => {
  if (v == null || v === '') return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new BadRequestException(`${label} no es una fecha válida`);
  return s;
};
const list = (v: unknown, label: string) => {
  const items = (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (items.length > 20) throw new BadRequestException(`${label}: máximo 20`);
  if (items.some((x) => x.length > 300)) throw new BadRequestException(`${label}: cada uno hasta 300 caracteres`);
  return items;
};

/** Valida y normaliza la ficha pública que llega del formulario. */
export function parsePortal(raw: unknown): PortalInfo {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const modality = r.modality == null || r.modality === '' ? null : String(r.modality);
  if (modality !== null && !PORTAL_MODALITIES.includes(modality as PortalModality)) throw new BadRequestException('Modalidad no válida');
  const status = String(r.status ?? 'abierto');
  if (!PORTAL_STATUSES.includes(status as PortalStatus)) throw new BadRequestException('Estado de la convocatoria no válido');
  const duration = r.durationMinutes == null || r.durationMinutes === '' ? null : Number(r.durationMinutes);
  if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 600)) throw new BadRequestException('La duración debe ser un número de minutos entre 1 y 600');
  const startDate = date(r.startDate, 'La fecha de inicio');
  const endDate = date(r.endDate, 'La fecha de cierre');
  if (startDate && endDate && endDate < startDate) throw new BadRequestException('La fecha de cierre no puede ser anterior a la de inicio');
  return {
    visible: r.visible === true,
    status: status as PortalStatus,
    title: text(r.title, 'El título', 120),
    summary: text(r.summary, 'El resumen', 300),
    sector: text(r.sector, 'El sector', 60),
    modality: modality as PortalModality | null,
    durationMinutes: duration,
    startDate,
    endDate,
    about: text(r.about, '«Sobre el estudio»', 4000),
    audience: text(r.audience, 'El perfil del público objetivo', 2000),
    tasks: list(r.tasks, '«Qué harás»'),
    requirements: list(r.requirements, 'Los requisitos'),
  };
}
