import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { Conversation } from './conversation.entity';
import { User } from '../users/user.entity';

export interface MessageReaction {
  emoji: string;
  /** inbound = el contacto reaccionó; outbound = reaccionó el equipo */
  direction: 'inbound' | 'outbound';
  at: string;
}

@Entity('messages')
@Index(['conversationId', 'createdAt'])
// Sincronización incremental de la app móvil (mensajes nuevos y cambios de estado).
@Index(['updatedAt'])
// Los avisos de WhatsApp (estado, reacciones, respuestas) buscan el mensaje por su id externo: sin este índice
// cada búsqueda recorre toda la tabla y retiene una conexión (saturó la base).
@Index('idx_messages_external_id', ['externalId'])
// Idempotencia de envíos: un mismo clientMessageId no puede crear dos mensajes.
@Index(['conversationId', 'clientMessageId'], {
  unique: true,
  where: '"client_message_id" IS NOT NULL',
})
export class Message {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ManyToOne(() => Conversation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversation_id' })
  conversation: Conversation;

  // Who sent this outbound message (null for inbound)
  @Column({ name: 'sender_id', type: 'uuid', nullable: true })
  senderId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'sender_id' })
  sender: User | null;

  // inbound | outbound
  @Column({ type: 'varchar', length: 10 })
  direction: string;

  // text | image | video | audio | document | sticker | location | template
  @Column({ name: 'message_type', type: 'varchar', length: 20, default: 'text' })
  messageType: string;

  @Column({ type: 'text', nullable: true })
  content: string | null;

  // For media messages
  @Column({ name: 'media_url', type: 'text', nullable: true })
  mediaUrl: string | null;

  @Column({ name: 'media_mime_type', type: 'varchar', nullable: true })
  mediaMimeType: string | null;

  // External message ID from Meta
  @Column({ name: 'external_id', type: 'varchar', nullable: true })
  externalId: string | null;

  // Reply context — references another message's external_id
  @Column({ name: 'reply_to_external_id', type: 'varchar', nullable: true })
  replyToExternalId: string | null;

  // Plantilla de WhatsApp enviada (messageType 'template'): la usan los
  // disparadores «Respuesta a plantilla» de los flujos.
  @Column({ name: 'template_name', type: 'varchar', length: 512, nullable: true })
  templateName: string | null;

  // Campaña que envió este mensaje (para su «Flujo al responder»)
  @Column({ name: 'campaign_id', type: 'uuid', nullable: true })
  campaignId: string | null;

  // Flujo que se inicia cuando el contacto responda a esta plantilla (inicio
  // manual, por automatización o por API con la ventana de 24 h cerrada).
  @Column({ name: 'reply_flow_id', type: 'uuid', nullable: true })
  replyFlowId: string | null;

  // Origen de ese inicio: manual | automation | api
  @Column({ name: 'reply_flow_source', type: 'varchar', length: 24, nullable: true })
  replyFlowSource: string | null;

  // sent | delivered | read | failed
  @Column({ type: 'varchar', length: 20, default: 'sent' })
  status: string;

  // Origin of the message: manual | campaign | automation | api
  @Column({ type: 'varchar', length: 20, nullable: true, default: null })
  source: string | null;

  // Bot that generated this message (null for human/inbound messages)
  @Column({ name: 'bot_id', type: 'uuid', nullable: true })
  botId: string | null;

  // AI usage metadata for bot-generated messages
  @Column({ name: 'ai_usage', type: 'jsonb', nullable: true })
  aiUsage: { promptTokens: number; completionTokens: number; model: string; cost: number; credits: number } | null;

  // Botones interactivos enviados con el mensaje (flujos). id = payload enviado al canal.
  @Column({ type: 'jsonb', nullable: true })
  interactive: {
    buttons: { id: string; title: string }[];
    actions?: { type: 'url' | 'call'; title: string; url?: string; phone?: string }[];
    header?: string;
    footer?: string;
  } | null;

  // Reacciones de emoji al mensaje (WhatsApp). Una por lado: la del contacto
  // (inbound) y la del equipo (outbound).
  @Column({ type: 'jsonb', nullable: true })
  reactions: MessageReaction[] | null;

  // Credits consumed by this message (unified across all message types)
  @Column({ name: 'credits_cost', type: 'decimal', precision: 10, scale: 4, default: 0 })
  creditsCost: number;

  // Id generado por el cliente al enviar (idempotencia ante reintentos offline).
  @Column({ name: 'client_message_id', type: 'varchar', length: 64, nullable: true })
  clientMessageId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  // Cambia con cada actualización (p. ej. estado de entrega); base del sync incremental.
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
