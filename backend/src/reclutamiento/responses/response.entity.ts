import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { ResponseSource } from './response-sources';

/**
 * Encuesta del proyecto, venga de donde venga (hoja de Google, cuestionario de Smarter…). Cada fuente es una
 * entrada de datos independiente: la encuesta se identifica por `sourceKey` dentro de su fuente. `values` va por
 * clave de campo de la fuente (ver response-sources). Una encuesta que desaparece de su fuente queda con `removedAt`.
 */
@Entity('recruitment_responses')
@Index('uq_recruitment_response_key', ['projectId', 'source', 'sourceKey'], { unique: true })
@Index(['projectId', 'source', 'rowNumber'])
@Index(['surveyorDoc'])
export class RecruitmentResponse {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 20 })
  source: ResponseSource;
  /** Id en la fuente: «Unique ID» / «ID de respuesta» o «fila:<n>» en la hoja; id de la respuesta en Smarter. */
  @Column({ name: 'source_key', type: 'varchar', length: 200 })
  sourceKey: string;
  /** Número de fila en la hoja (solo fuente hoja). */
  @Column({ name: 'row_number', type: 'integer', nullable: true })
  rowNumber: number | null;
  /** Respuestas por clave de campo, como texto. */
  @Column({ type: 'jsonb' })
  values: Record<string, string>;
  @Column({ type: 'varchar', length: 64 })
  hash: string;
  /** Cédula del encuestador (solo dígitos) y fecha de la encuesta, leídas con la asignación de la calidad. */
  @Column({ name: 'surveyor_doc', type: 'varchar', length: 40, nullable: true })
  surveyorDoc: string | null;
  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;
  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
