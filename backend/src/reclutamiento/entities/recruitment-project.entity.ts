import type { FaqItem, LandingConfig } from '../landing';
import type { PortalInfo } from '../portal';
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/**
 * Proyecto de una cuenta de reclutamiento. Cada cuenta tiene un solo proyecto
 * (la fila se crea la primera vez que se guarda algo del proyecto). La organización a la que
 * pertenece la cuenta es otra cuenta marcada como `isOrganization`.
 *
 * `surveyId` es el id del proyecto en Survey. Cuando la organización sincroniza con Survey
 * lo escribe la sincronización (survey-sync); si no, solo se almacena.
 * Los campos del bloque «Survey» son los de la tabla `proyectos` de Survey (ver
 * .kiro/specs/survey-sync/design.md). Los marcados como «solo lectura» los calcula Survey.
 * La cuenta no lleva clave foránea, igual que el resto de módulos.
 */
@Entity('recruitment_project')
@Index('uq_recruitment_project_tenant', ['tenantId'], { unique: true })
@Index('uq_recruitment_project_survey_id', ['surveyId'], { unique: true, where: '"survey_id" IS NOT NULL' })
export class RecruitmentProject {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar', length: 120, default: '' })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Cuenta Organización a la que pertenece este proyecto. Por ahora solo se guarda. */
  @Column({ name: 'organization_tenant_id', type: 'uuid', nullable: true })
  organizationTenantId: string | null;

  @Column({ name: 'survey_id', type: 'integer', nullable: true })
  surveyId: number | null;

  /** Encuesta de Smarter que es el cuestionario del proyecto (columnas de la hoja de respuestas). */
  @Column({ name: 'questionnaire_survey_id', type: 'uuid', nullable: true })
  questionnaireSurveyId: string | null;

  // ───────────── Survey (`proyectos`) ─────────────

  /** Cliente del proyecto: empresa de tipo `client` de la cuenta organización. */
  @Column({ name: 'client_organization_id', type: 'uuid', nullable: true })
  clientOrganizationId: string | null;

  /** Muestra (`muestra`). */
  @Column({ type: 'double precision', nullable: true })
  sample: number | null;

  /** Muestra restante (`muestra_restante`). Solo lectura: la descuenta Survey al liquidar. */
  @Column({ name: 'sample_remaining', type: 'double precision', nullable: true })
  sampleRemaining: number | null;

  /** Campo cerrado (`campo_cerrado`) y fecha de cierre (`fecha_cierre_campo`). */
  @Column({ name: 'field_closed', type: 'boolean', default: false })
  fieldClosed: boolean;

  @Column({ name: 'field_closed_at', type: 'timestamptz', nullable: true })
  fieldClosedAt: Date | null;

  /** Estado en Survey (`estado`): 0 inhabilitado, 1 habilitado, 2 sin segmentos. */
  @Column({ name: 'survey_status', type: 'integer', default: 1 })
  surveyStatus: number;

  /** ¿Tiene valor de coordinación? (`tiene_coordinacion`). Null = sin definir. */
  @Column({ name: 'has_coordination', type: 'boolean', nullable: true })
  hasCoordination: boolean | null;

  @Column({ name: 'coordination_value', type: 'varchar', length: 255, nullable: true })
  coordinationValue: string | null;

  @Column({ name: 'coordination_description', type: 'text', nullable: true })
  coordinationDescription: string | null;

  /** Versión del paz y salvo (`configuracion_id`): 1 Strategee LLC, 2 Research Control. */
  @Column({ name: 'settlement_config_id', type: 'integer', nullable: true })
  settlementConfigId: number | null;

  /** Contratos en HTML: encuestador independiente, encuestador coordinado y coordinador. */
  @Column({ name: 'contract_independent', type: 'text', nullable: true })
  contractIndependent: string | null;

  @Column({ name: 'contract_coordinated', type: 'text', nullable: true })
  contractCoordinated: string | null;

  @Column({ name: 'contract_coordinator', type: 'text', nullable: true })
  contractCoordinator: string | null;

  /** Correo de bienvenida en HTML (`email_welcome`). */
  @Column({ name: 'welcome_email', type: 'text', nullable: true })
  welcomeEmail: string | null;

  /** Precios del encuestador independiente y coordinado, y bonos (texto libre). */
  @Column({ name: 'prices_independent', type: 'text', nullable: true })
  pricesIndependent: string | null;

  @Column({ name: 'prices_coordinated', type: 'text', nullable: true })
  pricesCoordinated: string | null;

  @Column({ type: 'text', nullable: true })
  bonuses: string | null;

  /** Hoja de Google Drive del proyecto (`id_drive`) y pestaña (`sheet_index`). */
  @Column({ name: 'drive_id', type: 'varchar', length: 255, nullable: true })
  driveId: string | null;

  @Column({ name: 'sheet_index', type: 'varchar', length: 255, nullable: true })
  sheetIndex: string | null;

  /** WhatsApp del proyecto: país ISO y número sin indicativo. */
  @Column({ name: 'whatsapp_country', type: 'varchar', length: 2, nullable: true })
  whatsappCountry: string | null;

  @Column({ name: 'whatsapp_number', type: 'varchar', length: 20, nullable: true })
  whatsappNumber: string | null;

  /** Solo lectura: funcionalidad de contratos (`contrato_version`) y versión del proyecto (`version`). */
  @Column({ name: 'contract_version', type: 'integer', nullable: true })
  contractVersion: number | null;

  @Column({ name: 'survey_version', type: 'integer', nullable: true })
  surveyVersion: number | null;

  /** Hash del último estado común con Survey (evita reenviar el eco de un cambio). */
  @Column({ name: 'survey_sync_hash', type: 'varchar', length: 64, nullable: true })
  surveySyncHash: string | null;

  @Column({ name: 'survey_synced_at', type: 'timestamptz', nullable: true })
  surveySyncedAt: Date | null;

  /** Preguntas frecuentes del proyecto, en orden. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  faq: FaqItem[];

  /**
   * Criterios de revisión que el proyecto usa (Contenido, Telefónico, Localización). Van en la hoja de Survey
   * antes de «Estado Final», que siempre está y es la última columna.
   */
  @Column({ name: 'review_criteria', type: 'jsonb', default: () => "'[]'" })
  reviewCriteria: string[];

  /** Landing del proyecto; nula hasta que se guarda por primera vez (se usan los valores por defecto). */
  @Column({ type: 'jsonb', nullable: true })
  landing: LandingConfig | null;
  /** Ficha pública del estudio para el portal de estudios (solo en Smarter; no va a Survey). */
  @Column({ type: 'jsonb', nullable: true })
  portal: PortalInfo | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
