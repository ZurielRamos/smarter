import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Estado de la fuente «cuestionario Smarter» de un proyecto. */
@Entity('recruitment_smarter_sync')
export class RecruitmentSmarterSync {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ name: 'survey_id', type: 'uuid' })
  surveyId: string;
  @Column({ type: 'integer', default: 0 })
  rows: number;
  /** Última modificación de respuestas vista (para saber si hay cambios). */
  @Column({ name: 'last_change_at', type: 'timestamptz', nullable: true })
  lastChangeAt: Date | null;
  @Column({ name: 'synced_at', type: 'timestamptz', nullable: true })
  syncedAt: Date | null;
}
