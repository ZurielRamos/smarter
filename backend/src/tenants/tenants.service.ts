import { Injectable, Logger, NotFoundException, ConflictException, BadRequestException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Tenant } from './tenant.entity';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { UserTenant } from '../users/user-tenant.entity';
import { CustomField } from '../records/custom-field.entity';
import { ConversionEvent } from '../conversions/conversion-event.entity';
import { ATTRIBUTION_FIELDS, ATTRIBUTION_GROUP } from '../records/attribution-fields';

/**
 * Las cuentas organización siempre tienen el módulo Empresas: es donde registran a sus
 * clientes. Devuelve los flags con `companies` activo cuando la cuenta es organización.
 */
export function withOrganizationFeatures(features: Tenant['features'], isOrganization: boolean): Tenant['features'] {
  if (!isOrganization) return features;
  return { ...(features ?? {}), companies: true };
}

const SYSTEM_FIELDS = [
  // Identificación
  { fieldKey: 'firstName', fieldLabel: 'Nombre', fieldType: 'text', fieldGroup: 'identificacion' },
  { fieldKey: 'lastName', fieldLabel: 'Apellido', fieldType: 'text', fieldGroup: 'identificacion' },
  { fieldKey: 'fullName', fieldLabel: 'Nombre completo', fieldType: 'text', fieldGroup: 'identificacion' },
  { fieldKey: 'documentType', fieldLabel: 'Tipo de documento', fieldType: 'select', options: ['CC', 'CE', 'NIT', 'TI', 'Pasaporte', 'RUT'], fieldGroup: 'identificacion' },
  { fieldKey: 'documentNumber', fieldLabel: 'Número de documento', fieldType: 'text', fieldGroup: 'identificacion' },
  { fieldKey: 'company', fieldLabel: 'Empresa', fieldType: 'text', fieldGroup: 'identificacion' },
  { fieldKey: 'jobTitle', fieldLabel: 'Cargo', fieldType: 'text', fieldGroup: 'identificacion' },
  // Contacto
  { fieldKey: 'phone', fieldLabel: 'Teléfono', fieldType: 'text', fieldGroup: 'contacto' },
  { fieldKey: 'whatsappId', fieldLabel: 'WhatsApp ID (BSUID)', fieldType: 'text', fieldGroup: 'contacto' },
  { fieldKey: 'countryCode', fieldLabel: 'Código de país', fieldType: 'text', fieldGroup: 'contacto' },
  { fieldKey: 'email', fieldLabel: 'Email', fieldType: 'text', fieldGroup: 'contacto' },
  { fieldKey: 'website', fieldLabel: 'Sitio web', fieldType: 'url', fieldGroup: 'contacto' },
  { fieldKey: 'language', fieldLabel: 'Idioma preferido', fieldType: 'select', options: ['es', 'en', 'pt', 'fr', 'de'], fieldGroup: 'contacto' },
  // Demografía
  { fieldKey: 'gender', fieldLabel: 'Género', fieldType: 'select', options: ['male', 'female', 'other', 'prefer_not_to_say'], fieldGroup: 'demografia' },
  { fieldKey: 'birthDate', fieldLabel: 'Fecha de nacimiento', fieldType: 'date', fieldGroup: 'demografia' },
  // Ubicación
  { fieldKey: 'city', fieldLabel: 'Ciudad', fieldType: 'text', fieldGroup: 'ubicacion' },
  { fieldKey: 'region', fieldLabel: 'Departamento / Estado', fieldType: 'text', fieldGroup: 'ubicacion' },
  { fieldKey: 'address', fieldLabel: 'Dirección', fieldType: 'text', fieldGroup: 'ubicacion' },
  // Segmentación
  { fieldKey: 'status', fieldLabel: 'Estado', fieldType: 'select', options: ['lead', 'contactado', 'interesado', 'oportunidad', 'cliente', 'premium', 'fidelizado', 'inactivo', 'perdido'], fieldGroup: 'segmentacion' },
  { fieldKey: 'channelSource', fieldLabel: 'Canal de origen', fieldType: 'select', options: ['whatsapp', 'messenger', 'instagram', 'sms', 'llamada', 'email', 'web', 'formulario', 'landing', 'referido', 'campaña', 'import', 'manual', 'api'], fieldGroup: 'segmentacion' },
  { fieldKey: 'source', fieldLabel: 'Fuente de adquisición', fieldType: 'text', fieldGroup: 'segmentacion' },
  { fieldKey: 'score', fieldLabel: 'Score', fieldType: 'number', fieldGroup: 'segmentacion' },
  // Consentimiento
  { fieldKey: 'optInWhatsapp', fieldLabel: 'Opt-in WhatsApp', fieldType: 'boolean', fieldGroup: 'consentimiento' },
  { fieldKey: 'optInEmail', fieldLabel: 'Opt-in Email', fieldType: 'boolean', fieldGroup: 'consentimiento' },
  // Actividad
  { fieldKey: 'createdAt', fieldLabel: 'Fecha de creación', fieldType: 'date', fieldGroup: 'actividad' },
  { fieldKey: 'lastContactAt', fieldLabel: 'Último contacto', fieldType: 'date', fieldGroup: 'actividad' },
  { fieldKey: 'lastActivityAt', fieldLabel: 'Última actividad', fieldType: 'date', fieldGroup: 'actividad' },
  // Meta
  { fieldKey: 'tags', fieldLabel: 'Etiquetas', fieldType: 'array', fieldGroup: 'segmentacion' },
  // General
  { fieldKey: 'notes', fieldLabel: 'Notas rápidas', fieldType: 'text', fieldGroup: 'general' },
  // Atribución (first/last touch, solo lectura)
  ...ATTRIBUTION_FIELDS.map((f) => ({
    fieldKey: f.key,
    fieldLabel: f.label,
    fieldType: f.type,
    fieldGroup: ATTRIBUTION_GROUP,
  })),
];

