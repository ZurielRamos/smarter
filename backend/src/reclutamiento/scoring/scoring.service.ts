import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SCORE_FIELDS } from '../recruitment-contact-fields';
import {
  DEFAULT_WEIGHTS,
  FRAUD_CRITERIA,
  INSUFFICIENT,
  LEVELS,
  MEDIAN_PRODUCTIVITY,
  PRIOR_DAYS,
  PRIOR_SURVEYS,
  SCORE_DIMENSIONS,
  levelOf,
  parseWeights,
  type ScoreDimension,
  type ScoreWeights,
} from './scoring.constants';

/** Campos del score de la red en la persona central (custom_data), para filtrar en la organización. */
export const NETWORK_SCORE_FIELDS = {
  general: 'score_red',
  level: 'nivel_red',
  quality: 'score_red_calidad',
  integrity: 'score_red_integridad',
  productivity: 'score_red_productividad',
  quotas: 'score_red_cuotas',
  total: 'encuestas_red',
  projects: 'proyectos_con_encuestas',
} as const;

interface Row {
  doc: string;
  at: Date | null;
  suggestion: string | null;
  estado: string | null;
  outcomes: Record<string, { outcome: string }> | null;
  quotas: Record<string, string> | null;
}
export interface DimScores {
  calidad: number | null;
  integridad: number | null;
  productividad: number | null;
  cuotas: number | null;
}

const round = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** Score general: promedio ponderado de las dimensiones con dato (los pesos de las que faltan se reparten). */
export function generalOf(d: DimScores, w: ScoreWeights): number | null {
  let sum = 0;
  let weight = 0;
  for (const k of SCORE_DIMENSIONS) {
    const v = d[k];
    if (v === null || !w[k]) continue;
    sum += v * w[k];
    weight += w[k];
  }
  return weight ? sum / weight : null;
}

/**
 * Scorecard de los encuestadores: por proyecto (con sus encuestas, la calidad, la revisión y los segmentos) y de la
 * red (sus proyectos de la organización, ponderados por encuestas). Queda en una tabla, en una foto diaria y en los
 * campos del contacto del proyecto y de la persona central.
 */
@Injectable()
export class ScoringService {
  private readonly logger = new Logger(ScoringService.name);
  private readonly running = new Set<string>();

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  computeInBackground(projectId: string) {
    this.computeProject(projectId).catch((err) => this.logger.warn(`Score de encuestadores (${projectId}): ${(err as Error)?.message || err}`));
  }

  async weights(projectId: string): Promise<ScoreWeights> {
    const [c] = await this.ds.query(`SELECT score_weights FROM recruitment_quality_config WHERE project_id = $1`, [projectId]);
    return c?.score_weights ? { ...DEFAULT_WEIGHTS, ...c.score_weights } : DEFAULT_WEIGHTS;
  }

