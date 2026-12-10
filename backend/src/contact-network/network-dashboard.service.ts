import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NETWORK_SCORE_FIELDS } from '../reclutamiento/scoring/scoring.service';
import { CONTRACT_FIELDS } from './contact-network.service';
import { NetworkStatusService, STATUS_FIELDS } from './network-status.service';

const WEEKS = 12;

/**
 * Panel de la cuenta central (organización Research): la red de personas (estados, datos de contacto, calificación
 * de Survey, nivel de red, ubicación) y los proyectos con sus encuestas. Todo agregado en la base, pocas consultas.
 */
@Injectable()
export class NetworkDashboardService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly statuses: NetworkStatusService,
  ) {}

  async get(orgId: string) {
    const [statusList, [people], breakdown, regions, monthly, projects, weekly] = await Promise.all([
      this.statuses.statuses(orgId),
      this.ds.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE coalesce(document_number, '') <> '')::int AS with_doc,
                count(*) FILTER (WHERE coalesce(phone, '') <> '')::int AS with_phone,
                count(*) FILTER (WHERE coalesce(email, '') <> '')::int AS with_email,
                count(*) FILTER (WHERE custom_data -> 'survey' ->> 'userId' IS NOT NULL)::int AS in_survey,
                count(*) FILTER (WHERE (custom_data ->> '${CONTRACT_FIELDS.signed}') = 'true')::int AS contracted,
                count(*) FILTER (WHERE coalesce((custom_data ->> 'red_bloquea')::boolean, false) OR custom_data -> 'survey' ->> 'recomendado' = '3')::int AS blocked,
                count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS new30,
                -- Activas: liquidación en Survey en los últimos 60 días (fecha AAAA-MM-DD en la persona).
                count(*) FILTER (WHERE (custom_data ->> 'ultima_liquidacion') >= to_char((now() AT TIME ZONE 'America/Bogota') - interval '60 days', 'YYYY-MM-DD'))::int AS liquidated60,
                count(*) FILTER (WHERE coalesce(custom_data ->> 'ultima_liquidacion', '') <> '')::int AS liquidated
           FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL`,
        [orgId],
      ),
      // Estado de red, calificación de Survey y nivel de red en una sola pasada.
      this.ds.query(
        `SELECT CASE WHEN GROUPING(st) = 0 THEN 'status' WHEN GROUPING(rating) = 0 THEN 'rating' ELSE 'level' END AS dim,
                coalesce(st, rating, lvl) AS k, count(*)::int AS n
           FROM (SELECT custom_data ->> '${STATUS_FIELDS.key}' AS st, -- En Survey la calificación vacía es Normal (así filtra Survey).
                        coalesce(custom_data -> 'survey' ->> 'recomendado', CASE WHEN custom_data -> 'survey' ->> 'userId' IS NOT NULL THEN '1' END) AS rating,
                        custom_data ->> '${NETWORK_SCORE_FIELDS.level}' AS lvl
                   FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL) c
          GROUP BY GROUPING SETS ((st), (rating), (lvl))`,
        [orgId],
      ),
      // Departamentos con más personas; las activas usan el estado de red.
      this.ds.query(
        `SELECT initcap(lower(trim(region))) AS region, count(*)::int AS n,
                count(*) FILTER (WHERE custom_data ->> '${STATUS_FIELDS.key}' = 'activo')::int AS active
           FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND coalesce(trim(region), '') <> ''
          GROUP BY 1 ORDER BY 2 DESC LIMIT 12`,
        [orgId],
      ),
      this.ds.query(
        `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, count(*)::int AS n
           FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND created_at > date_trunc('month', now()) - interval '5 months'
          GROUP BY 1`,
        [orgId],
      ),
      // Proyectos de la organización con cuenta en Smarter: personas, contratos, encuestas, válidas y meta.
      this.ds.query(
        `SELECT rp.id, rp.tenant_id AS "tenantId", coalesce(nullif(rp.name, ''), t.name) AS name, t.slug, rp.field_closed AS closed,
                coalesce(m.members, 0) AS members, coalesce(m.contracted, 0) AS contracted,
                coalesce(r.total, 0) AS responses, coalesce(r.valid, 0) AS valid, coalesce(r.last7, 0) AS last7, r.last_at AS "lastAt",
                coalesce(r.surveyors7, 0) AS "surveyors7", coalesce(q.goal, 0) AS goal
           FROM recruitment_project rp
           JOIN tenants t ON t.id = rp.tenant_id
           LEFT JOIN (SELECT project_tenant_id, count(*)::int AS members,
                             count(*) FILTER (WHERE status IN ('contract_signed', 'active'))::int AS contracted
                        FROM project_members WHERE organization_tenant_id = $1 AND project_tenant_id IS NOT NULL GROUP BY 1) m
                  ON m.project_tenant_id = rp.tenant_id
           LEFT JOIN (SELECT s.project_id, count(*)::int AS total,
                             count(*) FILTER (WHERE coalesce(v.estado, q.suggestion) = 'aprobada')::int AS valid,
                             count(*) FILTER (WHERE s.submitted_at > now() - interval '7 days')::int AS last7,
                             count(DISTINCT s.surveyor_doc) FILTER (WHERE s.submitted_at > now() - interval '7 days')::int AS surveyors7,
                             max(s.submitted_at) AS last_at
                        FROM recruitment_responses s
                        JOIN recruitment_project p ON p.id = s.project_id AND p.organization_tenant_id = $1
                        LEFT JOIN recruitment_quality_results q ON q.row_id = s.id
                        LEFT JOIN recruitment_response_reviews v ON v.row_id = s.id
                       WHERE s.removed_at IS NULL GROUP BY 1) r ON r.project_id = rp.id
           LEFT JOIN (SELECT project_id, sum(goal)::int AS goal FROM recruitment_quotas GROUP BY 1) q ON q.project_id = rp.id
          WHERE rp.organization_tenant_id = $1
          ORDER BY r.last_at DESC NULLS LAST, name`,
        [orgId],
      ),
      // Encuestas y encuestadores distintos por semana en toda la red.
      this.ds.query(
        `SELECT to_char(date_trunc('week', s.submitted_at AT TIME ZONE 'America/Bogota'), 'YYYY-MM-DD') AS week,
                count(*)::int AS surveys, count(DISTINCT s.surveyor_doc)::int AS surveyors
           FROM recruitment_responses s JOIN recruitment_project p ON p.id = s.project_id
          WHERE p.organization_tenant_id = $1 AND s.removed_at IS NULL AND s.submitted_at > now() - interval '${WEEKS + 1} weeks'
          GROUP BY 1`,
        [orgId],
      ),
    ]);
    const of = (dim: string) => breakdown.filter((b: any) => b.dim === dim) as { k: string | null; n: number }[];
    const counts = of('status');
    const today = new Date();
    const bogota = new Date(today.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) + 'T00:00:00Z');
    const monday = bogota.getTime() - ((bogota.getUTCDay() + 6) % 7) * 86_400_000;
    const weeks = Array.from({ length: WEEKS }, (_, i) => {
      const week = new Date(monday - (WEEKS - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10);
      const w = weekly.find((r: any) => r.week === week);
      return { week, surveys: w?.surveys ?? 0, surveyors: w?.surveyors ?? 0 };
    });
    const months = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (5 - i), 1));
      const month = d.toISOString().slice(0, 7);
      return { month, n: monthly.find((m: any) => m.month === month)?.n ?? 0 };
    });
    return {
      people,
      statuses: statusList.map((s: any) => ({ key: s.key, label: s.label, color: s.color, blocks: s.blocks, people: counts.find((c) => c.k === s.key)?.n ?? 0 })),
      pendingStatus: counts.find((c) => c.k === null)?.n ?? 0,
      ratings: Object.fromEntries(of('rating').filter((r) => r.k !== null).map((r) => [r.k, r.n])) as Record<string, number>,
      levels: Object.fromEntries(of('level').filter((r) => r.k !== null).map((r) => [r.k, r.n])) as Record<string, number>,
      regions,
      newByMonth: months,
      projects,
      weekly: weeks,
    };
  }

  /**
   * Reporte de agentes de la organización y sus cuentas proyecto (últimos `days` días):
   * - Reclutados: personas de los proyectos asignadas al agente (`assigned_to` del contacto local) y cuántas firmaron.
   * - Tiempo de respuesta: desde el primer mensaje del contacto en cada turno hasta la siguiente respuesta manual de
   *   una persona (sin bots, campañas ni automatizaciones). Se atribuye a quien respondió. Horas corridas.
   * - Sin responder: conversaciones abiertas (últimos 30 días) cuyo último mensaje es del contacto; del agente asignado.
   */
  async agents(orgId: string, days: number) {
    const tenants = `SELECT $1::uuid AS id UNION SELECT tenant_id FROM recruitment_project WHERE organization_tenant_id = $1`;
    const [recruited, responses, pending] = await Promise.all([
      this.ds.query(
        `SELECT c.assigned_to AS agent, count(*)::int AS assigned,
                count(*) FILTER (WHERE pm.status <> 'invited')::int AS registered,
                count(*) FILTER (WHERE pm.status IN ('contract_signed', 'active'))::int AS contracted,
                count(*) FILTER (WHERE pm.contract_accepted_at > now() - $2 * interval '1 day')::int AS contracted_period
           FROM project_members pm JOIN clients c ON c.id = pm.project_record_id
          WHERE pm.organization_tenant_id = $1 AND pm.project_tenant_id IS NOT NULL
          GROUP BY 1`,
        [orgId, days],
      ),
      this.ds.query(
        `WITH conv AS (SELECT cv.id FROM conversations cv JOIN inboxes i ON i.id = cv.inbox_id
                        WHERE i.tenant_id IN (${tenants}) AND cv.last_message_at > now() - $2 * interval '1 day'),
              m AS (SELECT m.conversation_id, m.created_at, m.direction,
                           lag(m.direction) OVER (PARTITION BY m.conversation_id ORDER BY m.created_at) AS prev
                      FROM messages m WHERE m.conversation_id IN (SELECT id FROM conv) AND m.created_at > now() - $2 * interval '1 day')
         SELECT r.sender_id AS agent, count(*)::int AS answered,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY r.secs) AS median,
                count(*) FILTER (WHERE r.secs <= 3600)::int AS within1h
           FROM m CROSS JOIN LATERAL (
                  SELECT o.sender_id, extract(epoch FROM o.created_at - m.created_at) AS secs FROM messages o
                   WHERE o.conversation_id = m.conversation_id AND o.created_at > m.created_at AND o.direction = 'outbound'
                     AND o.sender_id IS NOT NULL AND o.bot_id IS NULL AND coalesce(o.source, 'manual') = 'manual'
                   ORDER BY o.created_at LIMIT 1) r
          WHERE m.direction = 'inbound' AND m.prev IS DISTINCT FROM 'inbound'
          GROUP BY 1`,
        [orgId, days],
      ),
      this.ds.query(
        `SELECT rec.assigned_to AS agent, count(*)::int AS n,
                count(*) FILTER (WHERE l.created_at < now() - interval '24 hours')::int AS over24, min(l.created_at) AS oldest
           FROM conversations cv JOIN inboxes i ON i.id = cv.inbox_id
           JOIN LATERAL (SELECT direction, created_at FROM messages WHERE conversation_id = cv.id ORDER BY created_at DESC LIMIT 1) l ON l.direction = 'inbound'
           LEFT JOIN clients rec ON rec.id = cv.record_id
          WHERE i.tenant_id IN (${tenants}) AND cv.status = 'open' AND cv.last_message_at > now() - interval '30 days'
          GROUP BY 1`,
        [orgId],
      ),
    ]);
    const ids = [...new Set([...recruited, ...responses, ...pending].map((r: any) => r.agent).filter(Boolean))];
    const users: { id: string; name: string }[] = ids.length ? await this.ds.query(`SELECT id, name FROM users WHERE id = ANY($1::uuid[])`, [ids]) : [];
    const rows = [...ids, null].map((id) => {
      const rc = recruited.find((r: any) => r.agent === id);
      const rs = responses.find((r: any) => r.agent === id);
      const pd = pending.find((r: any) => r.agent === id);
      return {
        agentId: id,
        name: id ? (users.find((u) => u.id === id)?.name ?? 'Usuario') : null,
        assigned: rc?.assigned ?? 0,
        registered: rc?.registered ?? 0,
        contracted: rc?.contracted ?? 0,
        contractedPeriod: rc?.contracted_period ?? 0,
        answered: rs?.answered ?? 0,
        medianMinutes: rs?.median == null ? null : Math.round(Number(rs.median) / 60),
        within1h: rs?.within1h ?? 0,
        pending: pd?.n ?? 0,
        pendingOver24: pd?.over24 ?? 0,
        oldestPending: pd?.oldest ?? null,
      };
    });
    const all = rows.filter((r) => r.assigned || r.answered || r.pending);
    const answered = responses.reduce((a: number, r: any) => a + r.answered, 0);
    return {
      days,
      agents: all.sort((a, b) => (a.agentId ? 0 : 1) - (b.agentId ? 0 : 1) || b.contracted - a.contracted || b.answered - a.answered),
      totals: {
        contractedPeriod: all.reduce((a, r) => a + r.contractedPeriod, 0),
        answered,
        within1h: responses.reduce((a: number, r: any) => a + r.within1h, 0),
        pending: all.reduce((a, r) => a + r.pending, 0),
        pendingOver24: all.reduce((a, r) => a + r.pendingOver24, 0),
      },
    };
  }
}
