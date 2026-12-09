import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { QualityService } from '../quality/quality.service';
import { SheetSyncService } from '../sheet/sheet-sync.service';
import { SmarterSourceService } from './smarter-source.service';

/**
 * Orquesta las fuentes de encuestas del proyecto. La hoja tiene su propio ciclo (cada 15 min, SheetSyncWorker);
 * el cuestionario de Smarter se revisa cada minuto y solo se copia si sus respuestas cambiaron.
 */
@Injectable()
export class ResponseSourcesService {
  private readonly logger = new Logger(ResponseSourcesService.name);
  private busy = false;

  constructor(
    private readonly sheets: SheetSyncService,
    private readonly smarter: SmarterSourceService,
    private readonly quality: QualityService,
  ) {}

  /** Sincroniza todas las fuentes del proyecto; la hoja en segundo plano (evalúa al terminar). */
  async syncNow(tenantId: string) {
    this.sheets.syncInBackground(tenantId);
    const changed = await this.smarter.sync(tenantId);
    if (changed) this.quality.evaluateInBackground(tenantId);
    return { smarterChanged: changed };
  }

  @Interval(60_000)
  async tick() {
    if (this.busy || process.env.RESPONSE_SOURCES_ENABLED === 'false') return;
    this.busy = true;
    try {
      for (const tenantId of (await this.smarter.dueProjects()).slice(0, 5)) {
        try {
          const n = await this.smarter.sync(tenantId);
          if (n) {
            this.logger.log(`Cuestionario del proyecto ${tenantId}: ${n} encuestas cambiaron`);
            this.quality.evaluateInBackground(tenantId);
          }
        } catch (err) {
          this.logger.warn(`Cuestionario del proyecto ${tenantId}: ${(err as Error)?.message || err}`);
        }
      }
    } catch (err) {
      this.logger.warn(`Fuentes de encuestas: ${(err as Error)?.message || err}`);
    } finally {
      this.busy = false;
    }
  }
}
