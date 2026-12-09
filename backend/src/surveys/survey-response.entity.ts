import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { Survey } from './survey.entity';

/**
 * Respuesta a una encuesta, independientemente del canal.
 *
 * Se crea tanto cuando alguien completa la encuesta por el enlace público web
 * como cuando responde el Flow de WhatsApp (si la encuesta se publicó en Meta).
 * `channel` distingue el origen y `responseData` guarda los valores por nombre
 * de campo (las mismas claves que el flowJson), de modo que las analíticas
 * agregan ambos canales de forma homogénea.
 */
@Entity('survey_responses')
@Index(['tenantId'])
@Index(['surveyId'])
@Index(['surveyId', 'createdAt'])
export class SurveyResponse {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  @Column({ name: 'survey_id', type: 'uuid' })
  surveyId: string;

  @ManyToOne(() => Survey, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'survey_id' })
  survey: Survey;

  // web | whatsapp | api
  @Column({ type: 'varchar', length: 20, default: 'web' })
  channel: string;

  // completed | partial
  @Column({ type: 'varchar', length: 20, default: 'completed' })
  status: string;

  // Valores de la respuesta: { nombre_campo: valor }. Mismas claves que el
  // flowJson de la encuesta.
  @Column({ name: 'response_data', type: 'jsonb', default: () => "'{}'" })
  responseData: Record<string, any>;

  // Identificador opcional de quien responde (teléfono de WhatsApp, email del
  // formulario web, etc.) para trazabilidad.
  @Column({ name: 'respondent_identifier', type: 'varchar', nullable: true })
  respondentIdentifier: string | null;

  // Contacto del CRM al que se atribuyó la respuesta (si hubo mapeo/match).
  @Column({ name: 'record_id', type: 'uuid', nullable: true })
  recordId: string | null;

  /**
   * Agente al que se atribuye esta respuesta, resuelto a partir del enlace por
   * agente usado para responder (modelo de enlaces por agente). Null si se
   * respondió por el enlace general.
   */
  @Column({ name: 'attributed_user_id', type: 'uuid', nullable: true })
  attributedUserId: string | null;

  // ── Trabajo de campo (encuestas de un estudio, respondidas desde el portal) ──
  /** Encuestador (perfil de la cuenta reclutadora) que hizo la encuesta. */
  @Column({ name: 'profile_id', type: 'uuid', nullable: true })
  profileId: string | null;

  /** Asignación del estudio al socio (`project_studies.id`). */
  @Column({ name: 'study_link_id', type: 'uuid', nullable: true })
  studyLinkId: string | null;

  /** Lote y fila (posición en `study_batches.rows`) a los que cuenta la encuesta. */
  @Index()
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId: string | null;

  @Column({ name: 'batch_row', type: 'integer', nullable: true })
  batchRow: number | null;

  /**
   * Revisión en dos etapas (solo respuestas de trabajo de campo): primero la
   * reclutadora y luego el cliente. Nulo en las demás encuestas.
   *  pending_recruiter → pending_client → approved, o rejected en cualquiera.
   */
  @Index()
  @Column({ name: 'review_status', type: 'varchar', length: 20, nullable: true })
  reviewStatus: 'pending_recruiter' | 'pending_client' | 'approved' | 'rejected' | null;

  /** Quién rechazó: la reclutadora o el cliente. */
  @Column({ name: 'rejected_by', type: 'varchar', length: 10, nullable: true })
  rejectedBy: 'recruiter' | 'client' | null;

  @Column({ name: 'reject_reason', type: 'text', nullable: true })
  rejectReason: string | null;

  @Column({ name: 'recruiter_reviewed_by', type: 'uuid', nullable: true })
  recruiterReviewedBy: string | null;

  @Column({ name: 'recruiter_reviewed_at', type: 'timestamptz', nullable: true })
  recruiterReviewedAt: Date | null;

  @Column({ name: 'client_reviewed_by', type: 'uuid', nullable: true })
  clientReviewedBy: string | null;

  @Column({ name: 'client_reviewed_at', type: 'timestamptz', nullable: true })
  clientReviewedAt: Date | null;

  // ── Ubicación cruzada con las manzanas del DANE (solo respuestas con geolocalización; ver geo/geo-enrichment.worker.ts) ──
  /** exacto | cercano_50m | sin_cobertura | error. Null = aún no se ha cruzado (o la respuesta no tiene ubicación). */
  @Index()
  @Column({ name: 'geo_match', type: 'varchar', length: 20, nullable: true })
  geoMatch: 'exacto' | 'cercano_50m' | 'sin_cobertura' | 'error' | null;
  /** Distancia en metros del punto a la manzana (0 si cae dentro). */
  @Column({ name: 'geo_distancia_m', type: 'numeric', precision: 7, scale: 1, nullable: true })
  geoDistanciaM: string | null;
  /** La precisión del GPS supera 50 m: la manzana puede no ser la correcta. */
  @Column({ name: 'geo_precision_baja', type: 'boolean', nullable: true })
  geoPrecisionBaja: boolean | null;
  @Column({ name: 'geo_manzana', type: 'varchar', length: 22, nullable: true })
  geoManzana: string | null;
  @Column({ name: 'geo_departamento', type: 'varchar', length: 2, nullable: true })
  geoDepartamento: string | null;
  @Column({ name: 'geo_departamento_nombre', type: 'varchar', length: 80, nullable: true })
  geoDepartamentoNombre: string | null;
  @Column({ name: 'geo_municipio', type: 'varchar', length: 5, nullable: true })
  geoMunicipio: string | null;
  @Column({ name: 'geo_municipio_nombre', type: 'varchar', length: 80, nullable: true })
  geoMunicipioNombre: string | null;
  /** cabecera | centro_poblado | resto */
  @Column({ name: 'geo_clase', type: 'varchar', length: 20, nullable: true })
  geoClase: string | null;
  /** Localidad, comuna o corregimiento (solo donde el DANE la registra). */
  @Column({ name: 'geo_comuna', type: 'varchar', length: 80, nullable: true })
  geoComuna: string | null;
  /** Estrato (1–6) con más viviendas en la manzana y el % de viviendas que tiene. */
  @Index()
  @Column({ name: 'geo_estrato', type: 'smallint', nullable: true })
  geoEstrato: number | null;
  @Column({ name: 'geo_estrato_pct', type: 'numeric', precision: 5, scale: 1, nullable: true })
  geoEstratoPct: string | null;
  @Column({ name: 'geo_viviendas', type: 'integer', nullable: true })
  geoViviendas: number | null;
  @Column({ name: 'geo_hogares', type: 'integer', nullable: true })
  geoHogares: number | null;
  @Column({ name: 'geo_personas', type: 'integer', nullable: true })
  geoPersonas: number | null;
  /** % de viviendas de la manzana con internet. */
  @Column({ name: 'geo_pct_internet', type: 'numeric', precision: 5, scale: 1, nullable: true })
  geoPctInternet: string | null;
  /** Todo el resultado del cruce (estratos, uso del suelo, servicios, población). */
  @Column({ name: 'geo_detalle', type: 'jsonb', nullable: true })
  geoDetalle: Record<string, unknown> | null;
  @Column({ name: 'geo_procesado_at', type: 'timestamptz', nullable: true })
  geoProcesadoAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
