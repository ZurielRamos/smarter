import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { DataSource, Repository } from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { CursosOtpService, type OtpChannel } from '../cursos/cursos-otp.service';
import { PHONE_TAIL_SQL, phoneKey } from '../contact-network/contact-network.service';
import { CONTRACT_TYPE_LABELS, MEMBER_STATUS_LABELS } from '../reclutamiento/recruitment-contact-fields';
import { PORTAL_TEMPLATE_KEYS } from '../reclutamiento/portal-messages';

const TOKEN_PURPOSE = 'org-portal';
const TOKEN_TTL = '7d';
/** Persona de la central que puede entrar: usuario en Survey y al menos un contrato enviado, firmado o activo. */
const ELIGIBLE_SQL = (alias: string) => `(
  EXISTS (SELECT 1 FROM survey_contact_links l WHERE l.tenant_id = ${alias}.tenant_id AND l.record_id = ${alias}.id)
  AND EXISTS (SELECT 1 FROM project_members m WHERE m.master_record_id = ${alias}.id AND m.status IN ('contract_sent', 'contract_signed', 'active')))`;
const DENIED =
  'Este portal es solo para encuestadores registrados en Survey con contrato enviado. Si ya te registraste, usa el mismo correo o teléfono que tienes en Survey.';

export type OrgPortalConfig = NonNullable<Tenant['orgPortalConfig']>;
interface PortalToken {
  purpose: typeof TOKEN_PURPOSE;
  tenantId: string;
  recordId: string;
}

/**
 * Portal de la organización: sus encuestadores entran con un código (correo o WhatsApp) y ven sus datos y
 * sus proyectos. Solo para cuentas organización; no crea contactos.
 */
@Injectable()
export class OrgPortalService {
  constructor(
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    private readonly ds: DataSource,
    private readonly jwt: JwtService,
    private readonly otp: CursosOtpService,
  ) {}

  /** Datos públicos de la pantalla de ingreso. */
  async info(slug: string) {
    const tenant = await this.resolve(slug);
    const cfg = tenant.orgPortalConfig ?? {};
    return {
      name: tenant.name,
      iconPath: tenant.iconPath ?? null,
      title: cfg.title || `Portal de encuestadores de ${tenant.name}`,
      welcome: cfg.welcome || 'Ingresa con el correo o el teléfono que tienes registrado en Survey.',
      channels: this.channels(cfg),
    };
  }

  /** Envía el código solo a quien puede entrar. */
  async request(slug: string, channel: OtpChannel, destination: string) {
    const tenant = await this.resolve(slug);
    const cfg = tenant.orgPortalConfig ?? {};
    if (!this.channels(cfg).includes(channel)) throw new BadRequestException('Canal de verificación no permitido');
    const dest = this.otp.normalizeDestination(channel, destination);
    if (!(await this.findEligible(tenant.id, channel, dest))) throw new ForbiddenException(DENIED);
    return this.otp.requestWithConfig(tenant, cfg, channel, dest, `Tu código de acceso al portal de ${tenant.name} es: {{code}}\n\nExpira en 10 minutos.`);
  }

  async verify(slug: string, otpId: string, code: string) {
    const tenant = await this.resolve(slug);
    const { channel, destination } = await this.otp.verify(otpId, code, tenant.id);
    const person = await this.findEligible(tenant.id, channel, destination);
    if (!person) throw new ForbiddenException(DENIED);
    const token = this.jwt.sign({ purpose: TOKEN_PURPOSE, tenantId: tenant.id, recordId: person.id } as PortalToken, { expiresIn: TOKEN_TTL });
    return { portalToken: token, ...(await this.dashboard(tenant.id, person.id)) };
  }

