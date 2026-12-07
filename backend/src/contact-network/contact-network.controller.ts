import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../auth/tenant-access.guard';
import { isAdminRole } from '../users/enums/tenant-role.enum';
import { ContactNetworkService } from './contact-network.service';
import { NetworkInviteService } from './network-invite.service';

/**
 * Red de contactos. `:tenantId` es la cuenta desde la que se consulta: la organización ve todos los
 * proyectos de una persona; una cuenta proyecto solo su propia membresía.
 */
@Controller('contact-network/:tenantId')
@UseGuards(JwtAuthGuard, TenantAccessGuard)
export class ContactNetworkController {
  constructor(
    private readonly network: ContactNetworkService,
    private readonly invites: NetworkInviteService,
  ) {}
  // ── Invitar desde la base central (desde una cuenta proyecto) ──
  /** Campos para filtrar a las personas de la organización. */
  @Get('invite/fields')
  async inviteFields(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any) {
    this.requireAdmin(tenantId, req);
    return this.invites.fields(tenantId);
  }
  /** Cuántas personas cumplen los filtros y una muestra. */
  @Post('invite/preview')
  async invitePreview(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any, @Body() body: { filters?: unknown }) {
    this.requireAdmin(tenantId, req);
    return this.invites.preview(tenantId, body?.filters);
  }
  /** Campaña de la invitación (WhatsApp de Meta con plantilla aprobada). */
  @Post('invite/campaign')
  async inviteCampaign(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any, @Body() body: Record<string, unknown>) {
    this.requireAdmin(tenantId, req);
    return this.invites.createCampaign(tenantId, body ?? {});
  }
  /** Invita a las personas que cumplen los filtros: contactos de la cuenta, membresía «Invitado» y lista estática. */
  @Post('invite')
  async invite(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any, @Body() body: { filters?: unknown; listName?: unknown }) {
    this.requireAdmin(tenantId, req);
    return this.invites.invite(tenantId, body?.filters, typeof body?.listName === 'string' ? body.listName : undefined);
  }

  /** Base central y proyectos del contacto. */
  @Get('records/:recordId')
  async record(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('recordId', ParseUUIDPipe) recordId: string) {
    const out = await this.network.recordNetwork(tenantId, recordId);
    if (!out) throw new NotFoundException('Contacto no encontrado');
    return out;
  }

  /** Reporte de la organización: personas de la base central y sus proyectos. */
  @Get('people')
  async people(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Req() req: any,
    @Query('q') q?: string,
    @Query('projectTenantId') projectTenantId?: string,
    @Query('page') page?: string,
  ) {
    await this.requireOrgAdmin(tenantId, req);
    if (projectTenantId && !/^[0-9a-f-]{36}$/i.test(projectTenantId)) throw new BadRequestException('Proyecto no válido');
    return this.network.people(tenantId, { q, projectTenantId, page: page ? Number(page) || 1 : 1 });
  }

  /** Liga con la base central todos los contactos con cédula de los proyectos de la organización. */
  @Post('merge')
  async merge(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any) {
    await this.requireOrgAdmin(tenantId, req);
    return this.network.startMerge(tenantId);
  }

  @Get('merge')
  async mergeStatus(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any) {
    await this.requireOrgAdmin(tenantId, req);
    return this.network.mergeStatus(tenantId) ?? { status: 'idle' };
  }

  private requireAdmin(tenantId: string, req: any) {
    const user = req.user;
    if (user?.isSuperAdmin) return;
    const membership = user?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
    if (!membership || !isAdminRole(membership.role)) throw new ForbiddenException('Solo owner o admin de la cuenta');
  }
  private async requireOrgAdmin(tenantId: string, req: any) {
    const user = req.user;
    if (!user?.isSuperAdmin) {
      const membership = user?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
      if (!membership || !isAdminRole(membership.role)) throw new ForbiddenException('Solo owner o admin de la organización');
    }
    if (!(await this.network.isOrganizationAccount(tenantId))) throw new BadRequestException('Esta cuenta no es una organización');
  }
}
