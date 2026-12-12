import { GoogleSheetsService, parseSheetId } from '../google-sheets/google-sheets.service';
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { MediaStorageService } from '../media/media-storage.service';
import { SurveySyncService } from '../survey-sync/survey-sync.service';
import { SETTLEMENT_CONFIGS } from '../survey-sync/survey-project.mapper';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { storeLandingImage, landingImageFolder } from './landing-images';
import { DEFAULT_LANDING, FaqItem, LandingConfig, landingImageUrls, mergeLanding, parseFaq, parseLanding } from './landing';
import { EMPTY_PORTAL, parsePortal, type PortalInfo } from './portal';
import { ensureProfileFields } from './portal-application';

/** Lo que llega al guardar. Los campos ausentes no se tocan (salvo nombre y descripción). */
export class ProjectSettingsInput {
  name?: unknown;
  description?: unknown;
  surveyId?: unknown;
  organizationTenantId?: unknown;
  clientOrganizationId?: unknown;
  sample?: unknown;
  fieldClosed?: unknown;
  enabled?: unknown;
  hasCoordination?: unknown;
  coordinationValue?: unknown;
  coordinationDescription?: unknown;
  settlementConfigId?: unknown;
  contractIndependent?: unknown;
  contractCoordinated?: unknown;
  contractCoordinator?: unknown;
  welcomeEmail?: unknown;
  pricesIndependent?: unknown;
  pricesCoordinated?: unknown;
  bonuses?: unknown;
  driveId?: unknown;
  sheetIndex?: unknown;
  whatsappCountry?: unknown;
  whatsappNumber?: unknown;
  portal?: unknown;
}

export interface ProjectSettings {
  /** Ficha pública del estudio (portal). */
  portal: PortalInfo;
  name: string;
  description: string;
  surveyId: number | null;
  organizationTenantId: string | null;
  organizationName: string | null;
  clientOrganizationId: string | null;
  clientName: string | null;
  sample: number | null;
  sampleRemaining: number | null;
  fieldClosed: boolean;
  fieldClosedAt: string | null;
  /** Estado en Survey: 0 inhabilitado, 1 habilitado, 2 sin segmentos. */
  surveyStatus: number;
  hasCoordination: boolean | null;
  coordinationValue: string;
  coordinationDescription: string;
  settlementConfigId: number | null;
  contractIndependent: string;
  contractCoordinated: string;
  contractCoordinator: string;
  welcomeEmail: string;
  pricesIndependent: string;
  pricesCoordinated: string;
  bonuses: string;
  driveId: string;
  sheetIndex: string;
  whatsappCountry: string | null;
  whatsappNumber: string;
  contractVersion: number | null;
  surveyVersion: number | null;
  /**
   * Sincronización con Survey. `active` = la organización tiene el marcador y el servidor la tiene
   * encendida. `organizationFlag` y `serverEnabled` explican por qué no está activa.
   */
  surveySync: { active: boolean; organizationFlag: boolean; serverEnabled: boolean; syncedAt: string | null };
}

const MAX_SURVEY_ID = 2147483647;
/** `descripcion` y `descripcion_coordinacion` son TEXT en Survey. */
const TEXT_BYTES = 65535;
/** Contratos, correo, precios y bonos son LONGTEXT en Survey; aquí se limitan a algo razonable. */
const LONG_TEXT_CHARS = 1_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

@Injectable()
export class ProjectService {
  constructor(
    @InjectRepository(RecruitmentProject) private readonly repo: Repository<RecruitmentProject>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    @InjectRepository(Organization) private readonly orgs: Repository<Organization>,
    private readonly media: MediaStorageService,
    @Optional() private readonly surveySync?: SurveySyncService,
    @Optional() private readonly google?: GoogleSheetsService,
  ) {}