import { ensureProfileFields } from '../reclutamiento/portal-application';
import { ENSURE_RECRUITMENT_FIELDS_SQL, ENSURE_RECRUITMENT_OPTIONS_SQL, RESPONDENT_STATUS_LABEL, recruitmentFieldsParam } from '../reclutamiento/recruitment-contact-fields';
@Injectable()
export class TenantsService implements OnModuleInit {
  private readonly logger = new Logger(TenantsService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(UserTenant)
    private readonly userTenantRepo: Repository<UserTenant>,
    @InjectRepository(CustomField)
    private readonly customFieldRepo: Repository<CustomField>,
    @InjectRepository(ConversionEvent)
    private readonly conversionEventRepo: Repository<ConversionEvent>,
  ) {}

  async findAll(): Promise<Tenant[]> {
    return this.tenantRepo.find({ order: { createdAt: 'DESC' } });
  }

  /**
   * Búsqueda liviana para selectores (cuenta padre). Filtra por nombre o slug,
   * limita resultados y, con `excludeId`, omite esa cuenta y sus descendientes.
   */
  async search(q: string, limit = 20, excludeId?: string, organizationsOnly = false): Promise<Pick<Tenant, 'id' | 'name' | 'slug' | 'iconPath'>[]> {
    const take = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const qb = this.tenantRepo
      .createQueryBuilder('t')
      .select(['t.id', 't.name', 't.slug', 't.iconPath'])
      .orderBy('t.name', 'ASC')
      .take(take);
    if (organizationsOnly) qb.andWhere('t.is_organization = true');
    const term = (q || '').trim();
    if (term) {
      qb.andWhere('(t.name ILIKE :q OR t.slug ILIKE :q)', { q: `%${term.replace(/[\\%_]/g, '\\$&')}%` });
    }
    if (excludeId && /^[0-9a-f-]{36}$/i.test(excludeId)) {
      const rows: { id: string }[] = await this.tenantRepo.query(
        `WITH RECURSIVE d AS (
           SELECT id FROM tenants WHERE id = $1
           UNION
           SELECT t.id FROM tenants t JOIN d ON t.parent_tenant_id = d.id
         ) SELECT id FROM d`,
        [excludeId],
      );
      qb.andWhere('t.id NOT IN (:...excluded)', { excluded: rows.length ? rows.map((r) => r.id) : [excludeId] });
    }
    return qb.getMany();
  }

