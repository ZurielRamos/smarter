import { BadRequestException, ConflictException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { EntityManager, Not } from 'typeorm';
import { Organization } from '../companies/entities/organization.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { Tenant } from '../tenants/tenant.entity';
import { MappingError, parseSurveyDate } from './survey-client.mapper';
import {
  SurveyProject,
  hashSurveyProject,
  normalizeSurveyProject,
  projectToSurvey,
  readOnlyPatch,
  surveyProjectToPatch,
} from './survey-project.mapper';
import type { ClaimedRow, SurveySyncService } from './survey-sync.service';

const ENTITY = 'project';
const CLIENT_WAIT_SECONDS = 30;

export interface SurveyProjectListItem {
  id: number;
  nombre: string;
  cliente: string | null;
  /** Id del cliente en Survey (para filtrar por el cliente elegido). */
  clienteId: number | null;
  estado: number;
  linkedTenantId: string | null;
  linkedTenantName: string | null;
}

/**
 * Sincronización de proyectos: el proyecto de una cuenta reclutadora (`recruitment_project`)
 * cuya organización tiene «Sincronizar con Survey» ↔ un registro de `proyectos` en Survey.
 *
 * - En el outbox, `tenant_id` es la organización y `entity_id` el id del proyecto.
 * - Un proyecto de Survey sin cuenta en Smarter no se trae solo: se vincula desde la vista
 *   general del proyecto (`link`), y a partir de ahí se sincroniza en ambos sentidos.
 * - Los campos de solo lectura (muestra restante, versiones) siempre se toman de Survey.
 */
export class SurveyProjectSync {
  private readonly logger = new Logger('SurveyProjectSync');

  constructor(private readonly core: SurveySyncService) {}

  private get ds() {
    return this.core.ds;
  }

  /** Organización que sincroniza el proyecto, o null si no sincroniza. */
  async syncedOrgFor(project: Pick<RecruitmentProject, 'organizationTenantId'>): Promise<string | null> {
    const orgId = project.organizationTenantId;
    if (!orgId) return null;
    return (await this.core.isSyncedTenant(orgId)) ? orgId : null;
  }

  /** Id en Survey del cliente del proyecto (null si no tiene cliente o aún no está en Survey). */
  private async clientSurveyId(em: EntityManager, project: RecruitmentProject, orgId: string): Promise<number | null> {
    if (!project.clientOrganizationId) return null;
    const client = await em.getRepository(Organization).findOne({ where: { id: project.clientOrganizationId, tenantId: orgId }, withDeleted: true });
    return client?.surveyId ?? null;
  }

  private async localHash(em: EntityManager, project: RecruitmentProject, orgId: string): Promise<string | null> {
    try {
      return hashSurveyProject(projectToSurvey(project, await this.clientSurveyId(em, project, orgId)));
    } catch {
      return null;
    }
  }

  // ───────────────────────────── Smarter → Survey ─────────────────────────────

  /** Encola el proyecto si su organización sincroniza y Survey no tiene ya este estado. Lo llama el subscriber. */
  async enqueueProject(em: EntityManager, project: RecruitmentProject): Promise<void> {
    const orgId = await this.syncedOrgFor(project);
    if (!orgId) return;
    // Los proyectos se crean en Survey y aquí solo se vinculan: sin vínculo no se envía (no se crea en Survey).
    if (project.surveyId == null) return;
    if (project.surveySyncHash && (await this.localHash(em, project, orgId)) === project.surveySyncHash) return;
    await this.core.enqueue(em, orgId, project.id, 'upsert', ENTITY);
  }

  async send(row: ClaimedRow): Promise<void> {
    const repo = this.ds.getRepository(RecruitmentProject);
    const project = await repo.findOne({ where: { id: row.entityId } });
    // El proyecto ya no existe o ya no pertenece a la organización que sincroniza: nada que enviar.
    if (!project || (await this.syncedOrgFor(project)) !== row.tenantId) return this.core.markSent(row);
    // Sin vínculo no se crea en Survey (cambios ya encolados antes de esta regla incluidos).
    if (project.surveyId == null) return this.core.markSent(row);
    const orgId = row.tenantId;

    // Un id survey escrito a mano antes de sincronizar no se pisa con los datos de Smarter:
    // se vincula y se traen los de Survey, que es quien los tiene.
    if (project.surveyId != null && !project.surveySyncHash) {
      try {
        await this.importExisting(project, project.surveyId, orgId);
        return this.core.markSent(row);
      } catch (err) {
        const message = (err as Error)?.message || String(err);
        if (err instanceof ServiceUnavailableException) return this.core.failTransient(row, message, null);
        await this.conflict(this.ds.manager, orgId, project, 'INVALID_DATA', `No se pudo vincular con el proyecto ${project.surveyId} de Survey: ${message}`, { surveyId: project.surveyId });
        return this.core.failPermanent(row, message, null);
      }
    }

    let clientSurveyId: number | null = null;
    if (project.clientOrganizationId) {
      const client = await this.ds.getRepository(Organization).findOne({ where: { id: project.clientOrganizationId, tenantId: orgId }, withDeleted: true });
      if (client && client.surveyId == null && !client.deletedAt) {
        // El cliente se está enviando: el proyecto espera a que Survey le asigne un id.
        return this.core.failTransient(row, `El cliente «${client.name}» aún no está en Survey`, null);
      }
      clientSurveyId = client?.surveyId ?? null;
    }

    let fields: SurveyProject;
    try {
      fields = projectToSurvey(project, clientSurveyId);
    } catch (err) {
      if (err instanceof MappingError) {
        await this.conflict(this.ds.manager, orgId, project, 'INVALID_DATA', `No se puede enviar a Survey: ${err.message}`, { name: project.name });
        return this.core.failPermanent(row, err.message, null);
      }
      throw err;
    }

    const res = await this.core.post('/smarter_sync/sync', {
      event: 'project.upserted',
      event_id: `${row.id}:${row.enqueueSeq}`,
      sent_at: new Date().toISOString(),
      data: { smarter_id: project.tenantId, survey_id: project.surveyId, ...fields },
    });

    if (res.status === 200 && res.body?.ok === true && Number.isInteger(res.body.survey_id) && res.body.proyecto) {
      const saved = normalizeSurveyProject(res.body.proyecto);
      await repo.update(
        { id: project.id },
        {
          surveyId: res.body.survey_id,
          surveySyncHash: hashSurveyProject(saved.fields),
          surveySyncedAt: new Date(),
          // Survey guarda la muestra como FLOAT: se toma su valor para que ambos coincidan.
          sample: saved.fields.muestra,
          ...readOnlyPatch(saved.readOnly),
        },
      );
      return this.core.markSent(row);
    }
    const detail = `Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`;
    if ([400, 404, 409, 422].includes(res.status)) {
      await this.conflict(this.ds.manager, orgId, project, 'INVALID_DATA', detail, { sent: { ...fields, content_contract: undefined, content_contract_enc: undefined, content_contract_coor: undefined, email_welcome: undefined }, response: res.body ?? null });
      return this.core.failPermanent(row, detail, res.status);
    }
    return this.core.failTransient(row, detail, res.status);
  }

  // ───────────────────────────── Survey → Smarter ─────────────────────────────

  /** Aplica un proyecto leído de Survey. Solo afecta proyectos ya vinculados. Idempotente. */
  async applyInbound(orgId: string, raw: Record<string, unknown>): Promise<'updated' | 'echo' | 'skipped'> {
    const id = Number(raw.id);
    if (!Number.isInteger(id) || id <= 0) return 'skipped';
    return this.ds.transaction(async (em) => {
      const repo = em.getRepository(RecruitmentProject);
      const project = await repo.findOne({ where: { surveyId: id, organizationTenantId: orgId } });
      if (!project) return 'skipped' as const;

      const { fields, readOnly } = normalizeSurveyProject(raw);
      const hash = hashSurveyProject(fields);
      const clientOrgId = await this.resolveClient(em, orgId, project, fields, raw);
      if (clientOrgId === false) return 'skipped' as const;

      if (project.surveySyncHash === hash) {
        // Solo cambió algo que calcula Survey (por ejemplo, la muestra restante al liquidar).
        await repo.update({ id: project.id }, { ...readOnlyPatch(readOnly), surveySyncedAt: new Date() });
        return 'echo' as const;
      }

      const localChanged = (await this.localHash(em, project, orgId)) !== project.surveySyncHash;
      if (localChanged) {
        const [{ ms }] = await em.query(
          `SELECT (EXTRACT(EPOCH FROM updated_at AT TIME ZONE current_setting('TimeZone')) * 1000)::bigint AS ms FROM recruitment_project WHERE id = $1`,
          [project.id],
        );
        const remoteAt = parseSurveyDate(String(raw.modified)).getTime();
        const details = { surveyId: id, name: project.name };
        if (Number(ms) >= remoteAt) {
          await this.conflict(em, orgId, project, 'LOCAL_WINS', 'Hubo cambios en ambos sistemas. Se conservó el de Smarter, que es más reciente.', details);
          await repo.update({ id: project.id }, readOnlyPatch(readOnly));
          await this.core.enqueue(em, orgId, project.id, 'upsert', ENTITY);
          return 'skipped' as const;
        }
        await this.conflict(em, orgId, project, 'REMOTE_WINS', 'Hubo cambios en ambos sistemas. Se aplicó el de Survey, que es más reciente.', details);
        await em.query(
          `UPDATE survey_sync_outbox SET status = 'sent', sent_at = now(), updated_at = now()
            WHERE entity = $1 AND entity_id = $2 AND status = 'pending' AND (locked_until IS NULL OR locked_until < now())`,
          [ENTITY, project.id],
        );
      }

      let patch;
      try {
        patch = surveyProjectToPatch(fields, readOnly, clientOrgId);
      } catch (err) {
        if (err instanceof MappingError) {
          await this.conflict(em, orgId, project, 'INVALID_DATA', `El proyecto de Survey no cabe en Smarter: ${err.message}`, { surveyId: id });
          return 'skipped' as const;
        }
        throw err;
      }
      await repo.update({ id: project.id }, { ...patch, surveySyncHash: hash, surveySyncedAt: new Date() });
      return 'updated' as const;
    });
  }

  /**
   * Empresa de Smarter que corresponde al `cliente_id` de Survey. Devuelve false (y registra el
   * conflicto) si el cliente no existe en Smarter, para no cambiar el cliente del proyecto a ciegas.
   */
  private async resolveClient(em: EntityManager, orgId: string, project: RecruitmentProject, fields: SurveyProject, raw: Record<string, unknown>): Promise<string | null | false> {
    if (fields.cliente_id === null) return null;
    const client = await em.getRepository(Organization).findOne({ where: { tenantId: orgId, surveyId: fields.cliente_id }, withDeleted: true });
    if (client) return client.id;
    await this.conflict(em, orgId, project, 'INVALID_DATA', `El cliente ${fields.cliente_id} del proyecto de Survey no existe en Smarter.`, { surveyId: Number(raw.id) });
    return false;
  }

  // ───────────────────────────── Vincular y listar ─────────────────────────────

  /** Proyectos de Survey, con la cuenta de Smarter a la que están vinculados. */
  async listSurveyProjects(): Promise<SurveyProjectListItem[]> {
    if (!this.core.globalEnabled) throw new ServiceUnavailableException('La sincronización con Survey está apagada');
    const res = await this.core.post('/smarter_sync/projects', {});
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) {
      throw new ServiceUnavailableException(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
    }
    const linked: { survey_id: number; tenant_id: string; name: string }[] = await this.ds.query(
      `SELECT p.survey_id, p.tenant_id, t.name FROM recruitment_project p JOIN tenants t ON t.id = p.tenant_id WHERE p.survey_id IS NOT NULL`,
    );
    const bySurvey = new Map(linked.map((l) => [Number(l.survey_id), l]));
    return res.body.items.map((it: any) => {
      const l = bySurvey.get(Number(it.id));
      return {
        id: Number(it.id),
        nombre: String(it.nombre ?? ''),
        cliente: it.cliente ?? null,
        clienteId: it.cliente_id != null && Number(it.cliente_id) > 0 ? Number(it.cliente_id) : null,
        estado: Number(it.estado),
        linkedTenantId: l?.tenant_id ?? null,
        linkedTenantName: l?.name ?? null,
      };
    });
  }

  /**
   * Vincula el proyecto de una cuenta con un proyecto existente de Survey. Los datos de Survey
   * reemplazan los del proyecto en Smarter (Survey es el sistema que ya los tiene); después se
   * envía el proyecto a Survey para que guarde el id de la cuenta (`id_smarter`).
   */
  async link(project: RecruitmentProject, surveyId: number): Promise<void> {
    const orgId = await this.syncedOrgFor(project);
    if (!orgId) throw new BadRequestException('La organización de este proyecto no sincroniza con Survey');
    if (project.surveyId != null) throw new ConflictException('Este proyecto ya está vinculado con Survey');
    const repo = this.ds.getRepository(RecruitmentProject);
    const other = await repo.findOne({ where: { surveyId, id: Not(project.id) } });
    if (other) {
      const tenant = await this.ds.getRepository(Tenant).findOne({ where: { id: other.tenantId } });
      throw new ConflictException(`Ese proyecto de Survey ya está vinculado a la cuenta «${tenant?.name ?? other.tenantId}»`);
    }
    await this.importExisting(project, surveyId, orgId);
    // Sus segmentos llegan de inmediato, sin esperar a la siguiente lectura.
    await this.core.segments.pullProject(orgId, { ...project, surveyId }).catch((err) => this.logger.warn(`Segmentos del proyecto ${surveyId}: ${(err as Error)?.message || err}`));
    // Y las personas del proyecto (membresías de Survey): sus contactos se crean en la cuenta.
    await this.core.network?.materializeProject(project.tenantId).catch((err) => this.logger.warn(`Contactos del proyecto ${surveyId}: ${(err as Error)?.message || err}`));
    this.logger.log(`Proyecto ${project.tenantId} vinculado con el proyecto ${surveyId} de Survey`);
  }

  /** Trae un proyecto de Survey y reemplaza con él los datos del proyecto de Smarter. */
  private async importExisting(project: RecruitmentProject, surveyId: number, orgId: string): Promise<void> {
    const res = await this.core.post('/smarter_sync/project', { id: surveyId });
    if (res.status === 404) throw new NotFoundException('Ese proyecto no existe en Survey');
    if (res.status !== 200 || res.body?.ok !== true || !res.body.proyecto) {
      throw new ServiceUnavailableException(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
    }
    const { fields, readOnly } = normalizeSurveyProject(res.body.proyecto);
    await this.ds.transaction(async (em) => {
      let clientOrgId: string | null = null;
      if (fields.cliente_id !== null) {
        const client = await em.getRepository(Organization).findOne({ where: { tenantId: orgId, surveyId: fields.cliente_id } });
        if (!client) {
          throw new BadRequestException(`El cliente de ese proyecto (id ${fields.cliente_id} en Survey) aún no está en Smarter. Haz la primera carga de clientes y vuelve a intentarlo.`);
        }
        clientOrgId = client.id;
      }
      let patch;
      try {
        patch = surveyProjectToPatch(fields, readOnly, clientOrgId);
      } catch (err) {
        if (err instanceof MappingError) throw new BadRequestException(`El proyecto de Survey no cabe en Smarter: ${err.message}`);
        throw err;
      }
      await em.getRepository(RecruitmentProject).update(
        { id: project.id },
        { ...patch, surveyId, surveySyncHash: hashSurveyProject(fields), surveySyncedAt: new Date() },
      );
      // Para que Survey guarde `id_smarter` (el resto de campos ya coincide).
      await this.core.enqueue(em, orgId, project.id, 'upsert', ENTITY);
    });
  }

  /** Encola los proyectos de la organización que difieren de Survey o que nunca se enviaron. */
  async reconcile(orgId: string): Promise<number> {
    const projects = await this.ds.getRepository(RecruitmentProject).find({ where: { organizationTenantId: orgId } });
    let enqueued = 0;
    for (const p of projects) {
      // Sin vínculo no se envía: los proyectos se crean en Survey.
      if (p.surveyId == null) continue;
      if (p.surveySyncHash && (await this.localHash(this.ds.manager, p, orgId)) === p.surveySyncHash) continue;
      await this.core.enqueue(this.ds.manager, orgId, p.id, 'upsert', ENTITY);
      enqueued++;
    }
    return enqueued;
  }

  private conflict(em: EntityManager, orgId: string, project: RecruitmentProject, code: 'INVALID_DATA' | 'LOCAL_WINS' | 'REMOTE_WINS', message: string, details: Record<string, unknown>) {
    return this.core.recordConflict(em, orgId, project.id, project.surveyId, code, message, details, ENTITY);
  }
}
