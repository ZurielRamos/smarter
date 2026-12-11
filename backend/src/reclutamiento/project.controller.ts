import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../auth/module-feature.guard';
import { TenantAdminGuard } from '../auth/tenant-admin.guard';
import { RequiresFeature } from '../auth/requires-feature.decorator';
import { ProjectService, ProjectSettingsInput } from './project.service';
import { SegmentInput, SegmentsService } from './segments.service';
import { QuestionnaireService } from './questionnaire.service';
import { ReviewService } from './review/review.service';
import { sheetToCsv } from './review/survey-sheet';
import { SheetSyncService } from './sheet/sheet-sync.service';

/** Configuración del proyecto de la cuenta (solo owner/admin con Reclutamiento activo). */
@Controller('reclutamiento/:tenantId/project')
@UseGuards(JwtAuthGuard, TenantAccessGuard, TenantAdminGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class ProjectController {
  constructor(
    private readonly project: ProjectService,
    private readonly segments: SegmentsService,
    private readonly questionnaire: QuestionnaireService,
    private readonly review: ReviewService,
    private readonly sheets: SheetSyncService,
  ) {}

  @Get()
  get(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.project.get(tenantId);
  }

  @Put()
  async save(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: ProjectSettingsInput, @Req() req: any) {
    const before = await this.project.get(tenantId);
    const saved = await this.project.save(tenantId, body ?? {}, !!req.user?.isSuperAdmin);
    // Cambió la hoja o la pestaña: se trae la copia de la hoja (sin esperar).
    if (saved.driveId && saved.sheetIndex && (saved.driveId !== before.driveId || saved.sheetIndex !== before.sheetIndex)) {
      this.sheets.syncInBackground(tenantId);
    }
    return saved;
  }

  /** Clientes de la organización del proyecto, para elegir el cliente. */
  @Get('clients')
  clients(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query('organizationTenantId') organizationTenantId: string | undefined, @Req() req: any) {
    // Solo un superadmin puede elegir la organización, así que solo él puede consultar otra distinta de la guardada.
    return this.project.clients(tenantId, req.user?.isSuperAdmin ? organizationTenantId || undefined : undefined);
  }

  /** Proyectos de Survey para vincular (solo si la organización sincroniza). */
  /** Pestañas de la hoja de Google: ?sheetId= (vacío = la hoja que ya usan los proyectos de Survey). */
  @Get('sheet-tabs')
  sheetTabs(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query('sheetId') sheetId?: string) {
    return this.project.sheetTabs(tenantId, sheetId);
  }

  /** Sincroniza ahora los estados de los contratos desde Survey (menú de Contactos de la cuenta). */
  @Post('survey-contracts/sync')
  syncSurveyContracts(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.project.syncSurveyContracts(tenantId);
  }
  @Get('survey-projects')
  surveyProjects(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.project.surveyProjects(tenantId);
  }

  /** Vincula con un proyecto de Survey; sus datos reemplazan los de este proyecto. */
  @Post('survey-link')
  linkSurveyProject(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { surveyId?: unknown }) {
    return this.project.linkSurveyProject(tenantId, body?.surveyId);
  }

  // ───────────── Cuestionario y columnas de la hoja ─────────────

  @Get('questionnaire')
  getQuestionnaire(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.questionnaire.get(tenantId);
  }

  @Post('questionnaire')
  createQuestionnaire(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.questionnaire.create(tenantId);
  }

  @Put('questionnaire/columns/:letter')
  updateQuestionnaireColumn(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('letter') letter: string, @Body() body: { header?: unknown }) {
    return this.questionnaire.updateColumn(tenantId, letter, body ?? {});
  }

  @Put('questionnaire/municipality')
  setQuestionnaireMunicipality(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { fieldName?: unknown }) {
    return this.questionnaire.setMunicipality(tenantId, body?.fieldName ?? null);
  }

  @Delete('questionnaire/columns/:letter')
  removeQuestionnaireColumn(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('letter') letter: string) {
    return this.questionnaire.removeColumns(tenantId, [letter]);
  }

  /** Criterios de revisión del proyecto (Contenido, Telefónico, Localización); «Estado Final» siempre va. */
  @Put('questionnaire/review-criteria')
  async setReviewCriteria(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { criteria?: unknown }) {
    await this.review.setCriteria(tenantId, body?.criteria);
    return this.questionnaire.get(tenantId);
  }

  /** Hoja para Survey en CSV: preguntas (con correcciones de los revisores) y el bloque de control al final. */
  @Get('questionnaire/survey-sheet.csv')
  async surveySheetCsv(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Res() res: any) {
    const csv = sheetToCsv(await this.review.sheet(tenantId));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="hoja-survey.csv"');
    res.send(csv);
  }

  @Get('questionnaire/sheet')
  compareQuestionnaireSheet(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.questionnaire.compareWithSheet(tenantId);
  }

  @Post('questionnaire/sheet/adopt')
  adoptQuestionnaireSheet(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.questionnaire.adoptSheet(tenantId);
  }

  // ───────────── Segmentos (tarifas de liquidación) ─────────────

  @Get('segments')
  listSegments(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.segments.list(tenantId);
  }

  @Post('segments')
  createSegment(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: SegmentInput) {
    return this.segments.create(tenantId, body ?? {});
  }

  @Put('segments/:id')
  updateSegment(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: SegmentInput) {
    return this.segments.update(tenantId, id, body ?? {});
  }

  @Delete('segments/:id')
  removeSegment(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.segments.remove(tenantId, id);
  }

  /** Preguntas del cuestionario del proyecto en Survey (para los criterios). */
  @Get('survey-questions')
  surveyQuestions(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.segments.questions(tenantId);
  }

  @Get('survey-answers')
  surveyAnswers(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Query('questionId') questionId: string) {
    return this.segments.answers(tenantId, questionId);
  }

  @Get('faq')
  getFaq(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.project.getFaq(tenantId);
  }

  @Put('faq')
  saveFaq(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { items?: unknown }) {
    return this.project.saveFaq(tenantId, body ?? {});
  }

  @Get('landing')
  async getLanding(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return { landing: await this.project.getLanding(tenantId) };
  }

  @Put('landing')
  async saveLanding(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: unknown) {
    return { landing: await this.project.saveLanding(tenantId, body) };
  }

  /** Sube una imagen de la landing (`logo`, `hero`, `background` o `about`) y devuelve su URL. */
  @Post('landing/images/:slot')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  uploadLandingImage(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('slot') slot: string, @UploadedFile() file: any) {
    return this.project.uploadLandingImage(tenantId, slot, file);
  }
}
