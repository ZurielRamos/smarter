import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { SurveySyncModule } from '../survey-sync/survey-sync.module';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { RecruitmentSegment } from './entities/recruitment-segment.entity';
import { SegmentsService } from './segments.service';
import { QuestionnaireService } from './questionnaire.service';
import { RecruitmentQuestionnaireColumn } from './entities/recruitment-questionnaire-column.entity';
import { Survey } from '../surveys/survey.entity';
import { ProjectController } from './project.controller';
import { ProjectService } from './project.service';
import { ResponseReview } from './review/response-review.entity';
import { ResponseReviewComment } from './review/response-review-comment.entity';
import { ResponseCorrection } from './review/response-correction.entity';
import { ReviewService } from './review/review.service';
import { ReviewController } from './review/review.controller';
import { RecruitmentResponse } from './responses/response.entity';
import { RecruitmentSmarterSync } from './responses/smarter-sync.entity';
import { SmarterSourceService } from './responses/smarter-source.service';
import { ResponseSourcesService } from './responses/response-sources.service';
import { ResponsesController } from './responses/responses.controller';
import { RecruitmentQuota } from './quotas/quota.entity';
import { QuotasService } from './quotas/quotas.service';
import { QuotasController } from './quotas/quotas.controller';
import { RecruitmentSurveyorScore, RecruitmentSurveyorScoreHistory } from './scoring/surveyor-score.entity';
import { ScoringService } from './scoring/scoring.service';
import { NetworkScoreController, ScoringController } from './scoring/scoring.controller';
import { RecruitmentDashboardController } from './dashboard/dashboard.controller';
import { RecruitmentSheetSync } from './sheet/sheet-sync-state.entity';
import { SheetSyncService } from './sheet/sheet-sync.service';
import { SheetSyncWorker } from './sheet/sheet-sync.worker';
import { RecruitmentQualityConfig, RecruitmentQualityCriterion, RecruitmentQualityResult, RecruitmentResponseReview, RecruitmentResponseGeo, RecruitmentResponseLocation } from './quality/quality.entity';
import { QualityService } from './quality/quality.service';
import { QualityController } from './quality/quality.controller';
import { GeoModule } from '../geo/geo.module';
import { ChatsModule } from '../chats/chats.module';
import { RecruitmentValidation, RecruitmentValidationConfig, RecruitmentValidationEvent } from './validation/validation.entity';
import { ValidationService } from './validation/validation.service';
import { ValidationController } from './validation/validation.controller';
import { ValidationWorker } from './validation/validation.worker';
import { User } from '../users/user.entity';
import { CustomField } from '../records/custom-field.entity';
import { CursosModule } from '../cursos/cursos.module';
import { MailModule } from '../mail/mail.module';
import { ProvidersModule } from '../providers/providers.module';
import { PortalMessagesController } from './portal-messages.controller';
import { Inbox } from '../chats/inbox.entity';
import { PortalAccountService } from './portal-account.service';
import { PortalAccountToken, PortalCredential } from './entities/portal-account.entity';
import { RecordsModule } from '../records/records.module';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { PortalApiController } from './portal-api.controller';
import { PortalApiService } from './portal-api.service';

/**
 * Módulo Reclutamiento: cada cuenta con el feature flag `reclutamiento` tiene un
 * proyecto con su configuración general (nombre, descripción, organización, id survey).
 * Tenant se registra aquí porque lo necesita ModuleFeatureGuard.
 */
@Module({
  imports: [TypeOrmModule.forFeature([RecruitmentProject, RecruitmentSegment, RecruitmentQuestionnaireColumn, Survey, Tenant, Organization, ResponseReview, ResponseReviewComment, ResponseCorrection, RecruitmentResponse, RecruitmentSmarterSync, RecruitmentSheetSync, RecruitmentQualityConfig, RecruitmentQualityCriterion, RecruitmentQualityResult, RecruitmentResponseGeo, RecruitmentResponseReview, RecruitmentResponseLocation, RecruitmentQuota, RecruitmentSurveyorScore, RecruitmentSurveyorScoreHistory, RecruitmentValidationConfig, RecruitmentValidation, RecruitmentValidationEvent, User, CustomField, PortalCredential, PortalAccountToken, Inbox]), GeoModule, SurveySyncModule, ChatsModule, RecordsModule, CursosModule, MailModule, ProvidersModule],
  controllers: [ProjectController, ReviewController, QualityController, ResponsesController, QuotasController, ScoringController, NetworkScoreController, RecruitmentDashboardController, ValidationController, PortalApiController, PortalMessagesController],
  providers: [ProjectService, SegmentsService, QuestionnaireService, ReviewService, SheetSyncService, SheetSyncWorker, QualityService, SmarterSourceService, ResponseSourcesService, QuotasService, ScoringService, ValidationService, ValidationWorker, PortalApiService, PortalAccountService, ApiTokenGuard],
})
export class ReclutamientoModule {}
