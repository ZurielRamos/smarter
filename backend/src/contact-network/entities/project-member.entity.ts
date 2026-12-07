import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Estado de la persona en el proyecto. `invited`: se le ofreció el proyecto desde la base central y aún no
 * se registra. Los siguientes llegan con contratos: contract_sent, contract_signed, active.
 */
export const MEMBER_STATUSES = ['invited', 'registered', 'contract_sent', 'contract_signed', 'active', 'withdrawn'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** Tipo de contrato (`type_contract` en Survey): 1 coordinador, 2 encuestador coordinado, 3 encuestador independiente. */
export const MEMBER_CONTRACT_TYPES = [1, 2, 3] as const;

/**
 * Membresía: una persona de la base central (contacto maestro de la organización) en un proyecto.
 * Es el equivalente de `users_proyectos` en Survey: aquí va lo que pertenece a la relación con el
 * proyecto (estado, contrato, fechas, documentos del proyecto), no a la persona.
 *
 * - Con cuenta proyecto en Smarter: `projectTenantId` y `projectRecordId` (contacto local).
 * - Solo historial: proyectos de Survey sin cuenta en Smarter (`surveyProjectId` sin `projectTenantId`).
 *   Sirven para los reportes de la organización y no crean contactos en ninguna cuenta.
 */
@Entity('project_members')
@Index('uq_project_members_project_master', ['projectTenantId', 'masterRecordId'], { unique: true })
@Index('uq_project_members_survey_project_master', ['organizationTenantId', 'surveyProjectId', 'masterRecordId'], { unique: true, where: '"survey_project_id" IS NOT NULL' })
@Index(['organizationTenantId', 'masterRecordId'])
@Index(['projectRecordId'])
export class ProjectMember {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;

  /** Contacto maestro (en la organización). */
  @Column({ name: 'master_record_id', type: 'uuid' })
  masterRecordId: string;

  /** Cuenta proyecto en Smarter; null si el proyecto de Survey no tiene cuenta (solo historial). */
  @Column({ name: 'project_tenant_id', type: 'uuid', nullable: true })
  projectTenantId: string | null;

  /** Contacto local de la persona en la cuenta proyecto (el que usan chats, campañas y encuestas). */
  @Column({ name: 'project_record_id', type: 'uuid', nullable: true })
  projectRecordId: string | null;

  /** Proyecto de Survey (`proyectos.id`) y su nombre, para el historial. */
  @Column({ name: 'survey_project_id', type: 'integer', nullable: true })
  surveyProjectId: number | null;

  @Column({ name: 'survey_project_name', type: 'text', nullable: true })
  surveyProjectName: string | null;

  /** Vinculación de Survey (`users_proyectos.id`) de la que viene. */
  @Column({ name: 'survey_membership_id', type: 'integer', nullable: true })
  surveyMembershipId: number | null;

  @Column({ name: 'contract_type', type: 'integer', nullable: true })
  contractType: number | null;

  @Column({ name: 'contract_accepted_at', type: 'timestamptz', nullable: true })
  contractAcceptedAt: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'registered' })
  status: MemberStatus;

  @CreateDateColumn({ name: 'joined_at' })
  joinedAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
