import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { QualityService } from '../quality/quality.service';
import { ResponseSourcesService } from './response-sources.service';

/** Encuestas del proyecto (de todas sus fuentes): lista de trabajo, sincronización y estado del revisor. */
@Controller('reclutamiento/:tenantId/responses')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class ResponsesController {
  constructor(
    private readonly quality: QualityService,
    private readonly sources: ResponseSourcesService,
  ) {}

  @Get()
  list(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query() q: Record<string, string>) {
    return this.quality.worklist(tenantId, {
      page: Number(q.page) || 1,
      pageSize: Number(q.pageSize) || 50,
      source: q.source,
      suggestion: q.suggestion,
      criterionId: q.criterionId,
      outcome: q.outcome,
      review: q.review,
      quotaId: q.quotaId,
      quotaState: q.quotaState,
      cedula: q.cedula,
      q: q.q,
    });
  }

  /** Encuestas hechas por un contacto (detalle del contacto). */
  @Get('by-contact/:recordId')
  byContact(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('recordId', ParseUUIDPipe) recordId: string) {
    return this.quality.contactResponses(tenantId, recordId);
  }

  /** Trae ahora las encuestas de todas las fuentes (la hoja, sin esperar) y vuelve a evaluar la calidad. */
  @Post('sync')
  sync(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.sources.syncNow(tenantId);
  }

  /** Reasigna a mano la ubicación de una encuesta: { lat, lng, reference? }. */
  @Put(':responseId/location')
  setLocation(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string, @Body() body: Record<string, unknown>, @Req() req: any) {
    const u = req.user ?? {};
    return this.quality.setLocation(tenantId, responseId, body ?? {}, { id: u.id ?? u.sub, name: u.name || u.fullName || u.email });
  }
  /** Vuelve a la ubicación de la fuente. */
  @Delete(':responseId/location')
  clearLocation(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string) {
    return this.quality.clearLocation(tenantId, responseId);
  }
  /** Guía para ubicar: encuestas con el mismo valor en `field` (p. ej. el barrio) y el mismo municipio. */
  @Get(':responseId/location/context')
  locationContext(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string, @Query('field') field: string) {
    return this.quality.locationContext(tenantId, responseId, String(field ?? '').slice(0, 200));
  }
  /** Estado final del revisor (cualquier miembro de la cuenta). */
  @Post('review')
  review(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: Record<string, any>, @Req() req: any) {
    const u = req.user ?? {};
    return this.quality.review(tenantId, body ?? {}, { id: u.id ?? u.sub, name: u.name || u.fullName || u.email });
  }
}
