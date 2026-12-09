import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** Scorecard vigente de un encuestador (por cédula) en un proyecto. */
@Entity('recruitment_surveyor_scores')
@Index(['projectId', 'general'])
export class RecruitmentSurveyorScore {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  /** Cédula, solo dígitos. */
  @PrimaryColumn({ type: 'varchar', length: 40 })
  cedula: string;
  /** Contacto del encuestador en la cuenta del proyecto (si existe). */
  @Column({ name: 'record_id', type: 'uuid', nullable: true })
  recordId: string | null;
  @Column({ type: 'integer' })
  total: number;
  @Column({ type: 'integer' })
  valid: number;
  @Column({ type: 'integer' })
  days: number;
  @Column({ type: 'double precision', nullable: true })
  calidad: number | null;
  @Column({ type: 'double precision', nullable: true })
  integridad: number | null;
  @Column({ type: 'double precision', nullable: true })
  productividad: number | null;
  @Column({ type: 'double precision', nullable: true })
  cuotas: number | null;
  @Column({ type: 'double precision', nullable: true })
  general: number | null;
  @Column({ type: 'varchar', length: 30 })
  level: string;
  @Column({ name: 'last_at', type: 'timestamptz', nullable: true })
  lastAt: Date | null;
  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt: Date;
}

/** Evolución diaria del scorecard (una foto por día). */
@Entity('recruitment_surveyor_score_history')
export class RecruitmentSurveyorScoreHistory {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @PrimaryColumn({ type: 'varchar', length: 40 })
  cedula: string;
  @PrimaryColumn({ type: 'date' })
  day: string;
  @Column({ type: 'double precision', nullable: true })
  general: number | null;
  @Column({ type: 'double precision', nullable: true })
  calidad: number | null;
  @Column({ type: 'double precision', nullable: true })
  integridad: number | null;
  @Column({ type: 'double precision', nullable: true })
  productividad: number | null;
  @Column({ type: 'double precision', nullable: true })
  cuotas: number | null;
  @Column({ type: 'integer' })
  total: number;
  @Column({ type: 'varchar', length: 30 })
  level: string;
}
