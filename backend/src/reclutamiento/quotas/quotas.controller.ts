import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { quotaTemplate } from './quota-import';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { isAdminRole } from '../../users/enums/tenant-role.enum';
import { QuotasService } from './quotas.service';

/** Segmentos de la muestra (cuotas). Ver: cualquier miembro; configurar: owner/admin. */
@Controller('reclutamiento/:tenantId/quotas')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class QuotasController {
  constructor(private readonly quotas: QuotasService) {}

  private admin(tenantId: string, req: any) {
    const u = req.user;
    if (u?.isSuperAdmin) return;
    const m = u?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
    if (!m || !isAdminRole(m.role)) throw new ForbiddenException('Solo owner o admin configuran los segmentos');
  }

  @Get()
  list(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.quotas.list(tenantId);
  }

  @Post()
  create(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.create(tenantId, body ?? {});
  }

  /** Plantilla de Excel para la carga masiva. */
  @Get('import/template')
  template(@Res() res: any) {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla-segmentos.xlsx"');
    res.send(quotaTemplate());
  }

  /** Lee el archivo (Excel o CSV) y propone la importación. */
  @Post('import/preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  importPreview(@Param('tenantId', ParseUUIDPipe) tenantId: string, @UploadedFile() file: any, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.importPreview(tenantId, file);
  }

  @Post('import')
  importRows(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, any>, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.importRows(tenantId, body ?? {});
  }

  @Post('grid')
  grid(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, any>, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.createGrid(tenantId, body ?? {});
  }

  @Put('settings')
  settings(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { countMode?: unknown }, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.setCountMode(tenantId, body?.countMode);
  }

  @Put(':id')
  update(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.update(tenantId, id, body ?? {});
  }

  @Delete('group/:groupKey')
  removeGroup(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('groupKey', ParseUUIDPipe) groupKey: string, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.removeGroup(tenantId, groupKey);
  }

  @Delete(':id')
  remove(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    this.admin(tenantId, req);
    return this.quotas.remove(tenantId, id);
  }
}
