import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Organization } from '../companies/entities/organization.entity';
import { Tenant } from '../tenants/tenant.entity';
import { SurveySyncCursor } from './entities/survey-sync-cursor.entity';
import { SurveySyncConflict } from './entities/survey-sync-conflict.entity';
import { SurveySyncOutbox } from './entities/survey-sync-outbox.entity';
import { SurveyContactLink } from './entities/survey-contact-link.entity';
import { ContactNetworkModule } from '../contact-network/contact-network.module';
import { OrganizationSyncSubscriber } from './organization-sync.subscriber';
import { ProjectSyncSubscriber } from './project-sync.subscriber';
import { SegmentSyncSubscriber } from './segment-sync.subscriber';
import { RecruitmentSegment } from '../reclutamiento/entities/recruitment-segment.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { SurveySyncController } from './survey-sync.controller';
import { SurveySyncService } from './survey-sync.service';
import { SurveySyncWorker } from './survey-sync.worker';
import { SurveyUserLiquidation } from './entities/survey-user-liquidation.entity';

/**
 * Sincronización de clientes y proyectos con Survey (ver .kiro/specs/survey-sync/design.md).
 * No depende de CompaniesModule: lo usa CompaniesService, no al revés.
 * El interruptor global es SURVEY_SYNC_ENABLED; el marcador por cuenta es `features.surveySync`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Organization, Tenant, RecruitmentProject, RecruitmentSegment, SurveySyncOutbox, SurveySyncCursor, SurveySyncConflict, SurveyContactLink, SurveyUserLiquidation]), ContactNetworkModule],
  controllers: [SurveySyncController],
  providers: [SurveySyncService, SurveySyncWorker, OrganizationSyncSubscriber, ProjectSyncSubscriber, SegmentSyncSubscriber],
  exports: [SurveySyncService],
})
export class SurveySyncModule {}
