import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentQuestionnaireColumn } from '../entities/recruitment-questionnaire-column.entity';
import { Survey } from '../../surveys/survey.entity';
import { listQuestions } from '../questionnaire-flow';
import { ResponseReview } from './response-review.entity';
import { ResponseReviewComment } from './response-review-comment.entity';
import { ResponseCorrection } from './response-correction.entity';
import { CRITERION_STATES, FINAL_STATUSES, parseCriteria, type CriterionState, type FinalStatus, type ReviewCriterion } from './review.constants';
import { buildSurveySheet, type SheetQuestionColumn, type SurveySheet } from './survey-sheet';

export interface ReviewActor {
  id?: string | null;
  name?: string | null;
}
export interface ResponseReviewView {
  responseId: string;
  createdAt: Date;
  /** Respuestas tal como las dio el encuestador. */
  original: Record<string, unknown>;
  /** Respuestas con las correcciones vigentes aplicadas (lo que se envía a Survey). */
  effective: Record<string, unknown>;
  review: { finalStatus: FinalStatus | null; criteria: ResponseReview['criteria']; reviewedByName: string | null; reviewedAt: Date | null; locked: boolean } | null;
  comments: ResponseReviewComment[];
  corrections: ResponseCorrection[];
  criteria: ReviewCriterion[];
}

const MAX_TEXT = 4000;

/**
 * Revisión de las respuestas del cuestionario del proyecto, aparte de la encuesta (que queda pura):
 * estado final, criterios, comentarios y correcciones con su valor original. Una respuesta liquidada
 * en Survey queda bloqueada.
 */