  /** Configuración del proyecto de la cuenta; si aún no se ha guardado, valores vacíos. */
  async get(tenantId: string): Promise<ProjectSettings> {
    const p = await this.repo.findOne({ where: { tenantId } });
    const organization = p?.organizationTenantId ? await this.tenants.findOne({ where: { id: p.organizationTenantId } }) : null;
    const client = p?.clientOrganizationId ? await this.orgs.findOne({ where: { id: p.clientOrganizationId }, withDeleted: true }) : null;
    const syncing = p && this.surveySync ? !!(await this.surveySync.projects.syncedOrgFor(p)) : false;
    const organizationFlag = organization?.isOrganization === true && organization.features?.surveySync === true;
    return {
      portal: { ...EMPTY_PORTAL, ...(p?.portal ?? {}) },
      name: p?.name ?? '',
      description: p?.description ?? '',
      surveyId: p?.surveyId ?? null,
      organizationTenantId: organization?.id ?? null,
      organizationName: organization?.name ?? null,
      clientOrganizationId: client?.id ?? null,
      clientName: client?.name ?? null,
      sample: p?.sample ?? null,
      sampleRemaining: p?.sampleRemaining ?? null,
      fieldClosed: p?.fieldClosed ?? false,
      fieldClosedAt: p?.fieldClosedAt ? p.fieldClosedAt.toISOString() : null,
      surveyStatus: p?.surveyStatus ?? 1,
      hasCoordination: p?.hasCoordination ?? null,
      coordinationValue: p?.coordinationValue ?? '',
      coordinationDescription: p?.coordinationDescription ?? '',
      settlementConfigId: p?.settlementConfigId ?? null,
      contractIndependent: p?.contractIndependent ?? '',
      contractCoordinated: p?.contractCoordinated ?? '',
      contractCoordinator: p?.contractCoordinator ?? '',
      welcomeEmail: p?.welcomeEmail ?? '',
      pricesIndependent: p?.pricesIndependent ?? '',
      pricesCoordinated: p?.pricesCoordinated ?? '',
      bonuses: p?.bonuses ?? '',
      driveId: p?.driveId ?? '',
      sheetIndex: p?.sheetIndex ?? '',
      whatsappCountry: p?.whatsappCountry ?? null,
      whatsappNumber: p?.whatsappNumber ?? '',
      contractVersion: p?.contractVersion ?? null,
      surveyVersion: p?.surveyVersion ?? null,
      surveySync: {
        active: syncing,
        organizationFlag,
        serverEnabled: !!this.surveySync?.globalEnabled,
        syncedAt: p?.surveySyncedAt ? p.surveySyncedAt.toISOString() : null,
      },
    };
  }

