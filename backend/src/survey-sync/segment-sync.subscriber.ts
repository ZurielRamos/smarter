import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { RecruitmentSegment } from '../reclutamiento/entities/recruitment-segment.entity';
import { SurveySyncService } from './survey-sync.service';

/** Encola altas y cambios de segmentos (los borrados los encola SegmentsService). Ignora escrituras parciales. */
@Injectable()
export class SegmentSyncSubscriber implements EntitySubscriberInterface<RecruitmentSegment> {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly sync: SurveySyncService,
  ) {
    dataSource.subscribers.push(this);
  }

  listenTo() {
    return RecruitmentSegment;
  }

  async afterInsert(event: InsertEvent<RecruitmentSegment>) {
    await this.handle(event.entity, event);
  }

  async afterUpdate(event: UpdateEvent<RecruitmentSegment>) {
    await this.handle(event.entity as RecruitmentSegment | undefined, event);
  }

  private async handle(seg: RecruitmentSegment | undefined, event: InsertEvent<RecruitmentSegment> | UpdateEvent<RecruitmentSegment>) {
    if (!seg?.id || !seg.projectId || seg.name === undefined || seg.deletedAt) return;
    await this.sync.segments.enqueueSegment(event.manager, seg);
  }
}
