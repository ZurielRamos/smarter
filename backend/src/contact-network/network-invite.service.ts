import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RecordsService } from '../records/records.service';
import { CustomFieldsService } from '../records/custom-fields.service';
import { parseRecordFilters, type RecordFilter } from '../records/record-filters';
import { ContactNetworkService } from './contact-network.service';
import { CONTRACT_TYPE_LABELS } from '../reclutamiento/recruitment-contact-fields';
import { CampaignsService } from '../campaigns/campaigns.service';

/** La persona central (alias) está bloqueada para invitaciones y campañas. */
export const BLOCKED_SQL = (alias: string, yes: boolean) =>
  `${yes ? '' : 'NOT '}(coalesce((${alias}.custom_data ->> 'red_bloquea')::boolean, false) OR coalesce(${alias}.custom_data -> 'survey' ->> 'recomendado', '') = '3')`;

/** Máximo de personas por invitación (protege la base remota; con más, se pide afinar los filtros). */
export const MAX_INVITE = 5000;
const CHUNK = 200;

const STATUS_LABELS: Record<string, string> = {
  invited: 'Invitado',
  registered: 'Registrado',
  contract_sent: 'Contrato enviado',
  contract_signed: 'Contrato firmado',
  active: 'Activo',
  withdrawn: 'Retirado',
};
const SURVEY_STATES = ['Activo', 'Inactivo', 'Sin confirmar cuenta'];

/** Campos propios de la red (además de los de los contactos de la organización). */
export const NETWORK_FIELD_KEYS = ['network.inProject', 'network.project', 'network.status', 'network.surveyState', 'network.lastContractType', 'network.mostContractType'] as const;

export interface InvitePreview {
  total: number;
  alreadyInProject: number;
  /** Cumplen los filtros pero no se invitan: su estado en la red bloquea o en Survey están como «No contactar». */
  blocked: number;
  sample: { id: string; fullName: string | null; documentNumber: string | null; phone: string | null; city: string | null; inProject: boolean }[];
}

export interface InviteResult {
  matched: number;
  invited: number;
  alreadyInProject: number;
  contacts: number;
  listId: string;
  listName: string;
}

/**
 * Invitaciones desde la base central: una cuenta proyecto filtra las personas de su organización por
 * cualquier campo y las invita. Cada invitada queda como contacto de la cuenta (ligado a la central) con
 * su membresía en «Invitado» («Registrado» si ya tiene usuario en Survey), y todas en una lista estática para la
 * campaña de la cuenta.
 */
@Injectable()
export class NetworkInviteService {
  private readonly logger = new Logger(NetworkInviteService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly records: RecordsService,
    private readonly customFields: CustomFieldsService,
    private readonly network: ContactNetworkService,
    @Optional() private readonly campaigns?: Pick<CampaignsService, 'create' | 'assertMetaTemplate'>,
  ) {}

  /** Organización de la cuenta proyecto; error claro si no tiene. */
  async organizationOf(projectTenantId: string): Promise<{ id: string; name: string }> {
    const orgId = await this.network.organizationOfProject(projectTenantId);
    if (!orgId) throw new BadRequestException('Esta cuenta no es un proyecto de una organización');
    const [org] = await this.ds.query(`SELECT id, name FROM tenants WHERE id = $1`, [orgId]);
    return org;
  }

