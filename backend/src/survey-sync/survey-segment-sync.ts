import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { EntityManager, In, IsNull, Not } from 'typeorm';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { RecruitmentSegment } from '../reclutamiento/entities/recruitment-segment.entity';
import { MappingError, parseSurveyDate } from './survey-client.mapper';
import { SurveySegment, hashSurveySegment, normalizeSurveySegment, segmentToSurvey, surveySegmentToPatch } from './survey-segment.mapper';
import { SurveySyncCursor } from './entities/survey-sync-cursor.entity';
import type { ClaimedRow, SurveySyncService } from './survey-sync.service';

const ENTITY = 'segment';
/**
 * Los segmentos ya no se sincronizan con Survey: en Smarter son las cuotas de la muestra (reclutamiento/quotas) y
 * los de Survey no se tocan. El código queda por si se reactiva con SURVEY_SEGMENTS_SYNC=true.
 */
export const segmentsSyncEnabled = () => process.env.SURVEY_SEGMENTS_SYNC === 'true';

export interface SurveyQuestion {
  id: number;
  nombre: string;
  letter: string | null;
  active: boolean;
}
export interface SurveyAnswer {
  id: number;
  nombre: string;
}

/**
 * Sincronización de segmentos (tarifas de liquidación) de los proyectos vinculados con Survey.
 *
 * - Smarter → Survey: outbox (`entity = 'segment'`, `tenant_id` = organización). Un segmento
 *   espera a que su proyecto tenga id en Survey.
 * - Survey → Smarter: en cada lectura se trae la lista completa de segmentos de los proyectos
 *   vinculados y se compara. Así se detectan también los que Survey borró (los borra de verdad,
 *   no tiene `modified` que avise).
 * - Survey no deja borrar un segmento usado en liquidaciones: si responde que está en uso, el
 *   segmento se restaura en Smarter y queda un conflicto.
 */
export class SurveySegmentSync {
  private readonly logger = new Logger('SurveySegmentSync');

  constructor(private readonly core: SurveySyncService) {}

  private get ds() {
    return this.core.ds;
  }

  private async projectOf(em: EntityManager, seg: Pick<RecruitmentSegment, 'projectId'>) {
    return em.getRepository(RecruitmentProject).findOne({ where: { id: seg.projectId } });
  }

  private localHash(seg: RecruitmentSegment): string | null {
    try {
      return hashSurveySegment(segmentToSurvey(seg));
    } catch {
      return null;
    }
  }

  // ───────────────────────────── Smarter → Survey ─────────────────────────────

  /** Encola un alta o cambio. Lo llama el subscriber, dentro de la transacción del cambio. */
  async enqueueSegment(em: EntityManager, seg: RecruitmentSegment): Promise<void> {
    if (!segmentsSyncEnabled()) return;
    const project = await this.projectOf(em, seg);
    const orgId = project ? await this.core.projects.syncedOrgFor(project) : null;
    if (!orgId) return;
    if (seg.surveyId != null && seg.surveySyncHash && this.localHash(seg) === seg.surveySyncHash) return;
    await this.core.enqueue(em, orgId, seg.id, 'upsert', ENTITY);
  }

  /** Encola el borrado de un segmento que ya existe en Survey. */
  async enqueueSegmentDeleted(em: EntityManager, seg: RecruitmentSegment): Promise<void> {
    if (!segmentsSyncEnabled()) return;
    if (seg.surveyId == null) return;
    const project = await this.projectOf(em, seg);
    const orgId = project ? await this.core.projects.syncedOrgFor(project) : null;
    if (!orgId) return;
    await this.core.enqueue(em, orgId, seg.id, 'delete', ENTITY);
  }

