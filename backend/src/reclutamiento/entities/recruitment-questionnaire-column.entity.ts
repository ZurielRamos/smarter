import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Qué guarda cada columna de la hoja del proyecto:
 * - response_id / started_at: las llena el sistema (A «ID de respuesta», B «Respuesta iniciada»).
 * - surveyor: la cédula del encuestador (F), que sale del contacto encuestador de la respuesta.
 * - question: una pregunta del cuestionario (`fieldName` es el nombre del campo en el flowJson). La M es la
 *   pregunta que se elija como municipio.
 * - review: columnas de revisión y «Estado Final»; las escriben los revisores, no se preguntan.
 * - other: columna que existe en la hoja y que Smarter no llena.
 */
export const QUESTIONNAIRE_COLUMN_KINDS = ['response_id', 'started_at', 'surveyor', 'question', 'review', 'other'] as const;
export type QuestionnaireColumnKind = (typeof QUESTIONNAIRE_COLUMN_KINDS)[number];

/**
 * Columna del formato de Survey (adaptador del cuestionario). El formulario de Smarter es libre; esta
 * tabla es la traducción a la hoja de Survey. La letra es permanente: Survey importa por letra
 * y los segmentos por criterio apuntan a ella. Las columnas nunca se borran ni se mueven.
 * `header` es el texto exacto de la cabecera en la hoja (puede diferir de la etiqueta corta de
 * la pregunta, que en WhatsApp admite 20 caracteres).
 */
@Entity('recruitment_questionnaire_columns')
@Index('uq_questionnaire_column_letter', ['projectId', 'letter'], { unique: true })
@Index('uq_questionnaire_column_field', ['projectId', 'fieldName'], { unique: true, where: '"field_name" IS NOT NULL' })
export class RecruitmentQuestionnaireColumn {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  /** Letra de la columna (A, B, …, AA). */
  @Column({ type: 'varchar', length: 3 })
  letter: string;

  @Column({ type: 'text' })
  header: string;

  @Column({ type: 'varchar', length: 20 })
  kind: QuestionnaireColumnKind;

  @Column({ name: 'field_name', type: 'varchar', length: 100, nullable: true })
  fieldName: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
