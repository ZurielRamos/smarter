import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectMember } from './entities/project-member.entity';
import { ContactSyncQueue } from './entities/contact-sync-queue.entity';
import { ProjectMemberStatusHistory } from './entities/project-member-status-history.entity';
import { NetworkStatus, NetworkStatusHistory, NetworkStatusOverride } from './entities/network-status.entity';
import { NetworkDashboardService } from './network-dashboard.service';
import { NetworkStatusService } from './network-status.service';
import { ContactNetworkService } from './contact-network.service';
import { NetworkInviteService } from './network-invite.service';
import { ContactNetworkWorker } from './contact-network.worker';
import { ContactNetworkController } from './contact-network.controller';
import { RecordsModule } from '../records/records.module';
import { CampaignsModule } from '../campaigns/campaigns.module';

/**
 * Red de contactos: base central de personas en la organización, contactos locales en las cuentas
 * proyecto y membresías. Interruptor: CONTACT_NETWORK_ENABLED (encendido por defecto).
 */
@Module({
  imports: [TypeOrmModule.forFeature([ProjectMember, ProjectMemberStatusHistory, ContactSyncQueue, NetworkStatus, NetworkStatusOverride, NetworkStatusHistory]), RecordsModule, CampaignsModule],
  controllers: [ContactNetworkController],
  providers: [ContactNetworkService, ContactNetworkWorker, NetworkInviteService, NetworkStatusService, NetworkDashboardService],
  exports: [ContactNetworkService, NetworkStatusService],
})
export class ContactNetworkModule {}
