import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { returnedRows } from '../survey-sync/pg-returning';
import { RecordsService } from '../records/records.service';
import { CONTRACT_TYPE_LABELS, MEMBER_STATUS_LABELS, RECRUITMENT_FIELDS } from '../reclutamiento/recruitment-contact-fields';
import { NOT_RESPONDENT_SQL, RESPONDENT_FLAG } from '../reclutamiento/validation/validation.constants';
import { ensureProfileFields, profileSubset, PROFILE_SUBSET_SQL } from '../reclutamiento/portal-application';

/** Campos de la persona que se comparten entre la base central y las cuentas proyecto. */
export const PERSONAL_FIELDS = [
  'first_name',
  'last_name',
  'full_name',
  'document_type',
  'document_number',
  'phone',
  'country_code',
  'email',
  'gender',
  'birth_date',
  'city',
  'region',
  'address',
] as const;
type PersonalField = (typeof PERSONAL_FIELDS)[number];
/** Al ligar un contacto con su persona central, el nombre de la central prima sobre el del contacto. */
const NAME_FIELDS: readonly PersonalField[] = ['first_name', 'last_name', 'full_name'];
const hasName = (r: PersonalData) => NAME_FIELDS.some((f) => r[f] !== null && r[f] !== undefined && r[f] !== '');
type PersonalData = Partial<Record<PersonalField, any>>;

/** Clave de una cédula: sin espacios, puntos ni guiones, en mayúsculas. Así «1.032.456-789» = «1032456789». */
export const documentKey = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const key = String(value).toUpperCase().replace(/[^0-9A-Z]/g, '');
  return key.length >= 3 ? key : null;
};
/**
 * Clave de un teléfono: indicativo + número nacional, solo dígitos. El indicativo sale de `countryCode`
 * o, si el número ya lo trae (p. ej. «573001112222»), del propio número; sin ninguno se asume 57.
 * Así «+57 300 111 2222», «573001112222» y «3001112222» (sin indicativo) son el mismo teléfono.
 */