  /**
   * Corrige las cuentas organización que se marcaron antes de que Empresas fuera obligatorio.
   * Es idempotente: solo toca las que aún no tienen `companies: true`.
   */
  async onModuleInit() {
    try {
      const [, affected] = await this.tenantRepo.query(
        `UPDATE tenants SET features = COALESCE(features, '{}'::jsonb) || '{"companies": true}'::jsonb
          WHERE is_organization = true AND (features ->> 'companies') IS DISTINCT FROM 'true'`,
      );
      if (affected) this.logger.log(`Módulo Empresas activado en ${affected} cuenta(s) organización`);
    } catch (err) {
      this.logger.warn(`No se pudo activar Empresas en las cuentas organización: ${(err as Error)?.message || err}`);
    }
    try {
      await this.ensureRecruitmentFields();
    } catch (err) {
      this.logger.warn(`No se pudieron crear los campos de Reclutamiento: ${(err as Error)?.message || err}`);
    }
  }
  /** Campos de contacto de Reclutamiento (estado en el proyecto, tipo y fecha de contrato) en las cuentas con el módulo. */
  async ensureRecruitmentFields(tenantId?: string) {
    await this.customFieldRepo.query(ENSURE_RECRUITMENT_FIELDS_SQL, [tenantId ?? null, recruitmentFieldsParam()]);
    await this.customFieldRepo.query(ENSURE_RECRUITMENT_OPTIONS_SQL, [tenantId ?? null, RESPONDENT_STATUS_LABEL]);
  }

  async findOne(id: string): Promise<Tenant> {
    const tenant = await this.tenantRepo.findOne({ where: { id } });
    if (!tenant) throw new NotFoundException(`Tenant ${id} not found`);
    return tenant;
  }

  async create(
    dto: CreateTenantDto,
    iconPath: string | null,
  ): Promise<Tenant> {
    const existing = await this.tenantRepo.findOne({ where: { slug: dto.slug } });
    if (existing) throw new ConflictException(`Slug "${dto.slug}" already exists`);
    const parentTenantId = await this.resolveParentTenantId(dto.parentTenantId);

    const tenant = this.tenantRepo.create({
      name: dto.name,
      slug: dto.slug,
      iconPath,
      ...(dto.maxAgents != null && { maxAgents: dto.maxAgents }),
      ...(dto.isDev != null && { isDev: dto.isDev }),
      ...(dto.isOrganization != null && { isOrganization: dto.isOrganization }),
      parentTenantId,
      ...(dto.isOrganization === true && { features: withOrganizationFeatures(null, true) }),
    } as Partial<Tenant>);
    const saved = await this.tenantRepo.save(tenant);

    // Seed system fields for the new tenant
    const systemFields = SYSTEM_FIELDS.map((field, i) =>
      this.customFieldRepo.create({
        tenantId: saved.id,
        fieldKey: field.fieldKey,
        fieldLabel: field.fieldLabel,
        fieldType: field.fieldType,
        fieldGroup: field.fieldGroup,
        options: field.options || null,
        isRequired: false,
        isSystem: true,
        sortOrder: i,
      }),
    );
    await this.customFieldRepo.save(systemFields);

    // Seed default conversion event mappings
    const defaultConversionEvents = [
      { triggerType: 'purchase', triggerValue: 'purchase', name: 'Compra', metaEventName: 'Purchase', tiktokEventName: 'CompletePayment', includeValue: true },
      { triggerType: 'appointment', triggerValue: 'appointment', name: 'Cita agendada', metaEventName: 'Schedule', tiktokEventName: 'Contact', includeValue: false },
      { triggerType: 'qualified', triggerValue: 'qualified', name: 'Lead calificado', metaEventName: 'Lead', tiktokEventName: 'SubmitForm', includeValue: false },
      { triggerType: 'registration', triggerValue: 'registration', name: 'Registro', metaEventName: 'CompleteRegistration', tiktokEventName: 'CompleteRegistration', includeValue: false },
      { triggerType: 'subscription', triggerValue: 'subscription', name: 'Suscripción', metaEventName: 'Subscribe', tiktokEventName: 'Subscribe', includeValue: true },
    ].map((evt) => this.conversionEventRepo.create({
      tenantId: saved.id,
      ...evt,
      platforms: [],
      currency: 'COP',
      isActive: true,
    }));
    await this.conversionEventRepo.save(defaultConversionEvents);

    return saved;
  }

