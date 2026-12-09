import { Column, Entity, PrimaryColumn } from 'typeorm';
/** Estado de la copia de la hoja de un proyecto: de qué hoja y pestaña, su cabecera y la última sincronización. */
@Entity('recruitment_sheet_sync')
export class RecruitmentSheetSync {
  @PrimaryColumn({ name: 'project_id', type: 'uuid' })
  projectId: string;
  @Column({ name: 'sheet_id', type: 'varchar', length: 255 })
  sheetId: string;
  @Column({ type: 'varchar', length: 255 })
  sheet: string;
  /** Cabecera (fila 1): letra y texto. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  headers: { letter: string; header: string }[];
  /** Columna que identifica cada fila (null = número de fila). */
  @Column({ name: 'key_column', type: 'varchar', length: 3, nullable: true })
  keyColumn: string | null;
  @Column({ type: 'varchar', length: 20, default: 'idle' })
  status: 'idle' | 'running' | 'ok' | 'error';
  @Column({ type: 'text', nullable: true })
  error: string | null;
  @Column({ type: 'integer', default: 0 })
  rows: number;
  @Column({ name: 'synced_at', type: 'timestamptz', nullable: true })
  syncedAt: Date | null;
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;
}
