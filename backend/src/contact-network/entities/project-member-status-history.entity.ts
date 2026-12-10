import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** De dónde vino un cambio de estado de una membresía. */
export type MemberChangeSource = 'survey_sync' | 'survey_link' | 'invitation' | 'manual' | 'flow' | 'seed' | 'unknown';

/**
 * Historial de estados de una membresía (persona en un proyecto): cada vez que `project_members.status`
 * cambia, un trigger de la base escribe una fila (ver ContactNetworkService.installTrigger). Guarda el agente
 * asignado al contacto del proyecto en ese momento y el último que le escribió.
 *
 * `eventAt` es cuándo ocurrió el hecho (la fecha del contrato si Survey la trae) y `changedAt` cuándo lo
 * registramos: con la sincronización pueden diferir por horas o días.
 */
@Entity('project_member_status_history')
@Index(['memberId', 'changedAt'])
@Index(['masterRecordId', 'eventAt'])
export class ProjectMemberStatusHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Membresía (sin llave foránea: el historial sobrevive si se borra). */
  @Column({ name: 'member_id', type: 'uuid' })
  memberId: string;

  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;

  @Column({ name: 'master_record_id', type: 'uuid' })
  masterRecordId: string;

  @Column({ name: 'project_tenant_id', type: 'uuid', nullable: true })
  projectTenantId: string | null;

  /** Contacto local de la persona en el proyecto en ese momento. */
  @Column({ name: 'project_record_id', type: 'uuid', nullable: true })
  projectRecordId: string | null;

  @Column({ name: 'survey_project_id', type: 'integer', nullable: true })
  surveyProjectId: number | null;

  @Column({ name: 'from_status', type: 'varchar', length: 20, nullable: true })
  fromStatus: string | null;

  @Column({ name: 'to_status', type: 'varchar', length: 20 })
  toStatus: string;

  @Column({ name: 'contract_type', type: 'integer', nullable: true })
  contractType: number | null;

  @Column({ name: 'event_at', type: 'timestamptz' })
  eventAt: Date;

  @CreateDateColumn({ name: 'changed_at', type: 'timestamptz' })
  changedAt: Date;

  @Column({ type: 'varchar', length: 20, default: 'unknown' })
  source: MemberChangeSource;

  /** Agente asignado al contacto del proyecto cuando cambió el estado. */
  @Column({ name: 'assigned_to', type: 'uuid', nullable: true })
  assignedTo: string | null;

  /** Último agente que le escribió a ese contacto antes del cambio. */
  @Column({ name: 'last_agent_id', type: 'uuid', nullable: true })
  lastAgentId: string | null;
}
