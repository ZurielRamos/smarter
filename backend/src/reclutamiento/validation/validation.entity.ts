import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { WorklistFilter } from '../quality/quality.service';
import type { ValidationChannels, ValidationEffects, ValidationSelectionMode, ValidationStatus } from './validation.constants';

/** Configuración de la validación telefónica del proyecto. */
@Entity('recruitment_validation_config')
export class RecruitmentValidationConfig {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'boolean', default: false })
  enabled: boolean;
  /** Campo del teléfono del encuestado por fuente: { hoja: 'K' }. */
  @Column({ name: 'phone_field', type: 'jsonb', default: () => "'{}'" })
  phoneField: Record<string, string>;
  /** Campo del nombre del encuestado por fuente (opcional). */
  @Column({ name: 'name_field', type: 'jsonb', default: () => "'{}'" })
  nameField: Record<string, string>;
  @Column({ type: 'varchar', length: 20, default: 'whatsapp_llamada' })
  channels: ValidationChannels;
  /** WhatsApp: canal, plantilla aprobada (con su definición de Meta) y valores de sus variables. */
  @Column({ name: 'inbox_id', type: 'uuid', nullable: true })
  inboxId: string | null;
  @Column({ type: 'jsonb', nullable: true })
  template: { name: string; language: string; category?: string; components?: any[] } | null;
  @Column({ name: 'template_variables', type: 'jsonb', default: () => "'{}'" })
  templateVariables: Record<string, string>;
  /** Flujo que empieza cuando el encuestado responde la plantilla (hace las preguntas y marca el resultado). */
  @Column({ name: 'flow_id', type: 'uuid', nullable: true })
  flowId: string | null;
  /** Qué encuestas se validan solas: las recibidas desde `since` (las anteriores, a mano). */
  @Column({ type: 'jsonb', default: () => `'{"mode":"manual"}'` })
  selection: { mode: ValidationSelectionMode; pct?: number; filter?: WorklistFilter; since?: string };
  /** Horas que se espera la respuesta antes de reintentar o pasar a llamada. */
  @Column({ name: 'wait_hours', type: 'integer', default: 24 })
  waitHours: number;
  /** Envíos de la plantilla por encuesta (1 = sin reintentos). */
  @Column({ name: 'max_attempts', type: 'integer', default: 1 })
  maxAttempts: number;
  /** Horario de envío (hora de Colombia) y días (0 domingo … 6 sábado). */
  @Column({ type: 'jsonb', default: () => `'{"from":"08:00","to":"19:00","days":[1,2,3,4,5,6]}'` })
  schedule: { from: string; to: string; days: number[] };
  /** Efecto de cada resultado en la sugerencia. */
  @Column({ type: 'jsonb', default: () => `'{"confirmada":"aprobada"}'` })
  effects: ValidationEffects;
  /** Último problema al enviar (sin canal, plantilla…), para mostrarlo en la configuración. */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Validación de una encuesta (una por encuesta; los intentos y respuestas quedan en sus eventos). */
@Entity('recruitment_validations')
@Index(['projectId', 'status'])
@Index(['conversationId'])
export class RecruitmentValidation {
  @PrimaryColumn({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 20 })
  status: ValidationStatus;
  /** Teléfono tal como venía en la encuesta. */
  @Column({ type: 'varchar', length: 40, nullable: true })
  phone: string | null;
  @Column({ name: 'record_id', type: 'uuid', nullable: true })
  recordId: string | null;
  @Column({ name: 'conversation_id', type: 'uuid', nullable: true })
  conversationId: string | null;
  /** Envíos de la plantilla hechos. */
  @Column({ type: 'integer', default: 0 })
  attempts: number;
  /** Canal del último paso: whatsapp | llamada. */
  @Column({ type: 'varchar', length: 10, nullable: true })
  channel: string | null;
  /** Quién dio el resultado: flujo | agente. */
  @Column({ name: 'result_source', type: 'varchar', length: 10, nullable: true })
  resultSource: string | null;
  @Column({ name: 'result_by_name', type: 'varchar', length: 200, nullable: true })
  resultByName: string | null;
  @Column({ type: 'text', nullable: true })
  note: string | null;
  /** Respuestas que guardó el flujo (acción «Guardar respuesta de validación»). */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  answers: Record<string, string>;
  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;
  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt: Date | null;
  /** Cuándo toca el siguiente paso (reintento o pasar a llamada). */
  @Column({ name: 'next_at', type: 'timestamptz', nullable: true })
  nextAt: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Historial de la validación: encolada, enviada, respuestas, resultado, llamadas… */
@Entity('recruitment_validation_events')
@Index(['rowId', 'at'])
export class RecruitmentValidationEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 20 })
  type: string;
  @Column({ type: 'text', nullable: true })
  detail: string | null;
  @Column({ name: 'by_name', type: 'varchar', length: 200, nullable: true })
  byName: string | null;
  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at: Date;
}
