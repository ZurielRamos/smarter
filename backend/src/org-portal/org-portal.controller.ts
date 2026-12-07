import { Body, Controller, ForbiddenException, Get, Headers, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Public } from '../auth/public.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../auth/tenant-access.guard';
import { isAdminRole } from '../users/enums/tenant-role.enum';
import { OrgPortalService } from './org-portal.service';

/** Portal público de la organización (sus encuestadores entran con un código). */
@Controller('org-portal')
export class OrgPortalController {
  constructor(private readonly portal: OrgPortalService) {}

  @Public()
  @Get(':slug')
  info(@Param('slug') slug: string) {
    return this.portal.info(slug);
  }

  @Public()
  @Post(':slug/identify/request')
  request(@Param('slug') slug: string, @Body() body: { channel?: 'email' | 'phone'; destination?: string }) {
    return this.portal.request(slug, body?.channel === 'phone' ? 'phone' : 'email', String(body?.destination ?? ''));
  }

  @Public()
  @Post(':slug/identify/verify')
  verify(@Param('slug') slug: string, @Body() body: { otpId?: string; code?: string }) {
    return this.portal.verify(slug, String(body?.otpId ?? ''), String(body?.code ?? ''));
  }

  /** Sesión del portal en el encabezado `x-portal-token`. */
  @Public()
  @Get(':slug/me')
  me(@Param('slug') slug: string, @Headers('x-portal-token') token?: string) {
    return this.portal.me(slug, token);
  }
}

/** Configuración del portal (owner/admin de la cuenta organización). */
@Controller('org-portal-config/:tenantId')
@UseGuards(JwtAuthGuard, TenantAccessGuard)
export class OrgPortalConfigController {
  constructor(private readonly portal: OrgPortalService) {}

  private requireAdmin(tenantId: string, req: any) {
    const user = req.user;
    if (user?.isSuperAdmin) return;
    const membership = user?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
    if (!membership || !isAdminRole(membership.role)) throw new ForbiddenException('Solo owner o admin de la organización');
  }

  @Get()
  get(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Req() req: any) {
    this.requireAdmin(tenantId, req);
    return this.portal.getConfig(tenantId);
  }

  @Put()
  save(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    this.requireAdmin(tenantId, req);
    return this.portal.saveConfig(tenantId, body ?? {});
  }
}