  async setWeights(tenantId: string, raw: unknown) {
    const project = await this.project(tenantId);
    let w: ScoreWeights;
    try {
      w = parseWeights(raw);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    await this.ds.query(
      `INSERT INTO recruitment_quality_config (project_id, mapping, score_weights) VALUES ($1, '{}'::jsonb, $2::jsonb)
       ON CONFLICT (project_id) DO UPDATE SET score_weights = EXCLUDED.score_weights`,
      [project.id, JSON.stringify(w)],
    );
    await this.computeProject(project.id);
    return this.ranking(tenantId);
  }

  /** Calcula el scorecard de todos los encuestadores del proyecto. Devuelve cuántos. */
  async computeProject(projectId: string): Promise<number> {
    if (this.running.has(projectId)) return 0;
    this.running.add(projectId);
    try {
      const [p] = await this.ds.query(`SELECT id, tenant_id, organization_tenant_id FROM recruitment_project WHERE id = $1`, [projectId]);
      if (!p) return 0;
      const [rows, criteria, quotas, w]: [Row[], { id: string; type: string }[], { n: number }[], ScoreWeights] = await Promise.all([
        this.ds.query(
          `SELECT s.surveyor_doc AS doc, s.submitted_at AS at, r.suggestion, r.outcomes, r.quotas, v.estado
             FROM recruitment_responses s
             LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
             LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
            WHERE s.project_id = $1 AND s.removed_at IS NULL AND coalesce(s.surveyor_doc, '') <> ''`,
          [projectId],
        ),
        this.ds.query(`SELECT id, type FROM recruitment_quality_criteria WHERE project_id = $1 AND enabled`, [projectId]),
        this.ds.query(`SELECT count(*)::int AS n FROM recruitment_quotas WHERE project_id = $1`, [projectId]),
        this.weights(projectId),
      ]);
      const fraudIds = criteria.filter((c) => FRAUD_CRITERIA.has(c.type)).map((c) => c.id);
      const hasQuotas = quotas[0].n > 0;
      // Valor de cada encuesta.
      const quality = (r: Row): number | null => (r.estado === 'aprobada' ? 1 : r.estado === 'anulada' ? 0 : r.suggestion === 'aprobada' ? 1 : r.suggestion === 'revisar' ? 0.6 : r.suggestion === 'anulada' ? 0 : null);
      const valid = (r: Row) => r.estado === 'aprobada' || (!r.estado && r.suggestion === 'aprobada');
      const integrity = (r: Row): number | null => {
        if (!fraudIds.length || !r.outcomes) return null;
        let flag = 0;
        for (const id of fraudIds) {
          const o = r.outcomes[id]?.outcome;
          flag = Math.max(flag, o === 'falla' ? 1 : o === 'alerta' ? 0.5 : 0);
        }
        return 1 - flag;
      };
      const counts = (r: Row) => Object.values(r.quotas ?? {}).includes('cuenta');
      const by = new Map<string, Row[]>();
      for (const r of rows) by.set(r.doc, [...(by.get(r.doc) ?? []), r]);
      const mean = (xs: (number | null)[]) => {
        const v = xs.filter((x): x is number => x !== null);
        return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
      };
      // Promedios del proyecto (hacia donde se ajustan las muestras pequeñas).
      const priorQ = mean(rows.map(quality));
      const priorI = mean(rows.map(integrity));
      const validRows = rows.filter(valid);
      const priorC = hasQuotas && validRows.length ? validRows.filter(counts).length / validRows.length : null;
      const stats = [...by.entries()].map(([doc, list]) => {
        const days = new Set(list.filter((r) => r.at).map((r) => day(new Date(r.at!)))).size;
        const v = list.filter(valid);
        return { doc, list, days, valid: v.length, rate: days ? v.length / days : null };
      });
      const medRate = median(stats.filter((s) => s.rate !== null && s.days > 0).map((s) => s.rate!));
      const shrink = (raw: number | null, n: number, prior: number | null, m: number) => (raw === null ? null : prior === null ? raw : (n * raw + m * prior) / (n + m));
      const now = new Date();
      const today = day(now);
      const out = stats.map((s) => {
        const qs = s.list.map(quality).filter((x): x is number => x !== null);
        const is = s.list.map(integrity).filter((x): x is number => x !== null);
        const calidad = qs.length ? shrink(mean(qs), qs.length, priorQ, PRIOR_SURVEYS)! * 100 : null;
        const integridad = is.length ? shrink(mean(is), is.length, priorI, PRIOR_SURVEYS)! * 100 : null;
        let productividad: number | null = null;
        if (medRate && s.days > 0) {
          const adj = (s.valid + PRIOR_DAYS * medRate) / (s.days + PRIOR_DAYS);
          productividad = Math.min(100, (MEDIAN_PRODUCTIVITY * adj) / medRate);
        }
        const cuotas = hasQuotas && s.valid ? shrink(s.list.filter((r) => valid(r) && counts(r)).length / s.valid, s.valid, priorC, PRIOR_SURVEYS)! * 100 : null;
        const dims: DimScores = { calidad: round(calidad), integridad: round(integridad), productividad: round(productividad), cuotas: round(cuotas) };
        const general = round(generalOf(dims, w));
        const lastAt = s.list.reduce<Date | null>((a, r) => (r.at && (!a || new Date(r.at) > a) ? new Date(r.at) : a), null);
        return { cedula: s.doc, total: s.list.length, valid: s.valid, days: s.days, ...dims, general, level: levelOf(general, dims.integridad, s.list.length), lastAt };
      });
      // Contacto del encuestador en la cuenta del proyecto (por su cédula o la de su persona central).
      const contacts: { id: string; d: string }[] = out.length
        ? await this.ds.query(
            `SELECT DISTINCT ON (d) c.id, regexp_replace(coalesce(nullif(c.document_number, ''), m.document_number, ''), '\\D', '', 'g') AS d
               FROM clients c LEFT JOIN clients m ON m.id = c.master_record_id
              WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
                AND regexp_replace(coalesce(nullif(c.document_number, ''), m.document_number, ''), '\\D', '', 'g') = ANY($2::text[])
              ORDER BY d, c.created_at`,
            [p.tenant_id, out.map((o) => o.cedula)],
          )
        : [];
      const contactOf = new Map(contacts.map((c) => [c.d, c.id]));
      const payload = out.map((o) => ({ ...o, record_id: contactOf.get(o.cedula) ?? null, last_at: o.lastAt?.toISOString() ?? null }));
      await this.ds.transaction(async (em) => {
        await em.query(`DELETE FROM recruitment_surveyor_scores WHERE project_id = $1 AND NOT (cedula = ANY($2::text[]))`, [projectId, out.map((o) => o.cedula)]);
        for (let i = 0; i < payload.length; i += 500) {
          const chunk = JSON.stringify(payload.slice(i, i + 500));
          await em.query(
            `INSERT INTO recruitment_surveyor_scores (project_id, cedula, record_id, total, valid, days, calidad, integridad, productividad, cuotas, general, level, last_at, computed_at)
             SELECT $1, v.cedula, v.record_id, v.total, v.valid, v.days, v.calidad, v.integridad, v.productividad, v.cuotas, v.general, v.level, v.last_at, now()
               FROM jsonb_to_recordset($2::jsonb) AS v(cedula text, record_id uuid, total int, valid int, days int, calidad float8, integridad float8, productividad float8, cuotas float8, general float8, level text, last_at timestamptz)
             ON CONFLICT (project_id, cedula) DO UPDATE SET record_id = EXCLUDED.record_id, total = EXCLUDED.total, valid = EXCLUDED.valid, days = EXCLUDED.days,
               calidad = EXCLUDED.calidad, integridad = EXCLUDED.integridad, productividad = EXCLUDED.productividad, cuotas = EXCLUDED.cuotas,
               general = EXCLUDED.general, level = EXCLUDED.level, last_at = EXCLUDED.last_at, computed_at = now()`,
            [projectId, chunk],
          );
          await em.query(
            `INSERT INTO recruitment_surveyor_score_history (project_id, cedula, day, general, calidad, integridad, productividad, cuotas, total, level)
             SELECT $1, v.cedula, $3::date, v.general, v.calidad, v.integridad, v.productividad, v.cuotas, v.total, v.level
               FROM jsonb_to_recordset($2::jsonb) AS v(cedula text, total int, calidad float8, integridad float8, productividad float8, cuotas float8, general float8, level text)
             ON CONFLICT (project_id, cedula, day) DO UPDATE SET general = EXCLUDED.general, calidad = EXCLUDED.calidad, integridad = EXCLUDED.integridad,
               productividad = EXCLUDED.productividad, cuotas = EXCLUDED.cuotas, total = EXCLUDED.total, level = EXCLUDED.level`,
            [projectId, chunk, today],
          );
        }
        // Campos del contacto del proyecto (solo donde cambian).
        await em.query(
          `UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || v.obj
             FROM (SELECT s.record_id, jsonb_build_object(
                     '${SCORE_FIELDS.general}', s.general, '${SCORE_FIELDS.quality}', s.calidad, '${SCORE_FIELDS.integrity}', s.integridad,
                     '${SCORE_FIELDS.productivity}', s.productividad, '${SCORE_FIELDS.quotas}', s.cuotas, '${SCORE_FIELDS.level}', s.level,
                     '${SCORE_FIELDS.total}', s.total, '${SCORE_FIELDS.valid}', s.valid) AS obj
                     FROM recruitment_surveyor_scores s WHERE s.project_id = $1 AND s.record_id IS NOT NULL) v
            WHERE c.id = v.record_id AND NOT (coalesce(c.custom_data, '{}'::jsonb) @> v.obj)`,
          [projectId],
        );
      });
      if (p.organization_tenant_id) await this.computeNetwork(p.organization_tenant_id, out.map((o) => o.cedula));
      return out.length;
    } finally {
      this.running.delete(projectId);
    }
  }

  /**
   * Score de la red: el scorecard de la persona en todos los proyectos de la organización, ponderado por sus
   * encuestas (productividad por días trabajados). Queda en la persona central.
   */
  async computeNetwork(orgId: string, cedulas?: string[]) {
    await this.ensureNetworkFields(orgId);
    const rows: any[] = await this.ds.query(
      `SELECT s.cedula, sum(s.total)::int AS total, count(*)::int AS projects,
              sum(s.calidad * s.total) / nullif(sum(s.total) FILTER (WHERE s.calidad IS NOT NULL), 0) AS calidad,
              sum(s.integridad * s.total) / nullif(sum(s.total) FILTER (WHERE s.integridad IS NOT NULL), 0) AS integridad,
              sum(s.productividad * s.days) / nullif(sum(s.days) FILTER (WHERE s.productividad IS NOT NULL), 0) AS productividad,
              sum(s.cuotas * s.valid) / nullif(sum(s.valid) FILTER (WHERE s.cuotas IS NOT NULL), 0) AS cuotas
         FROM recruitment_surveyor_scores s JOIN recruitment_project p ON p.id = s.project_id AND p.organization_tenant_id = $1
        WHERE ($2::text[] IS NULL OR s.cedula = ANY($2::text[]))
        GROUP BY s.cedula`,
      [orgId, cedulas ?? null],
    );
    if (!rows.length) return 0;
    const w = DEFAULT_WEIGHTS;
    const payload = rows.map((r) => {
      const dims: DimScores = { calidad: round(r.calidad), integridad: round(r.integridad), productividad: round(r.productividad), cuotas: round(r.cuotas) };
      const general = round(generalOf(dims, w));
      return { cedula: r.cedula, total: r.total, projects: r.projects, ...dims, general, level: levelOf(general, dims.integridad, r.total) };
    });
    const [{ n }] = await this.ds.query(
      `WITH v AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS v(cedula text, total int, projects int, calidad float8, integridad float8, productividad float8, cuotas float8, general float8, level text)),
            up AS (
              UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || jsonb_build_object(
                  '${NETWORK_SCORE_FIELDS.general}', v.general, '${NETWORK_SCORE_FIELDS.level}', v.level, '${NETWORK_SCORE_FIELDS.quality}', v.calidad,
                  '${NETWORK_SCORE_FIELDS.integrity}', v.integridad, '${NETWORK_SCORE_FIELDS.productivity}', v.productividad, '${NETWORK_SCORE_FIELDS.quotas}', v.cuotas,
                  '${NETWORK_SCORE_FIELDS.total}', v.total, '${NETWORK_SCORE_FIELDS.projects}', v.projects)
                FROM v
               WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND c.document_number IS NOT NULL
                 AND regexp_replace(c.document_number, '\\D', '', 'g') = v.cedula
                 AND NOT (coalesce(c.custom_data, '{}'::jsonb) @> jsonb_build_object('${NETWORK_SCORE_FIELDS.general}', v.general, '${NETWORK_SCORE_FIELDS.level}', v.level,
                      '${NETWORK_SCORE_FIELDS.total}', v.total, '${NETWORK_SCORE_FIELDS.quality}', v.calidad, '${NETWORK_SCORE_FIELDS.integrity}', v.integridad))
              RETURNING 1)
       SELECT count(*)::int AS n FROM up`,
      [orgId, JSON.stringify(payload)],
    );
    return n;
  }

  async recomputeTenant(tenantId: string) {
    const project = await this.project(tenantId);
    return this.computeProject(project.id);
  }

  /** Ranking de encuestadores del proyecto. */
  async ranking(tenantId: string) {
    const project = await this.project(tenantId);
    const [rows, w] = await Promise.all([
      this.ds.query(
        `SELECT s.cedula, s.record_id AS "recordId", s.total, s.valid, s.days, s.calidad, s.integridad, s.productividad, s.cuotas, s.general, s.level,
                s.last_at AS "lastAt", s.computed_at AS "computedAt",
                coalesce(nullif(trim(c.full_name), ''), nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')) AS name,
                (SELECT h.general FROM recruitment_surveyor_score_history h WHERE h.project_id = s.project_id AND h.cedula = s.cedula AND h.day <= current_date - 7 ORDER BY h.day DESC LIMIT 1) AS "weekAgo"
           FROM recruitment_surveyor_scores s LEFT JOIN clients c ON c.id = s.record_id
          WHERE s.project_id = $1
          ORDER BY (s.level = '${INSUFFICIENT}'), s.general DESC NULLS LAST`,
        [project.id],
      ),
      this.weights(project.id),
    ]);
    return { weights: w, levels: [...LEVELS.map((l) => l.label), INSUFFICIENT], rows };
  }

  /** Scorecard de un contacto del proyecto (por su cédula) con su evolución. */
  async contact(tenantId: string, recordId: string) {
    const project = await this.project(tenantId);
    const [c] = await this.ds.query(
      `SELECT regexp_replace(coalesce(nullif(c.document_number, ''), m.document_number, ''), '\\D', '', 'g') AS d
         FROM clients c LEFT JOIN clients m ON m.id = c.master_record_id WHERE c.id = $1 AND c.tenant_id = $2 AND c.deleted_at IS NULL`,
      [recordId, tenantId],
    );
    if (!c) throw new NotFoundException('Contacto no encontrado');
    if (!c.d) return { cedula: null, score: null, history: [], weights: await this.weights(project.id) };
    const [[score], history, weights] = await Promise.all([
      this.ds.query(`SELECT * FROM recruitment_surveyor_scores WHERE project_id = $1 AND cedula = $2`, [project.id, c.d]),
      this.ds.query(
        `SELECT day, general, calidad, integridad, productividad, cuotas, total, level FROM recruitment_surveyor_score_history
          WHERE project_id = $1 AND cedula = $2 ORDER BY day DESC LIMIT 30`,
        [project.id, c.d],
      ),
      this.weights(project.id),
    ]);
    return { cedula: c.d, score: score ? this.view(score) : null, history: history.reverse(), weights };
  }

  /** Score de la red de una persona central y su detalle por proyecto. */
  async network(orgId: string, masterId: string) {
    const [p] = await this.ds.query(`SELECT custom_data, document_number FROM clients WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, [masterId, orgId]);
    if (!p) throw new NotFoundException('Persona no encontrada');
    const doc = String(p.document_number ?? '').replace(/\D/g, '');
    const cd = p.custom_data ?? {};
    const projects = doc
      ? await this.ds.query(
          `SELECT t.name AS "projectName", t.slug AS "projectSlug", s.total, s.valid, s.calidad, s.integridad, s.productividad, s.cuotas, s.general, s.level, s.last_at AS "lastAt"
             FROM recruitment_surveyor_scores s JOIN recruitment_project rp ON rp.id = s.project_id AND rp.organization_tenant_id = $1
             JOIN tenants t ON t.id = rp.tenant_id
            WHERE s.cedula = $2 ORDER BY s.last_at DESC NULLS LAST`,
          [orgId, doc],
        )
      : [];
    const f = NETWORK_SCORE_FIELDS;
    return {
      cedula: doc || null,
      score:
        cd[f.general] !== undefined || cd[f.level]
          ? { general: cd[f.general], level: cd[f.level], calidad: cd[f.quality], integridad: cd[f.integrity], productividad: cd[f.productivity], cuotas: cd[f.quotas], total: cd[f.total], projects: cd[f.projects] }
          : null,
      projects,
    };
  }

  // ── Internos ──

  private view(s: any) {
    return {
      total: s.total,
      valid: s.valid,
      days: s.days,
      calidad: s.calidad,
      integridad: s.integridad,
      productividad: s.productividad,
      cuotas: s.cuotas,
      general: s.general,
      level: s.level,
      lastAt: s.last_at,
      computedAt: s.computed_at,
    } as Record<ScoreDimension | 'general' | 'total' | 'valid' | 'days' | 'level' | 'lastAt' | 'computedAt', any>;
  }

  private async project(tenantId: string) {
    const [p] = await this.ds.query(`SELECT id, tenant_id, organization_tenant_id FROM recruitment_project WHERE tenant_id = $1`, [tenantId]);
    if (!p) throw new NotFoundException('La cuenta no tiene proyecto');
    return p as { id: string; tenant_id: string; organization_tenant_id: string | null };
  }

  /** Campos del score de la red en la base central (solo lectura, grupo «Red de personas»). */
  private async ensureNetworkFields(orgId: string) {
    const defs = [
      { key: NETWORK_SCORE_FIELDS.level, label: 'Nivel en la red', type: 'select', options: [...LEVELS.map((l) => l.label), INSUFFICIENT], sort: 892 },
      { key: NETWORK_SCORE_FIELDS.general, label: 'Score en la red', type: 'number', options: null, sort: 893 },
      { key: NETWORK_SCORE_FIELDS.quality, label: 'Score de calidad en la red', type: 'number', options: null, sort: 894 },
      { key: NETWORK_SCORE_FIELDS.integrity, label: 'Score de integridad en la red', type: 'number', options: null, sort: 895 },
      { key: NETWORK_SCORE_FIELDS.productivity, label: 'Score de productividad en la red', type: 'number', options: null, sort: 896 },
      { key: NETWORK_SCORE_FIELDS.quotas, label: 'Score de aporte a cuotas en la red', type: 'number', options: null, sort: 897 },
      { key: NETWORK_SCORE_FIELDS.total, label: 'Encuestas en la red', type: 'number', options: null, sort: 898 },
      { key: NETWORK_SCORE_FIELDS.projects, label: 'Proyectos con encuestas', type: 'number', options: null, sort: 899 },
    ];
    await this.ds.query(
      `INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, options, field_group, sort_order, is_nullable, validations)
       SELECT $1::uuid, d.key, d.label, d.type, d.options, 'Red de personas', d.sort, true, '{"readOnly": true, "source": "score"}'::jsonb
         FROM jsonb_to_recordset($2::jsonb) AS d(key text, label text, type text, options jsonb, sort int)
        WHERE NOT EXISTS (SELECT 1 FROM custom_fields f WHERE f.tenant_id = $1::uuid AND f.field_key = d.key)`,
      [orgId, JSON.stringify(defs)],
    );
  }
}
