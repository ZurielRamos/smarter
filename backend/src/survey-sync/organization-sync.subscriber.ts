import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { Organization } from '../companies/entities/organization.entity';
import { SurveySyncService } from './survey-sync.service';

/**
 * Encola en el outbox cada alta y cambio de una empresa, en la misma transacción que
 * el cambio. Así cubre la creación manual, la importación masiva y la migración desde
 * contactos sin tocar cada una. Las eliminaciones las encola `CompaniesService.remove`.
 *
 * Solo reacciona a entidades completas (las que llegan de `save`). Un `update()` por
 * query builder trae solo los campos modificados y se ignora: así la propia sincronización,
 * que escribe con `update()`, no se reencola.
 */
@Injectable()
export class OrganizationSyncSubscriber implements EntitySubscriberInterface<Organization> {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly sync: SurveySyncService,
  ) {
    dataSource.subscribers.push(this);
  }

  listenTo() {
    return Organization;
  }

  async afterInsert(event: InsertEvent<Organization>) {
    await this.handle(event);
  }

  async afterUpdate(event: UpdateEvent<Organization>) {
    await this.handle(event);
  }

  private async handle(event: InsertEvent<Organization> | UpdateEvent<Organization>) {
    const org = event.entity as Organization | undefined;
    if (!org?.id || !org.tenantId || !org.type) return;
    await this.sync.enqueueOrganization(event.manager, org);
  }
}
