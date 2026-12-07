import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Contactos con cambios pendientes de reflejar en la red (base central ↔ cuentas proyecto). La llena
 * un trigger de PostgreSQL sobre `clients`, así se cubren todas las formas de escribir un contacto
 * (formulario, API, chats, importaciones, automatizaciones). Ver ContactNetworkService.installTrigger.
 */
@Entity('contact_sync_queue')
export class ContactSyncQueue {
  @PrimaryColumn({ name: 'record_id', type: 'uuid' })
  recordId: string;

  @Column({ name: 'queued_at', type: 'timestamptz', default: () => 'now()' })
  queuedAt: Date;
}
