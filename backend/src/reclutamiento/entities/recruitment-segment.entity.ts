import { Column, CreateDateColumn, DeleteDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** Tipo de contrato al que aplica un segmento (`tipo_contrato` en Survey). */
export const SEGMENT_CONTRACT_TYPES = [0, 1, 2, 3] as const;
export type SegmentContractType = (typeof SEGMENT_CONTRACT_TYPES)[number];

/**
 * Segmento del proyecto (tabla `segmentos` de Survey): la tarifa con la que se liquida.
 *
 * - Con pregunta y respuesta es un segmento «por criterio»: cada encuesta aprobada cuya
 *   respuesta coincide se paga a `value`. Puede tener un segundo criterio (`*_add`).
 * - Sin pregunta es una bonificación.
 * - `affectsSample`: si sus unidades cuentan para la muestra (en Survey, «unidades») o van
 *   como otros conceptos.
 *
 * Las preguntas y respuestas viven en Survey (vienen del cuestionario del Drive); aquí se
 * guardan sus ids y su texto para mostrarlos.
 */
@Entity('recruitment_segments')
@Index(['projectId'])
@Index('uq_recruitment_segments_survey_id', ['surveyId'], { unique: true, where: '"survey_id" IS NOT NULL' })
export class RecruitmentSegment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Cuenta reclutadora dueña del proyecto. */
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  /** Valor por unidad. */
  @Column({ type: 'double precision' })
  value: number;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'question_id', type: 'integer', nullable: true })
  questionId: number | null;

  @Column({ name: 'question_label', type: 'text', nullable: true })
  questionLabel: string | null;

  @Column({ name: 'answer_id', type: 'integer', nullable: true })
  answerId: number | null;

  @Column({ name: 'answer_label', type: 'text', nullable: true })
  answerLabel: string | null;

  @Column({ name: 'question_id_add', type: 'integer', nullable: true })
  questionIdAdd: number | null;

  @Column({ name: 'question_add_label', type: 'text', nullable: true })
  questionAddLabel: string | null;

  @Column({ name: 'answer_id_add', type: 'integer', nullable: true })
  answerIdAdd: number | null;

  @Column({ name: 'answer_add_label', type: 'text', nullable: true })
  answerAddLabel: string | null;

  @Column({ name: 'affects_sample', type: 'boolean', nullable: true })
  affectsSample: boolean | null;

  /** 0 todos, 1 coordinador, 2 encuestador coordinado, 3 encuestador independiente; null sin definir. */
  @Column({ name: 'contract_type', type: 'integer', nullable: true })
  contractType: SegmentContractType | null;

  @Column({ name: 'survey_id', type: 'integer', nullable: true })
  surveyId: number | null;

  @Column({ name: 'survey_sync_hash', type: 'varchar', length: 64, nullable: true })
  surveySyncHash: string | null;

  @Column({ name: 'survey_synced_at', type: 'timestamptz', nullable: true })
  surveySyncedAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @DeleteDateColumn({ name: 'deleted_at' })
  deletedAt: Date | null;
}
