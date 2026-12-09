import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { QualityMapping, QualityOutcome, QualityRule, QualitySeverity, QualitySuggestion, ReviewEstado } from './quality.constants';

/** Qué campo de cada fuente es cada dato que usa la calidad: { hoja: { lat: 'HD' }, smarter: { lat: 'sys:lat' } }. */
@Entity('recruitment_quality_config')
export class RecruitmentQualityConfig {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'jsonb', default: () => "'{}'" })
  mapping: Partial<Record<'hoja' | 'smarter', QualityMapping>>;
  @Column({ name: 'evaluated_at', type: 'timestamptz', nullable: true })
  evaluatedAt: Date | null;
  /** Qué encuestas cuentan como hechas en los segmentos (valida | revisor). */
  @Column({ name: 'quota_count', type: 'varchar', length: 20, default: 'valida' })
  quotaCount: 'valida' | 'revisor';
  /** Pesos del score de los encuestadores (calidad, integridad, productividad, cuotas; suman 100). */
  @Column({ name: 'score_weights', type: 'jsonb', nullable: true })
  scoreWeights: Record<string, number> | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Criterio de calidad activo en el proyecto (del catálogo, con sus parámetros y severidad). */
@Entity('recruitment_quality_criteria')
@Index(['projectId', 'sortOrder'])
export class RecruitmentQualityCriterion {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 40 })
  type: string;
  /** Nombre propio (las reglas personalizadas lo exigen; los del catálogo usan el del catálogo si es null). */
  @Column({ type: 'varchar', length: 120, nullable: true })
  name: string | null;
  /** Condiciones de la regla personalizada. */
  @Column({ type: 'jsonb', nullable: true })
  rule: QualityRule | null;
  @Column({ type: 'jsonb', default: () => "'{}'" })
  params: Record<string, number>;
  @Column({ type: 'varchar', length: 20 })
  severity: QualitySeverity;
  @Column({ type: 'boolean', default: true })
  enabled: boolean;
  @Column({ name: 'sort_order', type: 'integer', default: 0 })
  sortOrder: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** Cruce con el DANE de las coordenadas de una encuesta (se rehace solo si cambian las coordenadas). */
@Entity('recruitment_response_geo')
export class RecruitmentResponseGeo {
  @PrimaryColumn({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'double precision', nullable: true })
  lat: number | null;
  @Column({ type: 'double precision', nullable: true })
  lng: number | null;
  /** Resultado del cruce (ManzanaLookup); null si las coordenadas no son válidas. */
  @Column({ type: 'jsonb', nullable: true })
  lookup: Record<string, any> | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Resultado de calidad de una encuesta: resultado por criterio y estado sugerido al revisor. */
@Entity('recruitment_quality_results')
@Index(['projectId', 'suggestion'])
export class RecruitmentQualityResult {
  @PrimaryColumn({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  /** Por criterio (id): resultado y explicación. */
  @Column({ type: 'jsonb' })
  outcomes: Record<string, { outcome: QualityOutcome; detail: string }>;
  @Column({ type: 'varchar', length: 20 })
  suggestion: QualitySuggestion;
  /** Sugerencia para el criterio «Localización» de la revisión (buena | mala | no_define). */
  @Column({ type: 'varchar', length: 20, nullable: true })
  localizacion: 'buena' | 'mala' | 'no_define' | null;
  @Column({ name: 'fallas', type: 'integer', default: 0 })
  fallas: number;
  @Column({ name: 'alertas', type: 'integer', default: 0 })
  alertas: number;
  /** Por segmento (id): cuenta | sobrecuota | revision | no_valida. Solo los segmentos cuyas condiciones cumple. */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  quotas: Record<string, 'cuenta' | 'sobrecuota' | 'revision' | 'no_valida'>;
  @Column({ name: 'evaluated_at', type: 'timestamptz' })
  evaluatedAt: Date;
}

/** Estado final que el revisor pone a una encuesta (la sugerencia de calidad nunca se aplica sola). */
@Entity('recruitment_response_reviews')
@Index(['projectId', 'estado'])
export class RecruitmentResponseReview {
  @PrimaryColumn({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 20 })
  estado: ReviewEstado;
  @Column({ type: 'text', nullable: true })
  note: string | null;
  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string | null;
  @Column({ name: 'reviewed_by_name', type: 'varchar', length: 200, nullable: true })
  reviewedByName: string | null;
  @UpdateDateColumn({ name: 'reviewed_at', type: 'timestamptz' })
  reviewedAt: Date;
}

/**
 * Ubicación reasignada a mano por un revisor (p. ej. ubicando en el mapa el barrio declarado). Reemplaza las
 * coordenadas de la fuente en la calidad y en la lista de encuestas; la fuente (la hoja) no se toca.
 */
@Entity('recruitment_response_locations')
@Index(['projectId'])
export class RecruitmentResponseLocation {
  @PrimaryColumn({ name: 'row_id', type: 'uuid' })
  rowId: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'double precision' })
  lat: number;
  @Column({ type: 'double precision' })
  lng: number;
  /** Coordenadas que traía la fuente cuando se reasignó (texto tal cual). */
  @Column({ name: 'original_lat', type: 'varchar', length: 40, nullable: true })
  originalLat: string | null;
  @Column({ name: 'original_lng', type: 'varchar', length: 40, nullable: true })
  originalLng: string | null;
  /** Con qué se ubicó: el campo de la encuesta y su valor (p. ej. «43. Barrio: Las quintas»). */
  @Column({ type: 'text', nullable: true })
  reference: string | null;
  @Column({ name: 'set_by', type: 'uuid', nullable: true })
  setBy: string | null;
  @Column({ name: 'set_by_name', type: 'varchar', length: 200, nullable: true })
  setByName: string | null;
  @UpdateDateColumn({ name: 'set_at', type: 'timestamptz' })
  setAt: Date;
}
