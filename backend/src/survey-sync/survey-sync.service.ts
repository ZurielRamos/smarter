import { BadRequestException, ConflictException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { Organization } from '../companies/entities/organization.entity';
import { Tenant } from '../tenants/tenant.entity';
import { ConflictCode, SurveySyncConflict } from './entities/survey-sync-conflict.entity';
import { SurveySyncCursor } from './entities/survey-sync-cursor.entity';
import { OutboxEntity, OutboxOp } from './entities/survey-sync-outbox.entity';
import { SurveyProjectSync } from './survey-project-sync';
import { SurveySegmentSync, segmentsSyncEnabled } from './survey-segment-sync';
import { SurveyContactSync } from './survey-contact-sync';
import { SurveyMembershipSync } from './survey-membership-sync';
import { ContactNetworkService } from '../contact-network/contact-network.service';
import {
  MappingError,
  SurveyClient,
  SurveyClientRecord,
  hashSurveyClient,
  normalizeSurveyClient,
  organizationToSurveyClient,
  parseSurveyDate,
  surveyClientToOrganizationPatch,
} from './survey-client.mapper';
import { returnedRows } from './pg-returning';
import { signBody } from './survey-sync.signature';

const ENTITY = 'organization';
const CACHE_TTL_MS = 15_000;
const LOCK_SECONDS = 60;
const MAX_ATTEMPTS = 20;
const MAX_BACKOFF_MS = 15 * 60_000;
const HTTP_TIMEOUT_MS = 15_000;
const PULL_PAGE = 200;
const PULL_MAX_PAGES = 50;
const PULL_LOCK_KEY = 7203042;
interface ChangesPage {
  items: Record<string, unknown>[];
  has_more: boolean;
}
const PG_UNIQUE_VIOLATION = '23505';
const EPOCH = '1970-01-01 00:00:00';

export interface SurveyResponse {
  status: number;
  body: any;
}

export type ClaimedRow = { id: string; tenantId: string; entity: OutboxEntity; entityId: string; op: OutboxOp; enqueueSeq: number; attempts: number };

/**
 * Sincronización de clientes (empresas `client`) entre una cuenta organización de
 * Smarter y Survey. Ver .kiro/specs/survey-sync/design.md.
 *
 * - Smarter → Survey: cada cambio se encola en `survey_sync_outbox` dentro de la misma
 *   transacción y un worker lo envía con reintentos.
 * - Survey → Smarter: Smarter consulta periódicamente los cambios de Survey (`pull`).
 * - El hash del último estado común (`organizations.survey_sync_hash`) evita que un cambio
 *   vuelva como eco.
 */
@Injectable()
export class SurveySyncService {
  private readonly logger = new Logger(SurveySyncService.name);
  private readonly tenantCache = new Map<string, { value: boolean; at: number }>();
  private backfilling = new Set<string>();
  /** Proyectos (cuentas reclutadoras de la organización). */
  readonly projects: SurveyProjectSync;
  /** Segmentos (tarifas de liquidación) de esos proyectos. */
  readonly segments: SurveySegmentSync;
  /** Encuestadores de Survey → contactos de la base central. */
  readonly contacts: SurveyContactSync;
  /** Vinculaciones de Survey (`users_proyectos`) → membresías. */
  readonly memberships: SurveyMembershipSync;

  constructor(
    @InjectDataSource() readonly ds: DataSource,
    private readonly config: ConfigService,
    /** Red de contactos: crea los contactos locales de los proyectos vinculados. */
    @Optional() readonly network?: ContactNetworkService,
  ) {
    this.projects = new SurveyProjectSync(this);
    this.segments = new SurveySegmentSync(this);
    this.contacts = new SurveyContactSync(this);
    this.memberships = new SurveyMembershipSync(this);
  }

  // ───────────────────────────── Configuración ─────────────────────────────

  /** Interruptor global: SURVEY_SYNC_ENABLED=true más la URL y el secreto de Survey. */
  get globalEnabled(): boolean {
    return this.config.get<string>('SURVEY_SYNC_ENABLED') === 'true' && !!this.baseUrl && !!this.secret;
  }

  private get baseUrl(): string {
    return (this.config.get<string>('SURVEY_SYNC_BASE_URL') ?? '').replace(/\/+$/, '');
  }

  private get secret(): string {
    return this.config.get<string>('SURVEY_SYNC_SECRET') ?? '';
  }

  /** La cuenta sincroniza si el interruptor global está activo y su marcador `surveySync` también. */
  async isSyncedTenant(tenantId: string): Promise<boolean> {
    if (!this.globalEnabled) return false;
    const hit = this.tenantCache.get(tenantId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    const tenant = await this.ds.getRepository(Tenant).findOne({ where: { id: tenantId }, select: { id: true, isOrganization: true, features: true } });
    const value = !!tenant?.isOrganization && tenant.features?.surveySync === true;
    this.tenantCache.set(tenantId, { value, at: Date.now() });
    return value;
  }

  invalidateCache(tenantId?: string) {
    if (tenantId) this.tenantCache.delete(tenantId);
    else this.tenantCache.clear();
  }

  /** Cuentas que sincronizan (para el worker). */
  async syncedTenantIds(): Promise<string[]> {
    if (!this.globalEnabled) return [];
    const rows: { id: string }[] = await this.ds.query(
      `SELECT id FROM tenants WHERE is_organization = true AND deleted_at IS NULL AND features->>'surveySync' = 'true'`,
    );
    return rows.map((r) => r.id);
  }

  // ───────────────────────────── Regla de nombre único ─────────────────────────────

  /**
   * Survey no admite dos clientes con el mismo nombre (comparación exacta, incluso con
   * clientes desactivados). Smarter aplica la misma regla en las cuentas que sincronizan,
   * para que el error salga al registrar y no después, al enviar.
   * Los clientes eliminados en Smarter que ya existen en Survey cuentan: allí quedan inactivos.
   */
  async assertClientNameAvailable(tenantId: string, type: string, name: string | undefined, selfId: string | null, em?: EntityManager) {
    if (type !== 'client' || !name || !(await this.isSyncedTenant(tenantId))) return;
    const rows: { id: string }[] = await (em ?? this.ds).query(
      `SELECT id FROM organizations
        WHERE tenant_id = $1 AND type = 'client' AND name = $2
          AND ($3::uuid IS NULL OR id <> $3)
          AND (deleted_at IS NULL OR survey_id IS NOT NULL)
        LIMIT 1`,
      [tenantId, name.trim(), selfId],
    );
    if (rows.length) {
      throw new ConflictException({
        code: 'DUPLICATE_NAME',
        message: 'Ya existe un cliente con este nombre. Survey no admite clientes con nombre repetido.',
      });
    }
  }

  // ───────────────────────────── Cola de salida (Smarter → Survey) ─────────────────────────────

  /**
   * Encola el cambio de una empresa si corresponde. Se llama desde el subscriber, dentro de
   * la transacción del cambio. No hace nada si la cuenta no sincroniza, si la empresa no es
   * un cliente, o si Survey ya tiene exactamente este estado.
   */
  async enqueueOrganization(em: EntityManager, org: Organization): Promise<void> {
    if (org.type !== 'client' || !(await this.isSyncedTenant(org.tenantId))) return;
    let client: SurveyClient;
    try {
      client = organizationToSurveyClient(org);
    } catch (err) {
      if (err instanceof MappingError) {
        await this.recordConflict(em, org.tenantId, org.id, org.surveyId, 'INVALID_DATA', `No se puede enviar a Survey: ${err.message}`, { name: org.name });
        return;
      }
      throw err;
    }
    if (org.surveyId != null && org.surveySyncHash === hashSurveyClient(client)) return;
    await this.enqueue(em, org.tenantId, org.id, org.deletedAt ? 'delete' : 'upsert');
  }

  /** Para una eliminación (soft delete), que no pasa por afterUpdate. */
  async enqueueOrganizationDeleted(em: EntityManager, tenantId: string, id: string): Promise<void> {
    const org = await em.getRepository(Organization).findOne({ where: { id, tenantId }, withDeleted: true });
    if (!org || org.type !== 'client' || org.surveyId == null || !(await this.isSyncedTenant(tenantId))) return;
    await this.enqueue(em, tenantId, id, 'delete');
  }

  /** Uso interno de la sincronización. Una sola fila pendiente por entidad: los cambios seguidos se funden. */
  async enqueue(em: EntityManager, tenantId: string, entityId: string, op: OutboxOp, entity: OutboxEntity = 'organization') {
    await em.query(
      `INSERT INTO survey_sync_outbox (tenant_id, entity, entity_id, op)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (entity, entity_id) WHERE status = 'pending'
       DO UPDATE SET op = EXCLUDED.op,
                     enqueue_seq = survey_sync_outbox.enqueue_seq + 1,
                     available_at = now(), attempts = 0, updated_at = now()`,
      [tenantId, entity, entityId, op],
    );
  }

  /** Procesa los cambios pendientes. Devuelve cuántos intentó. */
  async processOutbox(limit = 25): Promise<number> {
    if (!this.globalEnabled) return 0;
    const rows: any[] = returnedRows(await this.ds.query(
      `UPDATE survey_sync_outbox SET locked_until = now() + make_interval(secs => $2)
        WHERE id IN (
          SELECT id FROM survey_sync_outbox
           WHERE status = 'pending' AND available_at <= now()
             AND (locked_until IS NULL OR locked_until < now())
           ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, tenant_id, entity, entity_id, op, enqueue_seq, attempts`,
      [limit, LOCK_SECONDS],
    ));
    for (const r of rows) {
      const row: ClaimedRow = { id: r.id, tenantId: r.tenant_id, entity: r.entity, entityId: r.entity_id, op: r.op, enqueueSeq: r.enqueue_seq, attempts: r.attempts };
      try {
        await this.sendOne(row);
      } catch (err) {
        await this.failTransient(row, (err as Error)?.message || String(err), null);
      }
    }
    return rows.length;
  }

  private async sendOne(row: ClaimedRow) {
    if (!(await this.isSyncedTenant(row.tenantId))) {
      // La cuenta dejó de sincronizar: se conserva el cambio para cuando se reactive.
      await this.postpone(row, 60);
      return;
    }
    if (row.entity === 'project') return this.projects.send(row);
    if (row.entity === 'segment') return this.segments.send(row);
    const org = await this.ds.getRepository(Organization).findOne({ where: { id: row.entityId, tenantId: row.tenantId }, withDeleted: true });
    if (!org || org.type !== 'client') return this.markSent(row);
    // Eliminada antes de llegar a Survey: no hay nada que borrar allí.
    if (org.deletedAt && org.surveyId == null) return this.markSent(row);

    let client: SurveyClient;
    try {
      client = organizationToSurveyClient(org);
    } catch (err) {
      if (err instanceof MappingError) {
        await this.recordConflict(this.ds.manager, row.tenantId, org.id, org.surveyId, 'INVALID_DATA', `No se puede enviar a Survey: ${err.message}`, { name: org.name });
        return this.failPermanent(row, err.message, null);
      }
      throw err;
    }

    const res = await this.post('/smarter_sync/sync', {
      event: org.deletedAt ? 'organization.deleted' : 'organization.upserted',
      event_id: `${row.id}:${row.enqueueSeq}`,
      sent_at: new Date().toISOString(),
      data: { smarter_id: org.id, survey_id: org.surveyId, ...client },
    });

    if (res.status === 200 && res.body?.ok === true && Number.isInteger(res.body.survey_id) && res.body.cliente) {
      const saved = normalizeSurveyClient(res.body.cliente);
      await this.ds.getRepository(Organization).update({ id: org.id }, { surveyId: res.body.survey_id, surveySyncHash: hashSurveyClient(saved), surveySyncedAt: new Date() });
      return this.markSent(row);
    }
    const detail = `Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`;
    if (res.status === 409 || res.status === 422 || res.status === 400) {
      const code: ConflictCode = res.body?.code === 'DUPLICATE_DOCUMENT' ? 'DUPLICATE_DOCUMENT' : res.body?.code === 'DUPLICATE_NAME' ? 'DUPLICATE_NAME' : 'INVALID_DATA';
      await this.recordConflict(this.ds.manager, row.tenantId, org.id, org.surveyId, code, detail, { sent: client, response: res.body ?? null });
      return this.failPermanent(row, detail, res.status);
    }
    return this.failTransient(row, detail, res.status);
  }

  /** Deja la fila pendiente para más tarde sin contar un intento. Uso interno. */
  async postpone(row: ClaimedRow, seconds: number) {
    await this.ds.query(`UPDATE survey_sync_outbox SET locked_until = NULL, available_at = now() + make_interval(secs => $2) WHERE id = $1`, [row.id, seconds]);
  }

  /** Uso interno. */
  async markSent(row: ClaimedRow) {
    // Si el cambio se volvió a encolar mientras se enviaba, la fila sigue pendiente.
    await this.ds.query(
      `UPDATE survey_sync_outbox SET status = 'sent', sent_at = now(), locked_until = NULL, last_error = NULL, last_status_code = 200, updated_at = now()
        WHERE id = $1 AND enqueue_seq = $2`,
      [row.id, row.enqueueSeq],
    );
    await this.ds.query(`UPDATE survey_sync_outbox SET locked_until = NULL WHERE id = $1 AND status = 'pending'`, [row.id]);
  }

  /** Uso interno. */
  async failPermanent(row: ClaimedRow, error: string, status: number | null) {
    await this.ds.query(
      `UPDATE survey_sync_outbox SET status = 'failed', locked_until = NULL, attempts = attempts + 1, last_error = $2, last_status_code = $3, updated_at = now()
        WHERE id = $1 AND enqueue_seq = $4`,
      [row.id, error.slice(0, 2000), status, row.enqueueSeq],
    );
    await this.ds.query(`UPDATE survey_sync_outbox SET locked_until = NULL WHERE id = $1 AND status = 'pending'`, [row.id]);
  }

  /** Uso interno. */
  async failTransient(row: ClaimedRow, error: string, status: number | null) {
    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) return this.failPermanent(row, `Sin respuesta tras ${attempts} intentos: ${error}`, status);
    const delay = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** attempts);
    this.logger.warn(`Survey sync ${row.id}: ${error} (intento ${attempts}, reintento en ${Math.round(delay / 1000)}s)`);
    await this.ds.query(
      `UPDATE survey_sync_outbox SET attempts = $2, locked_until = NULL, last_error = $3, last_status_code = $4,
              available_at = now() + make_interval(secs => $5), updated_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [row.id, attempts, error.slice(0, 2000), status, delay / 1000],
    );
  }

  // ───────────────────────────── Consulta de cambios (Survey → Smarter) ─────────────────────────────

  /**
   * Lee los cambios de Survey desde el cursor y los aplica. Devuelve cuántos registros leyó.
   * Un cambio que no se puede aplicar por un conflicto queda registrado y el cursor avanza;
   * un error inesperado detiene la lectura sin avanzar, para reintentar el mismo registro.
   */
  async pullTenant(tenantId: string): Promise<number> {
    if (!(await this.isSyncedTenant(tenantId))) return 0;
    const qr = this.ds.createQueryRunner();
    await qr.connect();
    try {
      const [{ ok }] = await qr.query('SELECT pg_try_advisory_lock($1, hashtext($2)) AS ok', [PULL_LOCK_KEY, tenantId]);
      if (!ok) return 0;
      try {
        // Una sola llamada trae la primera página de cada entidad y los segmentos; solo si alguna
        // entidad tiene más páginas (importación inicial) se siguen pidiendo por separado.
        const batch = await this.fetchBatch(tenantId);
        // Primero los clientes: los proyectos los referencian.
        const clients = await this.pullLocked(tenantId, 'organization', (raw) => this.applyInbound(tenantId, raw), 'organization', 1, undefined, batch?.entities.organization);
        // Encuestadores de Survey → contactos de la base central (entidad «user» en Survey).
        const people = await this.pullLocked(tenantId, 'contact', (raw) => this.contacts.applyInbound(tenantId, raw), 'user', 1, (page) => this.contacts.applyBatch(tenantId, page), batch?.entities.user);
        // Última liquidación de cada encuestador (después de los encuestadores, a cuyas personas se pasa).
        // Con la lectura conjunta, una versión de Survey sin liquidaciones simplemente no las trae (sin otra llamada).
        const liquidationPage = batch ? (batch.entities.liquidation ?? { items: [], has_more: false }) : undefined;
        const liquidations = await this.pullLocked(tenantId, 'liquidation', async () => undefined, 'liquidation', 1, (page) => this.contacts.applyLiquidations(tenantId, page), liquidationPage);
        if (people && !liquidations) await this.contacts.refreshLiquidationFields(tenantId).catch(() => 0);
        const projects = await this.pullLocked(tenantId, 'project', (raw) => this.projects.applyInbound(tenantId, raw), 'project', 1, undefined, batch?.entities.project);
        // Quién está en qué proyecto (después de encuestadores y proyectos, de los que depende).
        const members = await this.pullLocked(tenantId, 'membership', async () => undefined, 'membership', 1, (page) => this.memberships.applyBatch(tenantId, page), batch?.entities.membership);
        // Los segmentos dependen de que el proyecto ya esté vinculado.
        const segments = await this.segments.pull(tenantId, batch ? { projectIds: batch.segmentProjects, items: batch.segments } : undefined);
        return clients + people + liquidations + projects + members + segments;
      } finally {
        await qr.query('SELECT pg_advisory_unlock($1, hashtext($2))', [PULL_LOCK_KEY, tenantId]).catch(() => undefined);
      }
    } finally {
      await qr.release();
    }
  }

  /**
   * Resincroniza a demanda los encuestadores y vinculaciones (estado de los contratos) de un proyecto de Survey,
   * sin cursor: trae todas las del proyecto y las aplica igual que la sincronización periódica. Espera hasta 20 s
   * si hay una lectura en curso de la organización.
   */
  async syncProjectMembers(orgId: string, surveyProjectId: number): Promise<{ users: number; memberships: number; skipped: number }> {
    if (!(await this.isSyncedTenant(orgId))) throw new BadRequestException('La organización del proyecto no sincroniza con Survey');
    const qr = this.ds.createQueryRunner();
    await qr.connect();
    try {
      let locked = false;
      for (let i = 0; i < 20 && !locked; i++) {
        [{ ok: locked }] = await qr.query('SELECT pg_try_advisory_lock($1, hashtext($2)) AS ok', [PULL_LOCK_KEY, orgId]);
        if (!locked) await new Promise((r) => setTimeout(r, 1000));
      }
      if (!locked) throw new ServiceUnavailableException('Hay una sincronización con Survey en curso. Intenta de nuevo en un minuto.');
      try {
        const res = await this.post('/smarter_sync/project_members', { proyecto_id: surveyProjectId });
        if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.users) || !Array.isArray(res.body.memberships)) {
          throw new ServiceUnavailableException(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
        }
        // Primero los encuestadores (las vinculaciones los necesitan ligados a su persona central).
        await this.contacts.applyBatch(orgId, res.body.users);
        const m = await this.memberships.applyBatch(orgId, res.body.memberships);
        return { users: res.body.users.length, memberships: m.upserted, skipped: m.skipped };
      } finally {
        await qr.query('SELECT pg_advisory_unlock($1, hashtext($2))', [PULL_LOCK_KEY, orgId]).catch(() => undefined);
      }
    } finally {
      await qr.release();
    }
  }
  /**
   * Primera página de clientes, encuestadores, proyectos y vinculaciones, más los segmentos de los
   * proyectos vinculados, en una sola llamada a Survey. Si falla, cada entidad se lee por separado.
   */
  private async fetchBatch(tenantId: string): Promise<{ entities: Record<'organization' | 'user' | 'project' | 'membership', ChangesPage> & { liquidation?: ChangesPage }; segmentProjects: number[]; segments: Record<string, unknown>[] } | null> {
    const cursors = await this.ds.getRepository(SurveySyncCursor).find({ where: { tenantId } });
    const at = (entity: string) => {
      const c = cursors.find((x) => x.entity === entity);
      return { since: c?.since ?? EPOCH, after_id: c?.afterId ?? 0 };
    };
    const linked: { survey_id: number }[] = await this.ds.query(
      `SELECT survey_id FROM recruitment_project WHERE organization_tenant_id = $1 AND survey_id IS NOT NULL`,
      [tenantId],
    );
    const segmentProjects = segmentsSyncEnabled() ? linked.map((p) => Number(p.survey_id)) : [];
    try {
      const res = await this.post('/smarter_sync/batch_changes', {
        cursors: { organization: at('organization'), user: at('contact'), project: at('project'), membership: at('membership'), liquidation: at('liquidation') },
        limit: PULL_PAGE,
        segment_projects: segmentProjects,
      });
      const e = res.body?.entities;
      const valid = (x: any): x is ChangesPage => !!x && Array.isArray(x.items);
      if (res.status !== 200 || res.body?.ok !== true || !e || !['organization', 'user', 'project', 'membership'].every((k) => valid(e[k])) || !Array.isArray(res.body.segments)) {
        this.logger.warn(`Survey batch_changes (${tenantId}) respondió ${res.status}; se lee cada entidad por separado`);
        return null;
      }
      return { entities: e, segmentProjects, segments: res.body.segments };
    } catch (err) {
      this.logger.warn(`Survey batch_changes (${tenantId}): ${(err as Error)?.message || err}`);
      return null;
    }
  }
  /**
   * Lee una entidad desde su cursor. Con `parallel` > 1 aplica los registros de cada página en grupos
   * concurrentes (la entidad debe serializar por su cuenta lo que no pueda ir en paralelo) y avanza el
   * cursor al terminar cada grupo.
   */
  private async pullLocked(
    tenantId: string,
    entity: OutboxEntity,
    apply: (raw: Record<string, unknown>) => Promise<unknown>,
    remoteEntity: string = entity,
    parallel = 1,
    applyPage?: (items: Record<string, unknown>[]) => Promise<unknown>,
    firstPage?: ChangesPage,
  ): Promise<number> {
    const repo = this.ds.getRepository(SurveySyncCursor);
    const cursor = (await repo.findOne({ where: { tenantId, entity } })) ?? repo.create({ tenantId, entity, since: EPOCH, afterId: 0 });
    let total = 0;
    try {
      for (let page = 0; page < PULL_MAX_PAGES; page++) {
        let body: ChangesPage;
        if (page === 0 && firstPage) {
          body = firstPage;
        } else {
          const res = await this.post('/smarter_sync/changes', { entity: remoteEntity, since: cursor.since, after_id: cursor.afterId, limit: PULL_PAGE });
          if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.items)) {
            throw new Error(`Survey respondió ${res.status}${res.body?.message ? `: ${res.body.message}` : ''}`);
          }
          body = res.body;
        }
        const items: Record<string, unknown>[] = body.items;
        if (applyPage && items.length) {
          // Página completa de una vez (importaciones grandes).
          await applyPage(items);
          const last = items[items.length - 1];
          cursor.since = String(last.modified);
          cursor.afterId = Number(last.id);
          total += items.length;
          await repo.save(cursor);
        }
        for (let i = 0; applyPage ? false : i < items.length; i += parallel) {
          const group = items.slice(i, i + parallel);
          await Promise.all(group.map((raw) => apply(raw)));
          const last = group[group.length - 1];
          cursor.since = String(last.modified);
          cursor.afterId = Number(last.id);
          total += group.length;
          // Guarda el avance seguido: si el proceso se reinicia, no repite lo ya leído.
          if (parallel > 1 || total % 25 === 0) await repo.save(cursor);
        }
        cursor.lastPullAt = new Date();
        cursor.lastError = null;
        await repo.save(cursor);
        if (!body.has_more) break;
      }
    } catch (err) {
      cursor.lastError = ((err as Error)?.message || String(err)).slice(0, 1000);
      await repo.save(cursor);
      this.logger.warn(`Survey pull ${entity} (${tenantId}): ${cursor.lastError}`);
    }
    return total;
  }

  /** Aplica un cliente leído de Survey. Idempotente. */
  async applyInbound(tenantId: string, raw: Record<string, unknown>): Promise<'created' | 'updated' | 'linked' | 'echo' | 'skipped'> {
    const id = Number(raw.id);
    if (!Number.isInteger(id) || id <= 0) return 'skipped';
    const record: SurveyClientRecord = { id, modified: String(raw.modified), ...normalizeSurveyClient(raw) };
    const hash = hashSurveyClient(record);
    try {
      return await this.ds.transaction((em) => this.applyInboundTx(em, tenantId, record, hash));
    } catch (err) {
      if ((err as { code?: string })?.code === PG_UNIQUE_VIOLATION) {
        await this.recordConflict(this.ds.manager, tenantId, null, id, 'DUPLICATE_DOCUMENT', 'Smarter ya tiene otra empresa con el mismo documento o el mismo cliente de Survey.', { survey: record });
        return 'skipped';
      }
      throw err;
    }
  }

  private async applyInboundTx(em: EntityManager, tenantId: string, rec: SurveyClientRecord, hash: string) {
    const orgs = em.getRepository(Organization);
    const now = new Date();
    let org = await orgs.findOne({ where: { tenantId, surveyId: rec.id }, withDeleted: true });

    if (org && org.surveySyncHash === hash) return 'echo' as const;

    if (!org) {
      const match = await this.findUnlinkedMatch(em, tenantId, rec);
      if (match === 'conflict') {
        await this.recordConflict(em, tenantId, null, rec.id, 'DUPLICATE_NAME', `Ya existe en Smarter un cliente "${rec.nombre}" que no corresponde al de Survey (documento distinto).`, { survey: rec });
        return 'skipped' as const;
      }
      if (match) {
        org = match;
      } else {
        const created = await this.createFromSurvey(em, tenantId, rec, hash, now);
        return created ? ('created' as const) : ('skipped' as const);
      }
      // Emparejado por NIT o por nombre: se vincula y se aplica el estado de Survey.
      const patch = await this.toPatch(em, tenantId, rec, org);
      if (!patch) return 'skipped' as const;
      if (await this.nameTaken(em, tenantId, rec.nombre, org.id)) {
        await this.recordConflict(em, tenantId, org.id, rec.id, 'DUPLICATE_NAME', `Ya existe otro cliente "${rec.nombre}" en Smarter.`, { survey: rec });
        return 'skipped' as const;
      }
      await orgs.update({ id: org.id }, { ...patch, surveyId: rec.id, surveySyncHash: hash, surveySyncedAt: now });
      return 'linked' as const;
    }

    if (org.deletedAt) {
      await this.recordConflict(em, tenantId, org.id, rec.id, 'DELETED_LOCALLY', 'El cliente se eliminó en Smarter pero cambió en Survey. No se restauró.', { survey: rec });
      return 'skipped' as const;
    }

    // ¿Smarter tiene cambios que Survey aún no recibió?
    let localChanged = false;
    try {
      localChanged = hashSurveyClient(organizationToSurveyClient(org)) !== org.surveySyncHash;
    } catch {
      localChanged = true;
    }
    if (localChanged) {
      const remoteAt = parseSurveyDate(rec.modified).getTime();
      // `updated_at` es `timestamp` sin zona: se lee en la zona de la base de datos para no depender de la del servidor de la aplicación.
      const [{ ms }] = await em.query(
        `SELECT (EXTRACT(EPOCH FROM updated_at AT TIME ZONE current_setting('TimeZone')) * 1000)::bigint AS ms FROM organizations WHERE id = $1`,
        [org.id],
      );
      const localAt = Number(ms);
      const details = { survey: rec, smarter: organizationToSurveyClient(org) };
      if (localAt >= remoteAt) {
        await this.recordConflict(em, tenantId, org.id, rec.id, 'LOCAL_WINS', 'Hubo cambios en ambos sistemas. Se conservó el de Smarter, que es más reciente.', details);
        await this.enqueue(em, tenantId, org.id, 'upsert');
        return 'skipped' as const;
      }
      await this.recordConflict(em, tenantId, org.id, rec.id, 'REMOTE_WINS', 'Hubo cambios en ambos sistemas. Se aplicó el de Survey, que es más reciente.', details);
      await em.query(`UPDATE survey_sync_outbox SET status = 'sent', sent_at = now(), updated_at = now() WHERE entity = $1 AND entity_id = $2 AND status = 'pending' AND (locked_until IS NULL OR locked_until < now())`, [ENTITY, org.id]);
    }

    const patch = await this.toPatch(em, tenantId, rec, org);
    if (!patch) return 'skipped' as const;
    if (org.name !== rec.nombre && (await this.nameTaken(em, tenantId, rec.nombre, org.id))) {
      await this.recordConflict(em, tenantId, org.id, rec.id, 'DUPLICATE_NAME', `Ya existe otro cliente "${rec.nombre}" en Smarter.`, { survey: rec });
      return 'skipped' as const;
    }
    await orgs.update({ id: org.id }, { ...patch, surveySyncHash: hash, surveySyncedAt: now });
    return 'updated' as const;
  }

  /** Convierte el cliente de Survey a campos de la empresa, o registra por qué no cabe en Smarter. */
  private async toPatch(em: EntityManager, tenantId: string, rec: SurveyClientRecord, org: Organization | null) {
    try {
      return surveyClientToOrganizationPatch(rec, org);
    } catch (err) {
      if (err instanceof MappingError) {
        await this.recordConflict(em, tenantId, org?.id ?? null, rec.id, 'INVALID_DATA', `El cliente de Survey no cabe en Smarter: ${err.message}`, { survey: rec });
        return null;
      }
      throw err;
    }
  }

  private async createFromSurvey(em: EntityManager, tenantId: string, rec: SurveyClientRecord, hash: string, now: Date): Promise<boolean> {
    const patch = await this.toPatch(em, tenantId, rec, null);
    if (!patch) return false;
    if (await this.nameTaken(em, tenantId, rec.nombre, null)) {
      await this.recordConflict(em, tenantId, null, rec.id, 'DUPLICATE_NAME', `Ya existe un cliente "${rec.nombre}" en Smarter.`, { survey: rec });
      return false;
    }
    const orgs = em.getRepository(Organization);
    await orgs.save(orgs.create({ ...patch, tenantId, type: 'client', surveyId: rec.id, surveySyncHash: hash, surveySyncedAt: now }));
    return true;
  }

  /**
   * Busca la empresa de Smarter que corresponde a un cliente de Survey que aún no está
   * vinculado. Primero por NIT; sin NIT, por nombre exacto cuando ninguno de los dos tiene NIT.
   * Devuelve 'conflict' si hay una empresa con el mismo NIT o nombre que no es la misma.
   */
  private async findUnlinkedMatch(em: EntityManager, tenantId: string, rec: SurveyClientRecord): Promise<Organization | 'conflict' | null> {
    const orgs = em.getRepository(Organization);
    if (rec.nit) {
      const byDoc = await orgs.findOne({ where: { tenantId, documentNumber: rec.nit } });
      if (byDoc) return byDoc.type === 'client' && byDoc.surveyId == null ? byDoc : 'conflict';
      return null;
    }
    const byName = await orgs.findOne({ where: { tenantId, type: 'client', name: rec.nombre, surveyId: IsNull() } });
    if (byName) return byName.documentNumber ? 'conflict' : byName;
    return null;
  }

  private async nameTaken(em: EntityManager, tenantId: string, name: string, selfId: string | null): Promise<boolean> {
    const rows: unknown[] = await em.query(
      `SELECT 1 FROM organizations WHERE tenant_id = $1 AND type = 'client' AND name = $2 AND ($3::uuid IS NULL OR id <> $3) AND (deleted_at IS NULL OR survey_id IS NOT NULL) LIMIT 1`,
      [tenantId, name, selfId],
    );
    return rows.length > 0;
  }

  // ───────────────────────────── Reconciliación y primera carga ─────────────────────────────

  /**
   * Encola las empresas `client` que difieren de lo que Survey tiene (o que nunca se enviaron).
   * Sirve para la primera carga y para ponerse al día tras haber apagado la sincronización.
   */
  async reconcile(tenantId: string): Promise<{ enqueued: number }> {
    if (!(await this.isSyncedTenant(tenantId))) return { enqueued: 0 };
    let enqueued = await this.reconcileClients(tenantId);
    enqueued += await this.projects.reconcile(tenantId);
    enqueued += await this.segments.reconcile(tenantId);
    return { enqueued };
  }

  private async reconcileClients(tenantId: string): Promise<number> {
    let enqueued = 0;
    const repo = this.ds.getRepository(Organization);
    const BATCH = 500;
    for (let skip = 0; ; skip += BATCH) {
      const orgs = await repo.find({ where: { tenantId, type: 'client' }, withDeleted: true, order: { createdAt: 'ASC', id: 'ASC' }, skip, take: BATCH });
      if (!orgs.length) break;
      for (const org of orgs) {
        // Una empresa eliminada que nunca se envió no existe en Survey: no hay nada que borrar.
        if (org.deletedAt && org.surveyId == null) continue;
        try {
          const same = org.surveyId != null && org.surveySyncHash === hashSurveyClient(organizationToSurveyClient(org));
          if (same) continue;
        } catch {
          // Datos que no caben en Survey: el envío lo registrará como conflicto.
        }
        await this.enqueue(this.ds.manager, tenantId, org.id, org.deletedAt ? 'delete' : 'upsert');
        enqueued++;
      }
    }
    return enqueued;
  }

  /**
   * Primera carga: lee todo Survey desde el principio (vincula por NIT o crea lo que falta)
   * y después encola lo que Survey no tiene. Corre en segundo plano.
   */
  startBackfill(tenantId: string): boolean {
    if (this.backfilling.has(tenantId)) return false;
    this.backfilling.add(tenantId);
    void (async () => {
      try {
        await this.ds.getRepository(SurveySyncCursor).delete({ tenantId });
        let guard = 0;
        // El pull lee hasta 50 páginas por vuelta; se repite hasta agotar Survey.
        while (guard++ < 200 && (await this.pullTenant(tenantId)) > 0) {
          /* sigue */
        }
        await this.reconcile(tenantId);
      } catch (err) {
        this.logger.error(`Primera carga de Survey (${tenantId}): ${(err as Error)?.message || err}`);
      } finally {
        this.backfilling.delete(tenantId);
      }
    })();
    return true;
  }

  isBackfilling(tenantId: string) {
    return this.backfilling.has(tenantId);
  }

  // ───────────────────────────── Utilidades ─────────────────────────────

  async recordConflict(em: EntityManager, tenantId: string, entityId: string | null, surveyId: number | null, code: ConflictCode, message: string, details: Record<string, unknown> | null, entity: OutboxEntity = 'organization') {
    // Un mismo conflicto sin resolver no se duplica.
    const existing: unknown[] = await em.query(
      `SELECT 1 FROM survey_sync_conflicts WHERE tenant_id = $1 AND entity = $6 AND resolved = false AND code = $2 AND entity_id IS NOT DISTINCT FROM $3::uuid AND survey_id IS NOT DISTINCT FROM $4::int AND message = $5 LIMIT 1`,
      [tenantId, code, entityId, surveyId, message, entity],
    );
    if (existing.length) return;
    await em.getRepository(SurveySyncConflict).insert({ tenantId, entity, entityId, surveyId, code, message, details: details as any });
  }

  /** Cabecera (fila 1) de una pestaña de Google Sheets, leída por Survey con su service account. */
  async sheetHeaders(sheetId: string, sheet: string): Promise<{ sheet: string; headers: { letter: string; header: string }[] }> {
    const res = await this.post('/smarter_sync/sheet_headers', { sheet_id: sheetId, sheet });
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.headers)) {
      const msg = res.body?.message ? String(res.body.message) : `Survey respondió ${res.status}`;
      throw new ServiceUnavailableException(`No se pudo leer la hoja: ${msg}`);
    }
    return {
      sheet: String(res.body.sheet ?? sheet),
      headers: res.body.headers
        .filter((h: any) => typeof h?.letter === 'string' && String(h.header ?? '').trim() !== '')
        .map((h: any) => ({ letter: String(h.letter), header: String(h.header) })),
    };
  }

  /**
   * Pestañas de una hoja de Google (las lee Survey con su cuenta de servicio). Sin `sheetId`, la hoja que ya
   * usan los proyectos de Survey.
   */
  async sheetTabs(sheetId?: string | null): Promise<{
    sheetId: string;
    title: string;
    tabs: { title: string; index: number; rows: number | null; projects: { id: number; nombre: string }[] }[];
    knownSheets: { sheetId: string; projects: number }[];
  }> {
    const res = await this.post('/smarter_sync/sheet_tabs', sheetId ? { sheet_id: sheetId } : {});
    if (res.status !== 200 || res.body?.ok !== true || !Array.isArray(res.body.tabs)) {
      const msg = res.body?.message ? String(res.body.message) : `Survey respondió ${res.status}`;
      throw new ServiceUnavailableException(`No se pudieron leer las pestañas: ${msg}`);
    }
    return {
      sheetId: String(res.body.sheet_id),
      title: String(res.body.title ?? ''),
      tabs: res.body.tabs.map((t: any) => ({
        title: String(t.title),
        index: Number(t.index),
        rows: t.rows === null || t.rows === undefined ? null : Number(t.rows),
        projects: Array.isArray(t.projects) ? t.projects.map((p: any) => ({ id: Number(p.id), nombre: String(p.nombre) })) : [],
      })),
      knownSheets: Array.isArray(res.body.known_sheets) ? res.body.known_sheets.map((k: any) => ({ sheetId: String(k.sheet_id), projects: Number(k.projects) })) : [],
    };
  }

  /** POST firmado a Survey. Lanza si no hay respuesta (red, tiempo agotado). */
  async post(path: string, payload: Record<string, unknown>): Promise<SurveyResponse> {
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Timestamp': String(timestamp),
        'X-Sync-Signature': signBody(this.secret, timestamp, body),
      },
      body,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed };
  }
}