  /**
   * Guarda la configuración (crea el proyecto si no existe). La organización solo
   * la cambia un superadmin; si no viene `organizationTenantId` no se toca.
   * Si la organización sincroniza con Survey, el id survey lo maneja la sincronización y el
   * proyecto necesita cliente y muestra (Survey los exige).
   */
  async save(tenantId: string, input: ProjectSettingsInput, canSetParent: boolean): Promise<ProjectSettings> {
    // El nombre y la descripción son opcionales en la entrada (la ficha del proyecto vive en Survey): sin ellos se conservan.
    const name = input.name === undefined ? undefined : typeof input.name === 'string' ? input.name.trim() : '';
    if (name !== undefined && !name) throw new BadRequestException('El nombre del proyecto es obligatorio');
    if (name && name.length > 120) throw new BadRequestException('El nombre no puede superar 120 caracteres');
    const description = input.description === undefined ? undefined : input.description == null ? '' : String(input.description).trim();
    if (description && Buffer.byteLength(description, 'utf8') > TEXT_BYTES) throw new BadRequestException('La descripción es demasiado larga');
    if (input.organizationTenantId !== undefined && !canSetParent) {
      throw new BadRequestException('Solo un superadmin puede cambiar la organización');
    }
    // Si la organización es inválida se rechaza antes de escribir nada.
    const organizationId = input.organizationTenantId === undefined ? undefined : await this.resolveOrganization(tenantId, input.organizationTenantId);
    const project = await this.ensureRow(tenantId);
    const orgId = organizationId !== undefined ? organizationId : project.organizationTenantId;
    const syncing = !!orgId && !!this.surveySync && (await this.surveySync.isSyncedTenant(orgId));

    const changes: Partial<RecruitmentProject> = {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description: description || null } : {}),
    };
    // El id de Survey solo se escribe a mano si la organización no sincroniza, y solo si viene en la entrada.
    if (!syncing && has(input, 'surveyId')) changes.surveyId = this.parseSurveyId(input.surveyId);
    if (organizationId !== undefined) changes.organizationTenantId = organizationId;
    if (has(input, 'portal')) changes.portal = parsePortal(input.portal);
    await this.readSurveyFields(input, project, orgId, changes);

    // Si cambió la organización y no se eligió cliente, el cliente anterior (de otra organización) se quita.
    if (organizationId !== undefined && organizationId !== project.organizationTenantId && !has(input, 'clientOrganizationId')) {
      changes.clientOrganizationId = null;
    }
    const next = { ...project, ...changes } as RecruitmentProject;
    // Lo que Survey exige solo aplica a un proyecto vinculado (los proyectos se crean en Survey, no desde aquí).
    if (syncing && next.surveyId != null) {
      if (!next.clientOrganizationId) throw new BadRequestException('Elige el cliente del proyecto: Survey lo exige');
      if (next.sample == null) throw new BadRequestException('Indica la muestra del proyecto: Survey la exige');
      if (next.hasCoordination == null) throw new BadRequestException('Indica si el proyecto tiene valor de coordinación: Survey lo exige');
    }
    Object.assign(project, changes);
    await this.repo.save(project);
    // Cuenta conectada a una organización Research: lleva los campos del perfil del encuestador.
    // Si falla no se bloquea el guardado: los campos también se crean al arrancar y en la tarea diaria.
    if (organizationId) {
      await Promise.resolve()
        .then(() => ensureProfileFields(this.repo, tenantId))
        .catch((err) => new Logger(ProjectService.name).warn(`Campos del perfil del encuestador en ${tenantId}: ${(err as Error)?.message || err}`));
    }
    return this.get(tenantId);
  }

  /** Lee y valida los campos de Survey presentes en la entrada. */
  private async readSurveyFields(input: ProjectSettingsInput, project: RecruitmentProject, orgId: string | null, out: Partial<RecruitmentProject>) {
    if (has(input, 'clientOrganizationId')) {
      const raw = input.clientOrganizationId;
      if (raw === null || raw === '') out.clientOrganizationId = null;
      else {
        if (!orgId) throw new BadRequestException('Asigna primero la organización del proyecto');
        out.clientOrganizationId = await this.assertClient(orgId, String(raw));
      }
    }
    if (has(input, 'sample')) out.sample = this.parseNumber(input.sample, 'La muestra');
    if (has(input, 'fieldClosed')) {
      const closed = input.fieldClosed === true;
      out.fieldClosed = closed;
      // Igual que «Cerrar campo» en Survey: la fecha es la del cierre.
      out.fieldClosedAt = closed ? (project.fieldClosed && project.fieldClosedAt ? project.fieldClosedAt : new Date()) : null;
    }
    if (has(input, 'enabled')) {
      // 2 («sin segmentos») lo decide Survey; aquí solo se habilita o inhabilita.
      out.surveyStatus = input.enabled === false ? 0 : project.surveyStatus === 0 ? 1 : project.surveyStatus;
    }
    if (has(input, 'hasCoordination')) {
      const v = input.hasCoordination;
      if (v !== null && typeof v !== 'boolean') throw new BadRequestException('«Tiene coordinación» debe ser sí, no o vacío');
      out.hasCoordination = v;
    }
    if (has(input, 'coordinationValue')) {
      const v = this.text(input.coordinationValue, 'El valor de coordinación', 255);
      // Como en Survey: si se indica, es un número mayor a cero.
      if (v !== null && !(Number(v.replace(',', '.')) > 0)) throw new BadRequestException('El valor de coordinación debe ser un número mayor a cero');
      out.coordinationValue = v === null ? null : v.replace(',', '.');
    }
    if (has(input, 'coordinationDescription')) out.coordinationDescription = this.textBytes(input.coordinationDescription, 'La descripción de coordinación');
    if (has(input, 'settlementConfigId')) {
      const v = input.settlementConfigId;
      if (v === null || v === '') out.settlementConfigId = null;
      else {
        const n = Number(v);
        if (!SETTLEMENT_CONFIGS.some((c) => c.id === n)) throw new BadRequestException('Versión del paz y salvo no válida');
        out.settlementConfigId = n;
      }
    }
    const longFields = [
      ['contractIndependent', 'El contrato del encuestador independiente'],
      ['contractCoordinated', 'El contrato del encuestador coordinado'],
      ['contractCoordinator', 'El contrato del coordinador'],
      ['welcomeEmail', 'El correo de bienvenida'],
      ['pricesIndependent', 'Los precios del encuestador independiente'],
      ['pricesCoordinated', 'Los precios del encuestador coordinado'],
      ['bonuses', 'Los bonos'],
    ] as const;
    for (const [key, label] of longFields) {
      if (has(input, key)) (out as any)[key] = this.text(input[key], label, LONG_TEXT_CHARS);
    }
    if (has(input, 'driveId')) out.driveId = this.text(input.driveId, 'El id de Drive', 255);
    if (has(input, 'sheetIndex')) out.sheetIndex = this.text(input.sheetIndex, 'La hoja de Drive', 255);
    if (has(input, 'whatsappCountry') || has(input, 'whatsappNumber')) {
      const country = has(input, 'whatsappCountry') ? this.text(input.whatsappCountry, 'El país del WhatsApp', 2)?.toUpperCase() ?? null : project.whatsappCountry;
      const rawNumber = has(input, 'whatsappNumber') ? input.whatsappNumber : project.whatsappNumber;
      const number = rawNumber == null ? null : String(rawNumber).replace(/\D+/g, '') || null;
      if (number && !/^\d{4,15}$/.test(number)) throw new BadRequestException('El número de WhatsApp debe tener entre 4 y 15 dígitos, sin indicativo');
      if (country && !/^[A-Z]{2}$/.test(country)) throw new BadRequestException('País del WhatsApp no válido');
      if (number && !country) throw new BadRequestException('Elige el país del número de WhatsApp');
      // Como en Survey: sin número no se guarda el país.
      out.whatsappNumber = number;
      out.whatsappCountry = number ? country : null;
    }
  }

  /** Clientes (empresas `client`) de la organización del proyecto, para elegir el cliente. */
  async clients(tenantId: string, organizationTenantId?: string): Promise<{ id: string; name: string; inSurvey: boolean; surveyId: number | null }[]> {
    // Un superadmin que acaba de elegir otra organización ve sus clientes sin guardar antes.
    const orgId = organizationTenantId
      ? await this.resolveOrganization(tenantId, organizationTenantId)
      : (await this.repo.findOne({ where: { tenantId } }))?.organizationTenantId;
    if (!orgId) return [];
    const rows = await this.orgs.find({
      where: { tenantId: orgId, type: 'client', deletedAt: IsNull() },
      order: { name: 'ASC' },
      take: 2000,
    });
    return rows.map((o) => ({ id: o.id, name: o.name, inSurvey: o.surveyId != null, surveyId: o.surveyId ?? null }));
  }

  /** Trae ahora de Survey los encuestadores y el estado de los contratos del proyecto vinculado. */
  async syncSurveyContracts(tenantId: string) {
    const project = await this.repo.findOne({ where: { tenantId } });
    if (!project) throw new NotFoundException('La cuenta no tiene proyecto');
    const orgId = project && this.surveySync ? await this.surveySync.projects.syncedOrgFor(project) : null;
    if (!orgId) throw new BadRequestException('La organización de este proyecto no sincroniza con Survey');
    if (project.surveyId == null) throw new BadRequestException('El proyecto no está vinculado a un proyecto de Survey');
    return this.surveySync!.syncProjectMembers(orgId, project.surveyId);
  }

  /** Proyectos de Survey para vincular. Solo si la organización del proyecto sincroniza. */
  async surveyProjects(tenantId: string) {
    const project = await this.repo.findOne({ where: { tenantId } });
    if (!project || !this.surveySync || !(await this.surveySync.projects.syncedOrgFor(project))) {
      throw new BadRequestException('La organización de este proyecto no sincroniza con Survey');
    }
    return this.surveySync.projects.listSurveyProjects();
  }

  /**
   * Pestañas de la hoja de Google (Smarter la lee directamente). Sin id, la hoja que más usan los proyectos.
   * Cada pestaña indica qué proyectos la usan.
   */
  async sheetTabs(tenantId: string, rawSheetId?: string) {
    const project = await this.repo.findOne({ where: { tenantId } });
    if (!project) throw new BadRequestException('Guarda primero el proyecto');
    if (!this.google?.enabled) throw new BadRequestException('Smarter no tiene configurado el acceso a Google Sheets (GOOGLE_SERVICE_ACCOUNT_JSON)');
    const known: { drive_id: string; n: number }[] = await this.repo.query(
      `SELECT drive_id, count(*)::int AS n FROM recruitment_project WHERE coalesce(drive_id, '') <> '' GROUP BY drive_id ORDER BY max(updated_at) DESC`,
    );
    const raw = (rawSheetId ?? '').trim() || project.driveId?.trim() || known[0]?.drive_id || '';
    if (!raw) throw new BadRequestException('Indica el id de la hoja');
    const book = await this.google.tabs(parseSheetId(raw));
    const users = await this.repo.find({ where: { driveId: book.sheetId }, select: { id: true, name: true, surveyId: true, sheetIndex: true } });
    return {
      sheetId: book.sheetId,
      title: book.title,
      tabs: book.tabs.map((t) => ({
        title: t.title,
        index: t.index,
        rows: t.rows,
        projects: users.filter((u) => (u.sheetIndex ?? '').trim() === t.title).map((u) => ({ id: u.surveyId ?? 0, nombre: u.name })),
      })),
      knownSheets: known.map((k) => ({ sheetId: k.drive_id, projects: k.n })),
      serviceEmail: this.google.serviceEmail,
    };
  }

  /** Vincula el proyecto con uno existente de Survey; los datos de Survey reemplazan los de aquí. */
  async linkSurveyProject(tenantId: string, raw: unknown): Promise<ProjectSettings> {
    const surveyId = this.parseSurveyId(raw);
    if (surveyId === null) throw new BadRequestException('Elige el proyecto de Survey');
    const project = await this.repo.findOne({ where: { tenantId } });
    if (!project || !this.surveySync) throw new BadRequestException('Guarda primero el proyecto');
    await this.surveySync.projects.link(project, surveyId);
    return this.get(tenantId);
  }

  private async assertClient(orgId: string | null, id: string): Promise<string> {
    if (!orgId || !UUID_RE.test(id)) throw new BadRequestException('El cliente no existe');
    const client = await this.orgs.findOne({ where: { id, tenantId: orgId } });
    if (!client || client.type !== 'client') throw new BadRequestException('El cliente debe ser una empresa de tipo cliente de la organización');
    return client.id;
  }

  private parseNumber(raw: unknown, label: string): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new BadRequestException(`${label} debe ser un número positivo`);
    return n;
  }

  private text(raw: unknown, label: string, max: number): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'string' && typeof raw !== 'number') throw new BadRequestException(`${label} no es válido`);
    const v = String(raw).trim();
    if (v.length > max) throw new BadRequestException(`${label} no puede superar ${max} caracteres`);
    return v || null;
  }

  private textBytes(raw: unknown, label: string): string | null {
    const v = this.text(raw, label, TEXT_BYTES);
    if (v && Buffer.byteLength(v, 'utf8') > TEXT_BYTES) throw new BadRequestException(`${label} es demasiado larga`);
    return v;
  }

  /** Crea la fila del proyecto si no existe (sin pisar nada si dos guardados llegan a la vez). */
  private async ensureRow(tenantId: string): Promise<RecruitmentProject> {
    const found = await this.repo.findOne({ where: { tenantId } });
    if (found) return found;
    await this.repo.createQueryBuilder().insert().values({ tenantId }).orIgnore().execute();
    return this.repo.findOneOrFail({ where: { tenantId } });
  }

  async getFaq(tenantId: string): Promise<{ items: FaqItem[] }> {
    const project = await this.repo.findOne({ where: { tenantId } });
    return { items: project?.faq ?? [] };
  }

  async saveFaq(tenantId: string, body: { items?: unknown }): Promise<{ items: FaqItem[] }> {
    const items = parseFaq(body?.items);
    const project = await this.ensureRow(tenantId);
    project.faq = items;
    await this.repo.save(project);
    return { items };
  }

  async getLanding(tenantId: string): Promise<LandingConfig> {
    const project = await this.repo.findOne({ where: { tenantId } });
    return mergeLanding(project?.landing, DEFAULT_LANDING);
  }

  async saveLanding(tenantId: string, body: unknown): Promise<LandingConfig> {
    const folder = landingImageFolder(tenantId);
    const landing = parseLanding(body, { isOwnImage: (url) => this.media.isOwnUrl(url, folder) });
    const project = await this.ensureRow(tenantId);
    const previous = project.landing ? landingImageUrls(mergeLanding(project.landing)) : [];
    project.landing = landing;
    await this.repo.save(project);
    // Imágenes que ya no se usan: se borran del almacenamiento (solo las de esta cuenta).
    const kept = new Set(landingImageUrls(landing));
    for (const url of previous) {
      if (!kept.has(url) && this.media.isOwnUrl(url, folder)) await this.media.deleteByUrl(url).catch(() => undefined);
    }
    return landing;
  }

  /** Sube una imagen de la landing y devuelve su URL; el editor la guarda con la landing. */
  uploadLandingImage(tenantId: string, slot: string, file: { buffer: Buffer; mimetype: string; originalname?: string } | undefined) {
    return storeLandingImage(this.media, tenantId, slot, file);
  }

  /** Vacío = sin organización. Debe ser otra cuenta marcada como organización. */
  private async resolveOrganization(tenantId: string, raw: unknown): Promise<string | null> {
    if (raw === null || raw === '') return null;
    const id = String(raw);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('La organización no existe');
    if (id === tenantId) throw new BadRequestException('Una cuenta no puede ser su propia organización');
    const org = await this.tenants.findOne({ where: { id } });
    if (!org || !org.isOrganization) throw new BadRequestException('La cuenta elegida no es una organización');
    return org.id;
  }

  private parseSurveyId(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    if (!Number.isInteger(n) || n < 0 || n > MAX_SURVEY_ID) {
      throw new BadRequestException('El id survey debe ser un número entero positivo');
    }
    return n;
  }
}
