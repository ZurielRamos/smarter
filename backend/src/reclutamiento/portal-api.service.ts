import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PortalAccountService } from './portal-account.service';
import { In, Repository } from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { RecruitmentQuota } from './quotas/quota.entity';
import { EMPTY_PORTAL, PortalInfo } from './portal';
import { RecordsService } from '../records/records.service';
import { isAdminRole } from '../users/enums/tenant-role.enum';
import { APPLICATION_FORM, ensureProfileFields, parseApplication, prefillApplication } from './portal-application';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CITY_QUESTION_RE = /municipio|ciudad/i;

export interface PortalStudy extends PortalInfo {
  /** Slug de la cuenta reclutadora: identifica la ficha en el portal. */
  slug: string;
  accountName: string;
  /** Título final: el público o, si está vacío, el nombre del proyecto. */
  title: string;
  sampleSize: number | null;
  cities: string[];
}

/**
 * Ciudades de un segmento (cuota): la dimensión «Ciudad» de un segmento importado, o la fila de una cuota cruzada
 * cuyo campo de filas es el municipio/ciudad.
 */
function cityLabels(q: RecruitmentQuota): string[] {
  const out = (q.dims ?? []).filter((d) => CITY_QUESTION_RE.test(d.name) && d.value).map((d) => d.value.trim());
  const first = q.rule?.conditions?.[0] as { column?: string } | undefined;
  if (q.cell?.row && first?.column && CITY_QUESTION_RE.test(first.column)) out.push(q.cell.row.trim());
  return out;
}

type PortalUser = { isSuperAdmin?: boolean; tenantRoles?: { tenantId: string; role?: string }[] };

