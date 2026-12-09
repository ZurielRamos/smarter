import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/** Días sin encuestas para pasar de Activo a Inactivo. */
export const ACTIVE_DAYS = 60;

/** Campos de la persona central que escribe el sistema de estados (en custom_data). */
export const STATUS_FIELDS = {
  label: 'estado_red',
  key: 'estado_red_clave',
  blocks: 'red_bloquea',
  survey: 'calificacion_survey',
} as const;

/** Calificación del encuestador en Survey (campo «recomendado»): vacío cuenta como Normal. */
export const SURVEY_RATING: Record<string, string> = { '0': 'Malo', '1': 'Normal', '2': 'Recomendado', '3': 'No contactar' };

export const STATUS_COLORS = ['gray', 'blue', 'indigo', 'violet', 'green', 'amber', 'orange', 'red', 'black'] as const;

/** Estados por defecto de una organización Research. Los automáticos tienen regla fija; su nombre y color se editan. */
export const DEFAULT_STATUSES = [
  { key: 'nuevo', label: 'Nuevo', color: 'gray', kind: 'auto', blocks: false, description: 'Llegó a la base central y nunca se ha invitado a un proyecto.' },
  { key: 'invitado', label: 'Invitado', color: 'blue', kind: 'auto', blocks: false, description: 'Fue invitado a algún proyecto y aún no se registra en Survey.' },
  { key: 'registrado', label: 'Registrado', color: 'indigo', kind: 'auto', blocks: false, description: 'Tiene usuario en Survey.' },
  { key: 'con_contrato', label: 'Con contrato', color: 'violet', kind: 'auto', blocks: false, description: 'Firmó contrato en algún proyecto.' },
  { key: 'activo', label: 'Activo', color: 'green', kind: 'auto', blocks: false, description: `Hizo encuestas en los últimos ${ACTIVE_DAYS} días.` },
  { key: 'inactivo', label: 'Inactivo', color: 'amber', kind: 'auto', blocks: false, description: `Tuvo contrato o encuestas, pero nada en ${ACTIVE_DAYS} días.` },
  { key: 'no_contactar', label: 'No contactar', color: 'black', kind: 'manual', blocks: true, description: 'Pidió no recibir mensajes. No se invita ni recibe campañas.' },
  { key: 'bloqueado', label: 'Bloqueado', color: 'red', kind: 'manual', blocks: true, description: 'Fraude o mala calidad. No se vuelve a invitar.' },
] as const;
export const AUTO_KEYS = new Set<string>(DEFAULT_STATUSES.filter((s) => s.kind === 'auto').map((s) => s.key));

const slug = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);

/**
 * Estados de las personas en la base central de las organizaciones Research. El automático sale de los datos
 * (membresías, usuario de Survey, contrato y encuestas de los últimos 60 días); el manual prevalece. El resultado
 * queda en la persona central (custom_data) para filtrar, y en un historial. «Bloquea» (o «No contactar» en Survey)
 * la saca de las invitaciones y campañas.
 */
