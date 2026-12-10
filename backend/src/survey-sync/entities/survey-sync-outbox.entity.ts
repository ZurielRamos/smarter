import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// «liquidation» solo se lee de Survey (cursor); nunca se envía.
export const OUTBOX_ENTITIES = ['organization', 'project', 'segment', 'contact', 'membership', 'liquidation'] as const;
export type OutboxEntity = (typeof OUTBOX_ENTITIES)[number];
export type OutboxOp = 'upsert' | 'delete';
export type OutboxStatus = 'pending' | 'sent' | 'failed';

/**
 * Cambios de Smarter pendientes de enviar a Survey.
 *
 * La fila solo dice "esta entidad cambió": el contenido se arma al enviar, con el
 * estado más reciente. Por eso hay como máximo una fila `pending` por entidad (índice
 * parcial único) y los cambios seguidos se funden en una sola.
 *
 * Se escribe en la misma transacción que el cambio de negocio, así no se pierde ningún cambio.
 */
/*
 * `tenant_id` es siempre la cuenta organización que sincroniza (también para los proyectos,
 * cuyo `entity_id` es el id de `recruitment_project`).
 */
@Entity('survey_sync_outbox')
@Index('uq_survey_outbox_pending', ['entity', 'entityId'], { unique: true, where: `"status" = 'pending'` })
@Index('idx_survey_outbox_due', ['status', 'availableAt'])
@Index(['tenantId', 'status'])
export class SurveySyncOutbox {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar', length: 30 })
  entity: OutboxEntity;

  @Column({ name: 'entity_id', type: 'uuid' })
  entityId: string;

  @Column({ type: 'varchar', length: 10, default: 'upsert' })
  op: OutboxOp;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status: OutboxStatus;

  /** Sube cada vez que un cambio se funde en esta fila. Permite saber si cambió mientras se enviaba. */
  @Column({ name: 'enqueue_seq', type: 'integer', default: 1 })
  enqueueSeq: number;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  /** No procesar antes de esta fecha (reintentos con espera creciente). */
  @Column({ name: 'available_at', type: 'timestamptz', default: () => 'now()' })
  availableAt: Date;

  /** Reserva temporal de un worker. Si el worker muere, la reserva vence sola. */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @Column({ name: 'last_status_code', type: 'integer', nullable: true })
  lastStatusCode: number | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
