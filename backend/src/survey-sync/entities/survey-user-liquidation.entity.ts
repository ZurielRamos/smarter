import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Última liquidación de cada encuestador en Survey (tabla `encuestas` de Survey), por organización. Se guarda aparte
 * del contacto para poder aplicarla también a quienes se ligan después; el contacto la tiene en `ultima_liquidacion`.
 */
@Entity('survey_user_liquidations')
export class SurveyUserLiquidation {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;
  @PrimaryColumn({ name: 'survey_user_id', type: 'integer' })
  surveyUserId: number;
  /** Fecha de la última liquidación válida (sin rechazadas ni anuladas); null si no tiene. */
  @Column({ name: 'last_at', type: 'date', nullable: true })
  lastAt: string | null;
  @Column({ type: 'integer', default: 0 })
  total: number;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