@Injectable()
export class NetworkStatusService {
  private readonly logger = new Logger(NetworkStatusService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Organizaciones marcadas como Research. */
  async researchOrganizations(): Promise<string[]> {
    const rows: { id: string }[] = await this.ds.query(`SELECT id FROM tenants WHERE is_organization AND (features ->> 'research') = 'true'`);
    return rows.map((r) => r.id);
  }

  async assertResearch(orgId: string) {
    const [t] = await this.ds.query(`SELECT is_organization, (features ->> 'research') = 'true' AS research FROM tenants WHERE id = $1`, [orgId]);
    if (!t?.is_organization || !t.research) throw new BadRequestException('Los estados de la red son de las cuentas organización Research');
  }

  /** Crea los estados por defecto que falten y los campos de la persona central para filtrar. */
  async ensureDefaults(orgId: string) {
    await this.ds.query(
      `INSERT INTO network_statuses (organization_tenant_id, key, label, color, kind, blocks, description, sort_order)
       SELECT $1, d.key, d.label, d.color, d.kind, d.blocks, d.description, d.ord
         FROM jsonb_to_recordset($2::jsonb) AS d(key text, label text, color text, kind text, blocks boolean, description text, ord int)
       ON CONFLICT (organization_tenant_id, key) DO NOTHING`,
      [orgId, JSON.stringify(DEFAULT_STATUSES.map((s, i) => ({ ...s, ord: i })))],
    );
    await this.syncFieldDefs(orgId);
  }

  /** Estados de la organización con cuántas personas hay en cada uno. */
  async list(orgId: string) {
    await this.assertResearch(orgId);
    await this.ensureDefaults(orgId);
    const statuses = await this.statuses(orgId);
    const counts: { key: string; n: number }[] = await this.ds.query(
      `SELECT custom_data ->> '${STATUS_FIELDS.key}' AS key, count(*)::int AS n FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL GROUP BY 1`,
      [orgId],
    );
    const [{ survey_blocked }] = await this.ds.query(
      `SELECT count(*) FILTER (WHERE custom_data -> 'survey' ->> 'recomendado' = '3')::int AS survey_blocked FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL`,
      [orgId],
    );
    return {
      activeDays: ACTIVE_DAYS,
      colors: STATUS_COLORS,
      statuses: statuses.map((s) => ({ ...s, people: counts.find((c) => c.key === s.key)?.n ?? 0 })),
      pending: counts.find((c) => c.key === null)?.n ?? 0,
      surveyNoContact: survey_blocked,
    };
  }

  async create(orgId: string, body: { label?: unknown; color?: unknown; blocks?: unknown; description?: unknown }) {
    await this.assertResearch(orgId);
    const label = this.label(body.label);
    const key = slug(label);
    if (!key) throw new BadRequestException('Nombre no válido');
    const [exists] = await this.ds.query(`SELECT 1 FROM network_statuses WHERE organization_tenant_id = $1 AND (key = $2 OR lower(label) = lower($3))`, [orgId, key, label]);
    if (exists) throw new BadRequestException(`Ya hay un estado «${label}»`);
    const [{ max }] = await this.ds.query(`SELECT coalesce(max(sort_order), -1) AS max FROM network_statuses WHERE organization_tenant_id = $1`, [orgId]);
    await this.ds.query(
      `INSERT INTO network_statuses (organization_tenant_id, key, label, color, kind, blocks, description, sort_order) VALUES ($1, $2, $3, $4, 'manual', $5, $6, $7)`,
      [orgId, key, label, this.color(body.color), body.blocks === true, this.text(body.description), Number(max) + 1],
    );
    await this.syncFieldDefs(orgId);
    return this.list(orgId);
  }

  /** Nombre, color y descripción de cualquiera; «bloquea» solo en los manuales. */
  async update(orgId: string, id: string, body: { label?: unknown; color?: unknown; blocks?: unknown; description?: unknown }) {
    await this.assertResearch(orgId);
    const [s] = await this.ds.query(`SELECT * FROM network_statuses WHERE id = $1 AND organization_tenant_id = $2`, [id, orgId]);
    if (!s) throw new NotFoundException('Estado no encontrado');
    const label = body.label === undefined ? s.label : this.label(body.label);
    if (label.toLowerCase() !== s.label.toLowerCase()) {
      const [dup] = await this.ds.query(`SELECT 1 FROM network_statuses WHERE organization_tenant_id = $1 AND lower(label) = lower($2) AND id <> $3`, [orgId, label, id]);
      if (dup) throw new BadRequestException(`Ya hay un estado «${label}»`);
    }
    if (body.blocks !== undefined && s.kind === 'auto') throw new BadRequestException('Los estados automáticos no bloquean: usa un estado manual');
    await this.ds.query(`UPDATE network_statuses SET label = $2, color = $3, blocks = $4, description = $5 WHERE id = $1`, [
      id,
      label,
      body.color === undefined ? s.color : this.color(body.color),
      body.blocks === undefined ? s.blocks : body.blocks === true,
      body.description === undefined ? s.description : this.text(body.description),
    ]);
    await this.syncFieldDefs(orgId);
    await this.recompute(orgId);
    return this.list(orgId);
  }

  /** Quita un estado manual: quienes lo tenían vuelven a su estado automático. */
  async remove(orgId: string, id: string) {
    await this.assertResearch(orgId);
    const [s] = await this.ds.query(`SELECT * FROM network_statuses WHERE id = $1 AND organization_tenant_id = $2`, [id, orgId]);
    if (!s) throw new NotFoundException('Estado no encontrado');
    if (s.kind === 'auto') throw new BadRequestException('Los estados automáticos no se quitan (puedes renombrarlos)');
    await this.ds.query(`DELETE FROM network_status_overrides WHERE organization_tenant_id = $1 AND status_key = $2`, [orgId, s.key]);
    await this.ds.query(`DELETE FROM network_statuses WHERE id = $1`, [id]);
    await this.syncFieldDefs(orgId);
    await this.recompute(orgId);
    return this.list(orgId);
  }

  /** Estado de una persona central: el vigente, el automático, el manual, su calificación en Survey y el historial. */
  async person(orgId: string, masterId: string) {
    const [p] = await this.ds.query(`SELECT id, custom_data, document_number FROM clients WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, [masterId, orgId]);
    if (!p) throw new NotFoundException('Persona no encontrada');
    const statuses = await this.statuses(orgId);
    const [ovr] = await this.ds.query(`SELECT status_key, reason, set_by_name, set_at FROM network_status_overrides WHERE master_record_id = $1`, [masterId]);
    const [auto] = await this.compute(orgId, masterId);
    const doc = String(p.document_number ?? '').replace(/\D/g, '');
    const [surveys] = doc
      ? await this.ds.query(
          `SELECT count(*)::int AS n, max(s.submitted_at) AS last FROM recruitment_responses s JOIN recruitment_project rp ON rp.id = s.project_id
            WHERE rp.organization_tenant_id = $1 AND s.removed_at IS NULL AND s.surveyor_doc = $2`,
          [orgId, doc],
        )
      : [{ n: 0, last: null }];
    const history = await this.ds.query(
      `SELECT from_key AS "fromKey", to_key AS "toKey", source, reason, by_name AS "byName", changed_at AS "changedAt"
         FROM network_status_history WHERE master_record_id = $1 ORDER BY changed_at DESC LIMIT 30`,
      [masterId],
    );
    const find = (k: string | null | undefined) => statuses.find((s) => s.key === k) ?? null;
    const rec = p.custom_data?.survey?.recomendado;
    return {
      status: find(p.custom_data?.[STATUS_FIELDS.key]),
      auto: find(auto?.auto_key),
      override: ovr ? { status: find(ovr.status_key), reason: ovr.reason, by: ovr.set_by_name, at: ovr.set_at } : null,
      blocks: p.custom_data?.[STATUS_FIELDS.blocks] === true,
      surveyRating: rec === null || rec === undefined ? (p.custom_data?.survey?.userId ? 'Normal' : null) : (SURVEY_RATING[String(rec)] ?? null),
      surveys: { count: surveys.n, lastAt: surveys.last },
      statuses: statuses.filter((s) => s.kind === 'manual'),
      history,
    };
  }

  /** Pone (o quita, con null) el estado manual de una persona. */
  async setOverride(orgId: string, masterId: string, body: { statusKey?: unknown; reason?: unknown }, by: { id?: string; name?: string }) {
    await this.assertResearch(orgId);
    const [p] = await this.ds.query(`SELECT id FROM clients WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, [masterId, orgId]);
    if (!p) throw new NotFoundException('Persona no encontrada');
    const reason = this.text(body.reason);
    if (body.statusKey === null || body.statusKey === '') {
      await this.ds.query(`DELETE FROM network_status_overrides WHERE master_record_id = $1`, [masterId]);
    } else {
      const [s] = await this.ds.query(`SELECT key, kind FROM network_statuses WHERE organization_tenant_id = $1 AND key = $2`, [orgId, String(body.statusKey)]);
      if (!s || s.kind !== 'manual') throw new BadRequestException('Elige un estado manual');
      await this.ds.query(
        `INSERT INTO network_status_overrides (master_record_id, organization_tenant_id, status_key, reason, set_by, set_by_name, set_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (master_record_id) DO UPDATE SET status_key = EXCLUDED.status_key, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by,
           set_by_name = EXCLUDED.set_by_name, set_at = now()`,
        [masterId, orgId, s.key, reason, by.id && /^[0-9a-f-]{36}$/i.test(by.id) ? by.id : null, by.name?.slice(0, 200) ?? null],
      );
    }
    await this.recompute(orgId, masterId, { by: by.name ?? null, reason });
    return this.person(orgId, masterId);
  }

  /**
   * Recalcula el estado de las personas (o de una) y lo escribe donde cambió, con su historial. Devuelve cuántas
   * cambiaron.
   */
  async recompute(orgId: string, masterId?: string, manual?: { by: string | null; reason: string | null }): Promise<number> {
    const [{ n }] = await this.ds.query(
      `WITH calc AS (${this.calcSql()}),
            st AS (SELECT key, label, blocks FROM network_statuses WHERE organization_tenant_id = $1),
            fin AS (
              SELECT calc.id, calc.old_key, coalesce(o.key, a.key) AS key, coalesce(o.label, a.label) AS label,
                     (coalesce(o.blocks, false) OR calc.rec = '3') AS blocks, calc.rating,
                     calc.ovr IS NOT NULL AS manual
                FROM calc
                LEFT JOIN st a ON a.key = calc.auto_key
                LEFT JOIN st o ON o.key = calc.ovr),
            up AS (
              UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || jsonb_build_object(
                  '${STATUS_FIELDS.key}', fin.key, '${STATUS_FIELDS.label}', fin.label, '${STATUS_FIELDS.blocks}', fin.blocks, '${STATUS_FIELDS.survey}', fin.rating)
                FROM fin
               WHERE c.id = fin.id AND fin.key IS NOT NULL
                 AND (c.custom_data ->> '${STATUS_FIELDS.key}' IS DISTINCT FROM fin.key OR c.custom_data ->> '${STATUS_FIELDS.label}' IS DISTINCT FROM fin.label
                      OR (c.custom_data ->> '${STATUS_FIELDS.blocks}')::boolean IS DISTINCT FROM fin.blocks
                      OR c.custom_data ->> '${STATUS_FIELDS.survey}' IS DISTINCT FROM fin.rating)
              RETURNING c.id, fin.old_key, fin.key, fin.manual),
            hist AS (
              INSERT INTO network_status_history (master_record_id, organization_tenant_id, from_key, to_key, source, reason, by_name)
              SELECT up.id, $1, up.old_key, up.key, CASE WHEN up.manual THEN 'manual' ELSE 'auto' END, $3, $4
                FROM up WHERE up.old_key IS DISTINCT FROM up.key
              RETURNING 1)
       SELECT count(*)::int AS n FROM up`,
      [orgId, masterId ?? null, manual?.reason ?? null, manual?.by ?? null],
    );
    return n;
  }

  // ── Internos ──

  private async compute(orgId: string, masterId: string): Promise<{ auto_key: string }[]> {
    return this.ds.query(this.calcSql(), [orgId, masterId]);
  }

  /**
   * Estado automático de cada persona: Activo (encuestas en los últimos 60 días) > Inactivo (encuestas o contrato
   * de hace más de 60 días, sin encuestas recientes) > Con contrato > Registrado (usuario de Survey) > Invitado
   * (en algún proyecto) > Nuevo. `$1` = organización; `$2` = una persona (o null: todas).
   */
  private calcSql() {
    return `
      SELECT p.id, p.custom_data ->> '${STATUS_FIELDS.key}' AS old_key, p.custom_data -> 'survey' ->> 'recomendado' AS rec,
             CASE p.custom_data -> 'survey' ->> 'recomendado' WHEN '0' THEN 'Malo' WHEN '1' THEN 'Normal' WHEN '2' THEN 'Recomendado' WHEN '3' THEN 'No contactar'
                  ELSE CASE WHEN p.custom_data -> 'survey' ->> 'userId' IS NOT NULL THEN 'Normal' END END AS rating,
             o.status_key AS ovr,
             CASE WHEN r.last >= now() - interval '${ACTIVE_DAYS} days' THEN 'activo'
                  WHEN coalesce(r.n, 0) > 0 OR (m.signed AND coalesce(m.signed_at, now()) < now() - interval '${ACTIVE_DAYS} days') THEN 'inactivo'
                  WHEN m.signed THEN 'con_contrato'
                  WHEN p.custom_data -> 'survey' ->> 'userId' IS NOT NULL OR m.reg OR EXISTS (SELECT 1 FROM survey_contact_links l WHERE l.record_id = p.id) THEN 'registrado'
                  WHEN coalesce(m.n, 0) > 0 THEN 'invitado'
                  ELSE 'nuevo' END AS auto_key
        FROM clients p
        LEFT JOIN (SELECT master_record_id, bool_or(status IN ('contract_signed', 'active')) AS signed,
                          max(contract_accepted_at) FILTER (WHERE status IN ('contract_signed', 'active')) AS signed_at,
                          bool_or(status = 'registered') AS reg, count(*)::int AS n
                     FROM project_members WHERE organization_tenant_id = $1 GROUP BY 1) m ON m.master_record_id = p.id
        LEFT JOIN (SELECT s.surveyor_doc, max(s.submitted_at) AS last, count(*)::int AS n
                     FROM recruitment_responses s JOIN recruitment_project rp ON rp.id = s.project_id AND rp.organization_tenant_id = $1
                    WHERE s.removed_at IS NULL AND s.surveyor_doc IS NOT NULL GROUP BY 1) r
               ON r.surveyor_doc = regexp_replace(coalesce(p.document_number, ''), '\\D', '', 'g') AND coalesce(p.document_number, '') <> ''
        LEFT JOIN network_status_overrides o ON o.master_record_id = p.id
       WHERE p.tenant_id = $1 AND p.deleted_at IS NULL AND ($2::uuid IS NULL OR p.id = $2::uuid)`;
  }

  private async statuses(orgId: string): Promise<{ id: string; key: string; label: string; color: string; kind: 'auto' | 'manual'; blocks: boolean; description: string | null; sortOrder: number }[]> {
    return this.ds.query(
      `SELECT id, key, label, color, kind, blocks, description, sort_order AS "sortOrder" FROM network_statuses WHERE organization_tenant_id = $1 ORDER BY sort_order, created_at`,
      [orgId],
    );
  }

  /** Campos «Estado en la red» y «Calificación en Survey» de la persona central (solo lectura), con sus opciones. */
  private async syncFieldDefs(orgId: string) {
    const labels = (await this.statuses(orgId)).map((s) => s.label);
    const defs = [
      { key: STATUS_FIELDS.label, label: 'Estado en la red', options: labels, sort: 890 },
      { key: STATUS_FIELDS.survey, label: 'Calificación en Survey', options: Object.values(SURVEY_RATING), sort: 891 },
    ];
    for (const d of defs) {
      await this.ds.query(
        `INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, options, field_group, sort_order, is_nullable, validations)
         SELECT $1::uuid, $2::text, $3::text, 'select', $4::jsonb, 'Red de personas', $5::int, true, '{"readOnly": true, "source": "red"}'::jsonb
          WHERE NOT EXISTS (SELECT 1 FROM custom_fields WHERE tenant_id = $1::uuid AND field_key = $2::text)`,
        [orgId, d.key, d.label, JSON.stringify(d.options), d.sort],
      );
      await this.ds.query(`UPDATE custom_fields SET options = $3::jsonb WHERE tenant_id = $1 AND field_key = $2 AND options IS DISTINCT FROM $3::jsonb`, [orgId, d.key, JSON.stringify(d.options)]);
    }
  }

  private label(v: unknown) {
    const s = typeof v === 'string' ? v.trim().slice(0, 60) : '';
    if (!s) throw new BadRequestException('El estado necesita un nombre');
    return s;
  }

  private color(v: unknown) {
    return (STATUS_COLORS as readonly string[]).includes(String(v)) ? String(v) : 'gray';
  }

  private text(v: unknown) {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : null;
  }

  logError(err: unknown, orgId: string) {
    this.logger.warn(`Estados de la red (${orgId}): ${(err as Error)?.message || err}`);
  }
}
