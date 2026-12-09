import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/user.entity';
import { ApiGeoController, GeoController } from './geo.controller';
import { GeoService } from './geo.service';
import { GeoEnrichmentService } from './geo-enrichment.service';
import { GeoEnrichmentWorker } from './geo-enrichment.worker';

/** Manzanas del DANE (tabla general geo.dane_manzanas) para validar ubicaciones desde cualquier cuenta. */
@Module({
  // User: lo usa ApiTokenGuard (token de API en x-api-token).
  imports: [TypeOrmModule.forFeature([User])],
  controllers: [GeoController, ApiGeoController],
  providers: [GeoService, GeoEnrichmentService, GeoEnrichmentWorker],
  exports: [GeoService, GeoEnrichmentService],
})
export class GeoModule {}
