import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { RecordsService } from './records.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { TenantRole, isAdminRole } from '../users/enums/tenant-role.enum';
import type { AttributionInput } from '../conversions/conversions.service';

type UpdateRecordBody = {
  firstName?: string;
  lastName?: string;
  phone?: string;
  countryCode?: string;
  email?: string;
  documentType?: string;
  documentNumber?: string;
  gender?: string;
  birthDate?: string;
  city?: string;
  region?: string;
  status?: string;
  channelSource?: string;
  source?: string;
  score?: number;
  optInWhatsapp?: boolean;
  optInEmail?: boolean;
  assignedTo?: string;
  tags?: string[];
  customData?: Record<string, any>;
};

/**
 * API pública de contactos.
 * Rutas: /api/v1/:slug/records
 * Autenticación: API Token (header x-api-token)
 * El slug identifica la cuenta (tenant).
 */
@Controller('v1/:slug/records')
@UseGuards(ApiTokenGuard)
export class ApiRecordsController {
  constructor(
    private readonly recordsService: RecordsService,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
  ) {}

  /**
   * Resuelve el slug a un tenantId y verifica que el usuario tiene acceso.
   * Retorna { tenantId, role }.
   */
  private async resolveTenant(user: any, slug: string): Promise<{ tenantId: string; role: TenantRole }> {
    // SuperAdmin puede acceder a cualquier tenant
    if (user.isSuperAdmin) {
      const tenant = await this.tenantRepo.findOne({ where: { slug } });
      if (!tenant) throw new NotFoundException('Cuenta no encontrada');
      return { tenantId: tenant.id, role: TenantRole.ADMIN };
    }

    // Buscar en los roles activos del usuario
    const tenantRole = user.tenantRoles?.find((tr: any) => tr.tenant.slug === slug);
    if (!tenantRole) {
      throw new ForbiddenException('No tienes acceso a esta cuenta');
    }

    return { tenantId: tenantRole.tenantId, role: tenantRole.role };
  }

  /**
   * Verifica que el usuario tenga rol de admin. Los agentes y viewers solo tienen acceso de lectura.
   */
  private requireAdmin(role: string): void {
    if (!isAdminRole(role)) {
      throw new ForbiddenException('Los agentes solo tienen acceso de lectura. Necesitas permisos de administrador para esta acción.');
    }
  }

  /**
   * GET /api/v1/:slug/records
   * Listar contactos con paginación.
   */
  @Get()
  async findAll(
    @Req() req: any,
    @Param('slug') slug: string,
    @Query('page') page = '1',
    @Query('limit') limit = '50',
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'ASC' | 'DESC',
  ) {
    const { tenantId } = await this.resolveTenant(req.user, slug);
    return this.recordsService.findAll(+page, +limit, tenantId, sortBy, sortOrder);
  }

  /**
   * GET /api/v1/:slug/records/:id
   * Obtener un contacto por ID.
   */
  @Get(':id')
  async findOne(@Req() req: any, @Param('slug') slug: string, @Param('id') id: string) {
    const { tenantId } = await this.resolveTenant(req.user, slug);

    const record = await this.recordsService.findOneById(id);
    if (!record) {
      throw new NotFoundException('Contacto no encontrado');
    }
    if (record.tenantId !== tenantId) {
      throw new ForbiddenException('No tienes acceso a este contacto');
    }

    return record;
  }

  /**
   * POST /api/v1/:slug/records
   * Crear un nuevo contacto.
   */
  @Post()
  async create(
    @Req() req: any,
    @Param('slug') slug: string,
    @Body() body: {
      firstName?: string;
      lastName?: string;
      phone?: string;
      email?: string;
      documentType?: string;
      documentNumber?: string;
      gender?: string;
      birthDate?: string;
      city?: string;
      region?: string;
      status?: string;
      channelSource?: string;
      source?: string;
      score?: number;
      optInWhatsapp?: boolean;
      optInEmail?: boolean;
      tags?: string[];
      customData?: Record<string, any>;
      /** Origen del contacto: utm_*, gclid, fbclid, ctwa_clid, referrer, landingPage, etc. */
      attribution?: AttributionInput;
    },
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    this.requireAdmin(role);
    return this.recordsService.createRecord({
      tenantId,
      firstName: body.firstName,
      lastName: body.lastName,
      phone: body.phone,
      email: body.email,
      status: body.status,
      channelSource: body.channelSource || 'api',
      source: body.source,
      attribution: body.attribution,
      tags: body.tags,
      customData: body.customData,
    });
  }

  /**
   * PUT /api/v1/:slug/records?email=...|phone=...|documentNumber=...[&documentType=...]
   * Actualizar un contacto identificándolo por un campo único en lugar del ID.
   * Se debe enviar exactamente uno de: email, phone, documentNumber.
   */
  @Put()
  async updateByIdentifier(
    @Req() req: any,
    @Param('slug') slug: string,
    @Query('email') email: string | undefined,
    @Query('phone') phone: string | undefined,
    @Query('documentNumber') documentNumber: string | undefined,
    @Query('documentType') documentType: string | undefined,
    @Body() body: UpdateRecordBody,
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    this.requireAdmin(role);
    const provided = (
      [['email', email], ['phone', phone], ['documentNumber', documentNumber]] as const
    ).filter(([, v]) => typeof v === 'string' && v.trim() !== '');
    if (provided.length !== 1) {
      throw new BadRequestException('Envía exactamente uno de: email, phone o documentNumber como query param');
    }
    const [field, value] = provided[0] as ['email' | 'phone' | 'documentNumber', string];
    const matches = await this.recordsService.findByIdentifier(tenantId, field, value, documentType);
    if (matches.length === 0) {
      throw new NotFoundException('Contacto no encontrado');
    }
    if (matches.length > 1) {
      throw new ConflictException(`Hay más de un contacto con ese ${field}. Usa el ID del contacto para actualizarlo.`);
    }
    return this.recordsService.updateRecord(matches[0].id, this.buildUpdateData(body));
  }

  /**
   * PUT /api/v1/:slug/records/:id
   * Actualizar un contacto existente.
   */
  @Put(':id')
  async update(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id') id: string,
    @Body() body: UpdateRecordBody,
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    this.requireAdmin(role);

    const existing = await this.recordsService.findOneById(id);
    if (!existing) {
      throw new NotFoundException('Contacto no encontrado');
    }
    if (existing.tenantId !== tenantId) {
      throw new ForbiddenException('No tienes acceso a este contacto');
    }

    return this.recordsService.updateRecord(id, this.buildUpdateData(body));
  }

  private buildUpdateData(body: UpdateRecordBody): any {
    const data: any = { ...body };
    if (data.birthDate) data.birthDate = new Date(data.birthDate);
    return data;
  }

  /**
   * DELETE /api/v1/:slug/records/:id
   * Eliminar un contacto.
   */
  @Delete(':id')
  async remove(@Req() req: any, @Param('slug') slug: string, @Param('id') id: string) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    this.requireAdmin(role);

    const existing = await this.recordsService.findOneById(id);
    if (!existing) {
      throw new NotFoundException('Contacto no encontrado');
    }
    if (existing.tenantId !== tenantId) {
      throw new ForbiddenException('No tienes acceso a este contacto');
    }

    await this.recordsService.deleteRecord(id);
    return { message: 'Contacto eliminado correctamente' };
  }
}
