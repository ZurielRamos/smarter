import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { ValidationService } from './validation.service';

const actor = (req: any) => {
  const u = req.user ?? {};
  return { id: u.id ?? u.sub, name: u.name || u.fullName || u.email };
};

/** Validación telefónica de las encuestas: configuración, cola y resultados (de los agentes). */
@Controller('reclutamiento/:tenantId/validation')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class ValidationController {
  constructor(private readonly validation: ValidationService) {}
  @Get('config')
  config(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.validation.config(tenantId);
  }
  @Put('config')
  saveConfig(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, any>) {
    return this.validation.saveConfig(tenantId, body ?? {});
  }
  /** Envía a validación: { rowIds } o { filter }; `retry` vuelve a intentar las que terminaron sin respuesta o con error. */
  @Post('enqueue')
  enqueue(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, any>, @Req() req: any) {
    return this.validation.enqueue(tenantId, body ?? {}, actor(req));
  }
  @Get(':rowId')
  detail(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('rowId', ParseUUIDPipe) rowId: string) {
    return this.validation.detail(tenantId, rowId);
  }
  /** Resultado registrado por un agente: { status, note?, channel? }. */
  @Post(':rowId/result')
  result(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('rowId', ParseUUIDPipe) rowId: string, @Body() body: Record<string, any>, @Req() req: any) {
    return this.validation.setResult(tenantId, rowId, body ?? {}, actor(req));
  }
  @Delete(':rowId')
  remove(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('rowId', ParseUUIDPipe) rowId: string) {
    return this.validation.remove(tenantId, rowId);
  }
}