  /**
   * "Sincronizar con Survey" solo aplica a cuentas organización, y solo una cuenta puede
   * tenerlo: Survey no distingue cuentas, así que con dos recibirían los mismos clientes.
   */
  private async assertCanSyncWithSurvey(tenant: Tenant, isOrganization: boolean) {
    if (!isOrganization) {
      throw new BadRequestException('Solo una cuenta organización puede sincronizar con Survey');
    }
    const other = await this.tenantRepo
      .createQueryBuilder('t')
      .where('t.id <> :id', { id: tenant.id })
      .andWhere(`t.features ->> 'surveySync' = 'true'`)
      .getOne();
    if (other) {
      throw new ConflictException(`La cuenta "${other.name}" ya sincroniza con Survey. Solo una cuenta puede hacerlo.`);
    }
  }

  async update(
    id: string,
    dto: UpdateTenantDto,
    iconPath?: string,
  ): Promise<Tenant> {
    const tenant = await this.findOne(id);
    const { parentTenantId, ...rest } = dto;
    if ((rest.features as { surveySync?: boolean } | undefined)?.surveySync === true) {
      await this.assertCanSyncWithSurvey(tenant, rest.isOrganization ?? tenant.isOrganization);
    }
    const isOrganization = rest.isOrganization ?? tenant.isOrganization;
    if (isOrganization && (rest.features as { companies?: boolean } | undefined)?.companies === false) {
      throw new BadRequestException('Las cuentas organización siempre tienen el módulo Empresas');
    }
    Object.assign(tenant, rest);
    tenant.features = withOrganizationFeatures(tenant.features, isOrganization);
    if (parentTenantId !== undefined) {
      tenant.parentTenantId = await this.resolveParentTenantId(parentTenantId, id);
    }
    if (iconPath) tenant.iconPath = iconPath;
    const saved = await this.tenantRepo.save(tenant);
    if (saved.features?.reclutamiento) await this.ensureRecruitmentFields(saved.id);
    // Perfil del encuestador: al marcar una organización Research llega a ella y a sus cuentas reclutadoras.
    if (saved.isOrganization || saved.features?.reclutamiento) {
      await ensureProfileFields(this.customFieldRepo, saved.isOrganization ? null : saved.id).catch((err) =>
        this.logger.warn(`No se pudieron crear los campos del perfil del encuestador: ${(err as Error)?.message || err}`),
      );
    }
    return saved;
  }

