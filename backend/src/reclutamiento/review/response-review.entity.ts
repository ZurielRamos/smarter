import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { CriterionState, FinalStatus, ReviewCriterion } from './review.constants';
/**
 * Revisión de una respuesta del cuestionario del proyecto: estado final y criterios. La respuesta no se
 * toca (las correcciones van en `response_corrections`). Una fila por respuesta.
 */
@Entity('response_reviews')
@Index('uq_response_review_response', ['responseId'], { unique: true })
@Index(['projectId'])
export class ResponseReview {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ name: 'response_id', type: 'uuid' })
  responseId: string;
  @Column({ name: 'final_status', type: 'varchar', length: 20, nullable: true })
  finalStatus: FinalStatus | null;
  /** Por criterio: observación del revisor y su estado. */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  criteria: Partial<Record<ReviewCriterion, { observation?: string | null; state?: CriterionState | null }>>;
  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string | null;
  @Column({ name: 'reviewed_by_name', type: 'varchar', length: 150, nullable: true })
  reviewedByName: string | null;
  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;
  /** Liquidada en Survey: ya no se edita (Survey tampoco la cambia). */
  @Column({ type: 'boolean', default: false })
  locked: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