/** Fichas públicas de los proyectos de las cuentas de reclutamiento conectadas a una organización. */
@Injectable()
export class PortalApiService {
  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentQuota) private readonly quotas: Repository<RecruitmentQuota>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    private readonly records: RecordsService,
    private readonly ds: DataSource,
    private readonly account: PortalAccountService,
  ) {}

  private async organization(ref: string, user: PortalUser, admin = false): Promise<Tenant> {
    const key = (ref ?? '').trim();
    const org = key ? await this.tenants.findOne({ where: UUID_RE.test(key) ? { id: key } : { slug: key } }) : null;
    if (!org || !org.isOrganization) throw new NotFoundException('Organización no encontrada');
    if (user.isSuperAdmin) return org;
    const role = user.tenantRoles?.find((r) => r.tenantId === org.id);
    if (!role) throw new ForbiddenException('El token no tiene acceso a esta organización');
    if (admin && !isAdminRole(role.role)) throw new ForbiddenException('Se necesita un token de administrador de la organización');
    return org;
  }

  /** Esquema del formulario de registro de encuestadores. */
  async applicationForm(organization: string, user: PortalUser) {
    await this.organization(organization, user);
    return APPLICATION_FORM;
  }

  /**
   * Registra a un postulante como contacto de la organización (la base central). No sobrescribe: si ya existe
   * alguien con el mismo documento, celular o correo, responde 409 sin revelar más.
   */
  async apply(organization: string, body: unknown, user: PortalUser, recordId?: string) {
    const org = await this.organization(organization, user, true);
    const { columns, customData } = parseApplication(body);
    if (recordId) {
      await this.update(org, recordId, columns, customData);
      return { ok: true, ...(await this.account.afterApplication(org, recordId)) };
    }
    const checks = [
      ['documentNumber', columns.documentNumber],
      ['phone', columns.phone],
      ['email', columns.email],
    ] as const;
    for (const [field, value] of checks) {
      if (value && (await this.records.findByIdentifier(org.id, field, value, field === 'documentNumber' ? columns.documentType : undefined)).length) {
        throw new ConflictException({ message: 'Ya existe un registro con estos datos.', code: 'DUPLICATE' });
      }
    }
    await this.ensureFields(org.id);
    const record = await this.records.createRecord({
      tenantId: org.id,
      firstName: columns.firstName,
      lastName: columns.lastName,
      phone: columns.phone,
      email: columns.email,
      channelSource: 'portal',
      source: 'Portal encuestadores',
      customData,
    });
    await this.records.updateRecord(record.id, this.columnData(columns));
    return { ok: true, ...(await this.account.afterApplication(org, record.id)) };
  }

  private columnData(c: Partial<Record<string, string>>) {
    return {
      documentType: c.documentType,
      documentNumber: c.documentNumber,
      gender: c.gender,
      birthDate: c.birthDate ? new Date(c.birthDate) : undefined,
      region: c.region,
      city: c.city,
      countryCode: '+57',
    };
  }

  /** Actualiza a una persona ya verificada. El documento no cambia; las respuestas nuevas se suman a las que tenía. */
  private async update(org: Tenant, recordId: string, columns: Partial<Record<string, string>>, customData: Record<string, unknown>) {
    const current = await this.records.findOneById(recordId);
    if (!current || current.tenantId !== org.id) throw new NotFoundException('Registro no encontrado');
    await this.ensureFields(org.id);
    try {
      await this.records.updateRecord(recordId, {
        firstName: columns.firstName,
        lastName: columns.lastName,
        phone: columns.phone,
        email: columns.email,
        ...this.columnData(columns),
        documentType: current.documentType || columns.documentType,
        documentNumber: current.documentNumber || columns.documentNumber,
        customData: { ...(current.customData ?? {}), ...customData },
      } as any);
    } catch (err: any) {
      if (err?.code === '23505') throw new ConflictException({ message: 'Ese celular ya está registrado con otra persona.', code: 'DUPLICATE' });
      throw err;
    }
    return { ok: true };
  }

  /** Campos del perfil en la organización (normalmente ya están: se crean al arrancar). */
  private async ensureFields(tenantId: string) {
    await ensureProfileFields(this.ds, tenantId);
  }

  // ── Verificación de quien ya trabajó con la organización ──

  /** Envía el código de WhatsApp (plantilla «código de verificación») al celular registrado con ese documento. */
  async identify(organization: string, documentNumber: string, user: PortalUser) {
    const org = await this.organization(organization, user, true);
    return this.account.requestCode(org, documentNumber, 'verificationCode');
  }

  /** Comprueba el código y devuelve a la persona y lo que ya sabemos de ella para completar el formulario. */
  async verifyIdentity(organization: string, documentNumber: string, otpId: string, code: string, user: PortalUser) {
    const org = await this.organization(organization, user, true);
    const person = await this.account.verifyCode(org, documentNumber, otpId, code);
    const record = await this.records.findOneById(person.id);
    if (!record) throw new NotFoundException('Registro no encontrado');
    return { recordId: record.id, name: record.firstName || null, answers: prefillApplication(record as any) };
  }

  // ── Cuenta en la plataforma (contraseña e inicio de sesión) ──

  /** Organización para las operaciones de cuenta: requiere un token de administrador de ella. */
  accountOrganization(organization: string, user: PortalUser) {
    return this.organization(organization, user, true);
  }

  /** La organización se identifica por slug o id. Solo la consulta un superadmin o un miembro de ella. */
  async studies(organization: string, user: PortalUser): Promise<PortalStudy[]> {
    const org = await this.organization(organization, user);
    const projects = (await this.projects.find({ where: { organizationTenantId: org.id }, order: { createdAt: 'ASC' } })).filter((p) => p.portal?.visible === true);
    if (!projects.length) return [];
    const accounts = await this.tenants.find({ where: { id: In(projects.map((p) => p.tenantId)), isActive: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const quotas = await this.quotas.find({ where: { projectId: In(projects.map((p) => p.id)) } });

    return projects.flatMap((p) => {
      const account = byId.get(p.tenantId);
      if (!account) return [];
      const portal = { ...EMPTY_PORTAL, ...p.portal };
      const labels = quotas.filter((q) => q.projectId === p.id).flatMap((q) => cityLabels(q));
      const cities = [...new Set(labels)].sort((a, b) => a.localeCompare(b, 'es'));
      return [{ ...portal, slug: account.slug, accountName: account.name, title: portal.title || p.name, sampleSize: p.sample ?? null, cities }];
    });
  }
}
