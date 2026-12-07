import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { ReviewService, type ReviewActor } from './review.service';
/**
 * Revisión de las respuestas del cuestionario del proyecto. La puede hacer cualquier miembro de la cuenta
 * (los revisores); los criterios del proyecto los configura owner/admin en la ficha del cuestionario.
 */
@Controller('reclutamiento/:tenantId/responses/:responseId/review')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class ReviewController {
  constructor(private readonly reviews: ReviewService) {}

  private actor(req: any): ReviewActor {
    return { id: req.user?.id ?? null, name: req.user?.name ?? req.user?.email ?? null };
  }

  @Get()
  get(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string) {
    return this.reviews.get(tenantId, responseId);
  }

  /** Estado final y criterios. */
  @Put()
  set(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string, @Body() body: { finalStatus?: unknown; criteria?: unknown }, @Req() req: any) {
    return this.reviews.setReview(tenantId, responseId, body ?? {}, this.actor(req));
  }

  @Post('comments')
  comment(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string, @Body() body: { body?: unknown }, @Req() req: any) {
    return this.reviews.addComment(tenantId, responseId, body?.body, this.actor(req));
  }

  /** Corrige la respuesta de una pregunta (se conserva la original). */
  @Post('corrections')
  correct(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('responseId', ParseUUIDPipe) responseId: string, @Body() body: { fieldName?: unknown; value?: unknown; reason?: unknown }, @Req() req: any) {
    return this.reviews.correct(tenantId, responseId, body ?? {}, this.actor(req));
  }

  @Post('corrections/:correctionId/revert')
  revert(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('correctionId', ParseUUIDPipe) correctionId: string, @Req() req: any) {
    return this.reviews.revertCorrection(tenantId, correctionId, this.actor(req));
  }
}
