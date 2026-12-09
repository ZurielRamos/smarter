import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { QualityRule } from '../quality/quality.constants';

/**
 * Segmento de la muestra (cuota): cuántas encuestas válidas se necesitan que cumplan unas condiciones. Las
 * condiciones son las mismas de las reglas de calidad (campos de una fuente, datos comunes «dato:…» y del DANE).
 * Los segmentos de una cuota cruzada comparten `groupKey` y cada uno es una celda (fila × columna).
 * La tarifa solo se guarda: las liquidaciones siguen en Survey.
 */
@Entity('recruitment_quotas')
@Index(['projectId', 'sortOrder'])
export class RecruitmentQuota {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ type: 'varchar', length: 160 })
  name: string;
  /** Meta: encuestas válidas que se necesitan. */
  @Column({ type: 'integer' })
  goal: number;
  @Column({ type: 'jsonb' })
  rule: QualityRule;
  /** Valor por encuesta (pesos). Informativo por ahora. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true })
  tariff: string | null;
  @Column({ name: 'group_key', type: 'uuid', nullable: true })
  groupKey: string | null;
  @Column({ name: 'group_name', type: 'varchar', length: 160, nullable: true })
  groupName: string | null;
  /** Celda de la cuota cruzada: etiqueta de la fila y de la columna. */
  @Column({ type: 'jsonb', nullable: true })
  cell: { row: string; col: string } | null;
  /** Segmento importado: el valor de cada dimensión (columna del archivo). */
  @Column({ type: 'jsonb', nullable: true })
  dims: { name: string; value: string }[] | null;
  @Column({ name: 'sort_order', type: 'integer', default: 0 })
  sortOrder: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Estado de una encuesta en un segmento. */
export type QuotaState = 'cuenta' | 'sobrecuota' | 'revision' | 'no_valida';
export const QUOTA_STATES: QuotaState[] = ['cuenta', 'sobrecuota', 'revision', 'no_valida'];
/**
 * Qué encuestas cuentan como hechas: «valida» = aprobada por el revisor, o sin revisión y sugerida aprobada;
 * «revisor» = solo las aprobadas por el revisor.
 */
export type QuotaCountMode = 'valida' | 'revisor';
