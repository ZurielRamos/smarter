import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { GeoService, type ManzanaLookup } from '../../geo/geo.service';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentSheetSync } from '../sheet/sheet-sync-state.entity';
import { RESPONSE_SOURCES, SOURCE_LABELS, fieldSource, isResponseSource, type ResponseField, type ResponseSource } from '../responses/response-sources';
import { SmarterSourceService } from '../responses/smarter-source.service';
import { parseRange } from '../quotas/quota-import';
import { ScoringService } from '../scoring/scoring.service';
import {
  CRITERIA,
  CRITERIA_BY_TYPE,
  MAPPING_FIELDS,
  MAPPING_HINTS,
  MAPPING_LABELS,
  DANE_FIELDS,
  DANE_FIELD_KEYS,
  MAX_RULE_CONDITIONS,
  REF_OPERATORS,
  REVIEW_ESTADOS,
  RULE_OPERATORS,
  TEMPLATES,
  type MappingField,
  type QualityRule,
  type ReviewEstado,
  type RuleCondition,
  type QualityMapping,
  type QualityOutcome,
  type QualitySeverity,
  type QualitySuggestion,
} from './quality.constants';
import { RecruitmentQualityConfig, RecruitmentQualityCriterion, RecruitmentQualityResult, RecruitmentResponseGeo } from './quality.entity';

const SUGGESTIONS: QualitySuggestion[] = ['aprobada', 'revisar', 'anulada'];
/** Datos comunes a todas las fuentes (se leen con la asignación de cada una): «dato:estrato», «dato:municipio»… */
const DATA_FIELDS = MAPPING_FIELDS.map((f) => ({ key: `dato:${f}`, label: MAPPING_LABELS[f] }));
const DATA_FIELD_KEYS = new Set(DATA_FIELDS.map((f) => f.key));
const OUTCOMES: QualityOutcome[] = ['pasa', 'alerta', 'falla', 'no_aplica'];
const OPS = new Map(RULE_OPERATORS.map((o) => [o.op as string, o]));

/** Filtros de la lista de encuestas (también sirven para aplicar el estado a todas las filtradas). */
export interface WorklistFilter {
  suggestion?: string;
  criterionId?: string;
  outcome?: string;
  /** pendiente | aprobada | anulada */
  review?: string;
  /** hoja | smarter */
  source?: string;
  /** Segmento (id) y, opcional, el estado en él (cuenta | sobrecuota | revision | no_valida). «sobrecuota» sin segmento: en alguno. */
  quotaId?: string;
  quotaState?: string;
  /** Cédula del encuestador (solo dígitos se comparan). */
  cedula?: string;
  q?: string;
  /** Validación telefónica: su estado, o «ninguna». */
  validation?: string;
}

const SEVERITIES: QualitySeverity[] = ['bloqueante', 'alerta', 'informativo'];
const COLOMBIA = { minLat: -4.3, maxLat: 13.5, minLng: -82, maxLng: -66.8 };
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11, ene: 0, abr: 3, ago: 7, dic: 11 };

const norm = (v: unknown) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const plain = (v: unknown) => norm(v).replace(/\bd\.?\s*c\.?\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const num = (v: unknown): number | null => {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
/** Fechas de la hoja: «28-Nov-2026 11:04:31», «28/11/2026 11:04», ISO… En hora de Colombia. */
export function parseSheetDate(v: unknown): number | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[a-z]*[-\s/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    return Date.UTC(+m[3], MONTHS[m[2].toLowerCase()], +m[1], +(m[4] ?? 0) + 5, +(m[5] ?? 0), +(m[6] ?? 0));
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0) + 5, +(m[5] ?? 0), +(m[6] ?? 0));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0) + 5, +(m[5] ?? 0), +(m[6] ?? 0));
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}
/** Número de un texto que tiene uno solo («Estrato 4» → 4, «12,5 m» → 12.5). */
const numish = (v: unknown): number | null => {
  const direct = num(v);
  if (direct !== null) return direct;
  const m = String(v ?? '').match(/^[^\d-]*(-?\d+(?:[.,]\d+)?)[^\d]*$/);
  return m ? Number(m[1].replace(',', '.')) : null;
};
/** Un dato del cruce con el DANE de la fila. */
function daneValue(geo: ManzanaLookup | null, key: string): string | number | null {
  if (!geo) return null;
  const m = geo.manzana;
  switch (key) {
    case 'dane:cruce':
      return geo.matchTipo;
    case 'dane:distancia_m':
      return geo.distanciaM === null || geo.distanciaM === undefined ? null : Math.round(geo.distanciaM);
    case 'dane:departamento':
      return m?.departamentoNombre ?? null;
    case 'dane:municipio':
      return m?.municipioNombre ?? null;
    case 'dane:municipio_codigo':
      return m?.municipio ?? null;
    case 'dane:clase':
      return m?.clase ?? null;
    case 'dane:comuna':
      return m?.comuna ?? null;
    case 'dane:manzana':
      return m?.codigo ?? null;
    case 'dane:estrato':
      return geo.estrato?.predominante ?? null;
    case 'dane:estrato_pct':
      return geo.estrato?.pctPredominante ?? null;
    case 'dane:viviendas':
      return geo.vivienda?.viviendas ?? null;
    case 'dane:hogares':
      return geo.vivienda?.hogares ?? null;
    case 'dane:personas':
      return geo.vivienda?.personas ?? null;
    case 'dane:pct_internet': {
      const sv = geo.servicios;
      return sv && sv.viviendas ? Math.round((100 * sv.internet) / sv.viviendas) : null;
    }
    default:
      return null;
  }
}
/** Validación telefónica de la encuesta (columnas `val_*` de la consulta), o null. */
const validationOf = (r: any) =>
  r.val_status
    ? {
        status: r.val_status as string,
        channel: (r.val_channel ?? null) as string | null,
        attempts: Number(r.val_attempts ?? 0),
        sentAt: (r.val_sent_at ?? null) as Date | null,
        answeredAt: (r.val_answered_at ?? null) as Date | null,
        by: (r.val_by ?? null) as string | null,
        source: (r.val_source ?? null) as string | null,
        note: (r.val_note ?? null) as string | null,
        phone: (r.val_phone ?? null) as string | null,
        conversationId: (r.val_conversation ?? null) as string | null,
      }
    : null;
/** Ubicación reasignada a mano (columnas `loc_*` de la consulta), o null. */
const relocated = (r: any) =>
  r.loc_lat == null
    ? null
    : { originalLat: (r.original_lat ?? null) as string | null, originalLng: (r.original_lng ?? null) as string | null, reference: (r.loc_reference ?? null) as string | null, by: (r.loc_by ?? null) as string | null, at: r.loc_at as Date };
const haversineM = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

/** Datos de la calidad asignados por fuente: { hoja: { lat: 'HD', … }, smarter: { lat: 'sys:lat', … } }. */
export type QualityMappings = Partial<Record<ResponseSource, QualityMapping>>;
/** En la fuente Smarter estos datos los conoce el sistema. */
const SMARTER_DEFAULTS: QualityMapping = { lat: 'sys:lat', lng: 'sys:lng', accuracy: 'sys:accuracy', fecha: 'sys:fecha', encuestador: 'sys:encuestador' };

interface EvalRow {
  id: string;
  source: ResponseSource;
  rowNumber: number;
  values: Record<string, string>;
  /** Datos de la calidad leídos con la asignación de su fuente. */
  f: Partial<Record<MappingField, string>>;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  validCoords: boolean;
  geo: ManzanaLookup | null;
  /** Contacto del encuestador según su cédula (solo si algún criterio lo usa). */
  surveyor?: SurveyorInfo | null;
}

/** Encuestador de una encuesta según su cédula: contacto del proyecto, de la base central o no registrado. */
export interface SurveyorInfo {
  cedula: string;
  /** proyecto | central (solo en la base central) | no_registrado */
  where: 'proyecto' | 'central' | 'no_registrado';
  contactId: string | null;
  nombre: string | null;
  estado: string | null;
  tipoContrato: string | null;
}
/** Estados del contacto en el proyecto que cuentan como contrato firmado. */
const SIGNED = new Set(['contrato firmado', 'activo']);
/** Solo los dígitos de la cédula. */
export const cedulaKey = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/**
 * Calidad de las encuestas de la hoja del proyecto. Por ahora: geolocalización contra el DANE. Cada encuesta queda
 * con su resultado por criterio y un estado sugerido para el revisor (nunca se aplica solo).
 */
