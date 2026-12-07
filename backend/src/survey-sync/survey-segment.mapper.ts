import { createHash } from 'crypto';
import type { RecruitmentSegment, SegmentContractType } from '../reclutamiento/entities/recruitment-segment.entity';
import { MappingError, clean } from './survey-client.mapper';

/** Segmento de Survey (tabla `segmentos`) en su forma canónica: los campos editables. */
export interface SurveySegment {
  nombre: string;
  valor: number;
  descripcion: string | null;
  pregunta_id: number | null;
  respuesta_id: number | null;
  pregunta_id_add: number | null;
  respuesta_id_add: number | null;
  afectar_muestra: 0 | 1 | null;
  tipo_contrato: SegmentContractType | null;
}

/** Texto de las preguntas y respuestas (solo para mostrar; lo resuelve Survey). */
export interface SurveySegmentLabels {
  pregunta: string | null;
  respuesta: string | null;
  pregunta_add: string | null;
  respuesta_add: string | null;
}

const toInt = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};

export function segmentToSurvey(s: RecruitmentSegment): SurveySegment {
  const out: SurveySegment = {
    nombre: clean(s.name) ?? '',
    valor: s.value,
    descripcion: clean(s.description),
    pregunta_id: s.questionId ?? null,
    respuesta_id: s.questionId != null ? (s.answerId ?? null) : null,
    pregunta_id_add: s.questionIdAdd ?? null,
    respuesta_id_add: s.questionIdAdd != null ? (s.answerIdAdd ?? null) : null,
    afectar_muestra: s.affectsSample == null ? null : s.affectsSample ? 1 : 0,
    tipo_contrato: s.contractType ?? null,
  };
  if (!out.nombre) throw new MappingError('INVALID_DATA', 'El segmento no tiene nombre');
  if (out.nombre.length > 255) throw new MappingError('INVALID_DATA', 'El nombre del segmento supera 255 caracteres');
  if (!Number.isFinite(out.valor) || out.valor < 0) throw new MappingError('INVALID_DATA', 'El valor del segmento no es válido');
  if ((out.pregunta_id === null) !== (out.respuesta_id === null)) throw new MappingError('INVALID_DATA', 'El criterio necesita pregunta y respuesta');
  if ((out.pregunta_id_add === null) !== (out.respuesta_id_add === null)) throw new MappingError('INVALID_DATA', 'El segundo criterio necesita pregunta y respuesta');
  if (out.pregunta_id_add !== null && out.pregunta_id === null) throw new MappingError('INVALID_DATA', 'El segundo criterio requiere el primero');
  return out;
}

export function normalizeSurveySegment(raw: Record<string, unknown>): { fields: SurveySegment; labels: SurveySegmentLabels } {
  const afecta = toInt(raw.afectar_muestra);
  const tipo = toInt(raw.tipo_contrato);
  const valor = Number(raw.valor);
  const fields: SurveySegment = {
    nombre: clean(raw.nombre) ?? '',
    valor: Number.isFinite(valor) ? valor : 0,
    descripcion: clean(raw.descripcion),
    pregunta_id: toInt(raw.pregunta_id),
    respuesta_id: toInt(raw.respuesta_id),
    pregunta_id_add: toInt(raw.pregunta_id_add),
    respuesta_id_add: toInt(raw.respuesta_id_add),
    afectar_muestra: afecta === null ? null : afecta === 1 ? 1 : 0,
    tipo_contrato: tipo !== null && [0, 1, 2, 3].includes(tipo) ? (tipo as SegmentContractType) : null,
  };
  const labels: SurveySegmentLabels = {
    pregunta: clean(raw.pregunta),
    respuesta: clean(raw.respuesta),
    pregunta_add: clean(raw.pregunta_add),
    respuesta_add: clean(raw.respuesta_add),
  };
  return { fields, labels };
}

export function surveySegmentToPatch(f: SurveySegment, l: SurveySegmentLabels): Partial<RecruitmentSegment> {
  if (!f.nombre) throw new MappingError('INVALID_DATA', 'El segmento de Survey no tiene nombre');
  if (f.nombre.length > 255) throw new MappingError('INVALID_DATA', 'El nombre del segmento supera 255 caracteres');
  return {
    name: f.nombre,
    value: f.valor,
    description: f.descripcion,
    questionId: f.pregunta_id,
    questionLabel: f.pregunta_id !== null ? l.pregunta : null,
    answerId: f.respuesta_id,
    answerLabel: f.respuesta_id !== null ? l.respuesta : null,
    questionIdAdd: f.pregunta_id_add,
    questionAddLabel: f.pregunta_id_add !== null ? l.pregunta_add : null,
    answerIdAdd: f.respuesta_id_add,
    answerAddLabel: f.respuesta_id_add !== null ? l.respuesta_add : null,
    affectsSample: f.afectar_muestra === null ? null : f.afectar_muestra === 1,
    contractType: f.tipo_contrato,
  };
}

const KEYS: (keyof SurveySegment)[] = ['nombre', 'valor', 'descripcion', 'pregunta_id', 'respuesta_id', 'pregunta_id_add', 'respuesta_id_add', 'afectar_muestra', 'tipo_contrato'];

export function hashSurveySegment(s: SurveySegment): string {
  return createHash('sha256').update(JSON.stringify(KEYS.map((k) => s[k]))).digest('hex');
}
