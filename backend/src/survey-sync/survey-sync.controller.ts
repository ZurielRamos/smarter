import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../auth/module-feature.guard';
import { RequiresFeature } from '../auth/requires-feature.decorator';
import { clampInt } from '../reclutamiento/validation';
import { SurveySyncCursor } from './entities/survey-sync-cursor.entity';
import { SurveySyncConflict } from './entities/survey-sync-conflict.entity';
import { returnedRows } from './pg-returning';
import { SurveySyncAccessGuard } from './survey-sync-access.guard';
import { SurveySyncService } from './survey-sync.service';

const PG_UNIQUE_VIOLATION = '23505';
const OUTBOX_STATUSES = ['pending', 'failed', 'sent'];
/** La lista de proyectos de Survey se guarda unos minutos para no consultar Survey en cada carga del panel. */
const PROJECTS_TTL_MS = 5 * 60_000;
let projectsCache: { at: number; items: { id: number; nombre: string; cliente: string | null; estado: number }[] } | null = null;

/**
 * Estado y operación de la sincronización con Survey de una cuenta organización.
 * Requiere el marcador `surveySync` de la cuenta y rol owner/admin.
 */
@Controller('survey-sync/:tenantId')
@UseGuards(JwtAuthGuard, TenantAccessGuard, SurveySyncAccessGuard, ModuleFeatureGuard)
@RequiresFeature('surveySync')
export class SurveySyncController {
  constructor(
    private readonly sync: SurveySyncService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get('status')
  async status(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    const counts: { status: string; n: string }[] = await this.ds.query(
      `SELECT status, count(*) AS n FROM survey_sync_outbox WHERE tenant_id = $1 GROUP BY status`,
      [tenantId],
    );
    const outbox = { pending: 0, failed: 0, sent: 0 } as Record<string, number>;
    for (const c of counts) outbox[c.status] = Number(c.n);
    const [{ n: openConflicts }] = await this.ds.query(`SELECT count(*) AS n FROM survey_sync_conflicts WHERE tenant_id = $1 AND resolved = false`, [tenantId]);
    const cursors = await this.ds.getRepository(SurveySyncCursor).find({ where: { tenantId } });
    const lastPullAt = cursors.reduce<Date | null>((max, c) => (c.lastPullAt && (!max || c.lastPullAt > max) ? c.lastPullAt : max), null);
    const lastPullError = cursors.map((c) => (c.lastError ? `${c.entity}: ${c.lastError}` : null)).filter(Boolean).join(' · ') || null;
    const [{ clients }] = await this.ds.query(`SELECT count(*)::int AS clients FROM organizations WHERE tenant_id = $1 AND survey_id IS NOT NULL AND deleted_at IS NULL`, [tenantId]);
    const [{ people }] = await this.ds.query(`SELECT count(DISTINCT record_id)::int AS people FROM survey_contact_links WHERE tenant_id = $1`, [tenantId]);
    return {
      linked: { clients, people },
      globalEnabled: this.sync.globalEnabled,
      active: await this.sync.isSyncedTenant(tenantId),
      backfilling: this.sync.isBackfilling(tenantId),
      outbox,
      openConflicts: Number(openConflicts),
      lastPullAt,
      lastPullError,
    };
  }

  /**
   * Proyectos activos en Survey (estado 1) y cuáles ya trabajan en Smarter (vinculados a una cuenta de esta
   * organización). Para el panel de la cuenta central.
   */
  @Get('projects-summary')
  async projectsSummary(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    if (!projectsCache || Date.now() - projectsCache.at > PROJECTS_TTL_MS) {
      projectsCache = { at: Date.now(), items: await this.sync.projects.listSurveyProjects() };
    }
    const linked: { survey_id: number; name: string; slug: string }[] = await this.ds.query(
      `SELECT p.survey_id, coalesce(nullif(p.name, ''), t.name) AS name, t.slug FROM recruitment_project p JOIN tenants t ON t.id = p.tenant_id
        WHERE p.organization_tenant_id = $1 AND p.survey_id IS NOT NULL`,
      [tenantId],
    );
    const bySurvey = new Map(linked.map((l) => [Number(l.survey_id), l]));
    const active = projectsCache.items.filter((p) => p.estado === 1);
    const projects = active.map((p) => ({ id: p.id, nombre: p.nombre, cliente: p.cliente, smarter: bySurvey.get(p.id)?.name ?? null }));
    return { active: active.length, inSmarter: projects.filter((p) => p.smarter).length, projects, checkedAt: new Date(projectsCache.at) };
  }
  @Get('outbox')
  outbox(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query('status') status?: string, @Query('limit') limit?: string) {
    const st = OUTBOX_STATUSES.includes(status ?? '') ? status : 'failed';
    return this.ds.query(
      `SELECT o.id, o.entity, o.entity_id AS "entityId", COALESCE(org.name, rp.name, seg.name) AS "entityName", o.op, o.status, o.attempts,
              o.last_error AS "lastError", o.last_status_code AS "lastStatusCode", o.available_at AS "availableAt",
              o.sent_at AS "sentAt", o.updated_at AS "updatedAt"
         FROM survey_sync_outbox o
         LEFT JOIN organizations org ON o.entity = 'organization' AND org.id = o.entity_id
         LEFT JOIN recruitment_project rp ON o.entity = 'project' AND rp.id = o.entity_id
         LEFT JOIN recruitment_segments seg ON o.entity = 'segment' AND seg.id = o.entity_id
        WHERE o.tenant_id = $1 AND o.status = $2
        ORDER BY o.updated_at DESC LIMIT $3`,
      [tenantId, st, clampInt(limit, 50, 1, 200)],
    );
  }

  /** Vuelve a poner en la cola un cambio fallido (por ejemplo, tras corregir un nombre repetido). */
  @Post('outbox/:id/retry')
  async retry(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    try {
      const rows = returnedRows(await this.ds.query(
        `UPDATE survey_sync_outbox SET status = 'pending', attempts = 0, available_at = now(), locked_until = NULL,
                enqueue_seq = enqueue_seq + 1, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'failed' RETURNING id`,
        [id, tenantId],
      ));
      if (!rows.length) throw new NotFoundException('No hay un cambio fallido con ese id');
    } catch (err) {
      if ((err as { code?: string })?.code !== PG_UNIQUE_VIOLATION) throw err;
      // Ya hay un cambio más reciente en cola para esta empresa: el fallido sobra.
      await this.ds.query(`DELETE FROM survey_sync_outbox WHERE id = $1 AND tenant_id = $2 AND status = 'failed'`, [id, tenantId]);
    }
    return { ok: true };
  }

  @Get('conflicts')
  conflicts(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query('resolved') resolved?: string, @Query('limit') limit?: string) {
    return this.ds.getRepository(SurveySyncConflict).find({
      where: { tenantId, resolved: resolved === 'true' },
      order: { createdAt: 'DESC' },
      take: clampInt(limit, 50, 1, 200),
    });
  }

  @Post('conflicts/:id/resolve')
  async resolve(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    const res = await this.ds.getRepository(SurveySyncConflict).update({ id, tenantId }, { resolved: true });
    if (!res.affected) throw new NotFoundException('Conflicto no encontrado');
    return { ok: true };
  }

  /** Encola lo que difiere de Survey. Útil tras haber apagado la sincronización un tiempo. */
  @Post('reconcile')
  reconcile(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.sync.reconcile(tenantId);
  }

  /** Primera carga: lee todo Survey (vincula por NIT) y luego envía lo que Survey no tiene. */
  @Post('backfill')
  backfill(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return { started: this.sync.startBackfill(tenantId) };
  }
}
