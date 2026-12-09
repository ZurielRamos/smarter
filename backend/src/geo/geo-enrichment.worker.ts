import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { GeoEnrichmentService } from './geo-enrichment.service';

/** Cada 30 s cruza las respuestas con ubicación que falten (en lotes, una sola consulta por lote). */
@Injectable()
export class GeoEnrichmentWorker {
  private readonly logger = new Logger(GeoEnrichmentWorker.name);
  private running = false;
  constructor(private readonly enrichment: GeoEnrichmentService) {}

  @Interval(30_000)
  async tick() {
    if (this.running || process.env.GEO_ENRICHMENT_ENABLED === 'false') return;
    this.running = true;
    try {
      for (let i = 0; i < 5; i++) {
        const n = await this.enrichment.processBatch();
        if (n) this.logger.log(`${n} respuestas cruzadas con las manzanas del DANE`);
        if (n < 200) break;
      }
    } catch (err) {
      this.logger.warn(`Cruce de ubicaciones: ${(err as Error)?.message || err}`);
    } finally {
      this.running = false;
    }
  }
}
