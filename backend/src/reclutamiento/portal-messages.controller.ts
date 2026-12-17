import { BadRequestException, Body, Controller, ForbiddenException, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../auth/tenant-access.guard';
import { isAdminRole } from '../users/enums/tenant-role.enum';
import { Tenant } from '../tenants/tenant.entity';
import { PortalAccountService } from './portal-account.service';
import { PORTAL_TEMPLATE_KEYS, PortalTemplateKey } from './portal-messages';

/** Comunicación de la plataforma de encuestadores: envío de prueba de cada proceso (owner/admin de la organización). */
@Controller('org-portal-config/:tenantId/messages')
@UseGuards(JwtAuthGuard, TenantAccessGuard)
export class PortalMessagesController {
  constructor(
    private readonly account: PortalAccountService,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
  ) {}

  @Post('test')
  async test(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { process?: string; email?: string; phone?: string }, @Req() req: any) {
    const user = req.user;
    const role = user?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId)?.role;
    if (!user?.isSuperAdmin && !isAdminRole(role)) throw new ForbiddenException('Solo owner o admin de la organización');
    const key = String(body?.process ?? '') as PortalTemplateKey;
    if (!PORTAL_TEMPLATE_KEYS.includes(key)) throw new BadRequestException('Proceso no válido');
    const email = String(body?.email ?? '').trim().toLowerCase();
    const phone = String(body?.phone ?? '').trim();
    if (!email && !phone) throw new BadRequestException('Escribe un correo o un celular para la prueba');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new BadRequestException('Correo no válido');
    const org = await this.tenants.findOne({ where: { id: tenantId } });
    if (!org?.isOrganization) throw new NotFoundException('Organización no encontrada');
    return this.account.sendTest(org, key, { email: email || undefined, phone: phone || undefined });
  }
}
