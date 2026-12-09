import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { SheetSyncService } from './sheet-sync.service';

/** Cada minuto revisa qué copias de hoja tienen más de 15 minutos y las pone al día (de a una, hasta 3 por vuelta). */
@Injectable()
export class SheetSyncWorker {
  private readonly logger = new Logger(SheetSyncWorker.name);
  private busy = false;
  constructor(private readonly sheets: SheetSyncService) {}

  @Interval(60_000)
  async tick() {
    if (this.busy || process.env.SHEET_SYNC_ENABLED === 'false') return;
    this.busy = true;
    try {
      for (const tenantId of (await this.sheets.dueProjects(15)).slice(0, 3)) {
        try {
          const n = await this.sheets.sync(tenantId);
          this.logger.log(`Hoja del proyecto ${tenantId}: ${n} filas`);
        } catch (err) {
          this.logger.warn(`Hoja del proyecto ${tenantId}: ${(err as Error)?.message || err}`);
        }
      }
    } catch (err) {
      this.logger.warn(`Copia de hojas: ${(err as Error)?.message || err}`);
    } finally {
      this.busy = false;
    }
  }
}
