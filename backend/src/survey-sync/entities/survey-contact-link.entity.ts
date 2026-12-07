import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Vínculo entre un encuestador de Survey (`users`, rol encuestador) y su contacto en la base central
 * (cuenta organización). Varios usuarios de Survey con la misma cédula apuntan al mismo contacto.
 */
@Entity('survey_contact_links')
@Index('uq_survey_contact_links_user', ['tenantId', 'surveyUserId'], { unique: true })
@Index(['recordId'])
export class SurveyContactLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Cuenta organización. */
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'survey_user_id', type: 'integer' })
  surveyUserId: number;

  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  /** Hash del último estado leído de Survey (evita reescribir lo que no cambió). */
  @Column({ name: 'survey_sync_hash', type: 'varchar', length: 64, nullable: true })
  surveySyncHash: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
