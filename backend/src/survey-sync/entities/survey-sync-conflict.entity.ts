import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type ConflictCode =
  | 'DUPLICATE_NAME'
  | 'DUPLICATE_DOCUMENT'
  | 'INVALID_DATA'
  | 'LOCAL_WINS'
  | 'REMOTE_WINS'
  | 'DELETED_LOCALLY';

/** Diferencias entre Smarter y Survey que la sincronización no pudo resolver sola, o que resolvió y conviene revisar. */
@Entity('survey_sync_conflicts')
@Index(['tenantId', 'resolved', 'createdAt'])
export class SurveySyncConflict {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar', length: 30 })
  entity: string;

  @Column({ name: 'entity_id', type: 'uuid', nullable: true })
  entityId: string | null;

  @Column({ name: 'survey_id', type: 'integer', nullable: true })
  surveyId: number | null;

  @Column({ type: 'varchar', length: 30 })
  code: ConflictCode;

  @Column({ type: 'text' })
  message: string;

  /** Valores de ambos lados al momento del conflicto. */
  @Column({ type: 'jsonb', nullable: true })
  details: Record<string, unknown> | null;

  @Column({ type: 'boolean', default: false })
  resolved: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