  /**
   * Valida la cuenta padre. Vacío/null = sin padre. Debe existir, no puede ser
   * la propia cuenta ni una de sus descendientes (evita ciclos).
   */
  private async resolveParentTenantId(parentId: string | null | undefined, selfId?: string): Promise<string | null> {
    if (parentId == null || parentId === '' || parentId === 'null') return null;
    if (selfId && parentId === selfId) {
      throw new BadRequestException('Una cuenta no puede ser su propia cuenta padre');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parentId)) {
      throw new BadRequestException('La cuenta padre no existe');
    }
    const parent = await this.tenantRepo.findOne({ where: { id: parentId } });
    if (!parent) throw new BadRequestException('La cuenta padre no existe');
    if (selfId) {
      const seen = new Set<string>();
      let cursor: Tenant | null = parent;
      while (cursor?.parentTenantId && !seen.has(cursor.id)) {
        if (cursor.parentTenantId === selfId) {
          throw new BadRequestException('La cuenta padre no puede ser una cuenta hija de esta cuenta');
        }
        seen.add(cursor.id);
        cursor = await this.tenantRepo.findOne({ where: { id: cursor.parentTenantId } });
      }
    }
    return parent.id;
  }

  /**
   * Cambios que un administrador puede hacer a SU cuenta. Solo los campos de la
   * lista: nunca `id`, `isActive`, `isDev`, `maxAgents`, `features` ni `tableConfig`
   * (eso lo gestiona un superadmin con `update`).
   */
  async updateOwnAccount(id: string, body: Record<string, unknown>): Promise<Tenant> {
    const tenant = await this.findOne(id);
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
        throw new BadRequestException('El nombre es obligatorio (máximo 100 caracteres)');
      }
      tenant.name = body.name.trim();
    }
    if (body.slug !== undefined && body.slug !== tenant.slug) {
      if (typeof body.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug) || body.slug.length < 2 || body.slug.length > 50) {
        throw new BadRequestException('La dirección de la cuenta solo admite minúsculas, números y guiones (2 a 50 caracteres)');
      }
      const taken = await this.tenantRepo.findOne({ where: { slug: body.slug }, withDeleted: true });
      if (taken && taken.id !== id) throw new BadRequestException('Esa dirección ya está en uso');
      tenant.slug = body.slug;
    }
    if (body.trackingConfig !== undefined) {
      if (body.trackingConfig === null || typeof body.trackingConfig !== 'object' || Array.isArray(body.trackingConfig)) {
        throw new BadRequestException('La configuración de seguimiento es inválida');
      }
      tenant.trackingConfig = body.trackingConfig as Tenant['trackingConfig'];
    }
    return this.tenantRepo.save(tenant);
  }

  async remove(id: string): Promise<void> {
    const tenant = await this.findOne(id);
    await this.tenantRepo.softRemove(tenant);
  }

  async getStats() {
    const total = await this.tenantRepo.count();
    const active = await this.tenantRepo.count({ where: { isActive: true } });
    const inactive = total - active;
    return { total, active, inactive };
  }

  async checkSlugAvailability(slug: string): Promise<{ available: boolean }> {
    const existing = await this.tenantRepo.findOne({ where: { slug } });
    return { available: !existing };
  }

  /** Quita de un miembro lo que no debe salir de la API: credenciales y datos de otras cuentas. */
  static publicMember(m: UserTenant): UserTenant {
    if (!m.user) return m;
    const { apiToken: _a, password: _p, tenantRoles: _t, notificationPreferences: _n, ...user } = m.user as unknown as Record<string, unknown>;
    return { ...m, user: user as unknown as UserTenant['user'] };
  }

  async getMembers(tenantId: string): Promise<UserTenant[]> {
    const members = await this.getMembersRaw(tenantId);
    return members.map((m) => TenantsService.publicMember(m));
  }

  private async getMembersRaw(tenantId: string): Promise<UserTenant[]> {
    return this.userTenantRepo.find({
      where: [
        { tenantId, status: 'active' },
        { tenantId, status: 'pending' },
      ],
      relations: { user: true },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * Seed missing system fields to all existing tenants.
   * Safe to run multiple times — skips tenants that already have the field.
   */
  async seedMissingFieldsToAllTenants(): Promise<{ updated: number }> {
    const tenants = await this.tenantRepo.find();
    let updated = 0;

    for (const tenant of tenants) {
      const existingFields = await this.customFieldRepo.find({ where: { tenantId: tenant.id } });
      const existingKeys = new Set(existingFields.map((f) => f.fieldKey));

      const missing = SYSTEM_FIELDS.filter((f) => !existingKeys.has(f.fieldKey));
      if (missing.length === 0) continue;

      const maxOrder = existingFields.reduce((max, f) => Math.max(max, f.sortOrder), 0);
      const newFields = missing.map((field, i) =>
        this.customFieldRepo.create({
          tenantId: tenant.id,
          fieldKey: field.fieldKey,
          fieldLabel: field.fieldLabel,
          fieldType: field.fieldType,
          fieldGroup: field.fieldGroup,
          options: field.options || null,
          isRequired: false,
          isSystem: true,
          sortOrder: maxOrder + i + 1,
        }),
      );
      await this.customFieldRepo.save(newFields);
      updated++;
    }

    return { updated };
  }
}