  /** Datos de la persona y sus proyectos. Se vuelve a validar el acceso en cada consulta. */
  async me(slug: string, portalToken: string | undefined) {
    const tenant = await this.resolve(slug);
    let payload: PortalToken;
    try {
      payload = this.jwt.verify(String(portalToken ?? '')) as PortalToken;
    } catch {
      throw new UnauthorizedException('Tu sesión venció. Vuelve a ingresar.');
    }
    if (payload?.purpose !== TOKEN_PURPOSE || payload.tenantId !== tenant.id) throw new UnauthorizedException('Sesión no válida');
    const [ok] = await this.ds.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.tenant_id = $2 AND c.deleted_at IS NULL AND ${ELIGIBLE_SQL('c')}`, [payload.recordId, tenant.id]);
    if (!ok) throw new ForbiddenException(DENIED);
    return this.dashboard(tenant.id, payload.recordId);
  }

  // ── Configuración (owner/admin de la organización) ──

  async getConfig(tenantId: string): Promise<OrgPortalConfig & { slug: string }> {
    const tenant = await this.organization(tenantId);
    return { ...(tenant.orgPortalConfig ?? {}), slug: tenant.slug };
  }

  async saveConfig(tenantId: string, raw: Record<string, unknown>): Promise<OrgPortalConfig & { slug: string }> {
    const tenant = await this.organization(tenantId);
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const channel = ['email', 'phone', 'both'].includes(String(raw.verificationChannel)) ? (raw.verificationChannel as OrgPortalConfig['verificationChannel']) : 'email';
    const cfg: OrgPortalConfig = {
      title: str(raw.title, 120),
      welcome: str(raw.welcome, 500),
      verificationChannel: channel,
      emailTemplate: raw.emailTemplate && typeof raw.emailTemplate === 'object'
        ? { subject: str((raw.emailTemplate as any).subject, 150), body: str((raw.emailTemplate as any).body, 2000) }
        : undefined,
      whatsappInboxId: str(raw.whatsappInboxId, 36),
      whatsappTemplateName: str(raw.whatsappTemplateName, 120),
      whatsappLanguage: str(raw.whatsappLanguage, 10),
    };
    const reg = raw.registration && typeof raw.registration === 'object' ? (raw.registration as Record<string, unknown>) : null;
    if (reg) {
      const registration = { whatsappInboxId: str(reg.whatsappInboxId, 36), whatsappTemplateName: str(reg.whatsappTemplateName, 120), whatsappLanguage: str(reg.whatsappLanguage, 10) };
      if (registration.whatsappInboxId) {
        const [inbox] = await this.ds.query(`SELECT 1 FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel = 'whatsapp'`, [registration.whatsappInboxId, tenant.id]);
        if (!inbox) throw new BadRequestException('El canal de WhatsApp del registro no es de esta cuenta');
      }
      if (registration.whatsappTemplateName && !registration.whatsappInboxId) throw new BadRequestException('Elige el canal de WhatsApp del registro');
      if (registration.whatsappInboxId || registration.whatsappTemplateName) cfg.registration = registration;
    }
    if (cfg.whatsappInboxId) {
      const [inbox] = await this.ds.query(`SELECT 1 FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel = 'whatsapp'`, [cfg.whatsappInboxId, tenant.id]);
      if (!inbox) throw new BadRequestException('El canal de WhatsApp no es de esta cuenta');
    }
    if (channel !== 'email' && (!cfg.whatsappInboxId || !cfg.whatsappTemplateName)) {
      throw new BadRequestException('Para verificar por WhatsApp elige el canal y la plantilla de Meta con el código');
    }
    // Plataforma de encuestadores: dominio y plantillas de WhatsApp por proceso.
    if (raw.platformUrl !== undefined) cfg.platformUrl = this.parsePlatformUrl(raw.platformUrl);
    else if (tenant.orgPortalConfig?.platformUrl) cfg.platformUrl = tenant.orgPortalConfig.platformUrl;
    const wa = raw.whatsapp && typeof raw.whatsapp === 'object' ? (raw.whatsapp as Record<string, any>) : null;
    if (wa) {
      const inboxId = str(wa.inboxId, 36);
      if (inboxId) {
        const [inbox] = await this.ds.query(`SELECT 1 FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel = 'whatsapp'`, [inboxId, tenant.id]);
        if (!inbox) throw new BadRequestException('El canal de WhatsApp de la plataforma no es de esta cuenta');
      }
      const templates: Record<string, { name: string; language: string }> = {};
      for (const key of PORTAL_TEMPLATE_KEYS) {
        const t = wa.templates?.[key];
        const name = str(t?.name, 120);
        if (name) templates[key] = { name, language: str(t?.language, 10) ?? 'es' };
      }
      if (Object.keys(templates).length && !inboxId) throw new BadRequestException('Elige el canal de WhatsApp de la plataforma');
      if (inboxId) cfg.whatsapp = { inboxId, templates };
    } else if (tenant.orgPortalConfig?.whatsapp) cfg.whatsapp = tenant.orgPortalConfig.whatsapp;
    const em = raw.email && typeof raw.email === 'object' ? (raw.email as Record<string, unknown>) : null;
    if (em) {
      const inboxId = str(em.inboxId, 36);
      if (inboxId) {
        const [inbox] = await this.ds.query(`SELECT 1 FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel IN ('email', 'email_transaccional')`, [inboxId, tenant.id]);
        if (!inbox) throw new BadRequestException('El canal de correo no es de esta cuenta');
        cfg.email = { inboxId };
      }
    } else if (tenant.orgPortalConfig?.email) cfg.email = tenant.orgPortalConfig.email;
    await this.tenants.update({ id: tenant.id }, { orgPortalConfig: cfg });
    return { ...cfg, slug: tenant.slug };
  }

  // ── Internos ──

  /** Origen https (http solo para localhost), sin ruta ni barra final. Vacío lo quita. */
  private parsePlatformUrl(raw: unknown): string | undefined {
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) return undefined;
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    } catch {
      throw new BadRequestException('El dominio de la plataforma no es válido');
    }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new BadRequestException('El dominio de la plataforma debe usar https');
    if (url.username || url.password) throw new BadRequestException('El dominio de la plataforma no es válido');
    return url.origin;
  }

  private channels(cfg: OrgPortalConfig): OtpChannel[] {
    const v = cfg.verificationChannel ?? 'email';
    return v === 'both' ? ['email', 'phone'] : [v];
  }

  private async resolve(slug: string): Promise<Tenant> {
    const tenant = await this.tenants.findOne({ where: { slug } });
    if (!tenant || !tenant.isOrganization) throw new NotFoundException('Portal no encontrado');
    return tenant;
  }

  private async organization(tenantId: string): Promise<Tenant> {
    const tenant = await this.tenants.findOne({ where: { id: tenantId } });
    if (!tenant?.isOrganization) throw new BadRequestException('El portal es solo para cuentas organización');
    return tenant;
  }

  /** Persona de la central con ese correo o teléfono que puede entrar al portal. */
  private async findEligible(tenantId: string, channel: OtpChannel, destination: string): Promise<{ id: string } | null> {
    if (channel === 'email') {
      const [row] = await this.ds.query(
        `SELECT c.id FROM clients c WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND lower(trim(c.email)) = $2 AND ${ELIGIBLE_SQL('c')} ORDER BY c.created_at LIMIT 1`,
        [tenantId, destination.toLowerCase()],
      );
      return row ?? null;
    }
    const key = phoneKey(destination, destination.length > 10 ? null : '57');
    if (!key) return null;
    const rows: { id: string; phone: string; country_code: string | null }[] = await this.ds.query(
      `SELECT c.id, c.phone, c.country_code FROM clients c
        WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND ${PHONE_TAIL_SQL('c.phone')} = $2 AND ${ELIGIBLE_SQL('c')} ORDER BY c.created_at`,
      [tenantId, key.slice(-7)],
    );
    return rows.find((r) => phoneKey(r.phone, r.country_code) === key) ?? null;
  }

  private async dashboard(tenantId: string, recordId: string) {
    const [p] = await this.ds.query(
      `SELECT id, full_name, first_name, last_name, document_number, email, phone, city, region FROM clients WHERE id = $1 AND tenant_id = $2`,
      [recordId, tenantId],
    );
    const projects: any[] = await this.ds.query(
      `SELECT coalesce(m.survey_project_name, t.name) AS name, m.status, m.contract_type, m.contract_accepted_at, m.joined_at
         FROM project_members m LEFT JOIN tenants t ON t.id = m.project_tenant_id
        WHERE m.master_record_id = $1
        ORDER BY coalesce(m.contract_accepted_at, m.joined_at) DESC`,
      [recordId],
    );
    return {
      person: {
        name: p?.full_name || [p?.first_name, p?.last_name].filter(Boolean).join(' ') || null,
        documentNumber: p?.document_number ?? null,
        email: p?.email ?? null,
        phone: p?.phone ?? null,
        city: p?.city ?? null,
        region: p?.region ?? null,
      },
      projects: projects.map((m) => ({
        name: m.name ?? 'Proyecto',
        status: m.status,
        statusLabel: MEMBER_STATUS_LABELS[m.status] ?? m.status,
        contractType: m.contract_type != null ? (CONTRACT_TYPE_LABELS[m.contract_type] ?? null) : null,
        contractAcceptedAt: m.contract_accepted_at,
        joinedAt: m.joined_at,
      })),
    };
  }
}
