import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Posición de lectura de los cambios de Survey, por cuenta y entidad.
 * El cursor es el par (`modified`, `id`) del último registro leído, para no perder
 * registros que comparten el mismo segundo.
 */
@Entity('survey_sync_cursors')
export class SurveySyncCursor {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ type: 'varchar', length: 30 })
  entity: string;

  /** Fecha `modified` de Survey en UTC, formato `YYYY-MM-DD HH:MM:SS`. */
  @Column({ type: 'varchar', length: 19, default: '1970-01-01 00:00:00' })
  since: string;

  @Column({ name: 'after_id', type: 'integer', default: 0 })
  afterId: number;

  @Column({ name: 'last_pull_at', type: 'timestamptz', nullable: true })
  lastPullAt: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
