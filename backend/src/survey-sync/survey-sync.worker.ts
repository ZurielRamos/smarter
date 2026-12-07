import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { SurveySyncService } from './survey-sync.service';
import { ContactNetworkService } from '../contact-network/contact-network.service';

const PUSH_EVERY_MS = 5_000;
/** La lectura de Survey se adapta: 1 minuto tras leer cambios; si no hay, el doble cada vez hasta 10 minutos. */
export const PULL_MIN_MS = 60_000;
export const PULL_MAX_MS = 600_000;
/** Cada cuánto se revisa si ya toca leer (sin consultas: solo compara la hora). */
const PULL_TICK_MS = 15_000;
/** Siguiente espera según lo que trajo la última lectura. */
export function nextPullDelay(current: number, changes: number): number {
  return changes > 0 ? PULL_MIN_MS : Math.min(PULL_MAX_MS, current * 2);
}

/** Envía los cambios pendientes a Survey y consulta los cambios de Survey. Sin efecto si la sincronización está apagada. */
@Injectable()
export class SurveySyncWorker {
  private readonly logger = new Logger(SurveySyncWorker.name);
  private pushing = false;
  private pulling = false;
  private pullDelay = PULL_MIN_MS;
  private nextPullAt = 0;

  constructor(
    private readonly sync: SurveySyncService,
    @Optional() network?: ContactNetworkService,
  ) {
    // Un contacto recién ligado a un usuario de Survey: se lee Survey ya, para traer su vinculación y su contrato.
    network?.onSurveyLink(() => this.requestPull());
  }
  /** Adelanta la próxima lectura de Survey (en el siguiente ciclo de revisión, como máximo 15 s). */
  requestPull() {
    this.pullDelay = PULL_MIN_MS;
    this.nextPullAt = 0;
  }

  @Interval(PUSH_EVERY_MS)
  async push(): Promise<void> {
    if (this.pushing || !this.sync.globalEnabled) return;
    this.pushing = true;
    try {
      // Varias vueltas seguidas mientras haya trabajo, para no esperar 5 s entre lotes.
      for (let i = 0; i < 10 && (await this.sync.processOutbox()) > 0; i++);
    } catch (err) {
      this.logger.error(`Envío a Survey: ${(err as Error)?.message || err}`);
    } finally {
      this.pushing = false;
    }
  }

  @Interval(PULL_TICK_MS)
  async pull(): Promise<void> {
    if (this.pulling || Date.now() < this.nextPullAt || !this.sync.globalEnabled) return;
    this.pulling = true;
    let changes = 0;
    try {
      for (const tenantId of await this.sync.syncedTenantIds()) {
        if (this.sync.isBackfilling(tenantId)) continue;
        changes += await this.sync.pullTenant(tenantId);
      }
    } catch (err) {
      this.logger.error(`Lectura de Survey: ${(err as Error)?.message || err}`);
    } finally {
      this.pullDelay = nextPullDelay(this.pullDelay, changes);
      this.nextPullAt = Date.now() + this.pullDelay;
      this.pulling = false;
    }
  }
}
