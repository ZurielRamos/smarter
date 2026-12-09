import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { Survey } from '../../surveys/survey.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { listQuestions } from '../questionnaire-flow';
import { answerText, surveyDate } from '../review/survey-sheet';
import { SMARTER_SYSTEM_FIELDS, smarterSourceEnabled, type ResponseField } from './response-sources';
import { RecruitmentSmarterSync } from './smarter-sync.entity';

/**
 * Fuente «cuestionario Smarter»: las respuestas completas del cuestionario del proyecto pasan a las encuestas del
 * proyecto como texto por campo (preguntas «q:<nombre>», con el título de la opción; datos de la respuesta
 * «sys:…»: fecha en hora de Colombia, cédula del contacto encuestador y ubicación del GPS).
 */
@Injectable()
export class SmarterSourceService {
  private readonly logger = new Logger(SmarterSourceService.name);
  private readonly running = new Set<string>();

  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(Survey) private readonly surveys: Repository<Survey>,
    @InjectRepository(RecruitmentSmarterSync) private readonly states: Repository<RecruitmentSmarterSync>,
    private readonly ds: DataSource,
  ) {}

  /** Campos de la fuente: datos de la respuesta y preguntas del cuestionario (vacío si no hay cuestionario). */
  async fields(project: RecruitmentProject): Promise<ResponseField[]> {
    if (!smarterSourceEnabled()) return [];
    if (!project.questionnaireSurveyId) return [];
    const survey = await this.surveys.findOne({ where: { id: project.questionnaireSurveyId } });
    if (!survey) return [];
    return [...SMARTER_SYSTEM_FIELDS, ...listQuestions(survey.flowJson).map((q) => ({ key: `q:${q.name}`, label: q.statement || q.label || q.name, source: 'smarter' as const }))];
  }

  async state(projectId: string) {
    return this.states.findOne({ where: { projectId } });
  }

  /** Proyectos con cuestionario cuyas respuestas cambiaron desde la última copia (o que nunca se copiaron). */
  async dueProjects(): Promise<string[]> {
    if (!smarterSourceEnabled()) return [];
    const rows: { tenant_id: string }[] = await this.ds.query(
      `SELECT p.tenant_id FROM recruitment_project p
         LEFT JOIN recruitment_smarter_sync s ON s.project_id = p.id
         LEFT JOIN LATERAL (SELECT max(r.updated_at) AS last, count(*)::int AS n FROM survey_responses r
                             WHERE r.survey_id = p.questionnaire_survey_id AND r.status = 'completed') x ON true
        WHERE p.questionnaire_survey_id IS NOT NULL
          AND (s.project_id IS NULL OR s.survey_id <> p.questionnaire_survey_id OR s.rows <> x.n
               OR date_trunc('milliseconds', x.last AT TIME ZONE current_setting('TimeZone')) > s.last_change_at)`,
    );
    return rows.map((r) => r.tenant_id);
  }

  /** Copia las respuestas del cuestionario. Devuelve cuántas encuestas cambiaron (nuevas, editadas o quitadas). */
  async sync(tenantId: string): Promise<number> {
    if (!smarterSourceEnabled()) return 0;
    const project = await this.projects.findOne({ where: { tenantId } });
    if (!project?.questionnaireSurveyId || this.running.has(project.id)) return 0;
    const survey = await this.surveys.findOne({ where: { id: project.questionnaireSurveyId } });
    if (!survey) return 0;
    this.running.add(project.id);
    try {
      const prev = await this.states.findOne({ where: { projectId: project.id } });
      if (prev && prev.surveyId !== survey.id) {
        // Otro cuestionario: las encuestas del anterior no sirven.
        await this.ds.query(`DELETE FROM recruitment_responses WHERE project_id = $1 AND source = 'smarter'`, [project.id]);
      }
      const questions = listQuestions(survey.flowJson);
      const responses: { id: string; created_at: Date; updated_at: Date; channel: string; response_data: Record<string, any>; document_number: string | null }[] = await this.ds.query(
        // `created_at` es timestamp sin zona: se lee en la zona de la base (no la del servidor de la aplicación).
        `SELECT r.id, r.created_at AT TIME ZONE current_setting('TimeZone') AS created_at, r.updated_at AT TIME ZONE current_setting('TimeZone') AS updated_at,
                r.channel, r.response_data, c.document_number
           FROM survey_responses r LEFT JOIN clients c ON c.id = r.record_id AND c.deleted_at IS NULL
          WHERE r.survey_id = $1 AND r.status = 'completed' ORDER BY r.created_at, r.id`,
        [survey.id],
      );
      const rows = responses.map((r) => {
        const values: Record<string, string> = {};
        const put = (k: string, v: unknown) => {
          const s = v === null || v === undefined ? '' : String(v).trim();
          if (s) values[k] = s;
        };
        put('sys:id', r.id);
        put('sys:fecha', surveyDate(new Date(r.created_at)));
        put('sys:encuestador', r.document_number);
        put('sys:canal', r.channel);
        const loc = r.response_data?.__location__;
        if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng))) {
          put('sys:lat', Number(loc.lat));
          put('sys:lng', Number(loc.lng));
          if (Number.isFinite(Number(loc.accuracy))) put('sys:accuracy', Math.round(Number(loc.accuracy)));
        }
        for (const q of questions) put(`q:${q.name}`, answerText(r.response_data?.[q.name], q));
        return { key: r.id, values, hash: createHash('sha256').update(JSON.stringify(values)).digest('hex') };
      });
      let changed = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const [res]: { n: number }[] = await this.ds.query(
          `WITH up AS (INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash)
           SELECT $1, 'smarter', v.key, v.values, v.hash FROM jsonb_to_recordset($2::jsonb) AS v(key text, values jsonb, hash text)
           ON CONFLICT (project_id, source, source_key) DO UPDATE SET "values" = EXCLUDED."values", hash = EXCLUDED.hash, removed_at = NULL, updated_at = now()
           WHERE recruitment_responses.hash <> EXCLUDED.hash OR recruitment_responses.removed_at IS NOT NULL
           RETURNING 1) SELECT count(*)::int AS n FROM up`,
          [project.id, JSON.stringify(rows.slice(i, i + 500))],
        );
        changed += res.n;
      }
      // (con CTE: el UPDATE … RETURNING de TypeORM devuelve [filas, cantidad]).
      const [removed]: { n: number }[] = await this.ds.query(
        `WITH gone AS (UPDATE recruitment_responses SET removed_at = now() WHERE project_id = $1 AND source = 'smarter' AND removed_at IS NULL AND NOT (source_key = ANY($2::text[])) RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [project.id, rows.map((r) => r.key)],
      );
      changed += removed.n;
      const last = responses.reduce<Date | null>((a, r) => (!a || new Date(r.updated_at) > a ? new Date(r.updated_at) : a), null);
      await this.states.save(this.states.create({ projectId: project.id, surveyId: survey.id, rows: rows.length, lastChangeAt: last, syncedAt: new Date() }));
      return changed;
    } finally {
      this.running.delete(project.id);
    }
  }
}
