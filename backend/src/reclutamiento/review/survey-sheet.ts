import type { FlowQuestion } from '../questionnaire-flow';
import { columnLetter, columnNumber } from '../questionnaire-flow';
import {
  CRITERION_STATES,
  FINAL_STATUSES,
  FINAL_STATUS_HEADER,
  REVIEW_CRITERIA,
  REVIEW_CRITERION_KEYS,
  type ReviewCriterion,
} from './review.constants';
import type { ResponseReview } from './response-review.entity';

/**
 * Adaptador a la hoja de Survey. No guarda nada: arma la hoja a partir de la encuesta (preguntas en sus
 * letras fijas, con la corrección del revisor si la hay) y de la revisión (bloque de control al final:
 * criterios activos, cada uno con su estado, y «Estado Final» como última columna).
 */
export interface SheetQuestionColumn {
  letter: string;
  header: string;
  kind: 'response_id' | 'started_at' | 'surveyor' | 'question' | 'other';
  fieldName: string | null;
}
export interface SheetResponse {
  id: string;
  createdAt: Date;
  responseData: Record<string, unknown>;
  /** Cédula del contacto encuestador de la respuesta (columna F). */
  surveyorDocument: string | null;
}
export interface SurveySheet {
  headers: { letter: string; header: string; control: boolean }[];
  /** Una fila por respuesta, por letra. */
  rows: Record<string, string>[];
  /** Respuestas sin cédula de encuestador: Survey las marca como no válidas. */
  withoutSurveyor: string[];
}

/** Bloque de control: letras siguientes a la última columna del cuestionario. */
export function controlColumns(columns: { letter: string }[], criteria: ReviewCriterion[]): { letter: string; header: string; key: string }[] {
  let n = Math.max(0, ...columns.map((c) => columnNumber(c.letter)));
  const out: { letter: string; header: string; key: string }[] = [];
  for (const k of REVIEW_CRITERION_KEYS.filter((c) => criteria.includes(c))) {
    out.push({ letter: columnLetter(++n), header: REVIEW_CRITERIA[k].header, key: `${k}.observation` });
    out.push({ letter: columnLetter(++n), header: REVIEW_CRITERIA[k].stateHeader, key: `${k}.state` });
  }
  out.push({ letter: columnLetter(++n), header: FINAL_STATUS_HEADER, key: 'final' });
  return out;
}

/** Fecha en hora de Colombia (Survey la guarda así): AAAA-MM-DD HH:MM:SS. */
export function surveyDate(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** Texto de una respuesta: las opciones van con su título (no su id); las listas separadas por coma. */
export function answerText(value: unknown, question?: FlowQuestion): string {
  if (value === null || value === undefined) return '';
  const title = (v: unknown) => question?.options.find((o) => o.id === String(v))?.title ?? String(v);
  if (Array.isArray(value)) return value.map(title).join(', ');
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return title(value);
}

export function buildSurveySheet(input: {
  columns: SheetQuestionColumn[];
  questions: FlowQuestion[];
  criteria: ReviewCriterion[];
  responses: SheetResponse[];
  reviews: Map<string, ResponseReview>;
  /** Por respuesta: valor corregido de cada pregunta (la última corrección vigente). */
  corrections: Map<string, Map<string, unknown>>;
}): SurveySheet {
  const questions = new Map(input.questions.map((q) => [q.name, q]));
  const control = controlColumns(input.columns, input.criteria);
  const headers = [
    ...[...input.columns].sort((a, b) => columnNumber(a.letter) - columnNumber(b.letter)).map((c) => ({ letter: c.letter, header: c.header, control: false })),
    ...control.map((c) => ({ letter: c.letter, header: c.header, control: true })),
  ];
  const withoutSurveyor: string[] = [];
  const rows = input.responses.map((r) => {
    const row: Record<string, string> = {};
    const fixes = input.corrections.get(r.id);
    for (const c of input.columns) {
      if (c.kind === 'response_id') row[c.letter] = r.id;
      else if (c.kind === 'started_at') row[c.letter] = surveyDate(r.createdAt);
      else if (c.kind === 'surveyor') {
        row[c.letter] = r.surveyorDocument ?? '';
        if (!r.surveyorDocument) withoutSurveyor.push(r.id);
      } else if (c.kind === 'question' && c.fieldName) {
        const value = fixes?.has(c.fieldName) ? fixes.get(c.fieldName) : r.responseData?.[c.fieldName];
        row[c.letter] = answerText(value, questions.get(c.fieldName));
      } else row[c.letter] = '';
    }
    const review = input.reviews.get(r.id);
    for (const c of control) {
      if (c.key === 'final') {
        row[c.letter] = review?.finalStatus ? FINAL_STATUSES[review.finalStatus] : '';
        continue;
      }
      const [k, part] = c.key.split('.') as [ReviewCriterion, 'observation' | 'state'];
      const v = review?.criteria?.[k];
      row[c.letter] = part === 'state' ? (v?.state ? CRITERION_STATES[v.state] : '') : (v?.observation ?? '');
    }
    return row;
  });
  return { headers, rows, withoutSurveyor };
}

/** CSV de la hoja (con columnas vacías en las letras sin uso, para que cada dato quede en su letra). */
export function sheetToCsv(sheet: SurveySheet): string {
  const last = Math.max(0, ...sheet.headers.map((h) => columnNumber(h.letter)));
  const byLetter = new Map(sheet.headers.map((h) => [h.letter, h.header]));
  const letters = Array.from({ length: last }, (_, i) => columnLetter(i + 1));
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [letters.map((l) => cell(byLetter.get(l) ?? '')).join(',')];
  for (const row of sheet.rows) lines.push(letters.map((l) => cell(row[l] ?? '')).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
