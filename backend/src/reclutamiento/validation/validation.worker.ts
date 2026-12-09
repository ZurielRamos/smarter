import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ValidationService } from './validation.service';

/** Cada minuto: selección automática, envíos en horario y escalamiento de la validación telefónica. */
@Injectable()
export class ValidationWorker {
  private readonly logger = new Logger(ValidationWorker.name);
  private running = false;
  constructor(private readonly validation: ValidationService) {}
  @Interval(60_000)
  async tick() {
    if (this.running || process.env.RECRUITMENT_VALIDATION_ENABLED === 'false') return;
    this.running = true;
    try {
      await this.validation.tick();
    } catch (err) {
      this.logger.warn(`Validación telefónica: ${(err as Error)?.message || err}`);
    } finally {
      this.running = false;
    }
  }
}