export const phoneKey = (phone: unknown, countryCode?: unknown): string | null => {
  if (phone === null || phone === undefined) return null;
  let digits = String(phone).replace(/\D+/g, '');
  const cc = countryCode === null || countryCode === undefined ? '' : String(countryCode).replace(/\D+/g, '');
  if (cc && digits.length > 10 && digits.startsWith(cc)) digits = digits.slice(cc.length);
  else if (!cc && digits.length === 12 && digits.startsWith('57')) digits = digits.slice(2);
  if (digits.length < 7) return null;
  return `${cc || '57'}${digits}`;
};
/** Clave de un correo: en minúsculas y sin espacios; null si no parece un correo. */
export const emailKey = (value: unknown): string | null => {
  const v = String(value ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
};

/** Últimos 7 dígitos del teléfono en SQL, para buscar candidatos (la comparación exacta es con `phoneKey`). */
export const PHONE_TAIL_SQL = (col: string) => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 7)`;
const phoneTail = (key: string) => key.slice(-7);
const DOC_KEY_SQL = (col: string) => `regexp_replace(upper(coalesce(${col}, '')), '[^0-9A-Z]', '', 'g')`;

const PG_UNIQUE = '23505';
/**
 * Campos de la persona central que se calculan solos desde sus membresías (no se editan a mano):
 * si firmó contrato con algún proyecto y con cuáles. Cuenta como firmado: contract_signed y active.
 */
export const CONTRACT_FIELDS = { signed: 'ha_firmado_contrato', projects: 'proyectos_contrato_firmado' } as const;
const SIGNED_NAMES_SQL = (master: string) =>
  `(SELECT string_agg(DISTINCT coalesce(m.survey_project_name, t.name), ', ' ORDER BY coalesce(m.survey_project_name, t.name))
      FROM project_members m LEFT JOIN tenants t ON t.id = m.project_tenant_id
     WHERE m.master_record_id = ${master} AND m.status IN ('contract_signed', 'active'))`;
const CONTRACT_SET_SQL = (names: string) =>
  `custom_data = coalesce(custom_data, '{}'::jsonb) || jsonb_build_object('${CONTRACT_FIELDS.signed}', ${names} IS NOT NULL, '${CONTRACT_FIELDS.projects}', ${names})`;
/** Valores de los campos de Reclutamiento del contacto local según su membresía (alias `m`, puede ser nula). */
const caseOf = (col: string, labels: Record<string | number, string>, quote: boolean) =>
  `CASE ${col} ${Object.entries(labels).map(([k, v]) => `WHEN ${quote ? `'${k}'` : k} THEN '${v}'`).join(' ')} ELSE NULL END`;
const MEMBER_FIELDS_SQL = `jsonb_build_object(
  '${RECRUITMENT_FIELDS.status}', coalesce(${caseOf('m.status', MEMBER_STATUS_LABELS, true)}, '${MEMBER_STATUS_LABELS.invited}'),
  '${RECRUITMENT_FIELDS.contractType}', ${caseOf('m.contract_type', CONTRACT_TYPE_LABELS, false)},
  '${RECRUITMENT_FIELDS.acceptedAt}', to_char(m.contract_accepted_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD'))`;
const MEMBER_FIELDS_DIFFER_SQL = (alias: string, obj: string) =>
  `(${[RECRUITMENT_FIELDS.status, RECRUITMENT_FIELDS.contractType, RECRUITMENT_FIELDS.acceptedAt].map((k) => `coalesce(${alias}.custom_data -> '${k}', 'null'::jsonb) IS DISTINCT FROM coalesce(${obj} -> '${k}', 'null'::jsonb)`).join(' OR ')})`;
const CONTRACT_DIFFERS_SQL = (alias: string, names: string) =>
  `(${alias}.custom_data -> '${CONTRACT_FIELDS.signed}' IS DISTINCT FROM to_jsonb(${names} IS NOT NULL)
    OR coalesce(${alias}.custom_data -> '${CONTRACT_FIELDS.projects}', 'null'::jsonb) IS DISTINCT FROM coalesce(to_jsonb(${names}), 'null'::jsonb))`;
const BATCH = 100;

export interface MergeReport {
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  projects: number;
  contacts: number;
  linked: number;
  mastersCreated: number;
  withoutDocument: number;
  duplicates: { projectTenantId: string; documentNumber: string; recordIds: string[] }[];
  error: string | null;
}

interface RecordRow extends PersonalData {
  id: string;
  tenant_id: string;
  master_record_id: string | null;
  deleted_at: Date | null;
}

/**
 * Red de contactos: una base central de personas en la cuenta organización y, en cada cuenta
 * proyecto, un contacto local ligado a su persona maestra (`clients.master_record_id`) más una
 * membresía (`project_members`). Ver .kiro/specs/survey-sync/contact-network.md.
 *
 * - Al ligar prima el nombre de la persona central. Sin cédula, un contacto se liga por teléfono a una
 *   persona central sin cédula (o con la misma); no crea personas centrales.
 * - El vínculo es por cédula: un contacto de una cuenta proyecto con documento se liga (o crea) a la
 *   persona maestra de su organización con la misma cédula.
 * - Los datos personales se editan en cualquier lado y se copian a los demás (los vacíos no borran).
 * - Un trigger de PostgreSQL encola cada cambio de contacto y un worker lo procesa; las escrituras
 *   propias marcan la sesión (`smarter.contact_sync`) para no volver a encolarse.
 */
@Injectable()
export class ContactNetworkService implements OnModuleInit {
  private readonly logger = new Logger(ContactNetworkService.name);
  private readonly merges = new Map<string, MergeReport>();
  private readonly surveyLinkListeners: (() => void)[] = [];
  /** Avisa cuando un contacto se liga a un usuario de Survey (la sincronización adelanta su lectura). */
  onSurveyLink(fn: () => void) {
    this.surveyLinkListeners.push(fn);
  }

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    /** Fusión de contactos (reapunta conversaciones, notas, actividades…): para duplicados de una misma persona. */
    @Optional() private readonly records?: Pick<RecordsService, 'mergeRecords'>,
  ) {}

  get enabled(): boolean {
    return this.config.get<string>('CONTACT_NETWORK_ENABLED', 'true') !== 'false';
  }

  async onModuleInit() {
    try {
      await this.installTrigger();
    } catch (err) {
      this.logger.error(`No se pudo instalar el trigger de la red de contactos: ${(err as Error)?.message || err}`);
    }
    try {
      // Perfil del encuestador (respuestas del registro del portal) en las organizaciones Research y sus cuentas reclutadoras.
      await ensureProfileFields(this.ds);
      const n = await this.refreshProfiles();
      if (n) this.logger.log(`Perfil del encuestador al día en ${n} contactos de cuentas reclutadoras`);
    } catch (err) {
      this.logger.error(`No se pudieron crear los campos del perfil del encuestador: ${(err as Error)?.message || err}`);
    }
    try {
      await this.ensureContractFields();
      const n = await this.refreshContractFields();
      if (n) this.logger.log(`Campos de contrato firmado al día en ${n} personas`);
      const m = await this.refreshMemberFields();
      if (m) this.logger.log(`Campos de Reclutamiento al día en ${m} contactos de proyectos`);
      const inv = await this.applyInvitedDefault();
      if (inv.memberships || inv.contacts) this.logger.log(`Invitado por defecto: ${inv.memberships} membresías y ${inv.contacts} contactos`);
    } catch (err) {
      this.logger.error(`No se pudieron preparar los campos de contrato firmado: ${(err as Error)?.message || err}`);
    }
  }
  /** Define los dos campos en cada organización (grupo «Red de personas»), si no existen. */
  async ensureContractFields() {
    const defs = [
      { key: CONTRACT_FIELDS.signed, label: 'Ha firmado contrato', type: 'boolean', order: 900 },
      { key: CONTRACT_FIELDS.projects, label: 'Proyectos con contrato firmado', type: 'text', order: 901 },
      // Los llena la sincronización con Survey (última liquidación del encuestador).
      { key: 'ultima_liquidacion', label: 'Última liquidación en Survey', type: 'date', order: 902 },
      { key: 'liquidaciones_survey', label: 'Liquidaciones en Survey', type: 'number', order: 903 },
    ];
    for (const d of defs) {
      await this.ds.query(
        `INSERT INTO custom_fields (tenant_id, field_key, field_label, field_type, field_group, sort_order, is_nullable, validations)
         SELECT t.id, $1::text, $2::text, $3::text, 'Red de personas', $4::int, true, '{"readOnly": true, "source": "contact-network"}'::jsonb FROM tenants t
          WHERE t.is_organization AND NOT EXISTS (SELECT 1 FROM custom_fields f WHERE f.tenant_id = t.id AND f.field_key = $1::text)`,
        [d.key, d.label, d.type, d.order],
      );
    }
  }
  /**
   * Regla: en una cuenta reclutadora, quien tiene usuario en Survey está «Registrado» y lo demás sin otro
   * estado es «Invitado». Corrige las membresías que no cumplen y llena el estado de los contactos sin él.
   */
  async applyInvitedDefault(): Promise<{ memberships: number; contacts: number }> {
    const hasSurveyUser = `EXISTS (SELECT 1 FROM survey_contact_links l WHERE l.record_id = project_members.master_record_id)`;
    const memberships =
      returnedRows(
        await this.ds.query(`UPDATE project_members SET status = 'invited', updated_at = now()
                              WHERE status = 'registered' AND survey_membership_id IS NULL AND project_tenant_id IS NOT NULL AND NOT ${hasSurveyUser} RETURNING id`),
      ).length +
      // Ya tiene cuenta en Survey: registrado.
      returnedRows(await this.ds.query(`UPDATE project_members SET status = 'registered', updated_at = now() WHERE status = 'invited' AND ${hasSurveyUser} RETURNING id`)).length;
    const contacts = returnedRows(
      await this.ds.query(
        `UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || '{"${RECRUITMENT_FIELDS.status}": "${MEMBER_STATUS_LABELS.invited}"}'::jsonb
           FROM tenants t
          WHERE t.id = c.tenant_id AND (t.features ->> 'reclutamiento') = 'true' AND NOT t.is_organization AND c.deleted_at IS NULL
            AND coalesce(c.custom_data ->> '${RECRUITMENT_FIELDS.status}', '') = ''
          RETURNING c.id`,
      ),
    ).length;
    return { memberships, contacts };
  }
  /** Recalcula los campos de Reclutamiento de los contactos de las cuentas proyecto que lo necesiten. */
  async refreshMemberFields(): Promise<number> {
    const rows = returnedRows(
      await this.ds.query(
        `WITH v AS (
           SELECT DISTINCT ON (m.project_record_id) m.project_record_id AS id, ${MEMBER_FIELDS_SQL} AS obj
             FROM project_members m WHERE m.project_record_id IS NOT NULL
            ORDER BY m.project_record_id, m.updated_at DESC)
         UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || v.obj FROM v
          WHERE c.id = v.id AND c.deleted_at IS NULL AND ${MEMBER_FIELDS_DIFFER_SQL('c', 'v.obj')}
         RETURNING c.id`,
      ),
    );
    return rows.length;
  }
  /** Recalcula los campos de contrato de todas las personas centrales que lo necesiten. Devuelve cuántas cambió. */
  async refreshContractFields(): Promise<number> {
    const rows = returnedRows(
      await this.ds.query(
        `WITH s AS (
           SELECT c.id, ${SIGNED_NAMES_SQL('c.id')} AS names FROM clients c JOIN tenants o ON o.id = c.tenant_id AND o.is_organization
            WHERE c.deleted_at IS NULL)
         UPDATE clients c SET ${CONTRACT_SET_SQL('s.names')} FROM s
          WHERE c.id = s.id AND ${CONTRACT_DIFFERS_SQL('c', 's.names')}
         RETURNING c.id`,
      ),
    );
    return rows.length;
  }

  /**
   * Trigger sobre `clients`: encola el contacto cuando cambia un dato personal y su cuenta es una
   * organización o una cuenta proyecto con organización. Es idempotente; para quitarlo:
   *   DROP TRIGGER IF EXISTS trg_clients_contact_network ON clients;
   */
  async installTrigger() {
    const changed = PERSONAL_FIELDS.map((f) => `NEW.${f} IS DISTINCT FROM OLD.${f}`).join(' OR ');
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_contact_network_enqueue() RETURNS trigger AS $fn$
      BEGIN
        IF current_setting('smarter.contact_sync', true) = 'on' THEN RETURN NEW; END IF;
        IF NEW.tenant_id IS NULL THEN RETURN NEW; END IF;
        -- Encuestados de la validación telefónica: no son personas de la red.
        IF coalesce(NEW.custom_data ->> '${RESPONDENT_FLAG}', '') = 'true' THEN RETURN NEW; END IF;
        IF TG_OP = 'UPDATE' AND NOT (${changed} OR NEW.master_record_id IS DISTINCT FROM OLD.master_record_id OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
             OR (NEW.custom_data ->> '${RECRUITMENT_FIELDS.surveyUserId}') IS DISTINCT FROM (OLD.custom_data ->> '${RECRUITMENT_FIELDS.surveyUserId}')
             OR ${PROFILE_SUBSET_SQL('NEW.custom_data')} IS DISTINCT FROM ${PROFILE_SUBSET_SQL('OLD.custom_data')}) THEN
          RETURN NEW;
        END IF;
        IF NEW.document_number IS NULL AND NEW.master_record_id IS NULL AND coalesce(NEW.phone, '') = '' AND coalesce(NEW.email, '') = ''
           AND coalesce(NEW.custom_data ->> '${RECRUITMENT_FIELDS.surveyUserId}', '') = '' THEN RETURN NEW; END IF;
        IF EXISTS (SELECT 1 FROM tenants t WHERE t.id = NEW.tenant_id AND t.is_organization)
           OR EXISTS (SELECT 1 FROM recruitment_project p WHERE p.tenant_id = NEW.tenant_id AND p.organization_tenant_id IS NOT NULL) THEN
          INSERT INTO contact_sync_queue (record_id, queued_at) VALUES (NEW.id, now())
          ON CONFLICT (record_id) DO UPDATE SET queued_at = EXCLUDED.queued_at;
        END IF;
        RETURN NEW;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    await this.ds.query(`DROP TRIGGER IF EXISTS trg_clients_contact_network ON clients`);
    await this.ds.query(`CREATE TRIGGER trg_clients_contact_network AFTER INSERT OR UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION smarter_contact_network_enqueue()`);
    // Campos de contrato firmado de la persona central: se recalculan cuando cambia una de sus membresías.
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_refresh_contract_fields(p_master uuid) RETURNS void AS $fn$
        UPDATE clients c SET ${CONTRACT_SET_SQL('s.names')}
          FROM (SELECT ${SIGNED_NAMES_SQL('p_master')} AS names) s
         WHERE c.id = p_master AND ${CONTRACT_DIFFERS_SQL('c', 's.names')};
      $fn$ LANGUAGE sql;
    `);
    // Campos de Reclutamiento del contacto en la cuenta proyecto: estado, tipo y fecha de contrato de su membresía.
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_refresh_member_fields(p_record uuid) RETURNS void AS $fn$
        UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb) || v.obj
          FROM (SELECT ${MEMBER_FIELDS_SQL} AS obj
                  FROM (SELECT 1) one
                  LEFT JOIN LATERAL (SELECT * FROM project_members x WHERE x.project_record_id = p_record ORDER BY x.updated_at DESC LIMIT 1) m ON true) v
         WHERE c.id = p_record AND ${MEMBER_FIELDS_DIFFER_SQL('c', 'v.obj')};
      $fn$ LANGUAGE sql;
    `);
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_member_contract_refresh() RETURNS trigger AS $fn$
      BEGIN
        IF TG_OP <> 'INSERT' THEN
          PERFORM smarter_refresh_contract_fields(OLD.master_record_id);
          IF OLD.project_record_id IS NOT NULL THEN PERFORM smarter_refresh_member_fields(OLD.project_record_id); END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
          IF TG_OP = 'INSERT' OR NEW.master_record_id IS DISTINCT FROM OLD.master_record_id THEN
            PERFORM smarter_refresh_contract_fields(NEW.master_record_id);
          END IF;
          IF NEW.project_record_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.project_record_id IS DISTINCT FROM OLD.project_record_id) THEN
            PERFORM smarter_refresh_member_fields(NEW.project_record_id);
          END IF;
        END IF;
        RETURN NULL;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    // Toda persona nueva de una organización arranca en «no ha firmado» (así el filtro «No» la incluye).
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_contract_fields_default() RETURNS trigger AS $fn$
      DECLARE t_org boolean; t_rec boolean;
      BEGIN
        SELECT t.is_organization, coalesce(t.features ->> 'reclutamiento', '') = 'true' INTO t_org, t_rec FROM tenants t WHERE t.id = NEW.tenant_id;
        IF t_org AND NOT (coalesce(NEW.custom_data, '{}'::jsonb) ? '${CONTRACT_FIELDS.signed}') THEN
          NEW.custom_data := coalesce(NEW.custom_data, '{}'::jsonb) || '{"${CONTRACT_FIELDS.signed}": false}'::jsonb;
        END IF;
        -- Cuenta reclutadora: todo contacto arranca como invitado hasta que Survey o un contrato digan otra cosa
        -- (menos los encuestados de la validación telefónica).
        IF t_rec AND NOT t_org AND coalesce(NEW.custom_data ->> '${RECRUITMENT_FIELDS.status}', '') = ''
           AND coalesce(NEW.custom_data ->> '${RESPONDENT_FLAG}', '') <> 'true' THEN
          NEW.custom_data := coalesce(NEW.custom_data, '{}'::jsonb) || '{"${RECRUITMENT_FIELDS.status}": "${MEMBER_STATUS_LABELS.invited}"}'::jsonb;
        END IF;
        RETURN NEW;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    await this.ds.query(`DROP TRIGGER IF EXISTS trg_clients_contract_default ON clients`);
    await this.ds.query(`CREATE TRIGGER trg_clients_contract_default BEFORE INSERT ON clients FOR EACH ROW EXECUTE FUNCTION smarter_contract_fields_default()`);
    // Cuando una persona queda ligada a un usuario de Survey, ya está registrada en sus proyectos de invitada.
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_survey_link_registered() RETURNS trigger AS $fn$
      BEGIN
        UPDATE project_members SET status = 'registered', updated_at = now() WHERE master_record_id = NEW.record_id AND status = 'invited';
        RETURN NULL;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    await this.ds.query(`DROP TRIGGER IF EXISTS trg_survey_link_registered ON survey_contact_links`);
    await this.ds.query(
      `CREATE TRIGGER trg_survey_link_registered AFTER INSERT OR UPDATE OF record_id ON survey_contact_links FOR EACH ROW EXECUTE FUNCTION smarter_survey_link_registered()`,
    );
    await this.ds.query(`DROP TRIGGER IF EXISTS trg_project_members_contract ON project_members`);
    await this.ds.query(
      `CREATE TRIGGER trg_project_members_contract
         AFTER INSERT OR DELETE OR UPDATE OF status, master_record_id, survey_project_name, project_tenant_id, project_record_id, contract_type, contract_accepted_at
         ON project_members FOR EACH ROW EXECUTE FUNCTION smarter_member_contract_refresh()`,
    );
    await this.installStatusHistory();
  }

  /**
   * Historial de estados de las membresías: un trigger escribe una fila en cada cambio de `status`, venga de la
   * sincronización con Survey, de una invitación o de lo que sea. El origen sale de `smarter.change_source`
   * (lo fija el código dentro de su transacción) o se deduce de la fila. Las membresías que ya existían se
   * siembran una vez con su estado actual (fecha aproximada).
   */
  async installStatusHistory() {
    await this.ds.query(`
      CREATE OR REPLACE FUNCTION smarter_member_status_history() RETURNS trigger AS $fn$
      DECLARE
        src text;
        agent uuid;
        last_agent uuid;
        happened timestamptz;
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
        src := coalesce(nullif(current_setting('smarter.change_source', true), ''),
          CASE WHEN NEW.survey_membership_id IS NOT NULL THEN 'survey_sync'
               WHEN NEW.status = 'registered' THEN 'survey_link'
               WHEN NEW.status = 'invited' THEN 'invitation'
               ELSE 'unknown' END);
        IF NEW.project_record_id IS NOT NULL THEN
          SELECT assigned_to INTO agent FROM clients WHERE id = NEW.project_record_id;
          SELECT m.sender_id INTO last_agent
            FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.record_id = NEW.project_record_id AND m.direction = 'outbound' AND m.sender_id IS NOT NULL
           ORDER BY m.created_at DESC LIMIT 1;
        END IF;
        happened := CASE WHEN NEW.status = 'contract_signed' AND NEW.contract_accepted_at IS NOT NULL THEN NEW.contract_accepted_at ELSE now() END;
        INSERT INTO project_member_status_history
          (member_id, organization_tenant_id, master_record_id, project_tenant_id, project_record_id, survey_project_id,
           from_status, to_status, contract_type, event_at, source, assigned_to, last_agent_id)
        VALUES
          (NEW.id, NEW.organization_tenant_id, NEW.master_record_id, NEW.project_tenant_id, NEW.project_record_id, NEW.survey_project_id,
           CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END, NEW.status, NEW.contract_type, happened, src, agent, last_agent);
        RETURN NULL;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    await this.ds.query(`DROP TRIGGER IF EXISTS trg_project_members_status_history ON project_members`);
    await this.ds.query(
      `CREATE TRIGGER trg_project_members_status_history AFTER INSERT OR UPDATE OF status ON project_members
         FOR EACH ROW EXECUTE FUNCTION smarter_member_status_history()`,
    );
    // Semilla: una fila por membresía sin historial, con su estado de hoy (aproximado).
    await this.ds.query(`
      INSERT INTO project_member_status_history
        (member_id, organization_tenant_id, master_record_id, project_tenant_id, project_record_id, survey_project_id,
         from_status, to_status, contract_type, event_at, source, assigned_to)
      SELECT m.id, m.organization_tenant_id, m.master_record_id, m.project_tenant_id, m.project_record_id, m.survey_project_id,
             NULL, m.status, m.contract_type,
             CASE WHEN m.status = 'contract_signed' AND m.contract_accepted_at IS NOT NULL THEN m.contract_accepted_at ELSE m.updated_at END,
             'seed', (SELECT c.assigned_to FROM clients c WHERE c.id = m.project_record_id)
        FROM project_members m
       WHERE NOT EXISTS (SELECT 1 FROM project_member_status_history h WHERE h.member_id = m.id)`);
  }

  // ───────────────────────────── Cola ─────────────────────────────

  /** Procesa los contactos encolados. Devuelve cuántos procesó. */
  async processQueue(limit = BATCH): Promise<number> {
    if (!this.enabled) return 0;
    const rows: { record_id: string }[] = returnedRows(
      await this.ds.query(
        `DELETE FROM contact_sync_queue WHERE record_id IN (
           SELECT record_id FROM contact_sync_queue ORDER BY queued_at LIMIT $1 FOR UPDATE SKIP LOCKED
         ) RETURNING record_id`,
        [limit],
      ),
    );
    for (const { record_id } of rows) {
      try {
        await this.processRecord(record_id);
      } catch (err) {
        this.logger.warn(`Contacto ${record_id}: ${(err as Error)?.message || err}`);
      }
    }
    return rows.length;
  }

  /** Refleja el cambio de un contacto en la red. */
  async processRecord(recordId: string): Promise<'linked' | 'propagated' | 'skipped'> {
    const rec = await this.record(this.ds.manager, recordId);
    if (!rec || rec.deleted_at) return 'skipped';
    const orgOfProject = await this.organizationOfProject(rec.tenant_id);
    if (orgOfProject) {
      const surveyUserId = Number((rec as any).custom_data?.[RECRUITMENT_FIELDS.surveyUserId]);
      if (Number.isInteger(surveyUserId) && surveyUserId > 0 && (await this.linkSurveyUser(rec, orgOfProject, surveyUserId))) return 'linked';
      const linked = await this.linkProjectRecord(rec, orgOfProject);
      return linked ? 'linked' : 'skipped';
    }
    if (await this.isOrganization(rec.tenant_id)) {
      const n = await this.propagateFromMaster(rec);
      const relinked = (await this.linkByPhone(rec)) + (await this.linkByEmail(rec));
      return n + relinked > 0 ? 'propagated' : 'skipped';
    }
    return 'skipped';
  }

  /**
   * Liga un contacto de una cuenta proyecto con su persona maestra (por cédula, correo o teléfono, en ese orden) y
   * copia los datos
   * personales en ambos sentidos: primero del contacto a la maestra (el cambio vino de aquí) y luego
   * de la maestra a los demás proyectos.
   */
  private async linkProjectRecord(rec: RecordRow, orgId: string, to?: RecordRow): Promise<boolean> {
    const key = documentKey(rec.document_number);
    let master = to ?? (rec.master_record_id ? await this.record(this.ds.manager, rec.master_record_id) : null);
    // Ligado a otra persona: si la central tiene otra cédula, el vínculo ya no vale.
    const masterKey = master ? documentKey(master.document_number) : null;
    if (master && (master.deleted_at || master.tenant_id !== orgId || (key && masterKey && masterKey !== key))) master = null;
    if (!master) {
      master =
        (key ? await this.findMasterByDocument(orgId, key) : null) ?? (await this.findMasterByEmail(orgId, rec, key)) ?? (await this.findMasterByPhone(orgId, rec, key));
      // Con cédula o correo se crea la persona en la central (el correo suele llegar antes que la cédula).
      if (!master && (key || emailKey(rec.email))) master = await this.createMaster(orgId, rec);
      if (!master) return false;
    }
    const linkingNow = rec.master_record_id !== master.id;
    await this.write(this.ds.manager, rec.id, { master_record_id: master.id } as any);
    await this.ensureMembership(orgId, master.id, rec);
    if (linkingNow) {
      // Al ligar prima el nombre de la central; lo demás del contacto completa o actualiza a la central,
      // y el contacto toma de la central lo que le falte (y su nombre).
      await this.copyPersonal(rec, master.id, hasName(master) ? NAME_FIELDS : []);
      master = (await this.record(this.ds.manager, master.id))!;
      await this.copyPersonal(master, rec.id, NAME_FIELDS);
      // El nombre va completo (nombre, apellido y nombre completo de la central), sin mezclar partes.
      if (hasName(master)) await this.write(this.ds.manager, rec.id, Object.fromEntries(NAME_FIELDS.map((f) => [f, master![f] ?? null])));
    } else {
      // Edición de un contacto ya ligado: la central toma sus datos.
      await this.copyPersonal(rec, master.id);
      master = (await this.record(this.ds.manager, master.id))!;
    }
    await this.propagateFromMaster(master, rec.id);
    // Si la cuenta ya tenía otro contacto de esta persona (p. ej. el que se creó al vincular el proyecto), se fusionan.
    if (linkingNow) await this.mergeLocalDuplicates(rec.tenant_id, master.id);
    return true;
  }
  /**
   * Cuando cambia el teléfono de una persona central: en las cuentas proyecto donde ya está, liga el
   * contacto sin ligar que tenga ese teléfono (y se fusiona con el que ya había). Devuelve cuántos ligó.
   */
  private async linkByPhone(master: RecordRow): Promise<number> {
    const k = phoneKey(master.phone, master.country_code);
    if (!k) return 0;
    const mk = documentKey(master.document_number);
    const candidates: RecordRow[] = await this.ds.query(
      `SELECT c.* FROM clients c
        WHERE c.deleted_at IS NULL AND c.master_record_id IS NULL AND ${PHONE_TAIL_SQL('c.phone')} = $2
          AND c.tenant_id IN (SELECT tenant_id FROM clients WHERE master_record_id = $1 AND deleted_at IS NULL
                              UNION SELECT project_tenant_id FROM project_members WHERE master_record_id = $1 AND project_tenant_id IS NOT NULL)`,
      [master.id, phoneTail(k)],
    );
    let n = 0;
    for (const c of candidates) {
      const ck = documentKey(c.document_number);
      if (phoneKey(c.phone, c.country_code) !== k || (mk && ck && mk !== ck)) continue;
      if (await this.linkProjectRecord(c, master.tenant_id, master)) n++;
    }
    return n;
  }
  /**
   * Varios contactos de una misma cuenta ligados a la misma persona central: se fusionan en uno. Queda el
   * que tiene historial (conversaciones, notas, actividades); si no, el que no creó la red; si no, el más
   * antiguo. Después prima el nombre de la central y la membresía apunta al que queda.
   */
  async mergeLocalDuplicates(tenantId: string, masterId: string): Promise<string | null> {
    const rows: { id: string; source: string | null; created_at: Date; related: string }[] = await this.ds.query(
      `SELECT c.id, c.source, c.created_at,
              (SELECT count(*) FROM conversations WHERE record_id = c.id) + (SELECT count(*) FROM notes WHERE record_id = c.id)
            + (SELECT count(*) FROM activities WHERE record_id = c.id) AS related
         FROM clients c WHERE c.tenant_id = $1 AND c.master_record_id = $2 AND c.deleted_at IS NULL`,
      [tenantId, masterId],
    );
    if (rows.length < 2 || !this.records) return rows[0]?.id ?? null;
    const byNetwork = (r: { source: string | null }) => (r.source === 'Red de contactos' ? 1 : 0);
    rows.sort((a, b) => Number(b.related) - Number(a.related) || byNetwork(a) - byNetwork(b) || new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    const [winner, ...losers] = rows;
    await this.records.mergeRecords(tenantId, winner.id, losers.map((l) => l.id), { actorName: 'Red de contactos' });
    await this.ds.query(`UPDATE project_members SET project_record_id = $1, updated_at = now() WHERE project_tenant_id = $2 AND master_record_id = $3`, [winner.id, tenantId, masterId]);
    // La fusión pudo dejar el nombre del contacto: prima el de la central; lo demás sube a la central.
    let master = (await this.record(this.ds.manager, masterId))!;
    const merged = (await this.record(this.ds.manager, winner.id))!;
    await this.copyPersonal(merged, masterId, hasName(master) ? NAME_FIELDS : []);
    master = (await this.record(this.ds.manager, masterId))!;
    await this.copyPersonal(master, winner.id, NAME_FIELDS);
    if (hasName(master)) await this.write(this.ds.manager, winner.id, Object.fromEntries(NAME_FIELDS.map((f) => [f, master[f] ?? null])));
    // Ya quedó reflejado: que la cola no lo vuelva a procesar como una edición del contacto.
    await this.ds.query(`DELETE FROM contact_sync_queue WHERE record_id = ANY($1::uuid[])`, [rows.map((r) => r.id)]);
    this.logger.log(`Cuenta ${tenantId}: ${losers.length} contacto(s) duplicado(s) de la persona ${masterId} fusionado(s) en ${winner.id}`);
    return winner.id;
  }
  /**
   * El contacto de una cuenta proyecto ya es un usuario de Survey (lo escribió quien lo creó allá): su persona
   * central queda ligada a ese usuario. Si Survey ya estaba ligado a otra persona central, esa manda (y los
   * contactos duplicados de la cuenta se fusionan); si no, se usa (o crea) la persona del contacto.
   */
  private async linkSurveyUser(rec: RecordRow, orgId: string, surveyUserId: number): Promise<boolean> {
    const [link] = await this.ds.query(
      `SELECT l.record_id FROM survey_contact_links l JOIN clients c ON c.id = l.record_id AND c.deleted_at IS NULL
        WHERE l.tenant_id = $1 AND l.survey_user_id = $2`,
      [orgId, surveyUserId],
    );
    let master: RecordRow | null = link ? await this.record(this.ds.manager, link.record_id) : null;
    const key = documentKey(rec.document_number);
    if (master && key && documentKey(master.document_number) && documentKey(master.document_number) !== key) {
      this.logger.warn(`Contacto ${rec.id}: el usuario ${surveyUserId} de Survey es de otra cédula; no se liga`);
      return false;
    }
    const isNew = !master || rec.master_record_id !== master.id;
    if (master) {
      await this.linkProjectRecord(rec, orgId, master);
    } else {
      // Sin vínculo previo: la persona del contacto (por vínculo, cédula o teléfono) o una nueva con sus datos.
      if (!(await this.linkProjectRecord(rec, orgId))) {
        const created = await this.createMaster(orgId, rec);
        if (!created) return false;
        await this.linkProjectRecord(rec, orgId, created);
      }
      const fresh = await this.record(this.ds.manager, rec.id);
      master = fresh?.master_record_id ? await this.record(this.ds.manager, fresh.master_record_id) : null;
      if (!master) return false;
      await this.ds.query(
        `INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, survey_user_id) DO UPDATE SET record_id = EXCLUDED.record_id, survey_sync_hash = NULL, updated_at = now()`,
        [orgId, surveyUserId, master.id],
      );
    }
    if (isNew) for (const fn of this.surveyLinkListeners) fn();
    return true;
  }
  /** Persona central con el mismo teléfono (indicativo + número). Si ambos tienen cédula, debe ser la misma. */
  /** Persona central con el mismo correo (y sin otra cédula). */
  private async findMasterByEmail(orgId: string, rec: RecordRow, key: string | null): Promise<RecordRow | null> {
    const e = emailKey(rec.email);
    if (!e) return null;
    const rows: RecordRow[] = await this.ds.query(
      `SELECT * FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND email IS NOT NULL AND lower(trim(email)) = $2 ORDER BY created_at ASC`,
      [orgId, e],
    );
    return rows.find((r) => !key || !documentKey(r.document_number) || documentKey(r.document_number) === key) ?? null;
  }

  /**
   * Cuando cambia el correo de una persona central: en las cuentas proyecto donde ya está, liga el contacto sin ligar
   * con ese correo (y se fusiona con el que ya había). Devuelve cuántos ligó.
   */
  private async linkByEmail(master: RecordRow): Promise<number> {
    const e = emailKey(master.email);
    if (!e) return 0;
    const mk = documentKey(master.document_number);
    const candidates: RecordRow[] = await this.ds.query(
      `SELECT c.* FROM clients c
        WHERE c.deleted_at IS NULL AND c.master_record_id IS NULL AND c.email IS NOT NULL AND lower(trim(c.email)) = $2
          AND c.tenant_id IN (SELECT tenant_id FROM clients WHERE master_record_id = $1 AND deleted_at IS NULL
                              UNION SELECT project_tenant_id FROM project_members WHERE master_record_id = $1 AND project_tenant_id IS NOT NULL)`,
      [master.id, e],
    );
    let n = 0;
    for (const c of candidates) {
      const ck = documentKey(c.document_number);
      if (mk && ck && mk !== ck) continue;
      if (await this.linkProjectRecord(c, master.tenant_id, master)) n++;
    }
    return n;
  }

  private async findMasterByPhone(orgId: string, rec: RecordRow, key: string | null): Promise<RecordRow | null> {
    const k = phoneKey(rec.phone, rec.country_code);
    if (!k) return null;
    const rows: RecordRow[] = await this.ds.query(
      `SELECT * FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND ${PHONE_TAIL_SQL('phone')} = $2 ORDER BY created_at ASC`,
      [orgId, phoneTail(k)],
    );
    return rows.find((r) => phoneKey(r.phone, r.country_code) === k && (!key || !documentKey(r.document_number) || documentKey(r.document_number) === key)) ?? null;
  }
  /**
   * Copia los datos de la persona maestra a sus contactos locales (salvo `exceptId`). Los de proyectos
   * inhabilitados no se tocan aquí: se ponen al día una vez al día (`refreshInactiveProjects`).
   */
  private async propagateFromMaster(master: RecordRow, exceptId?: string): Promise<number> {
    const locals: { id: string }[] = await this.ds.query(
      `SELECT c.id FROM clients c
        WHERE c.master_record_id = $1 AND c.deleted_at IS NULL AND ($2::uuid IS NULL OR c.id <> $2)
          AND NOT EXISTS (SELECT 1 FROM recruitment_project p WHERE p.tenant_id = c.tenant_id AND p.survey_status = 0)`,
      [master.id, exceptId ?? null],
    );
    for (const l of locals) await this.copyPersonal(master, l.id);
    return locals.length;
  }

  private async ensureMembership(orgId: string, masterId: string, rec: RecordRow) {
    // Si el proyecto está vinculado con Survey y ya había historial de esa persona allí, se usa esa membresía.
    const attached = returnedRows(
      await this.ds.query(
        `UPDATE project_members m SET project_tenant_id = $3, project_record_id = $4, updated_at = now()
          FROM recruitment_project p
         WHERE p.tenant_id = $3 AND p.survey_id IS NOT NULL AND m.organization_tenant_id = $1 AND m.master_record_id = $2
           AND m.survey_project_id = p.survey_id AND m.project_tenant_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM project_members x WHERE x.project_tenant_id = $3 AND x.master_record_id = $2)
         RETURNING m.id`,
        [orgId, masterId, rec.tenant_id, rec.id],
      ),
    );
    if (attached.length) return;
    await this.ds.query(
      // Con usuario en Survey ya está registrado; si no, invitado.
      `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, project_record_id, status)
       VALUES ($1, $2, $3, $4, CASE WHEN EXISTS (SELECT 1 FROM survey_contact_links l WHERE l.record_id = $2) THEN 'registered' ELSE 'invited' END)
       ON CONFLICT (project_tenant_id, master_record_id) DO UPDATE SET
         project_record_id = CASE
           WHEN EXISTS (SELECT 1 FROM clients c WHERE c.id = project_members.project_record_id AND c.deleted_at IS NULL)
           THEN project_members.project_record_id ELSE EXCLUDED.project_record_id END,
         updated_at = now()`,
      [orgId, masterId, rec.tenant_id, rec.id],
    );
  }

  private async findMasterByDocument(orgId: string, key: string): Promise<RecordRow | null> {
    const rows: RecordRow[] = await this.ds.query(
      `SELECT * FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND document_number IS NOT NULL AND ${DOC_KEY_SQL('document_number')} = $2
        ORDER BY created_at ASC LIMIT 1`,
      [orgId, key],
    );
    return rows[0] ?? null;
  }

  /** Crea la persona maestra con los datos del contacto. Si el teléfono ya es de otra persona de la organización, la crea sin teléfono. */
  private async createMaster(orgId: string, rec: RecordRow): Promise<RecordRow | null> {
    const data = this.personal(rec);
    const insert = async (fields: PersonalData) =>
      this.ds.transaction(async (em) => {
        await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
        const cols = Object.keys(fields);
        const rows = await em.query(
          `INSERT INTO clients (tenant_id, ${cols.join(', ')}, status, channel_source, source)
           VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, 'lead', 'manual', 'Red de contactos')
           RETURNING *`,
          [orgId, ...cols.map((c) => fields[c as PersonalField])],
        );
        return (rows[0] as RecordRow) ?? null;
      });
    try {
      return await insert(data);
    } catch (err) {
      if ((err as { code?: string })?.code !== PG_UNIQUE || !data.phone) throw err;
      const { phone: _p, country_code: _c, ...rest } = data;
      this.logger.warn(`Persona maestra creada sin teléfono: el ${data.phone} ya es de otro contacto de la organización`);
      return insert(rest);
    }
  }

  /** Copia los datos personales no vacíos de `from` al contacto `toId` (salvo `skip`). Los vacíos no borran. */
  private async copyPersonal(from: RecordRow, toId: string, skip: readonly PersonalField[] = []) {
    const target = await this.record(this.ds.manager, toId);
    if (!target) return;
    const changes: PersonalData = {};
    for (const f of PERSONAL_FIELDS) {
      if (skip.includes(f)) continue;
      const v = from[f];
      if (v === null || v === undefined || v === '') continue;
      if (String(v) !== String(target[f] ?? '')) changes[f] = v;
    }
    await this.copyProfile(from, target);
    if (!Object.keys(changes).length) return;
    try {
      await this.write(this.ds.manager, toId, changes);
    } catch (err) {
      if ((err as { code?: string })?.code !== PG_UNIQUE || !('phone' in changes)) throw err;
      // El teléfono ya es de otro contacto en esa cuenta: se copia lo demás.
      const { phone: _p, country_code: _c, ...rest } = changes;
      if (Object.keys(rest).length) await this.write(this.ds.manager, toId, rest);
      this.logger.warn(`Contacto ${toId}: no se copió el teléfono ${changes.phone}, ya es de otro contacto de esa cuenta`);
    }
  }

  /**
   * Respuestas del perfil del encuestador (claves «reg_» de custom_data, del registro del portal): se copian igual
   * que los datos personales, en ambos sentidos. Las vacías no borran.
   */
  private async copyProfile(from: RecordRow, target: RecordRow) {
    const source = profileSubset((from as any).custom_data);
    const current = (target as any).custom_data ?? {};
    const changes = Object.fromEntries(Object.entries(source).filter(([k, v]) => JSON.stringify(current[k]) !== JSON.stringify(v)));
    if (!Object.keys(changes).length) return;
    await this.ds.transaction(async (tx) => {
      await tx.query(`SET LOCAL smarter.contact_sync = 'on'`);
      await tx.query(`UPDATE clients SET custom_data = coalesce(custom_data, '{}'::jsonb) || $2::jsonb, updated_at = now() WHERE id = $1`, [target.id, JSON.stringify(changes)]);
    });
  }

  /**
   * Pone al día el perfil del encuestador en todos los contactos locales con el de su persona central (una pasada;
   * al arrancar y una vez al día). Lo que el contacto ya tenga y la central no, se conserva.
   */
  async refreshProfiles(): Promise<number> {
    return this.ds.transaction(async (em) => {
      await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
      const rows = returnedRows(
        await em.query(
          `UPDATE clients l SET custom_data = coalesce(l.custom_data, '{}'::jsonb) || p.obj, updated_at = now()
             FROM clients m, LATERAL (SELECT ${PROFILE_SUBSET_SQL('m.custom_data')} AS obj) p
            WHERE l.master_record_id = m.id AND l.deleted_at IS NULL AND m.deleted_at IS NULL AND l.id <> m.id
              AND p.obj IS NOT NULL AND NOT (coalesce(l.custom_data, '{}'::jsonb) @> p.obj)
          RETURNING l.id`,
        ),
      );
      return rows.length;
    });
  }

  /** UPDATE sin volver a encolar (marca la sesión para el trigger). */
  private async write(em: EntityManager, id: string, fields: Record<string, unknown>) {
    const cols = Object.keys(fields);
    if (!cols.length) return;
    await em.transaction(async (tx) => {
      await tx.query(`SET LOCAL smarter.contact_sync = 'on'`);
      await tx.query(
        `UPDATE clients SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
        [id, ...cols.map((c) => fields[c])],
      );
    });
  }

  private personal(rec: RecordRow): PersonalData {
    const out: PersonalData = {};
    for (const f of PERSONAL_FIELDS) if (rec[f] !== null && rec[f] !== undefined && rec[f] !== '') out[f] = rec[f];
    return out;
  }

  private async record(em: EntityManager, id: string): Promise<RecordRow | null> {
    const rows: RecordRow[] = await em.query(`SELECT * FROM clients WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  /** Organización de una cuenta proyecto (si esa organización existe y es organización). */
  async organizationOfProject(tenantId: string): Promise<string | null> {
    const rows: { org: string }[] = await this.ds.query(
      `SELECT p.organization_tenant_id AS org FROM recruitment_project p JOIN tenants t ON t.id = p.organization_tenant_id
        WHERE p.tenant_id = $1 AND t.is_organization AND t.deleted_at IS NULL`,
      [tenantId],
    );
    return rows[0]?.org ?? null;
  }

  isOrganizationAccount(tenantId: string): Promise<boolean> {
    return this.isOrganization(tenantId);
  }

  private async isOrganization(tenantId: string): Promise<boolean> {
    const rows: unknown[] = await this.ds.query(`SELECT 1 FROM tenants WHERE id = $1 AND is_organization`, [tenantId]);
    return rows.length > 0;
  }

  // ───────────────────────────── Proyectos vinculados con Survey ─────────────────────────────

  /**
   * Une a la cuenta proyecto las membresías de su proyecto de Survey que estaban solo como historial
   * y crea los contactos locales que falten. Solo para proyectos habilitados (estado distinto de 0),
   * con el campo abierto o cerrado. Devuelve cuántos contactos creó o ligó.
   */
  async materializeProject(projectTenantId: string): Promise<number> {
    const [project] = await this.ds.query(
      `SELECT p.tenant_id, p.survey_id, p.survey_status, p.organization_tenant_id AS org FROM recruitment_project p
         JOIN tenants t ON t.id = p.organization_tenant_id AND t.is_organization
        WHERE p.tenant_id = $1`,
      [projectTenantId],
    );
    if (!project || project.survey_status === 0) return 0;
    const orgId: string = project.org;
    if (project.survey_id != null) {
      // La persona ya estaba en la cuenta (membresía propia) y también en el historial de Survey de este
      // proyecto: queda una sola membresía, la de la cuenta, con los datos de Survey.
      await this.ds.query(
        `WITH h AS (
           DELETE FROM project_members m
            WHERE m.organization_tenant_id = $1 AND m.survey_project_id = $3 AND m.project_tenant_id IS NULL
              AND EXISTS (SELECT 1 FROM project_members x WHERE x.project_tenant_id = $2 AND x.master_record_id = m.master_record_id AND x.survey_project_id IS NULL)
           RETURNING m.*)
         UPDATE project_members x SET survey_project_id = h.survey_project_id, survey_project_name = h.survey_project_name,
                survey_membership_id = h.survey_membership_id, contract_type = h.contract_type, contract_accepted_at = h.contract_accepted_at,
                status = h.status, joined_at = LEAST(x.joined_at, h.joined_at), updated_at = now()
           FROM h WHERE x.project_tenant_id = $2 AND x.master_record_id = h.master_record_id AND x.survey_project_id IS NULL`,
        [orgId, projectTenantId, project.survey_id],
      );
      await this.ds.query(
        `UPDATE project_members m SET project_tenant_id = $2, updated_at = now()
          WHERE m.organization_tenant_id = $1 AND m.survey_project_id = $3 AND m.project_tenant_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM project_members x WHERE x.project_tenant_id = $2 AND x.master_record_id = m.master_record_id)`,
        [orgId, projectTenantId, project.survey_id],
      );
    }
    const pending: { id: string; master_record_id: string }[] = await this.ds.query(
      `SELECT m.id, m.master_record_id FROM project_members m
        WHERE m.project_tenant_id = $1
          AND (m.project_record_id IS NULL OR NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = m.project_record_id AND c.deleted_at IS NULL))`,
      [projectTenantId],
    );
    let done = 0;
    for (let i = 0; i < pending.length; i += 200) {
      done += await this.materializeChunk(projectTenantId, pending.slice(i, i + 200));
    }
    return done;
  }

  /**
   * Crea o liga el contacto local de cada membresía (por vínculo, cédula o teléfono) y lo anota en la
   * membresía. Una transacción por llamada; máximo unos cientos de filas.
   */
  async materializeChunk(tenantId: string, rows: { id: string; master_record_id: string }[]): Promise<number> {
    return this.ds.transaction(async (em) => {
      await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
      const masters: RecordRow[] = await em.query(`SELECT * FROM clients WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [rows.map((r) => r.master_record_id)]);
      const masterBy = new Map(masters.map((m) => [m.id, m]));
      // Contactos que ya existen en la cuenta: ligados a la persona o con su misma cédula.
      const keys = masters.map((m) => documentKey(m.document_number)).filter((k): k is string => !!k);
      const existing: { id: string; master_record_id: string | null; key: string }[] = await em.query(
        `SELECT id, master_record_id, ${DOC_KEY_SQL('document_number')} AS key FROM clients c
          WHERE tenant_id = $1 AND deleted_at IS NULL AND ${NOT_RESPONDENT_SQL('c')} AND (master_record_id = ANY($2::uuid[]) OR ${DOC_KEY_SQL('document_number')} = ANY($3::text[]))`,
        [tenantId, masters.map((m) => m.id), keys],
      );
      const byMaster = new Map(existing.filter((e) => e.master_record_id).map((e) => [e.master_record_id!, e.id]));
      const byKey = new Map(existing.filter((e) => e.key).map((e) => [e.key, e.id]));
      const phones = masters.map((m) => m.phone).filter((p): p is string => !!p);
      const taken = new Set<string>(
        phones.length ? (await em.query(`SELECT lower(trim(phone)) AS p FROM clients WHERE tenant_id = $1 AND lower(trim(phone)) = ANY($2::text[])`, [tenantId, phones.map((p) => p.toLowerCase().trim())])).map((r: any) => r.p) : [],
      );
      // Por teléfono, solo para quienes no se encontraron por vínculo ni cédula, y solo contactos sin otra
      // cédula ni otra persona ligada (un teléfono compartido no debe juntar a dos personas).
      const unmatched = masters.filter((m) => !byMaster.has(m.id) && !(documentKey(m.document_number) && byKey.has(documentKey(m.document_number)!)));
      const masterPhones = new Map(unmatched.map((m) => [m.id, phoneKey(m.phone, m.country_code)]).filter((e): e is [string, string] => !!e[1]));
      const byPhone = new Map<string, { id: string; key: string | null; master: string | null }[]>();
      if (masterPhones.size) {
        const candidates: { id: string; phone: string; country_code: string | null; key: string; master_record_id: string | null }[] = await em.query(
          `SELECT id, phone, country_code, ${DOC_KEY_SQL('document_number')} AS key, master_record_id FROM clients c
            WHERE tenant_id = $1 AND deleted_at IS NULL AND ${NOT_RESPONDENT_SQL('c')} AND ${PHONE_TAIL_SQL('phone')} = ANY($2::text[]) ORDER BY created_at`,
          [tenantId, [...new Set([...masterPhones.values()].map(phoneTail))]],
        );
        for (const c of candidates) {
          const k = phoneKey(c.phone, c.country_code);
          if (!k) continue;
          byPhone.set(k, [...(byPhone.get(k) ?? []), { id: c.id, key: c.key || null, master: c.master_record_id }]);
        }
      }
      const usedByPhone = new Set<string>();
      const findByPhone = (m: RecordRow): string | undefined => {
        const k = masterPhones.get(m.id);
        if (!k) return undefined;
        const mk = documentKey(m.document_number);
        const hit = (byPhone.get(k) ?? []).find((c) => !usedByPhone.has(c.id) && (!mk || !c.key || c.key === mk) && (!c.master || c.master === m.id));
        if (hit) usedByPhone.add(hit.id);
        return hit?.id;
      };
      const toLink: { memberId: string; recordId: string; masterId: string }[] = [];
      const toCreate: { memberId: string; master: RecordRow }[] = [];
      for (const r of rows) {
        const m = masterBy.get(r.master_record_id);
        if (!m) continue;
        const local = byMaster.get(m.id) ?? (documentKey(m.document_number) ? byKey.get(documentKey(m.document_number)!) : undefined) ?? findByPhone(m);
        if (local) toLink.push({ memberId: r.id, recordId: local, masterId: m.id });
        else toCreate.push({ memberId: r.id, master: m });
      }
      const localRows: RecordRow[] = toLink.length ? await em.query(`SELECT * FROM clients WHERE id = ANY($1::uuid[])`, [toLink.map((l) => l.recordId)]) : [];
      const localBy = new Map(localRows.map((r) => [r.id, r]));
      for (const l of toLink) {
        await em.query(`UPDATE clients SET master_record_id = $2 WHERE id = $1 AND master_record_id IS DISTINCT FROM $2`, [l.recordId, l.masterId]);
        // Prima el nombre de la central; lo demás que el contacto tenga vacío se completa con ella
        // (el teléfono no: ya tiene o es de otro).
        const local = localBy.get(l.recordId);
        const master = masterBy.get(l.masterId);
        if (local && master) {
          const empty = (v: unknown) => v === null || v === undefined || v === '';
          const centralName = hasName(master);
          const fill: PersonalField[] = PERSONAL_FIELDS.filter((f) => f !== 'phone' && f !== 'country_code' && !NAME_FIELDS.includes(f) && !empty(master[f]) && empty(local[f]));
          if (centralName) fill.push(...NAME_FIELDS.filter((f) => (master[f] ?? null) !== (local[f] ?? null)));
          else fill.push(...NAME_FIELDS.filter((f) => !empty(master[f]) && empty(local[f])));
          if (fill.length) {
            await em.query(`UPDATE clients SET ${fill.map((f, i) => `${f} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [l.recordId, ...fill.map((f) => master[f] ?? null)]);
          }
          // El perfil del encuestador completa lo que el contacto no tenga.
          const profile = profileSubset((master as any).custom_data);
          if (Object.keys(profile).length) {
            await em.query(`UPDATE clients SET custom_data = $2::jsonb || coalesce(custom_data, '{}'::jsonb), updated_at = now() WHERE id = $1`, [l.recordId, JSON.stringify(profile)]);
          }
        }
        await em.query(`UPDATE project_members SET project_record_id = $2, updated_at = now() WHERE id = $1`, [l.memberId, l.recordId]);
      }
      if (toCreate.length) {
        const cols = [...PERSONAL_FIELDS];
        const values: unknown[] = [tenantId];
        const tuples: string[] = [];
        for (const { master } of toCreate) {
          const phone = master.phone && !taken.has(master.phone.toLowerCase().trim()) ? master.phone : null;
          if (phone) taken.add(phone.toLowerCase().trim());
          const start = values.length;
          for (const c of cols) values.push(c === 'phone' ? phone : c === 'country_code' ? (phone ? master.country_code : null) : (master[c] ?? null));
          values.push(master.id);
          const profile = profileSubset((master as any).custom_data);
          values.push(Object.keys(profile).length ? JSON.stringify(profile) : null);
          tuples.push(`($1, ${cols.map((_, i) => `$${start + i + 1}`).join(', ')}, $${start + cols.length + 1}::uuid, $${start + cols.length + 2}::jsonb, 'lead', 'manual', 'Red de contactos')`);
        }
        const ids: { id: string }[] = await em.query(
          `INSERT INTO clients (tenant_id, ${cols.join(', ')}, master_record_id, custom_data, status, channel_source, source) VALUES ${tuples.join(', ')} RETURNING id`,
          values,
        );
        for (let i = 0; i < toCreate.length; i++) {
          await em.query(`UPDATE project_members SET project_record_id = $2, updated_at = now() WHERE id = $1`, [toCreate[i].memberId, ids[i].id]);
        }
      }
      return toLink.length + toCreate.length;
    });
  }

  /** Proyectos habilitados vinculados con Survey de una organización (o de todas). */
  async activeLinkedProjects(orgId?: string): Promise<string[]> {
    const rows: { tenant_id: string }[] = await this.ds.query(
      `SELECT p.tenant_id FROM recruitment_project p JOIN tenants t ON t.id = p.organization_tenant_id AND t.is_organization
        WHERE p.survey_id IS NOT NULL AND p.survey_status <> 0 AND ($1::uuid IS NULL OR p.organization_tenant_id = $1)`,
      [orgId ?? null],
    );
    return rows.map((r) => r.tenant_id);
  }

  /**
   * Pone al día los contactos de los proyectos inhabilitados con su persona de la base central, en una
   * sola pasada (se corre una vez al día). Los vacíos no borran; el teléfono solo si no es de otro contacto.
   */
  async refreshInactiveProjects(): Promise<number> {
    const nonPhone = PERSONAL_FIELDS.filter((f) => f !== 'phone' && f !== 'country_code');
    const set = nonPhone.map((f) => `${f} = COALESCE(m.${f}, l.${f})`).join(', ');
    const differs = nonPhone.map((f) => `(m.${f} IS NOT NULL AND m.${f} IS DISTINCT FROM l.${f})`).join(' OR ');
    const inactive = `l.tenant_id IN (SELECT tenant_id FROM recruitment_project WHERE survey_status = 0)`;
    return this.ds.transaction(async (em) => {
      await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
      const a = returnedRows(
        await em.query(
          `UPDATE clients l SET ${set}, updated_at = now() FROM clients m
            WHERE l.master_record_id = m.id AND l.deleted_at IS NULL AND m.deleted_at IS NULL AND ${inactive} AND (${differs})
          RETURNING l.id`,
        ),
      );
      const b = returnedRows(
        await em.query(
          `UPDATE clients l SET phone = m.phone, country_code = m.country_code, updated_at = now() FROM clients m
            WHERE l.master_record_id = m.id AND l.deleted_at IS NULL AND m.deleted_at IS NULL AND ${inactive}
              AND m.phone IS NOT NULL AND m.phone <> '' AND m.phone IS DISTINCT FROM l.phone
              AND NOT EXISTS (SELECT 1 FROM clients o WHERE o.tenant_id = l.tenant_id AND o.id <> l.id AND lower(trim(o.phone)) = lower(trim(m.phone)))
          RETURNING l.id`,
        ),
      );
      return a.length + b.length;
    });
  }

  /** Tarea diaria: proyectos habilitados al día con sus membresías y proyectos inhabilitados con sus datos. */
  async dailyMaintenance(): Promise<{ materialized: number; refreshed: number }> {
    let materialized = 0;
    for (const tenantId of await this.activeLinkedProjects()) materialized += await this.materializeProject(tenantId);
    await ensureProfileFields(this.ds);
    const refreshed = (await this.refreshInactiveProjects()) + (await this.refreshProfiles());
    // Por si alguien editó a mano los campos de contrato: vuelven a lo que dicen las membresías.
    await this.refreshContractFields();
    await this.refreshMemberFields();
    await this.applyInvitedDefault();
    return { materialized, refreshed };
  }

  // ───────────────────────────── Fusión inicial ─────────────────────────────

  /**
   * Liga todos los contactos con cédula de las cuentas proyecto de la organización con la base
   * central (crea las personas que falten). Corre en segundo plano; el reporte se consulta aparte.
   */
  startMerge(orgId: string): MergeReport {
    const running = this.merges.get(orgId);
    if (running?.status === 'running') return running;
    const report: MergeReport = {
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      projects: 0,
      contacts: 0,
      linked: 0,
      mastersCreated: 0,
      withoutDocument: 0,
      duplicates: [],
      error: null,
    };
    this.merges.set(orgId, report);
    void this.merge(orgId, report)
      .then(() => {
        report.status = 'done';
      })
      .catch((err) => {
        report.status = 'failed';
        report.error = (err as Error)?.message || String(err);
        this.logger.error(`Fusión de contactos (${orgId}): ${report.error}`);
      })
      .finally(() => {
        report.finishedAt = new Date().toISOString();
      });
    return report;
  }

  mergeStatus(orgId: string): MergeReport | null {
    return this.merges.get(orgId) ?? null;
  }

  async merge(orgId: string, report: MergeReport) {
    const projects: { tenant_id: string }[] = await this.ds.query(`SELECT tenant_id FROM recruitment_project WHERE organization_tenant_id = $1`, [orgId]);
    report.projects = projects.length;
    for (const { tenant_id } of projects) {
      const [{ n }] = await this.ds.query(`SELECT count(*)::int AS n FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND (document_number IS NULL OR ${DOC_KEY_SQL('document_number')} = '')`, [tenant_id]);
      report.withoutDocument += n;
      const dups: { key: string; ids: string[] }[] = await this.ds.query(
        `SELECT ${DOC_KEY_SQL('document_number')} AS key, array_agg(id ORDER BY created_at) AS ids
           FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND document_number IS NOT NULL AND ${DOC_KEY_SQL('document_number')} <> ''
          GROUP BY 1 HAVING count(*) > 1`,
        [tenant_id],
      );
      for (const d of dups) report.duplicates.push({ projectTenantId: tenant_id, documentNumber: d.key, recordIds: d.ids });
      for (let offset = 0; ; offset += 500) {
        const ids: { id: string }[] = await this.ds.query(
          `SELECT id FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND document_number IS NOT NULL ORDER BY created_at, id LIMIT 500 OFFSET $2`,
          [tenant_id, offset],
        );
        if (!ids.length) break;
        for (const { id } of ids) {
          report.contacts++;
          const rec = await this.record(this.ds.manager, id);
          if (!rec || !documentKey(rec.document_number)) continue;
          const before = rec.master_record_id ? null : await this.findMasterByDocument(orgId, documentKey(rec.document_number)!);
          if (await this.linkProjectRecord(rec, orgId)) {
            report.linked++;
            if (!rec.master_record_id && !before) report.mastersCreated++;
          }
        }
      }
    }
  }

  // ───────────────────────────── Consultas ─────────────────────────────

  /** Membresías de un contacto, vistas desde la cuenta `viewerTenantId`. */
  async recordNetwork(viewerTenantId: string, recordId: string) {
    const rec = await this.record(this.ds.manager, recordId);
    if (!rec || rec.tenant_id !== viewerTenantId) return null;
    const isOrg = await this.isOrganization(viewerTenantId);
    const masterId = isOrg ? rec.id : rec.master_record_id;
    if (!masterId) {
      const orgId = isOrg ? null : await this.organizationOfProject(viewerTenantId);
      return { role: isOrg ? 'organization' : 'project', master: null, memberships: [], organizationLinked: !!orgId };
    }
    const master = await this.record(this.ds.manager, masterId);
    const memberships: any[] = await this.ds.query(
      `SELECT m.id, m.project_tenant_id AS "projectTenantId", COALESCE(t.name, m.survey_project_name, 'Proyecto de Survey') AS "projectName", t.slug AS "projectSlug",
              m.project_record_id AS "projectRecordId", m.status, m.joined_at AS "joinedAt", m.contract_type AS "contractType",
              m.contract_accepted_at AS "contractAcceptedAt", m.survey_project_id AS "surveyProjectId"
         FROM project_members m LEFT JOIN tenants t ON t.id = m.project_tenant_id
        WHERE m.master_record_id = $1 ${isOrg ? '' : 'AND m.project_tenant_id = $2'}
        ORDER BY m.joined_at DESC`,
      isOrg ? [masterId] : [masterId, viewerTenantId],
    );
    const org = master ? (await this.ds.query(`SELECT id, name, slug FROM tenants WHERE id = $1`, [master.tenant_id]))[0] : null;
    return {
      role: isOrg ? 'organization' : 'project',
      master: master
        ? {
            id: master.id,
            name: master.full_name || [master.first_name, master.last_name].filter(Boolean).join(' ') || null,
            documentNumber: master.document_number,
            organization: org,
            status: await this.networkStatusOf(master),
          }
        : null,
      memberships,
      organizationLinked: true,
    };
  }

  /**
   * Línea de tiempo de una persona en sus proyectos: cada cambio de estado (cuándo ocurrió y cuándo se registró,
   * de dónde vino) con el agente que tenía asignado el contacto en ese momento, y las asignaciones de agente
   * (con el flujo o regla que las hizo). `agentAtEvent` se calcula con el registro de asignaciones a la fecha
   * del hecho (p. ej. la firma del contrato); si no hay registro, queda el agente que tenía al registrarse el cambio.
   */
  async memberTimeline(viewerTenantId: string, recordId: string) {
    const rec = await this.record(this.ds.manager, recordId);
    if (!rec || rec.tenant_id !== viewerTenantId) return null;
    const isOrg = await this.isOrganization(viewerTenantId);
    const masterId = isOrg ? rec.id : rec.master_record_id;
    if (!masterId) return { events: [], assignments: [] };
    const scope = isOrg ? '' : 'AND h.project_tenant_id = $2';
    const params = isOrg ? [masterId] : [masterId, viewerTenantId];
    const rows: any[] = await this.ds.query(
      `SELECT h.id, h.member_id AS "memberId", COALESCE(t.name, m.survey_project_name, 'Proyecto de Survey') AS "projectName",
              h.project_tenant_id AS "projectTenantId", h.project_record_id AS "projectRecordId",
              h.from_status AS "fromStatus", h.to_status AS "toStatus", h.contract_type AS "contractType",
              h.event_at AS "eventAt", h.changed_at AS "changedAt", h.source,
              h.assigned_to AS "assignedAtChange", h.last_agent_id AS "lastAgentId",
              la.found AS "logFound", la.agent AS "agentFromLog"
         FROM project_member_status_history h
         LEFT JOIN project_members m ON m.id = h.member_id
         LEFT JOIN tenants t ON t.id = h.project_tenant_id
         LEFT JOIN LATERAL (
           SELECT true AS found, NULLIF(a.metadata ->> 'assignedTo', '')::uuid AS agent
             FROM activities a
            WHERE a.record_id = h.project_record_id AND a.type = 'assigned' AND a.metadata ? 'assignedTo' AND a.created_at <= h.event_at
            ORDER BY a.created_at DESC LIMIT 1) la ON true
        WHERE h.master_record_id = $1 ${scope}
        ORDER BY h.event_at DESC, h.changed_at DESC`,
      params,
    );
    const projectRecordIds = [...new Set(rows.map((r) => r.projectRecordId).filter(Boolean))] as string[];
    const assignments: any[] = projectRecordIds.length
      ? await this.ds.query(
          `SELECT a.id, a.record_id AS "projectRecordId", a.created_at AS "at", a.actor_id AS "actorId", a.actor_name AS "actorName",
                  NULLIF(a.metadata ->> 'assignedTo', '')::uuid AS "assignedTo", NULLIF(a.metadata ->> 'previousAssignedTo', '')::uuid AS "previousAssignedTo",
                  COALESCE(a.metadata ->> 'source', 'manual') AS source, a.metadata ->> 'sourceName' AS "sourceName", a.metadata ->> 'sourceId' AS "sourceId"
             FROM activities a WHERE a.record_id = ANY($1::uuid[]) AND a.type = 'assigned' ORDER BY a.created_at DESC LIMIT 200`,
          [projectRecordIds],
        )
      : [];
    const ids = new Set<string>();
    for (const r of rows) [r.assignedAtChange, r.lastAgentId, r.agentFromLog].forEach((x) => x && ids.add(x));
    for (const a of assignments) [a.assignedTo, a.previousAssignedTo].forEach((x) => x && ids.add(x));
    const users: { id: string; name: string }[] = ids.size ? await this.ds.query(`SELECT id, name FROM users WHERE id = ANY($1::uuid[])`, [[...ids]]) : [];
    const who = (id: string | null) => (id ? { id, name: users.find((u) => u.id === id)?.name ?? null } : null);
    return {
      events: rows.map((r) => ({
        id: r.id,
        memberId: r.memberId,
        projectName: r.projectName,
        projectTenantId: r.projectTenantId,
        fromStatus: r.fromStatus,
        toStatus: r.toStatus,
        contractType: r.contractType,
        eventAt: r.eventAt,
        changedAt: r.changedAt,
        // survey_sync | survey_link | invitation | manual | seed (estado previo a este registro, fecha aproximada) | unknown
        source: r.source,
        // Los estados del proyecto los cambian la sincronización con Survey o las invitaciones, no los flujos.
        viaFlow: false,
        agentAtChange: who(r.assignedAtChange),
        lastAgent: who(r.lastAgentId),
        agentAtEvent: r.logFound ? { ...who(r.agentFromLog), basis: 'assignment_log' } : { ...who(r.assignedAtChange), basis: 'snapshot' },
      })),
      assignments: assignments.map((a) => ({
        id: a.id,
        at: a.at,
        to: who(a.assignedTo),
        from: who(a.previousAssignedTo),
        source: a.source,
        viaFlow: a.source === 'flow',
        sourceName: a.sourceName,
        flowId: a.source === 'flow' ? a.sourceId : null,
        by: a.actorName,
      })),
    };
  }

  /** Estado de la persona en la red (si su organización es Research) y su calificación en Survey. */
  private async networkStatusOf(master: RecordRow) {
    const cd = (master as any).custom_data ?? {};
    const key = cd.estado_red_clave;
    const rec = cd.survey?.recomendado;
    const rating = rec === null || rec === undefined ? (cd.survey?.userId ? 'Normal' : null) : ({ '0': 'Malo', '1': 'Normal', '2': 'Recomendado', '3': 'No contactar' } as Record<string, string>)[String(rec)] ?? null;
    if (!key && !rating) return null;
    const [s] = key ? await this.ds.query(`SELECT label, color, blocks FROM network_statuses WHERE organization_tenant_id = $1 AND key = $2`, [master.tenant_id, key]) : [];
    return { key: key ?? null, label: s?.label ?? cd.estado_red ?? null, color: s?.color ?? 'gray', blocks: cd.red_bloquea === true || rec === 3 || rec === '3', surveyRating: rating };
  }

  /** Personas de la base central con sus proyectos (reporte de la organización). */
  async people(orgId: string, opts: { q?: string; projectTenantId?: string; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const offset = (Math.max(opts.page ?? 1, 1) - 1) * limit;
    const params: unknown[] = [orgId];
    let where = `c.tenant_id = $1 AND c.deleted_at IS NULL AND EXISTS (SELECT 1 FROM project_members m0 WHERE m0.master_record_id = c.id)`;
    if (opts.q?.trim()) {
      params.push(`%${opts.q.trim().toLowerCase()}%`);
      where += ` AND (lower(coalesce(c.full_name, c.first_name || ' ' || coalesce(c.last_name, ''))) LIKE $${params.length} OR c.document_number LIKE $${params.length} OR c.phone LIKE $${params.length})`;
    }
    if (opts.projectTenantId) {
      params.push(opts.projectTenantId);
      where += ` AND EXISTS (SELECT 1 FROM project_members m1 WHERE m1.master_record_id = c.id AND m1.project_tenant_id = $${params.length})`;
    }
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM clients c WHERE ${where}`, params);
    const rows = await this.ds.query(
      `SELECT c.id, coalesce(c.full_name, trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, ''))) AS name,
              c.document_number AS "documentNumber", c.phone, c.email, c.city,
              c.custom_data ->> 'estado_red' AS "networkStatus", c.custom_data ->> 'estado_red_clave' AS "networkStatusKey",
              coalesce((c.custom_data ->> 'red_bloquea')::boolean, false) AS "networkBlocked", c.custom_data ->> 'calificacion_survey' AS "surveyRating",
              coalesce(json_agg(json_build_object('projectTenantId', m.project_tenant_id, 'surveyProjectId', m.survey_project_id,
                         'projectName', COALESCE(t.name, m.survey_project_name, 'Proyecto de Survey'), 'projectSlug', t.slug, 'status', m.status,
                         'contractType', m.contract_type, 'joinedAt', m.joined_at)
                       ORDER BY m.joined_at DESC), '[]') AS projects
         FROM clients c JOIN project_members m ON m.master_record_id = c.id LEFT JOIN tenants t ON t.id = m.project_tenant_id
        WHERE ${where}
        GROUP BY c.id ORDER BY name ASC LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const summary = await this.ds.query(
      `SELECT m.project_tenant_id AS "projectTenantId", m.survey_project_id AS "surveyProjectId",
              COALESCE(t.name, max(m.survey_project_name), 'Proyecto de Survey') AS "projectName", t.slug AS "projectSlug", count(*)::int AS people,
              count(*) FILTER (WHERE m.status IN ('contract_signed', 'active'))::int AS signed
         FROM project_members m LEFT JOIN tenants t ON t.id = m.project_tenant_id
        WHERE m.organization_tenant_id = $1 GROUP BY m.project_tenant_id, m.survey_project_id, t.name, t.slug ORDER BY 3`,
      [orgId],
    );
    return { total, people: rows, projects: summary };
  }
}
