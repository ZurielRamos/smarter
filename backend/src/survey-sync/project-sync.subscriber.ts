import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { SurveySyncService } from './survey-sync.service';

/**
 * Encola en el outbox cada cambio del proyecto de una cuenta reclutadora, en la misma
 * transacción. Como el de empresas, ignora las escrituras parciales (`update()`), que son las
 * que hace la propia sincronización, y las que no cambian nada que Survey tenga (hash igual),
 * como guardar las preguntas frecuentes o la landing.
 */
@Injectable()
export class ProjectSyncSubscriber implements EntitySubscriberInterface<RecruitmentProject> {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly sync: SurveySyncService,
  ) {
    dataSource.subscribers.push(this);
  }

  listenTo() {
    return RecruitmentProject;
  }

  async afterInsert(event: InsertEvent<RecruitmentProject>) {
    await this.handle(event.entity, event);
  }

  async afterUpdate(event: UpdateEvent<RecruitmentProject>) {
    await this.handle(event.entity as RecruitmentProject | undefined, event);
  }

  private async handle(project: RecruitmentProject | undefined, event: InsertEvent<RecruitmentProject> | UpdateEvent<RecruitmentProject>) {
    if (!project?.id || !project.tenantId || project.name === undefined) return;
    await this.sync.projects.enqueueProject(event.manager, project);
  }
}