@Injectable()
export class ReviewService {
  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentQuestionnaireColumn) private readonly columns: Repository<RecruitmentQuestionnaireColumn>,
    @InjectRepository(Survey) private readonly surveys: Repository<Survey>,
    @InjectRepository(ResponseReview) private readonly reviews: Repository<ResponseReview>,
    @InjectRepository(ResponseReviewComment) private readonly comments: Repository<ResponseReviewComment>,
    @InjectRepository(ResponseCorrection) private readonly corrections: Repository<ResponseCorrection>,
    private readonly ds: DataSource,
  ) {}

  /** Criterios de revisión que usa el proyecto. «Estado Final» siempre está. */
  async setCriteria(tenantId: string, raw: unknown): Promise<ReviewCriterion[]> {
    const project = await this.projects.findOne({ where: { tenantId } });
    if (!project) throw new NotFoundException('La cuenta no tiene proyecto');
    const criteria = parseCriteria(raw);
    await this.projects.update({ id: project.id }, { reviewCriteria: criteria });
    return criteria;
  }

  async get(tenantId: string, responseId: string): Promise<ResponseReviewView> {
    const { project, survey } = await this.context(tenantId);
    const response = await this.response(survey, responseId);
    const [review, comments, corrections] = await Promise.all([
      this.reviews.findOne({ where: { responseId } }),
      this.comments.find({ where: { responseId }, order: { createdAt: 'ASC' } }),
      this.corrections.find({ where: { responseId }, order: { createdAt: 'ASC' } }),
    ]);
    const effective = { ...(response.response_data ?? {}) };
    for (const [field, value] of this.activeCorrections(corrections)) effective[field] = value;
    return {
      responseId,
      createdAt: response.created_at,
      original: response.response_data ?? {},
      effective,
      review: review
        ? { finalStatus: review.finalStatus, criteria: review.criteria ?? {}, reviewedByName: review.reviewedByName, reviewedAt: review.reviewedAt, locked: review.locked }
        : null,
      comments,
      corrections,
      criteria: parseCriteria(project.reviewCriteria),
    };
  }

  /** Estado final y criterios. `finalStatus: null` deja la encuesta sin estado final (no se paga). */
  async setReview(
    tenantId: string,
    responseId: string,
    body: { finalStatus?: unknown; criteria?: unknown },
    actor: ReviewActor,
  ): Promise<ResponseReviewView> {
    const { project, survey } = await this.context(tenantId);
    await this.response(survey, responseId);
    const current = await this.reviews.findOne({ where: { responseId } });
    this.assertEditable(current);
    const patch: Partial<ResponseReview> = {};
    if (body.finalStatus !== undefined) {
      if (body.finalStatus !== null && !(String(body.finalStatus) in FINAL_STATUSES)) {
        throw new BadRequestException(`Estado final no válido: usa ${Object.values(FINAL_STATUSES).join(', ')}`);
      }
      patch.finalStatus = (body.finalStatus as FinalStatus | null) ?? null;
    }
    if (body.criteria !== undefined) {
      const enabled = parseCriteria(project.reviewCriteria);
      const raw = body.criteria && typeof body.criteria === 'object' ? (body.criteria as Record<string, any>) : {};
      const next: ResponseReview['criteria'] = { ...(current?.criteria ?? {}) };
      for (const [key, value] of Object.entries(raw)) {
        if (!enabled.includes(key as ReviewCriterion)) throw new BadRequestException(`El proyecto no usa el criterio «${key}»`);
        const state = value?.state ?? null;
        if (state !== null && !(String(state) in CRITERION_STATES)) throw new BadRequestException(`Estado no válido para ${key}: usa ${Object.values(CRITERION_STATES).join(', ')}`);
        const observation = typeof value?.observation === 'string' ? value.observation.trim().slice(0, MAX_TEXT) || null : null;
        next[key as ReviewCriterion] = { observation, state: state as CriterionState | null };
      }
      patch.criteria = next;
    }
    const stamp = { reviewedBy: actor.id ?? null, reviewedByName: actor.name ?? null, reviewedAt: new Date() };
    if (current) await this.reviews.update({ id: current.id }, { ...patch, ...stamp });
    else await this.reviews.insert({ projectId: project.id, responseId, criteria: {}, ...patch, ...stamp });
    return this.get(tenantId, responseId);
  }

  async addComment(tenantId: string, responseId: string, raw: unknown, actor: ReviewActor): Promise<ResponseReviewView> {
    const { project, survey } = await this.context(tenantId);
    await this.response(survey, responseId);
    const body = typeof raw === 'string' ? raw.trim() : '';
    if (!body) throw new BadRequestException('Escribe el comentario');
    await this.comments.insert({ projectId: project.id, responseId, body: body.slice(0, MAX_TEXT), authorId: actor.id ?? null, authorName: actor.name ?? null });
    return this.get(tenantId, responseId);
  }

  /** Corrige la respuesta de una pregunta. Queda el valor original y el corregido; la respuesta no se toca. */
  async correct(
    tenantId: string,
    responseId: string,
    body: { fieldName?: unknown; value?: unknown; reason?: unknown },
    actor: ReviewActor,
  ): Promise<ResponseReviewView> {
    const { project, survey } = await this.context(tenantId);
    const response = await this.response(survey, responseId);
    this.assertEditable(await this.reviews.findOne({ where: { responseId } }));
    const fieldName = typeof body.fieldName === 'string' ? body.fieldName : '';
    if (!listQuestions(survey.flowJson).some((q) => q.name === fieldName)) throw new BadRequestException('Esa pregunta no está en el cuestionario');
    if (body.value === undefined) throw new BadRequestException('Falta el valor corregido');
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, MAX_TEXT) || null : null;
    await this.corrections.insert({
      projectId: project.id,
      responseId,
      fieldName,
      originalValue: ((response.response_data ?? {})[fieldName] ?? null) as any,
      correctedValue: body.value as any,
      reason,
      authorId: actor.id ?? null,
      authorName: actor.name ?? null,
    });
    return this.get(tenantId, responseId);
  }

  /** Revierte una corrección: vuelve a valer la anterior vigente o la respuesta original. */
  async revertCorrection(tenantId: string, correctionId: string, actor: ReviewActor): Promise<ResponseReviewView> {
    const { project } = await this.context(tenantId);
    const correction = await this.corrections.findOne({ where: { id: correctionId, projectId: project.id } });
    if (!correction) throw new NotFoundException('Corrección no encontrada');
    this.assertEditable(await this.reviews.findOne({ where: { responseId: correction.responseId } }));
    if (!correction.revertedAt) await this.corrections.update({ id: correction.id }, { revertedAt: new Date(), revertedByName: actor.name ?? null });
    return this.get(tenantId, correction.responseId);
  }

  /** Hoja completa para Survey: preguntas (con correcciones) y el bloque de control al final. */
  async sheet(tenantId: string): Promise<SurveySheet> {
    const { project, survey } = await this.context(tenantId);
    const columns = (await this.columns.find({ where: { projectId: project.id } })).filter((c) => c.kind !== 'review') as unknown as SheetQuestionColumn[];
    const responses: { id: string; created_at: Date; response_data: Record<string, unknown>; document_number: string | null }[] = await this.ds.query(
      // `created_at` es timestamp sin zona: se lee en la zona de la base (no la del servidor de la aplicación).
      `SELECT r.id, r.created_at AT TIME ZONE current_setting('TimeZone') AS created_at, r.response_data, c.document_number
         FROM survey_responses r LEFT JOIN clients c ON c.id = r.record_id AND c.deleted_at IS NULL
        WHERE r.survey_id = $1 ORDER BY r.created_at, r.id`,
      [survey.id],
    );
    const ids = responses.map((r) => r.id);
    const [reviews, corrections] = ids.length
      ? await Promise.all([
          this.reviews.find({ where: { responseId: In(ids) } }),
          this.corrections.find({ where: { responseId: In(ids), revertedAt: IsNull() }, order: { createdAt: 'ASC' } }),
        ])
      : [[], []];
    const byResponse = new Map<string, Map<string, unknown>>();
    for (const c of corrections) {
      const m = byResponse.get(c.responseId) ?? new Map<string, unknown>();
      m.set(c.fieldName, c.correctedValue);
      byResponse.set(c.responseId, m);
    }
    return buildSurveySheet({
      columns,
      questions: listQuestions(survey.flowJson),
      criteria: parseCriteria(project.reviewCriteria),
      responses: responses.map((r) => ({ id: r.id, createdAt: new Date(r.created_at), responseData: r.response_data ?? {}, surveyorDocument: r.document_number })),
      reviews: new Map(reviews.map((r) => [r.responseId, r])),
      corrections: byResponse,
    });
  }

  // ── Internos ──

  /** Vale la última corrección sin revertir de cada pregunta. */
  private activeCorrections(all: ResponseCorrection[]): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const c of all) if (!c.revertedAt) out.set(c.fieldName, c.correctedValue);
    return out;
  }

  private assertEditable(review: ResponseReview | null) {
    if (review?.locked) throw new ConflictException('La encuesta ya está liquidada en Survey: su revisión no se puede cambiar');
  }

  private async context(tenantId: string) {
    const project = await this.projects.findOne({ where: { tenantId } });
    const survey = project?.questionnaireSurveyId ? await this.surveys.findOne({ where: { id: project.questionnaireSurveyId } }) : null;
    if (!project || !survey) throw new BadRequestException('El proyecto aún no tiene cuestionario');
    return { project, survey };
  }

  private async response(survey: Survey, responseId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(responseId)) throw new BadRequestException('Respuesta no válida');
    const [row] = await this.ds.query(
      `SELECT id, created_at AT TIME ZONE current_setting('TimeZone') AS created_at, response_data FROM survey_responses WHERE id = $1 AND survey_id = $2`,
      [responseId, survey.id],
    );
    if (!row) throw new NotFoundException('La respuesta no es del cuestionario de este proyecto');
    return row as { id: string; created_at: Date; response_data: Record<string, unknown> };
  }
}
