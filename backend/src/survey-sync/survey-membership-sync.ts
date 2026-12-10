import { Logger } from '@nestjs/common';
import type { SurveySyncService } from './survey-sync.service';

interface SurveyMembership {
  id: number;
  userId: number;
  projectId: number;
  projectName: string | null;
  contractType: number | null;
  acceptedAt: string | null;
  status: 'registered' | 'contract_sent' | 'contract_signed';
}

const normalize = (raw: Record<string, unknown>): SurveyMembership | null => {
  const id = Number(raw.id);
  const userId = Number(raw.user_id);
  const projectId = Number(raw.proyecto_id);
  if (![id, userId, projectId].every((n) => Number.isInteger(n) && n > 0)) return null;
  const type = Number(raw.type_contract);
  return {
    id,
    userId,
    projectId,
    projectName: typeof raw.proyecto === 'string' && raw.proyecto.trim() ? raw.proyecto.trim() : null,
    contractType: [1, 2, 3].includes(type) ? type : null,
    acceptedAt: typeof raw.accept_date === 'string' && raw.accept_date ? raw.accept_date : null,
    status: Number(raw.accept) === 1 ? 'contract_signed' : Number(raw.enviado_firma) === 1 ? 'contract_sent' : 'registered',
  };
};

/**
 * Vinculaciones de Survey (`users_proyectos`) → membresías de la red de contactos.
 *
 * - Todas quedan como historial de la persona en la organización (también las de proyectos inhabilitados
 *   o sin cuenta en Smarter).
 * - Si el proyecto de Survey está vinculado a una cuenta proyecto habilitada, la membresía se une a esa
 *   cuenta y se crea (o liga) el contacto local de la persona.
 * - El encuestador debe estar ya en la base central (`survey_contact_links`); se lee antes en cada ciclo.
 */
export class SurveyMembershipSync {
  private readonly logger = new Logger('SurveyMembershipSync');

  constructor(private readonly core: SurveySyncService) {}

  private get ds() {
    return this.core.ds;
  }

  async applyBatch(orgId: string, raws: Record<string, unknown>[]): Promise<{ upserted: number; skipped: number; projects: string[] }> {
    const items = raws.map(normalize).filter((m): m is SurveyMembership => !!m);
    const out = { upserted: 0, skipped: raws.length - items.length, projects: [] as string[] };
    if (!items.length) return out;

    const links: { survey_user_id: number; record_id: string }[] = await this.ds.query(
      `SELECT l.survey_user_id, l.record_id FROM survey_contact_links l JOIN clients c ON c.id = l.record_id AND c.deleted_at IS NULL
        WHERE l.tenant_id = $1 AND l.survey_user_id = ANY($2::int[])`,
      [orgId, [...new Set(items.map((i) => i.userId))]],
    );
    const masterOf = new Map(links.map((l) => [Number(l.survey_user_id), l.record_id]));
    const projects: { survey_id: number; tenant_id: string; survey_status: number }[] = await this.ds.query(
      `SELECT survey_id, tenant_id, survey_status FROM recruitment_project WHERE organization_tenant_id = $1 AND survey_id = ANY($2::int[])`,
      [orgId, [...new Set(items.map((i) => i.projectId))]],
    );
    const projectOf = new Map(projects.map((p) => [Number(p.survey_id), p]));

    // Una membresía por (proyecto, persona): si la misma persona aparece dos veces, gana la más avanzada.
    const rank = { registered: 0, contract_sent: 1, contract_signed: 2 } as const;
    const byKey = new Map<string, SurveyMembership & { masterId: string }>();
    for (const m of items) {
      const masterId = masterOf.get(m.userId);
      if (!masterId) {
        out.skipped++;
        continue;
      }
      const key = `${m.projectId}:${masterId}`;
      const prev = byKey.get(key);
      if (!prev || rank[m.status] >= rank[prev.status]) byKey.set(key, { ...m, masterId });
    }
    const rows = [...byKey.values()];
    if (!rows.length) return out;

    // Dos consultas por página: actualizar las que existen (por proyecto de Survey o por cuenta) e insertar el resto.
    const params: unknown[] = [orgId];
    const tuples = rows.map((r) => {
      const linked = projectOf.get(r.projectId);
      params.push(r.masterId, r.projectId, r.projectName, r.id, r.contractType, r.acceptedAt, r.status, linked ? linked.tenant_id : null);
      const b = params.length - 8;
      return `($${b + 1}::uuid, $${b + 2}::int, $${b + 3}::text, $${b + 4}::int, $${b + 5}::int, $${b + 6}::timestamptz, $${b + 7}::text, $${b + 8}::uuid)`;
    });
    const values = `(VALUES ${tuples.join(', ')}) AS v(master, sp, name, mid, ctype, accepted, status, tenant)`;
    const match = `m.organization_tenant_id = $1 AND m.master_record_id = v.master AND (m.survey_project_id = v.sp OR (v.tenant IS NOT NULL AND m.project_tenant_id = v.tenant))`;
    await this.ds.transaction(async (em) => {
      // El historial de estados (trigger) anota que este cambio vino de Survey.
      await em.query(`SELECT set_config('smarter.change_source', 'survey_sync', true)`);
      await em.query(
        `UPDATE project_members m SET survey_project_id = v.sp, survey_project_name = v.name, survey_membership_id = v.mid, contract_type = v.ctype,
                contract_accepted_at = v.accepted, status = v.status, project_tenant_id = COALESCE(m.project_tenant_id, v.tenant), updated_at = now()
           FROM ${values} WHERE ${match}`,
        params,
      );
      await em.query(
        `INSERT INTO project_members (organization_tenant_id, master_record_id, survey_project_id, survey_project_name, survey_membership_id,
                                      contract_type, contract_accepted_at, status, project_tenant_id)
         SELECT $1, v.master, v.sp, v.name, v.mid, v.ctype, v.accepted, v.status, v.tenant FROM ${values}
          WHERE NOT EXISTS (SELECT 1 FROM project_members m WHERE ${match})
         ON CONFLICT DO NOTHING`,
        params,
      );
    });
    out.upserted = rows.length;

    // Cuentas proyecto habilitadas: sus contactos locales se crean o ligan ahora.
    const active = [...new Set(rows.map((r) => projectOf.get(r.projectId)).filter((p) => p && p.survey_status !== 0).map((p) => p!.tenant_id))];
    for (const tenantId of active) {
      try {
        await this.core.network?.materializeProject(tenantId);
      } catch (err) {
        this.logger.warn(`Contactos del proyecto ${tenantId}: ${(err as Error)?.message || err}`);
      }
    }
    out.projects = active;
    return out;
  }
}