@Injectable()
export class QualityService {
  private readonly logger = new Logger(QualityService.name);
  private readonly running = new Set<string>();
  /** Proyectos que pidieron evaluar mientras ya se evaluaban: se repite al terminar. */
  private readonly again = new Set<string>();

  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentSheetSync) private readonly sheets: Repository<RecruitmentSheetSync>,
    @InjectRepository(RecruitmentQualityConfig) private readonly configs: Repository<RecruitmentQualityConfig>,
    @InjectRepository(RecruitmentQualityCriterion) private readonly criteria: Repository<RecruitmentQualityCriterion>,
    private readonly ds: DataSource,
    @Optional() private readonly geo?: GeoService,
    @Optional() private readonly smarter?: SmarterSourceService,
    @Optional() private readonly scoring?: ScoringService,
  ) {}

  // ── Configuración ──

  /** Fuentes activas del proyecto y sus campos. */
  async sources(project: RecruitmentProject) {
    const sheet = await this.sheets.findOne({ where: { projectId: project.id } });
    const smarterFields = this.smarter ? await this.smarter.fields(project) : [];
    const smarterState = this.smarter ? await this.smarter.state(project.id) : null;
    const fields: ResponseField[] = [
      ...(sheet?.headers ?? []).map((h) => ({ key: h.letter, label: h.header || `(columna ${h.letter} sin título)`, source: 'hoja' as const })),
      ...smarterFields,
    ];
    const list = [
      ...(sheet
        ? [{ source: 'hoja' as const, label: SOURCE_LABELS.hoja, detail: `Pestaña «${sheet.sheet}»`, rows: sheet.rows, syncedAt: sheet.syncedAt, status: sheet.status, error: sheet.error }]
        : []),
      ...(smarterFields.length
        ? [{ source: 'smarter' as const, label: SOURCE_LABELS.smarter, detail: 'Cuestionario del proyecto', rows: smarterState?.rows ?? 0, syncedAt: smarterState?.syncedAt ?? null, status: 'ok' as const, error: null }]
        : []),
    ];
    return { fields, list, active: list.map((x) => x.source) };
  }

  async config(tenantId: string) {
    const project = await this.project(tenantId);
    const src = await this.sources(project);
    const suggested = this.suggestAll(src.fields, src.active);
    let cfg = await this.configs.findOne({ where: { projectId: project.id } });
    if (!cfg) {
      // Primera vez: solo se propone la asignación de datos. Los criterios los crea el equipo (sin ninguno, nada se marca).
      cfg = await this.configs.save(this.configs.create({ projectId: project.id, mapping: suggested as any }));
    } else {
      // Una fuente nueva arranca con la asignación propuesta.
      const current = this.mappings(cfg.mapping);
      const added = src.active.filter((x) => !current[x]);
      if (added.length || current !== cfg.mapping) {
        for (const x of added) current[x] = suggested[x];
        await this.configs.update({ projectId: project.id }, { mapping: current as any });
      }
      cfg.mapping = current as any;
    }
    const mappings = this.mappings(cfg.mapping);
    const list = await this.criteria.find({ where: { projectId: project.id }, order: { sortOrder: 'ASC', createdAt: 'ASC' } });
    const summary: { suggestion: QualitySuggestion; n: number }[] = await this.ds.query(
      `SELECT r.suggestion, count(*)::int AS n FROM recruitment_quality_results r JOIN recruitment_responses s ON s.id = r.row_id AND s.removed_at IS NULL
        WHERE r.project_id = $1 GROUP BY r.suggestion`,
      [project.id],
    );
    return {
      sources: src.list,
      fields: src.fields,
      mapping: mappings,
      suggestedMapping: suggested,
      mappingFields: MAPPING_FIELDS.map((f) => ({ key: f, label: MAPPING_LABELS[f] })),
      catalog: CRITERIA,
      templates: TEMPLATES.map((t) => ({ ...t, added: t.types.filter((ty) => list.some((c) => c.type === ty)).length })),
      operators: RULE_OPERATORS.map((o) => ({ ...o, allowsRef: REF_OPERATORS.has(o.op) })),
      daneFields: DANE_FIELDS,
      dataFields: DATA_FIELDS,
      criteria: list.map((c) => ({ ...c, label: this.label(c), def: CRITERIA_BY_TYPE.get(c.type) ?? null, missing: this.missingBySource(c.type, mappings, src.active) })),
      summary: Object.fromEntries(summary.map((s) => [s.suggestion, s.n])) as Partial<Record<QualitySuggestion, number>>,
      evaluatedAt: cfg.evaluatedAt,
      running: this.running.has(project.id),
    };
  }

  /** Asigna los datos de la calidad de una fuente (qué campo es la latitud, el estrato, …). */
  async saveMapping(tenantId: string, raw: unknown, rawSource: unknown = 'hoja') {
    const project = await this.project(tenantId);
    if (!isResponseSource(rawSource)) throw new BadRequestException('Fuente no válida');
    const source = rawSource;
    const src = await this.sources(project);
    const keys = new Set(src.fields.filter((f) => f.source === source).map((f) => f.key));
    const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const mapping: QualityMapping = {};
    for (const f of MAPPING_FIELDS) {
      const v = input[f];
      if (v === null || v === undefined || v === '') continue;
      const k = String(v).startsWith('q:') || String(v).startsWith('sys:') ? String(v) : String(v).toUpperCase();
      if (!keys.has(k)) throw new BadRequestException(`El campo ${k} no está en la fuente ${SOURCE_LABELS[source]} (${MAPPING_LABELS[f]})`);
      mapping[f] = k;
    }
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const all = { ...this.mappings(cfg?.mapping), [source]: mapping };
    await this.configs.save(this.configs.create({ projectId: project.id, mapping: all as any }));
    return this.config(tenantId);
  }

  /** Agrega un criterio del catálogo (uno por tipo) o una regla personalizada (con nombre y condiciones). */
  async addCriterion(tenantId: string, body: { type?: unknown; name?: unknown; rule?: unknown; severity?: unknown }) {
    const project = await this.project(tenantId);
    const def = CRITERIA_BY_TYPE.get(String(body?.type));
    if (!def) throw new BadRequestException('Criterio no válido');
    const severity = body.severity === undefined ? def.defaultSeverity : (body.severity as QualitySeverity);
    if (!SEVERITIES.includes(severity)) throw new BadRequestException('Severidad no válida');
    let name: string | null = null;
    let rule: QualityRule | null = null;
    if (def.type === 'regla') {
      name = this.ruleName(body.name);
      rule = await this.validRule(project.id, body.rule);
    } else if (await this.criteria.exists({ where: { projectId: project.id, type: def.type } })) {
      throw new BadRequestException(`El criterio «${def.label}» ya está agregado`);
    }
    const [{ max }] = await this.ds.query(`SELECT coalesce(max(sort_order), -1) AS max FROM recruitment_quality_criteria WHERE project_id = $1`, [project.id]);
    await this.criteria.insert({ projectId: project.id, type: def.type, name, rule, params: this.defaults(def.type), severity, enabled: true, sortOrder: Number(max) + 1 });
    return this.config(tenantId);
  }

  /** Agrega los criterios de una plantilla que aún no estén. */
  async applyTemplate(tenantId: string, key: string) {
    const project = await this.project(tenantId);
    const t = TEMPLATES.find((x) => x.key === key);
    if (!t) throw new NotFoundException('Plantilla no encontrada');
    const have = new Set((await this.criteria.find({ where: { projectId: project.id }, select: { type: true } })).map((c) => c.type));
    const [{ max }] = await this.ds.query(`SELECT coalesce(max(sort_order), -1) AS max FROM recruitment_quality_criteria WHERE project_id = $1`, [project.id]);
    const add = t.types.filter((ty) => !have.has(ty));
    if (add.length) {
      await this.criteria.insert(
        add.map((ty, i) => ({ projectId: project.id, type: ty, params: this.defaults(ty), severity: CRITERIA_BY_TYPE.get(ty)!.defaultSeverity, enabled: true, sortOrder: Number(max) + 1 + i })),
      );
    }
    return this.config(tenantId);
  }

  async updateCriterion(tenantId: string, id: string, body: { params?: unknown; severity?: unknown; enabled?: unknown; name?: unknown; rule?: unknown }) {
    const project = await this.project(tenantId);
    const c = await this.criteria.findOne({ where: { id, projectId: project.id } });
    if (!c) throw new NotFoundException('Criterio no encontrado');
    const def = CRITERIA_BY_TYPE.get(c.type)!;
    const patch: Partial<RecruitmentQualityCriterion> = {};
    if (body.severity !== undefined) {
      if (!SEVERITIES.includes(body.severity as QualitySeverity)) throw new BadRequestException('Severidad no válida');
      patch.severity = body.severity as QualitySeverity;
    }
    if (body.enabled !== undefined) patch.enabled = body.enabled === true;
    if (c.type === 'regla') {
      if (body.name !== undefined) patch.name = this.ruleName(body.name);
      if (body.rule !== undefined) patch.rule = await this.validRule(project.id, body.rule);
    }
    if (body.params && typeof body.params === 'object') {
      const params = { ...c.params };
      for (const p of def.params) {
        const v = Number((body.params as Record<string, unknown>)[p.key]);
        if ((body.params as Record<string, unknown>)[p.key] === undefined) continue;
        if (!Number.isFinite(v) || v < p.min || v > p.max) throw new BadRequestException(`${p.label}: entre ${p.min} y ${p.max}`);
        params[p.key] = v;
      }
      patch.params = params;
    }
    await this.criteria.update({ id: c.id }, patch);
    return this.config(tenantId);
  }

  async removeCriterion(tenantId: string, id: string) {
    const project = await this.project(tenantId);
    await this.criteria.delete({ id, projectId: project.id });
    return this.config(tenantId);
  }

  // ── Evaluación ──

  evaluateInBackground(tenantId: string) {
    this.evaluate(tenantId).catch((err) => this.logger.warn(`Calidad del proyecto ${tenantId}: ${(err as Error)?.message || err}`));
  }

  /** Evalúa todas las encuestas de la hoja con los criterios activos. Devuelve cuántas evaluó. */
  async evaluate(tenantId: string): Promise<number> {
    const project = await this.project(tenantId);
    if (this.running.has(project.id)) {
      this.again.add(project.id);
      return 0;
    }
    this.running.add(project.id);
    try {
      const cfg = await this.configs.findOne({ where: { projectId: project.id } });
      if (!cfg) return 0;
      const active = (await this.criteria.find({ where: { projectId: project.id, enabled: true }, order: { sortOrder: 'ASC' } })).filter((c) => CRITERIA_BY_TYPE.has(c.type));
      const mappings = this.mappings(cfg.mapping);
      const rows = await this.evalRows(project.id, mappings);
      const radius = Math.max(50, ...active.filter((c) => c.type === 'geo_cobertura').map((c) => Number(c.params.maxM ?? 50)));
      await this.attachGeo(project.id, rows, radius);
      if (active.some((c) => c.type === 'encuestador_registrado')) {
        const found = await this.surveyors(project, rows.map((r) => r.f.encuestador));
        for (const r of rows) r.surveyor = found.get(cedulaKey(r.f.encuestador)) ?? null;
      }
      // Cédula del encuestador y fecha de cada encuesta (para el estado de las personas en la red).
      const meta = rows.map((r) => ({ id: r.id, doc: cedulaKey(r.f.encuestador) || null, at: (() => { const t = parseSheetDate(r.f.fecha); return t === null ? null : new Date(t).toISOString(); })() }));
      for (let i = 0; i < meta.length; i += 1000) {
        await this.ds.query(
          `UPDATE recruitment_responses s SET surveyor_doc = v.doc, submitted_at = v.at
             FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, doc text, at timestamptz)
            WHERE s.id = v.id AND (s.surveyor_doc IS DISTINCT FROM v.doc OR s.submitted_at IS DISTINCT FROM v.at)`,
          [JSON.stringify(meta.slice(i, i + 1000))],
        );
      }
      const scored = await this.applyValidation(project.id, this.score(rows, active, mappings));
      const quotas = await this.quotaStates(project.id, rows, scored, cfg.quotaCount ?? 'valida');
      const results = scored.map((r) => ({ ...r, quotas: quotas.get(r.row_id) ?? {} }));
      for (let i = 0; i < results.length; i += 1000) {
        await this.ds.query(
          `INSERT INTO recruitment_quality_results (row_id, project_id, outcomes, suggestion, localizacion, fallas, alertas, quotas, evaluated_at)
           SELECT v.row_id, $1, v.outcomes, v.suggestion, v.localizacion, v.fallas, v.alertas, v.quotas, now()
             FROM jsonb_to_recordset($2::jsonb) AS v(row_id uuid, outcomes jsonb, suggestion text, localizacion text, fallas int, alertas int, quotas jsonb)
           ON CONFLICT (row_id) DO UPDATE SET outcomes = EXCLUDED.outcomes, suggestion = EXCLUDED.suggestion, localizacion = EXCLUDED.localizacion,
             fallas = EXCLUDED.fallas, alertas = EXCLUDED.alertas, quotas = EXCLUDED.quotas, evaluated_at = now()`,
          [project.id, JSON.stringify(results.slice(i, i + 1000))],
        );
      }
      await this.ds.query(
        `DELETE FROM recruitment_quality_results r WHERE r.project_id = $1
           AND NOT EXISTS (SELECT 1 FROM recruitment_responses s WHERE s.id = r.row_id AND s.removed_at IS NULL)`,
        [project.id],
      );
      await this.configs.update({ projectId: project.id }, { evaluatedAt: new Date() });
      // Con la calidad, la revisión y los segmentos al día: el score de los encuestadores (y el de la red).
      this.scoring?.computeInBackground(project.id);
      return rows.length;
    } finally {
      this.running.delete(project.id);
      if (this.again.delete(project.id)) this.evaluateInBackground(tenantId);
    }
  }

  /** Encuestas del proyecto listas para evaluar (con los datos de la calidad y la ubicación reasignada, si tiene). */
  private async evalRows(projectId: string, mappings: QualityMappings): Promise<EvalRow[]> {
    const raw: { id: string; source: ResponseSource; row_number: number | null; values: Record<string, string> }[] = await this.ds.query(
      `SELECT id, source, row_number, "values" FROM recruitment_responses WHERE project_id = $1 AND removed_at IS NULL ORDER BY source, row_number NULLS LAST, "values" ->> 'sys:fecha', id`,
      [projectId],
    );
    // Ubicaciones reasignadas a mano: reemplazan las de la fuente (y su precisión de GPS ya no aplica).
    const moved = new Map<string, { lat: number; lng: number }>(
      (await this.ds.query(`SELECT row_id, lat, lng FROM recruitment_response_locations WHERE project_id = $1`, [projectId])).map((l: any) => [l.row_id, { lat: Number(l.lat), lng: Number(l.lng) }]),
    );
    const rows: EvalRow[] = raw.map((r, i) => {
      const m = mappings[r.source] ?? {};
      const f = Object.fromEntries(MAPPING_FIELDS.filter((k) => m[k]).map((k) => [k, r.values[m[k] as string] ?? ''])) as EvalRow['f'];
      const mv = moved.get(r.id);
      if (mv) {
        f.lat = String(mv.lat);
        f.lng = String(mv.lng);
        f.accuracy = '';
      }
      const lat = num(f.lat);
      const lng = num(f.lng);
      const validCoords =
        lat !== null && lng !== null && lat >= COLOMBIA.minLat && lat <= COLOMBIA.maxLat && lng >= COLOMBIA.minLng && lng <= COLOMBIA.maxLng && !(lat === 0 && lng === 0);
      return { id: r.id, source: r.source, rowNumber: r.row_number ?? i + 1, values: r.values, f, lat, lng, accuracy: num(f.accuracy), validCoords, geo: null };
    });
    return rows;
  }

  /**
   * Reevalúa una sola encuesta (p. ej. al reasignar su ubicación). Sus criterios se calculan con el resto de encuestas
   * como contexto (saturación, coordenadas repetidas, tiempo entre encuestas), pero solo se guarda su resultado; para
   * su estado en los segmentos, las demás conservan su sugerencia guardada.
   */
  async evaluateOne(tenantId: string, rowId: string) {
    const project = await this.project(tenantId);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    if (!cfg) return null;
    // Una evaluación completa en curso pudo leer la ubicación anterior: que vuelva a correr al terminar.
    if (this.running.has(project.id)) this.again.add(project.id);
    const active = (await this.criteria.find({ where: { projectId: project.id, enabled: true }, order: { sortOrder: 'ASC' } })).filter((c) => CRITERIA_BY_TYPE.has(c.type));
    const mappings = this.mappings(cfg.mapping);
    const rows = await this.evalRows(project.id, mappings);
    const target = rows.find((r) => r.id === rowId);
    if (!target) throw new NotFoundException('Encuesta no encontrada');
    const radius = Math.max(50, ...active.filter((c) => c.type === 'geo_cobertura').map((c) => Number(c.params.maxM ?? 50)));
    await this.attachGeo(project.id, rows, radius);
    if (active.some((c) => c.type === 'encuestador_registrado')) {
      target.surveyor = (await this.surveyors(project, [target.f.encuestador])).get(cedulaKey(target.f.encuestador)) ?? null;
    }
    const scored = this.score(rows, active, mappings);
    const [mine] = await this.applyValidation(project.id, [scored.find((r) => r.row_id === rowId)!], rowId);
    const saved = new Map<string, QualitySuggestion>(
      (await this.ds.query(`SELECT row_id, suggestion FROM recruitment_quality_results WHERE project_id = $1`, [project.id])).map((r: any) => [r.row_id, r.suggestion]),
    );
    const forQuotas = scored.map((r) => (r.row_id === rowId ? mine : { ...r, suggestion: saved.get(r.row_id) ?? r.suggestion }));
    const quotas = (await this.quotaStates(project.id, rows, forQuotas, cfg.quotaCount ?? 'valida')).get(rowId) ?? {};
    const result = { ...mine, quotas };
    await this.ds.query(
      `INSERT INTO recruitment_quality_results (row_id, project_id, outcomes, suggestion, localizacion, fallas, alertas, quotas, evaluated_at)
       SELECT v.row_id, $1, v.outcomes, v.suggestion, v.localizacion, v.fallas, v.alertas, v.quotas, now()
         FROM jsonb_to_recordset($2::jsonb) AS v(row_id uuid, outcomes jsonb, suggestion text, localizacion text, fallas int, alertas int, quotas jsonb)
       ON CONFLICT (row_id) DO UPDATE SET outcomes = EXCLUDED.outcomes, suggestion = EXCLUDED.suggestion, localizacion = EXCLUDED.localizacion,
         fallas = EXCLUDED.fallas, alertas = EXCLUDED.alertas, quotas = EXCLUDED.quotas, evaluated_at = now()`,
      [project.id, JSON.stringify([result])],
    );
    return { suggestion: result.suggestion, fallas: result.fallas, alertas: result.alertas };
  }

  /**
   * Encuestas de la hoja con sus marcas de calidad y el estado del revisor, filtradas y paginadas. Es la lista de
   * trabajo de la sección Encuestas.
   */
  async worklist(tenantId: string, opts: WorklistFilter & { page?: number; pageSize?: number }) {
    const project = await this.project(tenantId);
    const src = await this.sources(project);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const mappings = this.mappings(cfg?.mapping);
    const size = Math.min(Math.max(Number(opts.pageSize) || 50, 10), 200);
    const page = Math.max(1, Number(opts.page) || 1);
    const { where, params } = this.filterSql(project.id, opts, mappings);
    const [{ n }] = await this.ds.query(
      `SELECT count(*)::int AS n FROM recruitment_responses s
         LEFT JOIN recruitment_quality_results r ON r.row_id = s.id LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id WHERE ${where}`,
      params,
    );
    const rows: any[] = await this.ds.query(
      `SELECT s.id, s.source, s.source_key, s.row_number, s."values", r.quotas, r.outcomes, r.suggestion, r.fallas, r.alertas, g.lookup,
              v.estado AS review_estado, v.note AS review_note, v.reviewed_by_name, v.reviewed_at,
              l.lat AS loc_lat, l.lng AS loc_lng, l.original_lat, l.original_lng, l.reference AS loc_reference, l.set_by_name AS loc_by, l.set_at AS loc_at,
              va.status AS val_status, va.channel AS val_channel, va.attempts AS val_attempts, va.sent_at AS val_sent_at, va.answered_at AS val_answered_at,
              va.result_by_name AS val_by, va.result_source AS val_source, va.note AS val_note, va.phone AS val_phone, va.conversation_id AS val_conversation
         FROM recruitment_responses s
         LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
         LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
         LEFT JOIN recruitment_response_geo g ON g.row_id = s.id
         LEFT JOIN recruitment_response_locations l ON l.row_id = s.id
         LEFT JOIN recruitment_validations va ON va.row_id = s.id
        WHERE ${where}
        ORDER BY s.source, s.row_number NULLS LAST, s."values" ->> 'sys:fecha', s.id
        LIMIT ${size} OFFSET ${(page - 1) * size}`,
      params,
    );
    const counts: any[] = await this.ds.query(
      `SELECT s.source, r.suggestion, v.estado, count(*)::int AS n FROM recruitment_responses s
         LEFT JOIN recruitment_quality_results r ON r.row_id = s.id LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
        WHERE s.project_id = $1 AND s.removed_at IS NULL GROUP BY 1, 2, 3`,
      [project.id],
    );
    const sum = (f: (c: any) => boolean) => counts.filter(f).reduce((a, c) => a + c.n, 0);
    // Las mismas cifras, solo de las encuestas que cumplen el filtro.
    const fc: { suggestion: string | null; estado: string | null; n: number }[] = await this.ds.query(
      `SELECT r.suggestion, v.estado, count(*)::int AS n FROM recruitment_responses s
         LEFT JOIN recruitment_quality_results r ON r.row_id = s.id LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
        WHERE ${where} GROUP BY 1, 2`,
      params,
    );
    const fsum = (f: (c: { suggestion: string | null; estado: string | null }) => boolean) => fc.filter(f).reduce((a, c) => a + c.n, 0);
    const criteria = await this.criteria.find({ where: { projectId: project.id, enabled: true }, order: { sortOrder: 'ASC', createdAt: 'ASC' } });
    const pick = (source: ResponseSource, v: Record<string, string>, f: MappingField) => {
      const k = mappings[source]?.[f];
      return k ? (v[k] ?? null) : null;
    };
    const live = await this.ds.query(`SELECT source, count(*)::int AS n FROM recruitment_responses WHERE project_id = $1 AND removed_at IS NULL GROUP BY 1`, [project.id]);
    const vcounts: { status: string; n: number }[] = await this.ds
      .query(`SELECT status, count(*)::int AS n FROM recruitment_validations WHERE project_id = $1 GROUP BY 1`, [project.id])
      .catch(() => []);
    const surveyors = await this.surveyors(project, rows.map((r) => pick(r.source, r.values, 'encuestador')));
    return {
      sources: src.list.map((x) => ({ ...x, rows: live.find((l: any) => l.source === x.source)?.n ?? 0 })),
      fields: src.fields,
      criteria: criteria.map((c) => ({ id: c.id, type: c.type, label: this.label(c), severity: c.severity })),
      counts: {
        suggestion: Object.fromEntries(SUGGESTIONS.map((k) => [k, sum((c) => c.suggestion === k)])) as Record<QualitySuggestion, number>,
        review: { pendiente: sum((c) => !c.estado), aprobada: sum((c) => c.estado === 'aprobada'), anulada: sum((c) => c.estado === 'anulada') },
        source: Object.fromEntries(RESPONSE_SOURCES.map((k) => [k, sum((c) => c.source === k)])) as Record<ResponseSource, number>,
        validation: Object.fromEntries(vcounts.map((c) => [c.status, c.n])) as Record<string, number>,
      },
      filtered: {
        suggestion: Object.fromEntries(SUGGESTIONS.map((k) => [k, fsum((c) => c.suggestion === k)])) as Record<QualitySuggestion, number>,
        review: { pendiente: fsum((c) => !c.estado), aprobada: fsum((c) => c.estado === 'aprobada'), anulada: fsum((c) => c.estado === 'anulada') },
      },
      evaluatedAt: cfg?.evaluatedAt ?? null,
      running: this.running.has(project.id),
      total: n,
      page,
      pageSize: size,
      rows: rows.map((r) => ({
        id: r.id as string,
        source: r.source as ResponseSource,
        sourceKey: r.source_key as string,
        rowNumber: (r.row_number ?? null) as number | null,
        values: r.values as Record<string, string>,
        fecha: pick(r.source, r.values, 'fecha'),
        encuestador: pick(r.source, r.values, 'encuestador'),
        surveyor: surveyors.get(cedulaKey(pick(r.source, r.values, 'encuestador'))) ?? null,
        municipio: pick(r.source, r.values, 'municipio'),
        estrato: pick(r.source, r.values, 'estrato'),
        lat: r.loc_lat != null ? String(r.loc_lat) : pick(r.source, r.values, 'lat'),
        lng: r.loc_lng != null ? String(r.loc_lng) : pick(r.source, r.values, 'lng'),
        relocated: relocated(r),
        validation: validationOf(r),
        geo: r.lookup
          ? {
              match: r.lookup.matchTipo,
              distanciaM: r.lookup.distanciaM,
              municipio: r.lookup.manzana?.municipioNombre ?? null,
              comuna: r.lookup.manzana?.comuna ?? null,
              estrato: r.lookup.estrato?.predominante ?? null,
              estratoPct: r.lookup.estrato?.pctPredominante ?? null,
              manzana: r.lookup.manzana?.codigo ?? null,
              hogares: r.lookup.vivienda?.hogares ?? null,
            }
          : null,
        outcomes: (r.outcomes ?? {}) as Record<string, { outcome: QualityOutcome; detail: string }>,
        suggestion: (r.suggestion ?? null) as QualitySuggestion | null,
        fallas: r.fallas ?? 0,
        alertas: r.alertas ?? 0,
        review: r.review_estado ? { estado: r.review_estado as ReviewEstado, note: r.review_note, by: r.reviewed_by_name, at: r.reviewed_at } : null,
        quotas: (r.quotas ?? {}) as Record<string, 'cuenta' | 'sobrecuota' | 'revision' | 'no_valida'>,
      })),
    };
  }

  /**
   * Estado final del revisor para varias encuestas: las indicadas (rowIds) o todas las que cumplan el filtro.
   * estado null quita la revisión. Devuelve cuántas cambió.
   */
  async review(tenantId: string, body: { rowIds?: unknown; filter?: WorklistFilter; estado?: unknown; note?: unknown }, user: { id?: string; name?: string } = {}) {
    const project = await this.project(tenantId);
    const estado = body.estado === null ? null : (body.estado as ReviewEstado);
    if (estado !== null && !REVIEW_ESTADOS.includes(estado)) throw new BadRequestException('Estado no válido: aprobada o anulada');
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 2000) : null;
    let ids: string[];
    if (Array.isArray(body.rowIds)) {
      ids = body.rowIds.map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
      if (!ids.length) throw new BadRequestException('Indica las encuestas');
      if (ids.length > 1000) throw new BadRequestException('Máximo 1000 encuestas por vez');
      const ok: { id: string }[] = await this.ds.query(`SELECT id FROM recruitment_responses WHERE project_id = $1 AND removed_at IS NULL AND id = ANY($2::uuid[])`, [project.id, ids]);
      ids = ok.map((r) => r.id);
    } else if (body.filter && typeof body.filter === 'object') {
      const cfgF = await this.configs.findOne({ where: { projectId: project.id } });
      const { where, params } = this.filterSql(project.id, body.filter, this.mappings(cfgF?.mapping));
      const found: { id: string }[] = await this.ds.query(
        `SELECT s.id FROM recruitment_responses s LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
           LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id WHERE ${where}`,
        params,
      );
      ids = found.map((r) => r.id);
    } else throw new BadRequestException('Indica las encuestas o un filtro');
    if (!ids.length) return { updated: 0 };
    if (estado === null) {
      await this.ds.query(`DELETE FROM recruitment_response_reviews WHERE project_id = $1 AND row_id = ANY($2::uuid[])`, [project.id, ids]);
    } else {
      await this.ds.query(
        `INSERT INTO recruitment_response_reviews (row_id, project_id, estado, note, reviewed_by, reviewed_by_name, reviewed_at)
         SELECT unnest($2::uuid[]), $1, $3, $4, $5, $6, now()
         ON CONFLICT (row_id) DO UPDATE SET estado = EXCLUDED.estado, note = coalesce(EXCLUDED.note, recruitment_response_reviews.note),
           reviewed_by = EXCLUDED.reviewed_by, reviewed_by_name = EXCLUDED.reviewed_by_name, reviewed_at = now()`,
        [project.id, ids, estado, note, user.id && /^[0-9a-f-]{36}$/i.test(user.id) ? user.id : null, user.name?.slice(0, 200) ?? null],
      );
    }
    // La validez del revisor cambia qué encuestas cuentan en los segmentos.
    this.evaluateInBackground(tenantId);
    return { updated: ids.length };
  }

  /**
   * Encuestas hechas por un contacto (por su cédula, o la de su contacto en la base central), con calidad, revisión y
   * segmentos. Para el detalle del contacto en las cuentas de reclutamiento.
   */
  async contactResponses(tenantId: string, recordId: string) {
    const empty = { cedula: null, total: 0, rows: [], criteria: [], quotas: [], filtered: null };
    // Una consulta: la cédula del contacto (o de su persona central), el proyecto y su asignación de campos.
    const [c]: { doc: string | null; master_doc: string | null; project_id: string | null; mapping: unknown }[] = await this.ds.query(
      `SELECT c.document_number AS doc, m.document_number AS master_doc, p.id AS project_id, cfg.mapping
         FROM clients c
         LEFT JOIN clients m ON m.id = c.master_record_id
         LEFT JOIN recruitment_project p ON p.tenant_id = c.tenant_id
         LEFT JOIN recruitment_quality_config cfg ON cfg.project_id = p.id
        WHERE c.id = $1 AND c.tenant_id = $2 AND c.deleted_at IS NULL`,
      [recordId, tenantId],
    );
    if (!c) throw new NotFoundException('Contacto no encontrado');
    const cedula = cedulaKey(c.doc) || cedulaKey(c.master_doc);
    if (!c.project_id || !cedula) return empty;
    const mappings = this.mappings(c.mapping);
    const pick = (source: ResponseSource, v: Record<string, string>, f: MappingField) => {
      const k = mappings[source]?.[f];
      return k ? (v[k] ?? null) : null;
    };
    // En paralelo: sus encuestas (por la cédula guardada en cada una, con índice), los criterios y los segmentos.
    const [rows, criteria, quotas]: [any[], RecruitmentQualityCriterion[], { id: string; name: string }[]] = await Promise.all([
      this.ds.query(
        `SELECT s.id, s.source, s.source_key, s.row_number, s."values", r.quotas, r.outcomes, r.suggestion, r.fallas, r.alertas,
                v.estado AS review_estado, v.note AS review_note, v.reviewed_by_name, v.reviewed_at, count(*) OVER () AS total,
                l.lat AS loc_lat, l.lng AS loc_lng, l.original_lat, l.original_lng, l.reference AS loc_reference, l.set_by_name AS loc_by, l.set_at AS loc_at
           FROM recruitment_responses s
           LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
           LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
           LEFT JOIN recruitment_response_locations l ON l.row_id = s.id
          WHERE s.project_id = $1 AND s.removed_at IS NULL AND s.surveyor_doc = $2
          ORDER BY s.submitted_at NULLS LAST, s.row_number
          LIMIT 500`,
        [c.project_id, cedula],
      ),
      this.criteria.find({ where: { projectId: c.project_id, enabled: true }, order: { sortOrder: 'ASC', createdAt: 'ASC' } }),
      this.ds.query(`SELECT id, name FROM recruitment_quotas WHERE project_id = $1 ORDER BY sort_order`, [c.project_id]),
    ]);
    const count = (f: (r: any) => boolean) => rows.filter(f).length;
    return {
      cedula,
      total: rows.length ? Number(rows[0].total) : 0,
      filtered: {
        suggestion: Object.fromEntries(SUGGESTIONS.map((k) => [k, count((r) => r.suggestion === k)])) as Record<QualitySuggestion, number>,
        review: { pendiente: count((r) => !r.review_estado), aprobada: count((r) => r.review_estado === 'aprobada'), anulada: count((r) => r.review_estado === 'anulada') },
      },
      criteria: criteria.map((k) => ({ id: k.id, type: k.type, label: this.label(k), severity: k.severity })),
      quotas,
      rows: rows.map((r) => ({
        id: r.id as string,
        source: r.source as ResponseSource,
        sourceKey: r.source_key as string,
        rowNumber: (r.row_number ?? null) as number | null,
        values: r.values as Record<string, string>,
        fecha: pick(r.source, r.values, 'fecha'),
        encuestador: pick(r.source, r.values, 'encuestador'),
        surveyor: null,
        municipio: pick(r.source, r.values, 'municipio'),
        estrato: pick(r.source, r.values, 'estrato'),
        lat: r.loc_lat != null ? String(r.loc_lat) : pick(r.source, r.values, 'lat'),
        lng: r.loc_lng != null ? String(r.loc_lng) : pick(r.source, r.values, 'lng'),
        relocated: relocated(r),
        geo: null,
        outcomes: (r.outcomes ?? {}) as Record<string, { outcome: QualityOutcome; detail: string }>,
        suggestion: (r.suggestion ?? null) as QualitySuggestion | null,
        fallas: r.fallas ?? 0,
        alertas: r.alertas ?? 0,
        review: r.review_estado ? { estado: r.review_estado as ReviewEstado, note: r.review_note, by: r.reviewed_by_name, at: r.reviewed_at } : null,
        quotas: (r.quotas ?? {}) as Record<string, 'cuenta' | 'sobrecuota' | 'revision' | 'no_valida'>,
      })),
    };
  }

  /** Por encuestador: encuestas y cuántas quedaron para anular, revisar o aprobar. */
  async bySurveyor(tenantId: string) {
    const project = await this.project(tenantId);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const m = this.mappings(cfg?.mapping);
    const col = { hoja: m.hoja?.encuestador ?? null, smarter: m.smarter?.encuestador ?? null };
    if (!col.hoja && !col.smarter) return { column: null, rows: [] };
    const rows = await this.ds.query(
      `SELECT coalesce(nullif(trim(CASE s.source WHEN 'hoja' THEN s."values" ->> $2 WHEN 'smarter' THEN s."values" ->> $3 END), ''), '(sin dato)') AS encuestador, count(*)::int AS encuestas,
              count(*) FILTER (WHERE r.suggestion = 'anulada')::int AS anuladas,
              count(*) FILTER (WHERE r.suggestion = 'revisar')::int AS revisar,
              count(*) FILTER (WHERE r.suggestion = 'aprobada')::int AS aprobadas
         FROM recruitment_responses s LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
        WHERE s.project_id = $1 AND s.removed_at IS NULL
        GROUP BY 1 ORDER BY (count(*) FILTER (WHERE r.suggestion = 'anulada'))::float / count(*) DESC, 2 DESC`,
      [project.id, col.hoja ?? '', col.smarter ?? ''],
    );
    return { column: col, rows };
  }

  // ── Internos ──

  /**
   * Contactos de los encuestadores por cédula (solo dígitos): primero los del proyecto; si no, los de la base
   * central de la organización.
   */
  async surveyors(project: RecruitmentProject, raw: unknown[]): Promise<Map<string, SurveyorInfo>> {
    const docs = [...new Set(raw.map(cedulaKey).filter(Boolean))];
    const out = new Map<string, SurveyorInfo>();
    if (!docs.length) return out;
    const tenants = [project.tenantId, project.organizationTenantId].filter(Boolean) as string[];
    const found: { d: string; tenant_id: string; id: string; name: string | null; estado: string | null; tipo: string | null }[] = await this.ds.query(
      `SELECT regexp_replace(c.document_number, '\\D', '', 'g') AS d, c.tenant_id, c.id,
              coalesce(nullif(trim(c.full_name), ''), nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')) AS name,
              c.custom_data ->> 'estado_proyecto' AS estado, c.custom_data ->> 'tipo_contrato' AS tipo
         FROM clients c
        WHERE c.deleted_at IS NULL AND c.tenant_id = ANY($1::uuid[]) AND c.document_number IS NOT NULL
          AND regexp_replace(c.document_number, '\\D', '', 'g') = ANY($2::text[])`,
      [tenants, docs],
    );
    for (const d of docs) {
      const mine = found.find((f) => f.d === d && f.tenant_id === project.tenantId);
      const central = found.find((f) => f.d === d && f.tenant_id !== project.tenantId);
      const hit = mine ?? central;
      out.set(d, {
        cedula: d,
        where: mine ? 'proyecto' : central ? 'central' : 'no_registrado',
        contactId: hit?.id ?? null,
        nombre: hit?.name ?? null,
        estado: mine?.estado ?? null,
        tipoContrato: mine?.tipo ?? null,
      });
    }
    return out;
  }

  /** Ids de las encuestas del proyecto que cumplen el filtro de la lista. */
  async filteredRowIds(projectId: string, filter: WorklistFilter, limit = 5000): Promise<string[]> {
    const cfg = await this.configs.findOne({ where: { projectId } });
    const { where, params } = this.filterSql(projectId, filter ?? {}, this.mappings(cfg?.mapping));
    const rows: { id: string }[] = await this.ds.query(
      `SELECT s.id FROM recruitment_responses s LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
         LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id WHERE ${where} ORDER BY s.created_at LIMIT ${Math.max(1, Math.min(limit, 20000))}`,
      params,
    );
    return rows.map((r) => r.id);
  }

  /**
   * Validación telefónica: si la encuesta tiene resultado y la configuración le da un efecto, ese efecto es la
   * sugerencia (no es un criterio: no falla ni bloquea; sin resultado no cambia nada).
   */
  private async applyValidation<T extends { row_id: string; suggestion: QualitySuggestion }>(projectId: string, scored: T[], only?: string): Promise<T[]> {
    const [cfg] = await this.ds.query(`SELECT effects FROM recruitment_validation_config WHERE project_id = $1 AND enabled`, [projectId]).catch(() => []);
    const effects: Record<string, QualitySuggestion | null> = cfg?.effects ?? {};
    if (!Object.values(effects).some(Boolean)) return scored;
    const done: { row_id: string; status: string }[] = await this.ds.query(
      `SELECT row_id, status FROM recruitment_validations WHERE project_id = $1 AND status = ANY($2::text[]) ${only ? 'AND row_id = $3' : ''}`,
      only ? [projectId, Object.keys(effects), only] : [projectId, Object.keys(effects)],
    );
    const byRow = new Map(done.map((d) => [d.row_id, effects[d.status]]));
    return scored.map((r) => {
      const e = byRow.get(r.row_id);
      return e && SUGGESTIONS.includes(e) ? { ...r, suggestion: e } : r;
    });
  }

  // ── Ubicación reasignada a mano ──

  /** Encuesta del proyecto con sus coordenadas de la fuente (y la reasignada, si tiene). */
  private async locationRow(projectId: string, rowId: string) {
    const [r] = await this.ds.query(
      `SELECT s.id, s.source, s."values", l.lat AS loc_lat, l.lng AS loc_lng FROM recruitment_responses s
         LEFT JOIN recruitment_response_locations l ON l.row_id = s.id
        WHERE s.project_id = $1 AND s.id = $2 AND s.removed_at IS NULL`,
      [projectId, rowId],
    );
    if (!r) throw new NotFoundException('Encuesta no encontrada');
    return r as { id: string; source: ResponseSource; values: Record<string, string>; loc_lat: number | null; loc_lng: number | null };
  }

  /** Reasigna la ubicación de una encuesta (proceso manual: el revisor ubica el punto en el mapa) y reevalúa. */
  async setLocation(tenantId: string, rowId: string, body: { lat?: unknown; lng?: unknown; reference?: unknown }, user: { id?: string; name?: string } = {}) {
    const project = await this.project(tenantId);
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < COLOMBIA.minLat || lat > COLOMBIA.maxLat || lng < COLOMBIA.minLng || lng > COLOMBIA.maxLng) {
      throw new BadRequestException('La ubicación debe estar dentro de Colombia');
    }
    const row = await this.locationRow(project.id, rowId);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const m = this.mappings(cfg?.mapping)[row.source] ?? {};
    const reference = typeof body.reference === 'string' && body.reference.trim() ? body.reference.trim().slice(0, 500) : null;
    const round = (v: number) => Math.round(v * 1e7) / 1e7;
    await this.ds.query(
      `INSERT INTO recruitment_response_locations (row_id, project_id, lat, lng, original_lat, original_lng, reference, set_by, set_by_name, set_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (row_id) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, reference = EXCLUDED.reference,
         set_by = EXCLUDED.set_by, set_by_name = EXCLUDED.set_by_name, set_at = now()`,
      [
        row.id,
        project.id,
        round(lat),
        round(lng),
        m.lat ? (row.values[m.lat] ?? null) : null,
        m.lng ? (row.values[m.lng] ?? null) : null,
        reference,
        user.id && /^[0-9a-f-]{36}$/i.test(user.id) ? user.id : null,
        user.name?.slice(0, 200) ?? null,
      ],
    );
    // Solo esta encuesta se vuelve a evaluar.
    const evaluation = await this.evaluateOne(tenantId, row.id);
    return { ok: true, lat: round(lat), lng: round(lng), evaluation };
  }

  /** Vuelve a la ubicación de la fuente. */
  async clearLocation(tenantId: string, rowId: string) {
    const project = await this.project(tenantId);
    await this.locationRow(project.id, rowId);
    await this.ds.query(`DELETE FROM recruitment_response_locations WHERE project_id = $1 AND row_id = $2`, [project.id, rowId]);
    const evaluation = await this.evaluateOne(tenantId, rowId);
    return { ok: true, evaluation };
  }

  /**
   * Para ubicar a mano: otras encuestas del proyecto con el mismo valor en el campo de referencia (p. ej. el mismo
   * barrio) y en el mismo municipio declarado, con sus coordenadas. Sirven de guía en el mapa.
   */
  async locationContext(tenantId: string, rowId: string, field: string) {
    const project = await this.project(tenantId);
    const row = await this.locationRow(project.id, rowId);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const m = this.mappings(cfg?.mapping)[row.source] ?? {};
    const value = (row.values[field] ?? '').trim();
    if (!field || !value) return { value: '', municipio: m.municipio ? (row.values[m.municipio] ?? null) : null, others: [] };
    const muni = m.municipio ? (row.values[m.municipio] ?? '').trim() : '';
    const others: any[] = await this.ds.query(
      `SELECT s.id, s.row_number, coalesce(l.lat::text, s."values" ->> $5) AS lat, coalesce(l.lng::text, s."values" ->> $6) AS lng, l.row_id IS NOT NULL AS relocated
         FROM recruitment_responses s LEFT JOIN recruitment_response_locations l ON l.row_id = s.id
        WHERE s.project_id = $1 AND s.source = $2 AND s.removed_at IS NULL AND s.id <> $3
          AND lower(trim(s."values" ->> $4)) = lower($7)
          AND ($8 = '' OR lower(trim(s."values" ->> $9)) = lower($8))
        LIMIT 300`,
      [project.id, row.source, row.id, field, m.lat ?? '', m.lng ?? '', value, muni, m.municipio ?? ''],
    );
    const pts = others
      .map((o) => ({ id: o.id as string, rowNumber: o.row_number as number | null, lat: num(o.lat), lng: num(o.lng), relocated: !!o.relocated }))
      .filter((o) => o.lat !== null && o.lng !== null && o.lat >= COLOMBIA.minLat && o.lat <= COLOMBIA.maxLat && o.lng >= COLOMBIA.minLng && o.lng <= COLOMBIA.maxLng);
    return { value, municipio: muni || null, others: pts };
  }

  private async project(tenantId: string) {
    const p = await this.projects.findOne({ where: { tenantId } });
    if (!p) throw new NotFoundException('La cuenta no tiene proyecto');
    return p;
  }

  private label(c: { type: string; name: string | null }) {
    return c.name || CRITERIA_BY_TYPE.get(c.type)?.label || c.type;
  }

  private ruleName(v: unknown) {
    const name = typeof v === 'string' ? v.trim().slice(0, 120) : '';
    if (!name) throw new BadRequestException('La regla necesita un nombre');
    return name;
  }

  /** Valida condiciones (reglas de calidad y cuotas) contra los campos de las fuentes del proyecto. */
  async validRule(projectId: string, raw: unknown): Promise<QualityRule> {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const match = r.match === 'any' ? 'any' : 'all';
    const list = Array.isArray(r.conditions) ? r.conditions : [];
    if (!list.length) throw new BadRequestException('La regla necesita al menos una condición');
    if (list.length > MAX_RULE_CONDITIONS) throw new BadRequestException(`Máximo ${MAX_RULE_CONDITIONS} condiciones`);
    const project = await this.projects.findOneByOrFail({ id: projectId });
    const fields = (await this.sources(project)).fields;
    const keys = new Set(fields.map((f) => f.key));
    const field = (raw: unknown) => {
      const v = String(raw ?? '').trim();
      return /^(dane|dato|q|sys):/i.test(v) ? (/^(dane|dato):/i.test(v) ? v.toLowerCase() : v) : v.toUpperCase();
    };
    const known = (f: string) => keys.has(f) || DANE_FIELD_KEYS.has(f) || DATA_FIELD_KEYS.has(f);
    const conditions: RuleCondition[] = list.map((x: any, i: number) => {
      const column = field(x?.column);
      const op = OPS.get(String(x?.op));
      if (!known(column)) throw new BadRequestException(`Condición ${i + 1}: ${/^(dane|dato):/.test(column) ? `el dato ${column} no existe` : `el campo ${column || '(vacío)'} no está en las fuentes del proyecto`}`);
      if (!op) throw new BadRequestException(`Condición ${i + 1}: operador no válido`);
      if (!op.needsValue) return { column, op: op.op };
      const ref = x?.ref ? field(x.ref) : '';
      if (ref) {
        if (!REF_OPERATORS.has(op.op)) throw new BadRequestException(`Condición ${i + 1}: «${op.label}» solo se compara con un valor`);
        if (!known(ref)) throw new BadRequestException(`Condición ${i + 1}: no existe ${ref} para comparar`);
        return { column, op: op.op, ref };
      }
      const value = String(x?.value ?? '').trim().slice(0, 500);
      if (!value) throw new BadRequestException(`Condición ${i + 1}: falta el valor`);
      if (['mayor', 'mayor_igual', 'menor', 'menor_igual'].includes(op.op) && num(value) === null) throw new BadRequestException(`Condición ${i + 1}: el valor debe ser un número`);
      return { column, op: op.op, value };
    });
    // Las fuentes son independientes: una regla compara campos de una sola fuente (más los datos del DANE).
    const used = new Set(conditions.flatMap((c) => [c.column, c.ref ?? '']).map((k) => fieldSource(k)).filter(Boolean));
    if (used.size > 1) throw new BadRequestException('Una regla no puede mezclar campos de la hoja y del cuestionario: crea una regla por fuente');
    return { match, conditions };
  }

  /** WHERE de la lista de encuestas (alias s = fila, r = resultado, v = revisión). */
  private filterSql(projectId: string, f: WorklistFilter, mappings: QualityMappings = {}) {
    const where: string[] = ['s.project_id = $1', 's.removed_at IS NULL'];
    const params: unknown[] = [projectId];
    const ced = cedulaKey(f.cedula);
    if (f.cedula !== undefined) {
      // La cédula sale del campo asignado como encuestador en cada fuente.
      params.push(mappings.hoja?.encuestador ?? '', mappings.smarter?.encuestador ?? '', ced || '-');
      const n = params.length;
      where.push(
        `regexp_replace(coalesce(CASE s.source WHEN 'hoja' THEN s."values" ->> $${n - 2} WHEN 'smarter' THEN s."values" ->> $${n - 1} END, ''), '\\D', '', 'g') = $${n}`,
      );
    }
    if (f.suggestion && SUGGESTIONS.includes(f.suggestion as QualitySuggestion)) {
      params.push(f.suggestion);
      where.push(`r.suggestion = $${params.length}`);
    } else if (f.suggestion === 'sin_evaluar') where.push('r.row_id IS NULL');
    if (f.criterionId && /^[0-9a-f-]{36}$/i.test(f.criterionId)) {
      params.push(f.criterionId, f.outcome && OUTCOMES.includes(f.outcome as QualityOutcome) ? f.outcome : 'falla');
      where.push(`r.outcomes -> $${params.length - 1} ->> 'outcome' = $${params.length}`);
    }
    if (isResponseSource(f.source)) {
      params.push(f.source);
      where.push(`s.source = $${params.length}`);
    }
    const QSTATES = ['cuenta', 'sobrecuota', 'revision', 'no_valida'];
    if (f.quotaId && /^[0-9a-f-]{36}$/i.test(f.quotaId)) {
      params.push(f.quotaId);
      if (f.quotaState && QSTATES.includes(f.quotaState)) {
        params.push(f.quotaState);
        where.push(`r.quotas ->> $${params.length - 1} = $${params.length}`);
      } else where.push(`r.quotas ? $${params.length}`);
    } else if (f.quotaState === 'sobrecuota') where.push(`EXISTS (SELECT 1 FROM jsonb_each_text(r.quotas) q WHERE q.value = 'sobrecuota')`);
    else if (f.quotaState === 'sin_segmento') where.push(`(r.quotas IS NULL OR r.quotas = '{}'::jsonb)`);
    if (f.review === 'pendiente') where.push('v.row_id IS NULL');
    else if (f.review && REVIEW_ESTADOS.includes(f.review as ReviewEstado)) {
      params.push(f.review);
      where.push(`v.estado = $${params.length}`);
    }
    if (f.validation === 'ninguna') where.push('NOT EXISTS (SELECT 1 FROM recruitment_validations va WHERE va.row_id = s.id)');
    else if (f.validation && /^[a-z_]{3,20}$/.test(f.validation)) {
      params.push(f.validation);
      where.push(`EXISTS (SELECT 1 FROM recruitment_validations va WHERE va.row_id = s.id AND va.status = $${params.length})`);
    }
    if (f.q?.trim()) {
      params.push(`%${f.q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`s."values"::text ILIKE $${params.length}`);
    }
    return { where: where.join(' AND '), params };
  }

  private defaults(type: string): Record<string, number> {
    return Object.fromEntries((CRITERIA_BY_TYPE.get(type)?.params ?? []).map((p) => [p.key, p.default]));
  }

  private missing(type: string, mapping: QualityMapping | undefined): MappingField[] {
    return (CRITERIA_BY_TYPE.get(type)?.needs ?? []).filter((f) => !mapping?.[f]);
  }

  /** Datos que le faltan a un criterio en cada fuente activa. */
  private missingBySource(type: string, mappings: QualityMappings, active: ResponseSource[]) {
    return Object.fromEntries(active.map((x) => [x, this.missing(type, mappings[x])])) as Partial<Record<ResponseSource, MappingField[]>>;
  }

  /** Asignación por fuente; la de antes (una sola, de la hoja) pasa a ser la de la hoja. */
  mappings(raw: unknown): QualityMappings {
    const r = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {};
    if (Object.keys(r).some((k) => (MAPPING_FIELDS as readonly string[]).includes(k))) return { hoja: r as QualityMapping };
    return r as QualityMappings;
  }

  /** Asignación propuesta para cada fuente activa. */
  private suggestAll(fields: ResponseField[], active: ResponseSource[]): QualityMappings {
    const out: QualityMappings = {};
    if (active.includes('hoja')) out.hoja = this.suggest(fields.filter((f) => f.source === 'hoja'));
    if (active.includes('smarter')) out.smarter = { ...SMARTER_DEFAULTS, ...this.suggest(fields.filter((f) => f.key.startsWith('q:')), ['municipio', 'estrato']) };
    return out;
  }

  suggestMapping(headers: { letter: string; header: string }[]): QualityMapping {
    return this.suggest(headers.map((h) => ({ key: h.letter, label: h.header, source: 'hoja' as const })));
  }

  /** Propone qué campo es cada dato a partir de su título. */
  private suggest(fields: ResponseField[], only: readonly MappingField[] = MAPPING_FIELDS): QualityMapping {
    const out: QualityMapping = {};
    const used = new Set<string>();
    for (const f of only) {
      for (const re of MAPPING_HINTS[f]) {
        const h = fields.find((x) => !used.has(x.key) && re.test(norm(x.label)));
        if (h) {
          out[f] = h.key;
          used.add(h.key);
          break;
        }
      }
    }
    return out;
  }

  /** Cruce con el DANE: reutiliza el guardado si las coordenadas no cambiaron. */
  private async attachGeo(projectId: string, rows: EvalRow[], radius: number) {
    const saved: { row_id: string; lat: number | null; lng: number | null; lookup: any }[] = await this.ds.query(
      `SELECT row_id, lat, lng, lookup FROM recruitment_response_geo WHERE project_id = $1`,
      [projectId],
    );
    const byRow = new Map(saved.map((s) => [s.row_id, s]));
    const pending: EvalRow[] = [];
    for (const r of rows) {
      const s = byRow.get(r.id);
      if (s && s.lat === r.lat && s.lng === r.lng && (s.lookup || !r.validCoords) && (!s.lookup || (s.lookup.radiusM ?? 50) >= radius)) {
        r.geo = s.lookup;
      } else if (r.validCoords) pending.push(r);
    }
    if (pending.length && !this.geo) throw new Error('El cruce con el DANE no está disponible');
    for (let i = 0; i < pending.length; i += 500) {
      const chunk = pending.slice(i, i + 500);
      const found = await this.geo!.lookup(chunk.map((r) => ({ lat: r.lat!, lng: r.lng!, accuracy: r.accuracy })), { radiusM: radius });
      chunk.forEach((r, k) => (r.geo = { ...found[k], radiusM: radius } as any));
    }
    const toSave = rows.filter((r) => !byRow.has(r.id) || pending.includes(r) || byRow.get(r.id)!.lat !== r.lat || byRow.get(r.id)!.lng !== r.lng);
    if (toSave.length) {
      await this.ds.query(
        `INSERT INTO recruitment_response_geo (row_id, project_id, lat, lng, lookup, updated_at)
         SELECT v.row_id, $1, v.lat, v.lng, v.lookup, now() FROM jsonb_to_recordset($2::jsonb) AS v(row_id uuid, lat float8, lng float8, lookup jsonb)
         ON CONFLICT (row_id) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, lookup = EXCLUDED.lookup, updated_at = now()`,
        [projectId, JSON.stringify(toSave.map((r) => ({ row_id: r.id, lat: r.lat, lng: r.lng, lookup: r.validCoords ? r.geo : null })))],
      );
    }
  }

  /**
   * ¿El dato cumple la condición frente al valor (fijo o de otra columna/dato)? Los textos se comparan sin tildes,
   * mayúsculas ni signos («Bogotá» = «BOGOTÁ, D.C.»); si los dos lados tienen un número, se comparan los números
   * («Estrato 4» = 4).
   */
  private condition(cond: RuleCondition, cell: unknown, target: unknown): boolean {
    const v = plain(cell);
    const t = plain(target);
    const list = () => String(target ?? '').split(',').map(plain).filter(Boolean);
    const a = numish(cell);
    const b = numish(target);
    const bothNum = a !== null && b !== null;
    switch (cond.op) {
      case 'vacio':
        return !v;
      case 'no_vacio':
        return !!v;
      case 'igual':
        return bothNum ? a === b : !!v && v === t;
      case 'distinto':
        return bothNum ? a !== b : !!v && !!t && v !== t;
      case 'contiene':
        return !!t && v.includes(t);
      case 'no_contiene':
        return !!t && !v.includes(t);
      case 'en_lista':
        return list().includes(v);
      case 'no_en_lista':
        return !!v && !list().includes(v);
      default: {
        // Una respuesta que es un rango («De 18 a 25», «65+») se compara por su borde: para «mayor» el mínimo y para
        // «menor» el máximo. Así «De 18 a 25» cumple «≥ 18 y ≤ 25» y «De 26 a 35» no.
        let x = a;
        if (x === null && b !== null) {
          const r = parseRange(String(cell ?? ''));
          x = r ? (cond.op === 'mayor' || cond.op === 'mayor_igual' ? r.min : r.max) : null;
        }
        if (x === null || b === null) return false;
        return cond.op === 'mayor' ? x > b : cond.op === 'mayor_igual' ? x >= b : cond.op === 'menor' ? x < b : x <= b;
      }
    }
  }

  /**
   * ¿La encuesta cumple las condiciones? No aplica si las condiciones son de otra fuente o usan datos del DANE y la
   * encuesta no cae en una manzana. Los campos «dato:…» se leen con la asignación de la fuente de la encuesta.
   */
  private ruleHit(rule: QualityRule, r: EvalRow): { applies: false; reason: string } | { applies: true; marked: boolean; detail: string } {
    const keys = rule.conditions.flatMap((k) => [k.column, k.ref ?? '']).filter(Boolean);
    const source = keys.map(fieldSource).find(Boolean) ?? null;
    if (source && r.source !== source) return { applies: false, reason: `Condiciones de la fuente ${SOURCE_LABELS[source]}` };
    if (keys.some((k) => k.startsWith('dane:')) && !r.geo?.manzana) {
      return { applies: false, reason: r.validCoords ? 'El punto no cae en una manzana del DANE' : 'Sin ubicación para cruzar con el DANE' };
    }
    const read = (f: string) => (f.startsWith('dane:') ? daneValue(r.geo, f) : f.startsWith('dato:') ? (r.f[f.slice(5) as MappingField] ?? '') : (r.values[f] ?? ''));
    const name = (f: string) =>
      f.startsWith('dane:')
        ? `DANE ${DANE_FIELDS.find((d) => d.key === f)?.label.split(' (')[0].toLowerCase() ?? f}`
        : f.startsWith('dato:')
          ? (MAPPING_LABELS[f.slice(5) as MappingField] ?? f).toLowerCase()
          : f;
    const hits = rule.conditions.map((k) => this.condition(k, read(k.column), k.ref ? read(k.ref) : k.value));
    const marked = rule.match === 'any' ? hits.some(Boolean) : hits.every(Boolean);
    const detail = rule.conditions
      .filter((_, i) => hits[i])
      .map((k) => `${name(k.column)} = «${String(read(k.column) ?? '').slice(0, 60)}»${k.ref ? ` y ${name(k.ref)} = «${String(read(k.ref) ?? '').slice(0, 60)}»` : ''}`)
      .join('; ');
    return { applies: true, marked, detail };
  }

  /**
   * Estado de cada encuesta en cada segmento cuyas condiciones cumple. Validez: el estado del revisor manda; sin
   * revisión, en modo «valida» la sugerencia aprobada cuenta, la anulada no y «revisar» queda en revisión (en modo
   * «revisor», toda encuesta sin revisar queda en revisión). Las válidas cuentan por orden de fecha hasta la meta;
   * las siguientes son sobrecuota.
   */
  private async quotaStates(projectId: string, rows: EvalRow[], scored: { row_id: string; suggestion: QualitySuggestion }[], mode: 'valida' | 'revisor') {
    const out = new Map<string, Record<string, 'cuenta' | 'sobrecuota' | 'revision' | 'no_valida'>>();
    const quotas: { id: string; goal: number; rule: QualityRule }[] = await this.ds.query(`SELECT id, goal, rule FROM recruitment_quotas WHERE project_id = $1`, [projectId]);
    if (!quotas.length) return out;
    const reviews = new Map<string, string>(
      ((await this.ds.query(`SELECT row_id, estado FROM recruitment_response_reviews WHERE project_id = $1`, [projectId])) as { row_id: string; estado: string }[]).map((r) => [r.row_id, r.estado]),
    );
    const suggestion = new Map(scored.map((r) => [r.row_id, r.suggestion]));
    const validity = (r: EvalRow): 'valida' | 'revision' | 'no_valida' => {
      const v = reviews.get(r.id);
      if (v === 'aprobada') return 'valida';
      if (v === 'anulada') return 'no_valida';
      if (mode === 'revisor') return 'revision';
      const sg = suggestion.get(r.id);
      return sg === 'aprobada' ? 'valida' : sg === 'anulada' ? 'no_valida' : 'revision';
    };
    // Orden de llegada: fecha de la encuesta si se puede leer; si no, el orden de la fuente.
    const order = rows.map((r, i) => ({ r, t: parseSheetDate(r.f.fecha) ?? Number.MAX_SAFE_INTEGER, i })).sort((a, b) => a.t - b.t || a.i - b.i);
    for (const q of quotas) {
      let counted = 0;
      for (const { r } of order) {
        const h = q.rule?.conditions?.length ? this.ruleHit(q.rule, r) : null;
        if (!h?.applies || !h.marked) continue;
        const v = validity(r);
        const state = v === 'valida' ? (counted++ < q.goal ? 'cuenta' : 'sobrecuota') : v;
        out.set(r.id, { ...(out.get(r.id) ?? {}), [q.id]: state });
      }
    }
    return out;
  }

  /** Resultado de cada criterio y estado sugerido por encuesta. */
  private score(all: EvalRow[], active: RecruitmentQualityCriterion[], mappings: QualityMappings) {
    const perRow = new Map<string, Record<string, { outcome: QualityOutcome; detail: string }>>(all.map((r) => [r.id, {}]));
    const set = (r: EvalRow, c: RecruitmentQualityCriterion, outcome: QualityOutcome, detail: string) => (perRow.get(r.id)![c.id] = { outcome, detail });
    for (const c of active) {
      // Cada encuesta se evalúa con la asignación de su fuente; si le falta un dato, el criterio no aplica.
      const missingIn = new Map(RESPONSE_SOURCES.map((x) => [x, this.missing(c.type, mappings[x])]));
      for (const r of all) {
        const miss = missingIn.get(r.source)!;
        if (miss.length) set(r, c, 'no_aplica', `Falta indicar el campo: ${miss.map((f) => MAPPING_LABELS[f]).join(', ')}`);
      }
      let rows = all.filter((r) => !missingIn.get(r.source)!.length);
      const p = c.params ?? {};
      switch (c.type) {
        case 'geo_presente':
          for (const r of rows) {
            if (r.validCoords) set(r, c, 'pasa', `${r.lat}, ${r.lng}`);
            else set(r, c, 'falla', r.lat === null || r.lng === null ? 'Sin latitud o longitud' : `Coordenadas fuera de Colombia (${r.lat}, ${r.lng})`);
          }
          break;
        case 'geo_precision':
          for (const r of rows) {
            if (r.accuracy === null) set(r, c, 'no_aplica', 'Sin dato de precisión');
            else if (r.accuracy <= (p.maxM ?? 50)) set(r, c, 'pasa', `±${Math.round(r.accuracy)} m`);
            else set(r, c, 'falla', `±${Math.round(r.accuracy)} m (máximo ${p.maxM ?? 50} m)`);
          }
          break;
        case 'geo_cobertura':
          for (const r of rows) {
            if (!r.validCoords || !r.geo) set(r, c, 'no_aplica', 'Sin ubicación válida');
            else if (r.geo.matchTipo === 'exacto') set(r, c, 'pasa', 'Dentro de la manzana');
            else if (r.geo.matchTipo === 'cercano_50m' && (r.geo.distanciaM ?? Infinity) <= (p.maxM ?? 50)) set(r, c, 'pasa', `A ${Math.round(r.geo.distanciaM ?? 0)} m de la manzana`);
            else set(r, c, 'falla', 'Sin manzana del DANE cerca (zona rural o fuera de cobertura)');
          }
          break;
        case 'geo_municipio':
          for (const r of rows) {
            const declared = r.f.municipio ?? '';
            const g = r.geo?.manzana;
            if (!declared.trim()) set(r, c, 'no_aplica', 'Sin municipio declarado');
            else if (!g) set(r, c, 'no_aplica', 'El punto no cae en una manzana del DANE');
            else {
              const d = plain(declared);
              const name = plain(g.municipioNombre);
              const ok = d === g.municipio || (name && (d === name || d.includes(name) || name.includes(d)));
              set(r, c, ok ? 'pasa' : 'falla', ok ? `${g.municipioNombre}` : `Declarado «${declared}»; el GPS está en ${g.municipioNombre ?? g.municipio}`);
            }
          }
          break;
        case 'geo_estrato':
          for (const r of rows) {
            const declared = Number(String(r.f.estrato ?? '').match(/[1-6]/)?.[0]);
            const e = r.geo?.estrato;
            if (!declared) set(r, c, 'no_aplica', 'Sin estrato declarado');
            else if (!e || !e.predominante) set(r, c, 'no_aplica', 'La manzana no tiene viviendas con estrato');
            else {
              const counts = e.viviendas as Record<string, number>;
              const total = [1, 2, 3, 4, 5, 6].reduce((a, k) => a + (counts[String(k)] ?? 0), 0);
              const share = total ? Math.round((100 * (counts[String(declared)] ?? 0)) / total) : 0;
              const base = `Declarado ${declared}; manzana estrato ${e.predominante} (${e.pctPredominante}%)`;
              if (declared === e.predominante || share >= (p.minPct ?? 20)) set(r, c, 'pasa', declared === e.predominante ? base : `${base}; el ${share}% es estrato ${declared}`);
              else if (Math.abs(declared - e.predominante) === 1 && (e.pctPredominante ?? 100) < (p.mixedPct ?? 80)) set(r, c, 'alerta', `${base}: manzana mixta, difiere en un nivel`);
              else set(r, c, 'falla', base);
            }
          }
          break;
        case 'geo_residencial':
          for (const r of rows) {
            const v = r.geo?.vivienda;
            if (!r.geo?.manzana || !v) set(r, c, 'no_aplica', 'El punto no cae en una manzana del DANE');
            else if (v.viviendas >= (p.minViviendas ?? 1)) set(r, c, 'pasa', `${v.viviendas} viviendas`);
            else {
              const u = r.geo.usoSuelo;
              set(r, c, 'falla', `Manzana sin viviendas${u ? ` (comercio ${u.comercio}, servicios ${u.servicios}, industria ${u.industria})` : ''}`);
            }
          }
          break;
        case 'geo_saturacion': {
          const byBlock = new Map<string, EvalRow[]>();
          for (const r of rows) if (r.geo?.manzana?.codigo) byBlock.set(r.geo.manzana.codigo, [...(byBlock.get(r.geo.manzana.codigo) ?? []), r]);
          for (const r of rows) {
            const code = r.geo?.manzana?.codigo;
            if (!code) {
              set(r, c, 'no_aplica', 'El punto no cae en una manzana del DANE');
              continue;
            }
            const count = byBlock.get(code)!.length;
            const hogares = r.geo!.vivienda?.hogares ?? 0;
            const max = Math.max(1, Math.floor((hogares * (p.maxPct ?? 50)) / 100));
            set(r, c, count <= max ? 'pasa' : 'falla', `${count} encuesta${count === 1 ? '' : 's'} en una manzana de ${hogares} hogares (máximo ${max})`);
          }
          break;
        }
        case 'geo_duplicada': {
          const minM = p.minM ?? 5;
          const cell = minM / 111_000;
          const grid = new Map<string, EvalRow[]>();
          const key = (lat: number, lng: number) => `${Math.floor(lat / cell)}:${Math.floor(lng / cell)}`;
          for (const r of rows) if (r.validCoords) grid.set(key(r.lat!, r.lng!), [...(grid.get(key(r.lat!, r.lng!)) ?? []), r]);
          for (const r of rows) {
            if (!r.validCoords) {
              set(r, c, 'no_aplica', 'Sin ubicación válida');
              continue;
            }
            const [a, b] = key(r.lat!, r.lng!).split(':').map(Number);
            const near: number[] = [];
            for (let i = -1; i <= 1; i++)
              for (let j = -1; j <= 1; j++)
                for (const o of grid.get(`${a + i}:${b + j}`) ?? []) {
                  if (o.id !== r.id && haversineM({ lat: r.lat!, lng: r.lng! }, { lat: o.lat!, lng: o.lng! }) < minM) near.push(o.rowNumber);
                }
            set(r, c, near.length ? 'falla' : 'pasa', near.length ? `Mismo punto que la${near.length > 1 ? 's' : ''} fila${near.length > 1 ? 's' : ''} ${near.slice(0, 5).join(', ')}${near.length > 5 ? '…' : ''}` : 'Sin otras encuestas en el mismo punto');
          }
          break;
        }
        case 'regla': {
          const rule = c.rule;
          if (!rule?.conditions?.length) {
            for (const r of rows) set(r, c, 'no_aplica', 'La regla no tiene condiciones');
            break;
          }
          for (const r of rows) {
            const h = this.ruleHit(rule, r);
            if (!h.applies) set(r, c, 'no_aplica', h.reason);
            else set(r, c, h.marked ? 'falla' : 'pasa', h.marked ? `Se cumple: ${h.detail}` : 'No se cumple la regla');
          }
          break;
        }
        case 'tiempo_entre_encuestas': {
          // Por encuestador, en orden de la hora de finalización: el tiempo hasta la siguiente debe alcanzar para
          // hacerla (duración mínima) y llegar hasta allá (distancia ÷ velocidad), con la tolerancia indicada.
          const minMin = p.minMin ?? 15;
          const kmh = p.kmh ?? 20;
          const tol = (p.tolPct ?? 10) / 100;
          const bySurveyor = new Map<string, { r: EvalRow; t: number }[]>();
          for (const r of rows) {
            const who = cedulaKey(r.f.encuestador) || norm(r.f.encuestador);
            const t = parseSheetDate(r.f.fecha);
            if (!who || t === null) {
              set(r, c, 'no_aplica', !who ? 'Sin encuestador' : 'Sin fecha y hora');
              continue;
            }
            bySurveyor.set(who, [...(bySurveyor.get(who) ?? []), { r, t }]);
          }
          const mins = (n: number) => (n < 1 ? `${Math.round(n * 60)} s` : `${Math.round(n)} min`);
          for (const list of bySurveyor.values()) {
            list.sort((x, y) => x.t - y.t || x.r.rowNumber - y.r.rowNumber);
            set(list[0].r, c, 'pasa', 'Primera encuesta del encuestador');
            for (let i = 1; i < list.length; i++) {
              const prev = list[i - 1];
              const cur = list[i];
              const gap = (cur.t - prev.t) / 60_000;
              const bothPoints = prev.r.validCoords && cur.r.validCoords;
              const km = bothPoints ? haversineM({ lat: prev.r.lat!, lng: prev.r.lng! }, { lat: cur.r.lat!, lng: cur.r.lng! }) / 1000 : null;
              const travel = km === null ? 0 : (km / kmh) * 60;
              const need = minMin + travel;
              const from = `la fila ${prev.r.rowNumber}`;
              const where = km === null ? '' : ` a ${km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`}`;
              const required = km === null || travel < 0.5 ? `mínimo ${minMin} min` : `mínimo ${minMin} min + ${mins(travel)} de desplazamiento = ${mins(need)}`;
              const detail = `Terminó ${mins(gap)} después de ${from}${where}; ${required}`;
              if (gap >= need * (1 - tol)) set(cur.r, c, 'pasa', detail);
              else set(cur.r, c, 'falla', detail);
            }
          }
          break;
        }
        case 'encuestador_registrado':
          for (const r of rows) {
            const s = r.surveyor;
            const ced = cedulaKey(r.f.encuestador);
            if (!ced) set(r, c, 'falla', 'Sin cédula del encuestador');
            else if (!s || s.where === 'no_registrado') set(r, c, 'falla', `La cédula ${ced} no es de ningún contacto`);
            else if (s.where === 'central') set(r, c, 'falla', `${s.nombre ?? ced} está en la base central pero no en el proyecto`);
            else if ((s.estado ?? '').toLowerCase() === 'retirado') set(r, c, 'falla', `${s.nombre}: retirado del proyecto`);
            else if ((p.contrato ?? 1) >= 1 && !SIGNED.has((s.estado ?? '').toLowerCase())) set(r, c, 'alerta', `${s.nombre}: ${s.estado ?? 'sin estado'} (sin contrato firmado)`);
            else set(r, c, 'pasa', `${s.nombre}${s.estado ? ` · ${s.estado}` : ''}`);
          }
          break;
        case 'geo_velocidad': {
          const maxKmh = p.maxKmh ?? 80;
          const bySurveyor = new Map<string, { r: EvalRow; t: number }[]>();
          for (const r of rows) {
            const who = norm(r.f.encuestador);
            const t = parseSheetDate(r.f.fecha);
            if (!who || t === null || !r.validCoords) continue;
            bySurveyor.set(who, [...(bySurveyor.get(who) ?? []), { r, t }]);
          }
          for (const r of rows) set(r, c, 'no_aplica', 'Sin encuestador, fecha o ubicación');
          for (const list of bySurveyor.values()) {
            list.sort((x, y) => x.t - y.t);
            set(list[0].r, c, 'pasa', 'Primera encuesta del encuestador');
            for (let i = 1; i < list.length; i++) {
              const prev = list[i - 1];
              const cur = list[i];
              const km = haversineM({ lat: prev.r.lat!, lng: prev.r.lng! }, { lat: cur.r.lat!, lng: cur.r.lng! }) / 1000;
              const hours = (cur.t - prev.t) / 3_600_000;
              const kmh = hours > 0 ? km / hours : km > 0.2 ? Infinity : 0;
              if (km > 0.5 && kmh > maxKmh) {
                set(cur.r, c, 'falla', `${km.toFixed(1)} km desde la fila ${prev.r.rowNumber} en ${Math.round(hours * 60)} min (${Number.isFinite(kmh) ? Math.round(kmh) : '∞'} km/h)`);
              } else set(cur.r, c, 'pasa', `${km.toFixed(1)} km desde la encuesta anterior`);
            }
          }
          break;
        }
      }
    }
    const bySeverity = new Map(active.map((c) => [c.id, c.severity]));
    return all.map((r) => {
      const outcomes = perRow.get(r.id)!;
      let fallas = 0;
      let alertas = 0;
      let suggestion: QualitySuggestion = 'aprobada';
      for (const [id, o] of Object.entries(outcomes)) {
        const sev = bySeverity.get(id);
        if (sev === 'informativo') continue;
        if (o.outcome === 'falla') {
          fallas++;
          if (sev === 'bloqueante') suggestion = 'anulada';
          else if (suggestion !== 'anulada') suggestion = 'revisar';
        } else if (o.outcome === 'alerta') {
          alertas++;
          if (suggestion === 'aprobada') suggestion = 'revisar';
        }
      }
      const evaluated = Object.values(outcomes).some((o) => o.outcome !== 'no_aplica');
      const localizacion = !evaluated ? null : suggestion === 'anulada' ? 'mala' : suggestion === 'revisar' ? 'no_define' : 'buena';
      return { row_id: r.id, outcomes, suggestion, localizacion, fallas, alertas };
    });
  }
}
