import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
/**
 * Corrección de un revisor a la respuesta de una pregunta. La respuesta original no se modifica: aquí se
 * guarda el valor original y el corregido. Vale la última corrección sin revertir de cada pregunta.
 */
@Entity('response_corrections')
@Index(['responseId', 'fieldName', 'createdAt'])
export class ResponseCorrection {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ name: 'response_id', type: 'uuid' })
  responseId: string;
  /** Nombre del campo de la pregunta en el cuestionario. */
  @Column({ name: 'field_name', type: 'varchar', length: 100 })
  fieldName: string;
  @Column({ name: 'original_value', type: 'jsonb', nullable: true })
  originalValue: unknown;
  @Column({ name: 'corrected_value', type: 'jsonb', nullable: true })
  correctedValue: unknown;
  @Column({ type: 'text', nullable: true })
  reason: string | null;
  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;
  @Column({ name: 'author_name', type: 'varchar', length: 150, nullable: true })
  authorName: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @Column({ name: 'reverted_at', type: 'timestamptz', nullable: true })
  revertedAt: Date | null;
  @Column({ name: 'reverted_by_name', type: 'varchar', length: 150, nullable: true })
  revertedByName: string | null;
}