  /** Campos para filtrar: los de los contactos de la organización más los de la red. */
  async fields(projectTenantId: string) {
    const org = await this.organizationOf(projectTenantId);
    const own = await this.customFields.findAllByTenant(org.id);
    const projects: { name: string }[] = await this.ds.query(
      `SELECT DISTINCT name FROM (
         SELECT coalesce(m.survey_project_name, t.name) AS name FROM project_members m LEFT JOIN tenants t ON t.id = m.project_tenant_id
          WHERE m.organization_tenant_id = $1) x
        WHERE name IS NOT NULL ORDER BY name`,
      [org.id],
    );
    const network = [
      { fieldKey: 'network.inProject', fieldLabel: 'Ya está en este proyecto', fieldType: 'boolean', options: null },
      { fieldKey: 'network.project', fieldLabel: 'Ha estado en el proyecto', fieldType: 'select', options: projects.map((p) => p.name) },
      { fieldKey: 'network.status', fieldLabel: 'Estado en algún proyecto', fieldType: 'select', options: Object.values(STATUS_LABELS) },
      { fieldKey: 'network.surveyState', fieldLabel: 'Estado en Survey', fieldType: 'select', options: SURVEY_STATES },
      { fieldKey: 'network.lastContractType', fieldLabel: 'Tipo de contrato (último)', fieldType: 'select', options: Object.values(CONTRACT_TYPE_LABELS) },
      { fieldKey: 'network.mostContractType', fieldLabel: 'Tipo de contrato (más frecuente)', fieldType: 'select', options: Object.values(CONTRACT_TYPE_LABELS) },
    ].map((f, i) => ({
      id: f.fieldKey,
      tenantId: org.id,
      fieldGroup: 'Red de personas',
      isRequired: false,
      isSystem: false,
      isUnique: false,
      isNullable: true,
      defaultValue: null,
      validations: null,
      sortOrder: -100 + i,
      ...f,
    }));
    return { organization: org, fields: [...network, ...own] };
  }

  async preview(projectTenantId: string, rawFilters: unknown): Promise<InvitePreview> {
    const org = await this.organizationOf(projectTenantId);
    const qb = this.query(org.id, projectTenantId, rawFilters);
    const total = await qb.clone().getCount();
    const blocked = await this.query(org.id, projectTenantId, rawFilters, { includeBlocked: true }).andWhere(BLOCKED_SQL('client', true)).getCount();
    const alreadyInProject = await qb.clone().andWhere(this.inProjectSql(true), { inviteProject: projectTenantId }).getCount();
    const rows = await qb
      .clone()
      .select(['client.id', 'client.fullName', 'client.firstName', 'client.lastName', 'client.documentNumber', 'client.phone', 'client.city'])
      .addSelect(`(${this.inProjectSql(true)})`, 'in_project')
      .orderBy('client.full_name', 'ASC', 'NULLS LAST')
      .limit(20)
      .getRawAndEntities();
    const sample = rows.entities.map((c, i) => ({
      id: c.id,
      fullName: c.fullName || [c.firstName, c.lastName].filter(Boolean).join(' ') || null,
      documentNumber: c.documentNumber,
      phone: c.phone,
      city: c.city,
      inProject: rows.raw[i]?.in_project === true,
    }));
    return { total, alreadyInProject, blocked, sample };
  }

  async invite(projectTenantId: string, rawFilters: unknown, listName?: string): Promise<InviteResult> {
    const org = await this.organizationOf(projectTenantId);
    const ids: string[] = (
      await this.query(org.id, projectTenantId, rawFilters)
        .select('client.id', 'id')
        .orderBy('client.created_at', 'ASC')
        .limit(MAX_INVITE + 1)
        .getRawMany()
    ).map((r: { id: string }) => r.id);
    if (!ids.length) throw new BadRequestException('Ninguna persona cumple los filtros');
    if (ids.length > MAX_INVITE) throw new BadRequestException(`Son más de ${MAX_INVITE.toLocaleString('es-CO')} personas. Agrega filtros para invitar menos a la vez.`);
    let invited = 0;
    const localIds: string[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const inserted: unknown[] = await this.ds.query(
        // Con usuario en Survey llega registrado; si no, invitado.
        `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status)
         SELECT $1, m, $2, CASE WHEN EXISTS (SELECT 1 FROM survey_contact_links l WHERE l.record_id = m) THEN 'registered' ELSE 'invited' END
           FROM unnest($3::uuid[]) AS m
         ON CONFLICT (project_tenant_id, master_record_id) DO NOTHING
         RETURNING id`,
        [org.id, projectTenantId, chunk],
      );
      invited += Array.isArray(inserted) ? inserted.length : 0;
      const pending: { id: string; master_record_id: string }[] = await this.ds.query(
        `SELECT m.id, m.master_record_id FROM project_members m
          WHERE m.project_tenant_id = $1 AND m.master_record_id = ANY($2::uuid[])
            AND (m.project_record_id IS NULL OR NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = m.project_record_id AND c.deleted_at IS NULL))`,
        [projectTenantId, chunk],
      );
      if (pending.length) await this.network.materializeChunk(projectTenantId, pending);
      const locals: { project_record_id: string }[] = await this.ds.query(
        `SELECT m.project_record_id FROM project_members m JOIN clients c ON c.id = m.project_record_id AND c.deleted_at IS NULL
          WHERE m.project_tenant_id = $1 AND m.master_record_id = ANY($2::uuid[])`,
        [projectTenantId, chunk],
      );
      localIds.push(...locals.map((l) => l.project_record_id));
    }
    const name = (listName?.trim() || `Invitación ${new Date().toLocaleDateString('es-CO')}`).slice(0, 100);
    const [list] = await this.ds.query(
      `INSERT INTO record_lists (tenant_id, name, type, record_ids) VALUES ($1, $2, 'static', $3::jsonb) RETURNING id`,
      [projectTenantId, name, JSON.stringify([...new Set(localIds)])],
    );
    this.logger.log(`Proyecto ${projectTenantId}: ${ids.length} personas de la red en la lista «${name}» (${invited} invitadas nuevas)`);
    return { matched: ids.length, invited, alreadyInProject: ids.length - invited, contacts: new Set(localIds).size, listId: list.id, listName: name };
  }

