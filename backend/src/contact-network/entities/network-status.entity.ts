import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Estado de las personas en la base central de una organización. Cada organización tiene los suyos: los
 * automáticos (regla fija, nombre y color editables) y los manuales que defina. Un estado que «bloquea» saca a la
 * persona de las invitaciones y campañas.
 */
@Entity('network_statuses')
@Index('uq_network_status_key', ['organizationTenantId', 'key'], { unique: true })
export class NetworkStatus {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;
  /** Automáticos: nuevo, invitado, registrado, con_contrato, activo, inactivo. Manuales: libre. */
  @Column({ type: 'varchar', length: 40 })
  key: string;
  @Column({ type: 'varchar', length: 60 })
  label: string;
  @Column({ type: 'varchar', length: 20, default: 'gray' })
  color: string;
  @Column({ type: 'varchar', length: 10 })
  kind: 'auto' | 'manual';
  @Column({ type: 'boolean', default: false })
  blocks: boolean;
  @Column({ type: 'text', nullable: true })
  description: string | null;
  @Column({ name: 'sort_order', type: 'integer', default: 0 })
  sortOrder: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** Estado manual de una persona central (prevalece sobre el automático). */
@Entity('network_status_overrides')
export class NetworkStatusOverride {
  @PrimaryColumn({ name: 'master_record_id', type: 'uuid' })
  masterRecordId: string;
  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;
  @Column({ name: 'status_key', type: 'varchar', length: 40 })
  statusKey: string;
  @Column({ type: 'text', nullable: true })
  reason: string | null;
  @Column({ name: 'set_by', type: 'uuid', nullable: true })
  setBy: string | null;
  @Column({ name: 'set_by_name', type: 'varchar', length: 200, nullable: true })
  setByName: string | null;
  @UpdateDateColumn({ name: 'set_at', type: 'timestamptz' })
  setAt: Date;
}

/** Historial de estados de una persona central. */
@Entity('network_status_history')
@Index(['masterRecordId', 'changedAt'])
export class NetworkStatusHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;
  @Column({ name: 'master_record_id', type: 'uuid' })
  masterRecordId: string;
  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;
  @Column({ name: 'from_key', type: 'varchar', length: 40, nullable: true })
  fromKey: string | null;
  @Column({ name: 'to_key', type: 'varchar', length: 40 })
  toKey: string;
  /** auto (lo calculó el sistema) | manual (lo puso alguien) */
  @Column({ type: 'varchar', length: 10 })
  source: 'auto' | 'manual';
  @Column({ type: 'text', nullable: true })
  reason: string | null;
  @Column({ name: 'by_name', type: 'varchar', length: 200, nullable: true })
  byName: string | null;
  @CreateDateColumn({ name: 'changed_at', type: 'timestamptz' })
  changedAt: Date;
}
