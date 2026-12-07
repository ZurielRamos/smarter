import { Injectable, Logger } from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { ContactNetworkService } from './contact-network.service';

/** Procesa la cola de cambios de contactos cada pocos segundos. */
@Injectable()
export class ContactNetworkWorker {
  private readonly logger = new Logger(ContactNetworkWorker.name);
  private running = false;

  constructor(private readonly network: ContactNetworkService) {}

  @Interval(3_000)
  async tick() {
    if (this.running || !this.network.enabled) return;
    this.running = true;
    try {
      for (let i = 0; i < 20 && (await this.network.processQueue()) > 0; i++);
    } catch (err) {
      this.logger.error(`Red de contactos: ${(err as Error)?.message || err}`);
    } finally {
      this.running = false;
    }
  }

  /** Una vez al día (3 a. m.): membresías de proyectos habilitados y datos de proyectos inhabilitados. */
  @Cron('0 3 * * *')
  async daily() {
    if (!this.network.enabled) return;
    try {
      const r = await this.network.dailyMaintenance();
      this.logger.log(`Red de contactos (diaria): ${r.materialized} contacto(s) de proyecto creados o ligados, ${r.refreshed} actualizados en proyectos inhabilitados`);
    } catch (err) {
      this.logger.error(`Red de contactos (diaria): ${(err as Error)?.message || err}`);
    }
  }
}
