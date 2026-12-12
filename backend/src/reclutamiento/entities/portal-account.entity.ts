import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Contraseña de una persona de la base central para entrar a la plataforma de encuestadores. Vive solo en la
 * organización (la persona central), nunca en los contactos de las cuentas reclutadoras.
 */
@Entity('portal_credentials')
@Index(['recordId'], { unique: true })
export class PortalCredential {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;

  /** Persona central (clients.id de la organización). */
  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  /** bcrypt. */
  @Column({ name: 'password_hash', type: 'varchar', length: 100 })
  passwordHash: string;

  @Column({ name: 'password_set_at', type: 'timestamptz' })
  passwordSetAt: Date;

  @Column({ name: 'failed_attempts', type: 'integer', default: 0 })
  failedAttempts: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export type PortalTokenPurpose = 'setup' | 'reset';

/** Enlace de un solo uso para crear (`setup`) o restablecer (`reset`) la contraseña. Se guarda solo el hash. */
@Entity('portal_account_tokens')
@Index(['tokenHash'], { unique: true })
@Index(['recordId', 'purpose'])
export class PortalAccountToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'organization_tenant_id', type: 'uuid' })
  organizationTenantId: string;

  @Column({ name: 'record_id', type: 'uuid' })
  recordId: string;

  @Column({ type: 'varchar', length: 10 })
  purpose: PortalTokenPurpose;

  /** sha256 del token (hex). */
  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
