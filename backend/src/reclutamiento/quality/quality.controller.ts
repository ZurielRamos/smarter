import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { isAdminRole } from '../../users/enums/tenant-role.enum';
import { QualityService } from './quality.service';

/** Calidad de las encuestas de la hoja. Ver: cualquier miembro de la cuenta; configurar: owner/admin. */
@Controller('reclutamiento/:tenantId/quality')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class QualityController {
  constructor(private readonly quality: QualityService) {}

  private admin(tenantId: string, req: any) {
    const u = req.user;
    if (u?.isSuperAdmin) return;
    const m = u?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
    if (!m || !isAdminRole(m.role)) throw new ForbiddenException('Solo owner o admin configuran la calidad');
  }

  @Get()
  config(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.quality.config(tenantId);
  }

  @Put('mapping')
  async mapping(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { mapping?: unknown; source?: unknown }, @Req() req: any) {
    this.admin(tenantId, req);
    const out = await this.quality.saveMapping(tenantId, body?.mapping, body?.source ?? 'hoja');
    this.quality.evaluateInBackground(tenantId);
    return out;
  }

  @Post('criteria')
  async add(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    this.admin(tenantId, req);
    const out = await this.quality.addCriterion(tenantId, body ?? {});
    this.quality.evaluateInBackground(tenantId);
    return out;
  }

  @Post('templates/:key')
  async template(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('key') key: string, @Req() req: any) {
    this.admin(tenantId, req);
    const out = await this.quality.applyTemplate(tenantId, key);
    this.quality.evaluateInBackground(tenantId);
    return out;
  }

  @Put('criteria/:id')
  async update(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    this.admin(tenantId, req);
    const out = await this.quality.updateCriterion(tenantId, id, body ?? {});
    this.quality.evaluateInBackground(tenantId);
    return out;
  }

  @Delete('criteria/:id')
  async remove(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    this.admin(tenantId, req);
    const out = await this.quality.removeCriterion(tenantId, id);
    this.quality.evaluateInBackground(tenantId);
    return out;
  }

  /** Vuelve a evaluar todas las encuestas (espera el resultado). */
  @Post('evaluate')
  async evaluate(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    const n = await this.quality.evaluate(tenantId);
    return { evaluated: n };
  }

  @Get('by-surveyor')
  bySurveyor(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.quality.bySurveyor(tenantId);
  }
}