  /**
   * Campaña de la invitación: siempre por WhatsApp, con un canal de Meta de esta cuenta y una plantilla
   * aprobada en ese canal (con sus variables asignadas). Queda marcada como invitación, así no se le puede
   * quitar la plantilla ni cambiar a otro canal después.
   */
  async createCampaign(
    projectTenantId: string,
    input: { listId?: unknown; inboxId?: unknown; templateName?: unknown; templateLanguage?: unknown; variableMapping?: unknown; name?: unknown },
  ): Promise<{ id: string }> {
    if (!this.campaigns) throw new BadRequestException('Las campañas no están disponibles');
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const listId = str(input.listId);
    const [list] = listId ? await this.ds.query(`SELECT id, name FROM record_lists WHERE id = $1 AND tenant_id = $2`, [listId, projectTenantId]) : [];
    if (!list) throw new BadRequestException('La lista de la invitación no es de esta cuenta');
    const mapping: Record<string, string> = {};
    if (input.variableMapping && typeof input.variableMapping === 'object') {
      for (const [k, v] of Object.entries(input.variableMapping as Record<string, unknown>)) {
        if (/^\d{1,2}$/.test(k) && typeof v === 'string') mapping[k] = v.slice(0, 100);
      }
    }
    const inboxId = str(input.inboxId);
    const templateName = str(input.templateName);
    const templateLanguage = str(input.templateLanguage);
    const { category } = await this.campaigns.assertMetaTemplate(projectTenantId, inboxId, templateName, templateLanguage, mapping);
    const created = await this.campaigns.create({
      name: (str(input.name) ?? list.name).slice(0, 255),
      description: 'Invitación al proyecto desde la base central',
      channel: 'whatsapp',
      inboxId: inboxId!,
      tenantId: projectTenantId,
      listId: list.id,
      segments: [],
    });
    await this.ds.query(
      `UPDATE campaigns SET purpose = 'network_invite', whatsapp_template_name = $2, whatsapp_template_language = $3,
              whatsapp_template_category = $4, whatsapp_variable_mapping = $5::jsonb, updated_at = now() WHERE id = $1`,
      [created.id, templateName, templateLanguage, category, JSON.stringify(mapping)],
    );
    return { id: created.id };
  }

  /** Personas de la organización que cumplen los filtros (de contactos y de la red). */
  private query(orgId: string, projectTenantId: string, rawFilters: unknown, opts: { includeBlocked?: boolean } = {}) {
    const filters = parseRecordFilters(rawFilters) ?? [];
    const own = filters.filter((f) => !f.field.startsWith('network.'));
    const net = filters.filter((f) => f.field.startsWith('network.'));
    const qb = this.records.filteredQuery(orgId, own);
    qb.setParameter('inviteProject', projectTenantId);
    net.forEach((f, i) => this.applyNetworkFilter(qb, f, `nf_${i}`));
    // Estado que bloquea (No contactar, Bloqueado…) o «No contactar» en Survey: no se invita.
    if (!opts.includeBlocked) qb.andWhere(BLOCKED_SQL('client', false));
    return qb;
  }