  async send(row: ClaimedRow): Promise<void> {
    // Pendientes de antes de apagarla: se descartan sin llamar a Survey.
    if (!segmentsSyncEnabled()) return this.core.markSent(row);
    const repo = this.ds.getRepository(RecruitmentSegment);
    const seg = await repo.findOne({ where: { id: row.entityId }, withDeleted: true });
    if (!seg) return this.core.markSent(row);
    const project = await this.projectOf(this.ds.manager, seg);
    if (!project || (await this.core.projects.syncedOrgFor(project)) !== row.tenantId) return this.core.markSent(row);

    if (seg.deletedAt) {
      if (seg.surveyId == null) return this.core.markSent(row);
      const res = await this.core.post('/smarter_sync/sync', { event: 'segment.deleted', event_id: `${row.id}:${row.enqueueSeq}`, data: { survey_id: seg.surveyId } });
      if ((res.status === 200 && res.body?.ok) || res.status === 404) return this.core.markSent(row);
      if (res.status === 409) {
        // Survey no lo borra porque ya se usó en liquidaciones: vuelve a estar en Smarter.
        await repo.restore({ id: seg.id });
        await this.conflict(this.ds.manager, row.tenantId, seg, `No se pudo borrar «${seg.name}» en Survey: ${res.body?.message ?? 'está en uso'}. Se restauró en Smarter.`);
        return this.core.failPermanent(row, res.body?.message ?? 'Segmento en uso', res.status);
      }
      return this.core.failTransient(row, `Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`, res.status);
    }

    if (project.surveyId == null) return this.core.failTransient(row, 'El proyecto aún no está en Survey', null);
    let fields: SurveySegment;
    try {
      fields = segmentToSurvey(seg);
    } catch (err) {
      if (err instanceof MappingError) {
        await this.conflict(this.ds.manager, row.tenantId, seg, `No se puede enviar a Survey: ${err.message}`);
        return this.core.failPermanent(row, err.message, null);
      }
      throw err;
    }
    const res = await this.core.post('/smarter_sync/sync', {
      event: 'segment.upserted',
      event_id: `${row.id}:${row.enqueueSeq}`,
      data: { smarter_id: seg.id, survey_id: seg.surveyId, proyecto_id: project.surveyId, ...fields },
    });
    if (res.status === 200 && res.body?.ok === true && Number.isInteger(res.body.survey_id) && res.body.segmento) {
      const saved = normalizeSurveySegment(res.body.segmento);
      await repo.update(
        { id: seg.id },
        { surveyId: res.body.survey_id, surveySyncHash: hashSurveySegment(saved.fields), surveySyncedAt: new Date(), ...labelPatch(saved.fields, saved.labels) },
      );
      return this.core.markSent(row);
    }
    const detail = `Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`;
    if ([400, 404, 409, 422].includes(res.status)) {
      await this.conflict(this.ds.manager, row.tenantId, seg, detail);
      return this.core.failPermanent(row, detail, res.status);
    }
    return this.core.failTransient(row, detail, res.status);
  }

  // ───────────────────────────── Survey → Smarter ─────────────────────────────

  /** Compara los segmentos de los proyectos vinculados de la organización con los de Survey. */
  /**
   * `prefetched`: segmentos ya traídos en la lectura conjunta. Los proyectos que no estaban en esa lista
   * (vinculados durante esta misma lectura) se piden aparte, para no tomarlos como proyectos sin segmentos.
   */
  async pull(orgId: string, prefetched?: { projectIds: number[]; items: Record<string, unknown>[] }): Promise<number> {
    if (!segmentsSyncEnabled()) return 0;
    const cursors = this.ds.getRepository(SurveySyncCursor);
    const cursor = (await cursors.findOne({ where: { tenantId: orgId, entity: ENTITY } })) ?? cursors.create({ tenantId: orgId, entity: ENTITY, since: '1970-01-01 00:00:00', afterId: 0 });
    try {
      const projects = await this.ds.getRepository(RecruitmentProject).find({ where: { organizationTenantId: orgId, surveyId: Not(IsNull()) } });
      let changes = 0;
      if (projects.length) {
        const known = new Set(prefetched?.projectIds ?? []);
        const items: Record<string, unknown>[] = [...(prefetched?.items ?? [])];
        const missing = projects.filter((p) => !known.has(p.surveyId!)).map((p) => p.surveyId);
        if (missing.length) {
          const res = await this.core.post('/smarter_sync/segments', { proyecto_ids: missing });
          if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) {
            throw new Error(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
          }
          items.push(...res.body.items);
        }
        for (const project of projects) {
          const remote = items.filter((it: any) => Number(it.proyecto_id) === project.surveyId);
          changes += await this.ds.transaction((em) => this.applyProject(em, orgId, project, remote));
        }
      }
      cursor.lastPullAt = new Date();
      cursor.lastError = null;
      await cursors.save(cursor);
      return changes;
    } catch (err) {
      cursor.lastError = ((err as Error)?.message || String(err)).slice(0, 1000);
      await cursors.save(cursor);
      this.logger.warn(`Segmentos (${orgId}): ${cursor.lastError}`);
      return 0;
    }
  }

