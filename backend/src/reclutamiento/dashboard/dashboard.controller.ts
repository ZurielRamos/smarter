import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { QuotasService } from '../quotas/quotas.service';

/**
 * Panel de la cuenta reclutadora: avance de los segmentos y el proceso de reclutamiento (embudo de estados,
 * encuestadores por nivel, encuestas por día y su calidad). Pocas consultas, agregadas en la base.
 */
@Controller('reclutamiento/:tenantId/dashboard')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class RecruitmentDashboardController {
  constructor(
    private readonly quotas: QuotasService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get()
  async get(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    const [p] = await this.ds.query(`SELECT id FROM recruitment_project WHERE tenant_id = $1`, [tenantId]);
    if (!p) throw new NotFoundException('La cuenta no tiene proyecto');
    const quotas = await this.quotas.list(tenantId);
    const [funnel, surveyors, responses, [proc], weekly] = await Promise.all([
      this.ds.query(`SELECT status, count(*)::int AS n FROM project_members WHERE project_tenant_id = $1 GROUP BY 1`, [tenantId]),
      this.ds.query(
        `SELECT level, count(*)::int AS n, count(*) FILTER (WHERE last_at > now() - interval '7 days')::int AS active7,
                count(*) FILTER (WHERE record_id IS NULL)::int AS unlinked, sum(total)::int AS surveys, sum(days)::int AS days
           FROM recruitment_surveyor_scores WHERE project_id = $1 GROUP BY 1`,
        [p.id],
      ),
      this.ds.query(
        `SELECT to_char(s.submitted_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS day, r.suggestion, v.estado, count(*)::int AS n
           FROM recruitment_responses s
           LEFT JOIN recruitment_quality_results r ON r.row_id = s.id
           LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
          WHERE s.project_id = $1 AND s.removed_at IS NULL
          GROUP BY 1, 2, 3`,
        [p.id],
      ),
      // Proceso: personas con contrato, si ya producen y cuánto tardan desde la firma hasta su primera encuesta.
      this.ds.query(
        `WITH f AS (SELECT surveyor_doc AS doc, min(submitted_at) AS first_at FROM recruitment_responses
                     WHERE project_id = $2 AND removed_at IS NULL AND coalesce(surveyor_doc, '') <> '' GROUP BY 1),
              m AS (SELECT pm.status, pm.contract_type, pm.contract_accepted_at, s.total, s.last_at, f.first_at
                      FROM project_members pm
                      LEFT JOIN recruitment_surveyor_scores s ON s.project_id = $2 AND s.record_id = pm.project_record_id
                      LEFT JOIN f ON f.doc = s.cedula
                     WHERE pm.project_tenant_id = $1)
         SELECT count(*) FILTER (WHERE status IN ('contract_signed', 'active'))::int AS contracted,
                count(*) FILTER (WHERE status IN ('contract_signed', 'active') AND coalesce(total, 0) = 0)::int AS contracted_idle,
                count(*) FILTER (WHERE coalesce(total, 0) > 0)::int AS producing,
                count(*) FILTER (WHERE coalesce(total, 0) > 0 AND last_at < now() - interval '7 days')::int AS stalled7,
                count(*) FILTER (WHERE status IN ('contract_signed', 'active') AND contract_type = 1)::int AS type1,
                count(*) FILTER (WHERE status IN ('contract_signed', 'active') AND contract_type = 2)::int AS type2,
                count(*) FILTER (WHERE status IN ('contract_signed', 'active') AND contract_type = 3)::int AS type3,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_at - contract_accepted_at) / 86400)
                  FILTER (WHERE first_at >= contract_accepted_at) AS days_to_first
           FROM m`,
        [tenantId, p.id],
      ),
      // Por semana (lunes, hora Colombia): contratos firmados y encuestadores que hicieron su primera encuesta.
      this.ds.query(
        `SELECT 'contracts' AS kind, to_char(date_trunc('week', contract_accepted_at AT TIME ZONE 'America/Bogota'), 'YYYY-MM-DD') AS week, count(*)::int AS n
           FROM project_members WHERE project_tenant_id = $1 AND contract_accepted_at > now() - interval '9 weeks' GROUP BY 2
         UNION ALL
         SELECT 'starters', to_char(date_trunc('week', first_at AT TIME ZONE 'America/Bogota'), 'YYYY-MM-DD'), count(*)::int
           FROM (SELECT min(submitted_at) AS first_at FROM recruitment_responses
                  WHERE project_id = $2 AND removed_at IS NULL AND coalesce(surveyor_doc, '') <> '' GROUP BY surveyor_doc) f
          WHERE first_at > now() - interval '9 weeks' GROUP BY 2`,
        [tenantId, p.id],
      ),
    ]);
    const sum = (rows: any[], f: (r: any) => boolean) => rows.filter(f).reduce((a, r) => a + r.n, 0);
    const today = new Date();
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = new Date(today.getTime() - (13 - i) * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
      return { day: d, total: sum(responses, (r) => r.day === d) };
    });
    const bogota = new Date(today.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) + 'T00:00:00Z');
    const monday = bogota.getTime() - ((bogota.getUTCDay() + 6) % 7) * 86_400_000;
    const weeks = Array.from({ length: 8 }, (_, i) => {
      const week = new Date(monday - (7 - i) * 7 * 86_400_000).toISOString().slice(0, 10);
      const of = (kind: string) => weekly.find((w: any) => w.kind === kind && w.week === week)?.n ?? 0;
      return { week, contracts: of('contracts'), starters: of('starters') };
    });
    const surveys = surveyors.reduce((a: number, r: any) => a + (r.surveys ?? 0), 0);
    const surveyorDays = surveyors.reduce((a: number, r: any) => a + (r.days ?? 0), 0);
    return {
      quotas,
      funnel: Object.fromEntries(funnel.map((f: any) => [f.status, f.n])) as Record<string, number>,
      surveyors: {
        total: sum(surveyors, () => true),
        active7: surveyors.reduce((a: number, r: any) => a + r.active7, 0),
        byLevel: Object.fromEntries(surveyors.map((s: any) => [s.level, s.n])) as Record<string, number>,
        unlinked: surveyors.reduce((a: number, r: any) => a + r.unlinked, 0),
        perDay: surveyorDays ? Math.round((10 * surveys) / surveyorDays) / 10 : null,
      },
      process: {
        contracted: proc.contracted as number,
        contractedIdle: proc.contracted_idle as number,
        producing: proc.producing as number,
        stalled7: proc.stalled7 as number,
        byContractType: { 1: proc.type1, 2: proc.type2, 3: proc.type3 } as Record<number, number>,
        daysToFirstSurvey: proc.days_to_first == null ? null : Math.round(10 * Number(proc.days_to_first)) / 10,
        weekly: weeks,
      },
      responses: {
        total: sum(responses, () => true),
        suggestion: { aprobada: sum(responses, (r) => r.suggestion === 'aprobada'), revisar: sum(responses, (r) => r.suggestion === 'revisar'), anulada: sum(responses, (r) => r.suggestion === 'anulada') },
        review: { pendiente: sum(responses, (r) => !r.estado), aprobada: sum(responses, (r) => r.estado === 'aprobada'), anulada: sum(responses, (r) => r.estado === 'anulada') },
        byDay: days,
      },
    };
  }
}