  private inProjectSql(yes: boolean) {
    const exists = `EXISTS (SELECT 1 FROM project_members pm WHERE pm.master_record_id = client.id AND pm.project_tenant_id = :inviteProject)`;
    return yes ? exists : `NOT ${exists}`;
  }

  private applyNetworkFilter(qb: ReturnType<RecordsService['filteredQuery']>, f: RecordFilter, key: string) {
    const value = (f.value ?? '').trim();
    const negate = f.operator === 'not_equals';
    const member = (cond: string) => `EXISTS (SELECT 1 FROM project_members pm LEFT JOIN tenants pt ON pt.id = pm.project_tenant_id WHERE pm.master_record_id = client.id${cond ? ` AND ${cond}` : ''})`;
    const projectName = `lower(coalesce(pm.survey_project_name, pt.name))`;
    switch (f.field) {
      case 'network.inProject': {
        if (f.operator !== 'equals' && f.operator !== 'not_equals') throw new BadRequestException('Usa «es igual a» o «no es igual a» con «Ya está en este proyecto»');
        const yes = /^(true|s[ií]|1)$/i.test(value);
        qb.andWhere(this.inProjectSql(negate ? !yes : yes));
        return;
      }
      case 'network.project':
      case 'network.status': {
        if (f.operator === 'is_empty' || f.operator === 'is_not_empty') {
          qb.andWhere(f.operator === 'is_empty' ? `NOT ${member('')}` : member(''));
          return;
        }
        if (!value) return;
        if (f.field === 'network.status') {
          const code = Object.entries(STATUS_LABELS).find(([, label]) => label.toLowerCase() === value.toLowerCase())?.[0] ?? value;
          const cond = member(`pm.status = :${key}`);
          qb.andWhere(negate ? `NOT ${cond}` : cond, { [key]: code });
          return;
        }
        if (f.operator === 'contains' || f.operator === 'starts_with') {
          qb.andWhere(member(`${projectName} LIKE :${key}`), { [key]: `${f.operator === 'contains' ? '%' : ''}${value.toLowerCase()}%` });
          return;
        }
        const cond = member(`${projectName} = :${key}`);
        qb.andWhere(negate ? `NOT ${cond}` : cond, { [key]: value.toLowerCase() });
        return;
      }
      case 'network.surveyState': {
        const col = `(client.custom_data -> 'survey' ->> 'estadoLabel')`;
        if (f.operator === 'is_empty') qb.andWhere(`${col} IS NULL`);
        else if (f.operator === 'is_not_empty') qb.andWhere(`${col} IS NOT NULL`);
        else if (value) qb.andWhere(negate ? `(${col} IS NULL OR lower(${col}) <> :${key})` : `lower(${col}) = :${key}`, { [key]: value.toLowerCase() });
        return;
      }
      case 'network.lastContractType':
      case 'network.mostContractType': {
        // Último: el contrato aceptado más reciente. Más frecuente: el tipo con más membresías (empate: el más reciente).
        const base = `FROM project_members pm WHERE pm.master_record_id = client.id AND pm.contract_type IS NOT NULL`;
        const col =
          f.field === 'network.lastContractType'
            ? `(SELECT pm.contract_type ${base} ORDER BY pm.contract_accepted_at DESC NULLS LAST, pm.updated_at DESC LIMIT 1)`
            : `(SELECT pm.contract_type ${base} GROUP BY pm.contract_type ORDER BY count(*) DESC, max(pm.contract_accepted_at) DESC NULLS LAST LIMIT 1)`;
        if (f.operator === 'is_empty') qb.andWhere(`${col} IS NULL`);
        else if (f.operator === 'is_not_empty') qb.andWhere(`${col} IS NOT NULL`);
        else if (value) {
          const type = Object.entries(CONTRACT_TYPE_LABELS).find(([, label]) => label.toLowerCase() === value.toLowerCase())?.[0];
          if (!type) throw new BadRequestException('Tipo de contrato no válido');
          qb.andWhere(negate ? `(${col} IS NULL OR ${col} <> :${key})` : `${col} = :${key}`, { [key]: Number(type) });
        }
        return;
      }
      default:
        throw new BadRequestException('Campo de la red no válido en el filtro');
    }
  }
}