  /** Trae los segmentos de un proyecto recién vinculado, sin esperar a la siguiente lectura. */
  async pullProject(orgId: string, project: RecruitmentProject): Promise<void> {
    if (!segmentsSyncEnabled()) return;
    if (project.surveyId == null) return;
    const res = await this.core.post('/smarter_sync/segments', { proyecto_ids: [project.surveyId] });
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) return;
    await this.ds.transaction((em) => this.applyProject(em, orgId, project, res.body.items));
  }

  private async applyProject(em: EntityManager, orgId: string, project: RecruitmentProject, remote: Record<string, unknown>[]): Promise<number> {
    const repo = em.getRepository(RecruitmentSegment);
    const local = await repo.find({ where: { projectId: project.id }, withDeleted: true });
    const bySurvey = new Map(local.filter((s) => s.surveyId != null).map((s) => [s.surveyId!, s]));
    const seen = new Set<number>();
    let changes = 0;
    const now = new Date();

    for (const raw of remote) {
      const id = Number(raw.id);
      if (!Number.isInteger(id)) continue;
      seen.add(id);
      const { fields, labels } = normalizeSurveySegment(raw);
      const hash = hashSurveySegment(fields);
      let patch: Partial<RecruitmentSegment>;
      try {
        patch = surveySegmentToPatch(fields, labels);
      } catch (err) {
        if (err instanceof MappingError) {
          await this.core.recordConflict(em, orgId, null, id, 'INVALID_DATA', `El segmento ${id} de Survey no cabe en Smarter: ${err.message}`, { proyecto: project.surveyId }, ENTITY);
          continue;
        }
        throw err;
      }
      const seg = bySurvey.get(id);
      if (!seg) {
        await repo.save(repo.create({ ...patch, tenantId: project.tenantId, projectId: project.id, surveyId: id, surveySyncHash: hash, surveySyncedAt: now }));
        changes++;
        continue;
      }
      // Borrado en Smarter y pendiente de borrar en Survey: no se resucita.
      if (seg.deletedAt) continue;
      if (seg.surveySyncHash === hash) {
        // Solo pueden cambiar los textos de pregunta y respuesta.
        if (labelsDiffer(seg, patch)) await repo.update({ id: seg.id }, labelPatch(fields, labels));
        continue;
      }
      const localChanged = this.localHash(seg) !== seg.surveySyncHash;
      if (localChanged) {
        const [{ ms }] = await em.query(
          `SELECT (EXTRACT(EPOCH FROM updated_at AT TIME ZONE current_setting('TimeZone')) * 1000)::bigint AS ms FROM recruitment_segments WHERE id = $1`,
          [seg.id],
        );
        if (Number(ms) >= parseSurveyDate(String(raw.modified)).getTime()) {
          await this.core.recordConflict(em, orgId, seg.id, id, 'LOCAL_WINS', `«${seg.name}» cambió en ambos sistemas. Se conservó el de Smarter, que es más reciente.`, null, ENTITY);
          await this.core.enqueue(em, orgId, seg.id, 'upsert', ENTITY);
          continue;
        }
        await this.core.recordConflict(em, orgId, seg.id, id, 'REMOTE_WINS', `«${seg.name}» cambió en ambos sistemas. Se aplicó el de Survey, que es más reciente.`, null, ENTITY);
        await this.cancelPending(em, seg.id);
      }
      await repo.update({ id: seg.id }, { ...patch, surveySyncHash: hash, surveySyncedAt: now });
      changes++;
    }

    // Lo que Smarter tiene vinculado y Survey ya no: se borró en Survey.
    const gone = local.filter((s) => s.surveyId != null && !s.deletedAt && !seen.has(s.surveyId));
    if (gone.length) {
      await repo.softDelete({ id: In(gone.map((s) => s.id)) });
      for (const s of gone) await this.cancelPending(em, s.id);
      changes += gone.length;
    }
    return changes;
  }

  private cancelPending(em: EntityManager, segmentId: string) {
    return em.query(
      `UPDATE survey_sync_outbox SET status = 'sent', sent_at = now(), updated_at = now()
        WHERE entity = $1 AND entity_id = $2 AND status = 'pending' AND (locked_until IS NULL OR locked_until < now())`,
      [ENTITY, segmentId],
    );
  }

  /** Encola los segmentos de los proyectos de la organización que Survey no tiene o que difieren. */
  async reconcile(orgId: string): Promise<number> {
    if (!segmentsSyncEnabled()) return 0;
    const rows: RecruitmentSegment[] = await this.ds
      .getRepository(RecruitmentSegment)
      .createQueryBuilder('s')
      .innerJoin(RecruitmentProject, 'p', 'p.id = s.project_id')
      .where('p.organization_tenant_id = :orgId', { orgId })
      .getMany();
    let enqueued = 0;
    for (const s of rows) {
      if (s.surveyId != null && s.surveySyncHash && this.localHash(s) === s.surveySyncHash) continue;
      await this.core.enqueue(this.ds.manager, orgId, s.id, 'upsert', ENTITY);
      enqueued++;
    }
    return enqueued;
  }

  // ───────────────────────────── Preguntas y respuestas ─────────────────────────────

  /** Preguntas del cuestionario del proyecto en Survey (vienen del Drive). */
  async questions(projectSurveyId: number): Promise<SurveyQuestion[]> {
    const res = await this.core.post('/smarter_sync/questions', { proyecto_id: projectSurveyId });
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) {
      throw new ServiceUnavailableException(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
    }
    return res.body.items.map((q: any) => ({ id: Number(q.id), nombre: String(q.nombre ?? ''), letter: q.letter ?? null, active: Number(q.state ?? 1) === 1 }));
  }

  /** Respuestas distintas de una pregunta. */
  async answers(questionId: number): Promise<SurveyAnswer[]> {
    const res = await this.core.post('/smarter_sync/answers', { pregunta_id: questionId });
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) {
      throw new ServiceUnavailableException(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
    }
    return res.body.items.map((a: any) => ({ id: Number(a.id), nombre: String(a.nombre ?? '') }));
  }

  private conflict(em: EntityManager, orgId: string, seg: RecruitmentSegment, message: string) {
    return this.core.recordConflict(em, orgId, seg.id, seg.surveyId, 'INVALID_DATA', message, { name: seg.name }, ENTITY);
  }
}

function labelPatch(f: SurveySegment, l: ReturnType<typeof normalizeSurveySegment>['labels']): Partial<RecruitmentSegment> {
  return {
    questionLabel: f.pregunta_id !== null ? l.pregunta : null,
    answerLabel: f.respuesta_id !== null ? l.respuesta : null,
    questionAddLabel: f.pregunta_id_add !== null ? l.pregunta_add : null,
    answerAddLabel: f.respuesta_id_add !== null ? l.respuesta_add : null,
  };
}

function labelsDiffer(seg: RecruitmentSegment, p: Partial<RecruitmentSegment>) {
  return seg.questionLabel !== p.questionLabel || seg.answerLabel !== p.answerLabel || seg.questionAddLabel !== p.questionAddLabel || seg.answerAddLabel !== p.answerAddLabel;
}
