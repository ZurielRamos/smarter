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

/**
 * Módulo Reclutamiento: cada cuenta con el feature flag `reclutamiento` tiene un
 * proyecto con su configuración general (nombre, descripción, organización, id survey).
 * Tenant se registra aquí porque lo necesita ModuleFeatureGuard.
 */
@Module({
  imports: [TypeOrmModule.forFeature([RecruitmentProject, RecruitmentSegment, RecruitmentQuestionnaireColumn, Survey, Tenant, Organization, ResponseReview, ResponseReviewComment, ResponseCorrection]), SurveySyncModule],
  controllers: [ProjectController, ReviewController],
  providers: [ProjectService, SegmentsService, QuestionnaireService, ReviewService],
})
export class ReclutamientoModule {}
