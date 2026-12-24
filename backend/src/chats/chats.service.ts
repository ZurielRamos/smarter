
import { withMessagingAccount } from './whatsapp-messaging-account.util';
import { withOtpButtonComponents } from './whatsapp-otp-button.util';
import { urlButtonExampleSuffix } from './template-url-button.util';
import {
  COEXISTENCE_SUBSCRIBED_FIELDS,
  COEXISTENCE_SYNC_WINDOW_MS,
  CoexistenceMetadata,
  HISTORY_SHARING_DECLINED_CODE,
  digitsOnly,
  isBusinessHistoryMessage,
  mapHistoryStatus,
  normalizeWhatsAppMessage,
  applyMessageReaction,
  parseStateSyncContact,
  resolveEchoContact,
  resolveThreadContact,
  unixToDate,
} from './whatsapp-coexistence.util';

import {
  Injectable,
  Inject,
  Optional,
  forwardRef,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan, SelectQueryBuilder, In, Not, IsNull } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { FlowSubmissionsService } from '../whatsapp-flows/flow-submissions.service';
import { Inbox } from './inbox.entity';
import { Conversation } from './conversation.entity';
import { Message } from './message.entity';
import { SyncTombstone } from './sync-tombstone.entity';
import { InboxCollaborator } from './inbox-collaborator.entity';
import { ClientRecord } from '../records/record.entity';
import { Label } from './label.entity';
import { ChatsGateway } from './chats.gateway';
import { ChatWidgetGateway } from './chat-widget.gateway';
import { MediaStorageService } from '../media/media-storage.service';
import { BillingService } from '../billing/billing.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { isAdminRole } from '../users/enums/tenant-role.enum';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ConversionsService,
  hasAttributionData,
} from '../conversions/conversions.service';
import { customDataText } from '../records/sql-safe';
import { BotsService } from '../bots/bots.service';
import { SequentialFlowEngine } from '../bots/sequential-flow.engine';
import { Activity } from '../records/activity.entity';
import { CampaignSendLog } from '../campaigns/campaign-send-log.entity';
import { CampaignSend } from '../campaigns/campaign-send.entity';
import { EvolutionService } from '../evolution/evolution.service';
import { SendPulseService } from '../sendpulse/sendpulse.service';
import {
  isBridgeActive,
  getBridgeConfig,
} from '../sendpulse/sendpulse-bridge.types';
import { MailgunService } from '../providers/mailgun.service';
import { EmailDomainService } from '../providers/email-domain.service';
import { EmailUnsubscribeService } from '../providers/email-unsubscribe.service';
import { UserTenant } from '../users/user-tenant.entity';
import sharp from 'sharp';
import {
  convertAudioToOggOpus,
  compressVideoForWhatsApp,
  WA_VIDEO_LIMIT,
} from '../media/whatsapp-transcode.util';
import {
  ConversationFlowsService,
  FlowTriggerEvent,
} from '../conversation-flows/conversation-flows.service';
import { FlowStartsService } from '../conversation-flows/flow-starts.service';
import type {
  FlowDirectStartSource,
  FlowStartSource,
  TemplateReplyInfo,
} from '../conversation-flows/flow-triggers.util';
import type { ConversationFlow } from '../conversation-flows/conversation-flow.entity';
import { Campaign } from '../campaigns/campaign.entity';
import { RecordListsService } from '../records/record-lists.service';
import {
  ConversationFlowEngine,
  FlowContext,
  FlowRunResult,
  FlowTemplateSend,
  parseButtonPayload,
} from '../conversation-flows/conversation-flow.engine';
import {
  WRITABLE_CONTACT_KEYS,
  ACTION_ONLY_CONTACT_KEYS,
  VARIABLE_KEY_RE,
  buildContactVariables,
} from '../conversation-flows/contact-fields.util';
import { parseDay } from '../conversation-flows/flow-conditions.util';
import type { FlowInputMedia } from '../conversation-flows/flow-input.util';
import { FlowLinksService } from '../conversation-flows/flow-links.service';
import { FlowTimersService } from '../conversation-flows/flow-timers.service';
import type { FlowTimer } from '../conversation-flows/flow-timer.entity';

import {
  buildMessengerMessages,
  buildPlainText,
  buildWhatsAppMessages,
  PLAIN_FORMAT,
  truncateText,
  WHATSAPP_FORMAT,
  type FlowMessageParts,
  type OutgoingAction,
  type OutgoingButton,
  type OutgoingHeaderMedia,
} from './flow-message.util';

export type { OutgoingAction, OutgoingButton } from './flow-message.util';

/** Lee el cuerpo como JSON sin fallar si Meta responde vacío o con texto (p. ej. un 5xx). */
async function readJsonSafe(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export type AssignmentFilter = 'all' | 'unassigned' | 'mine';
/** Vista de la lista: todas, con mensajes sin leer, o cuyo último mensaje es del contacto (sin responder). */
export type ConvViewFilter = 'all' | 'unread' | 'unanswered';

/** Opciones comunes para listar conversaciones en la vista de chat. */
export interface ConvListOpts {
  limit: number;
  offset: number;
  labelIds?: string[];
  hideCampaign?: boolean;
  /** Filtro de asignación. 'mine' requiere `userId`. */
  assignment?: AssignmentFilter;
  view?: ConvViewFilter;
  /** Solo conversaciones de contactos asignados a este usuario (agente). */
  assignedTo?: string;
  /** ID del usuario actual, usado cuando `assignment === 'mine'`. */
  userId?: string;
  /**
   * Texto de búsqueda. Coincide por nombre del contacto (contactName, nombre y
   * apellido del record, teléfono/identificador) o por texto dentro de los
   * mensajes de la conversación.
   */
  search?: string;
  /**
   * Reglas de filtro sobre los campos del contacto vinculado (record). Mismo
   * formato que la vista de Contactos: { field, operator, value }. Se combinan
   * con AND.
   */
  recordFilters?: Array<{ field: string; operator: string; value: string }>;

}
export type SendMessageOptions = {
  /** Id generado por el cliente para hacer el envío idempotente. */
  clientMessageId?: string;
  /** Botones de respuesta (id = payload que devuelve el canal) */
  buttons?: OutgoingButton[];
  /** Botones de enlace / llamada (no generan respuesta) */
  actions?: OutgoingAction[];
  header?: string;
  footer?: string;
  /** Encabezado multimedia (link público https). Excluye `header` de texto. */
  headerMedia?: OutgoingHeaderMedia;
};

/** Datos del mensaje entrante que pueden iniciar un flujo (solo WhatsApp Cloud). */
interface FlowInboundSignals {
  /** id (wamid) del mensaje citado o de la plantilla cuyo botón se pulsó */
  replyToExternalId?: string | null;
  /** Título del botón de plantilla pulsado */
  templateButton?: string | null;
  /** Anuncio Click-to-WhatsApp desde el que llegó */
  referral?: { sourceId?: string | null; headline?: string | null } | null;
}

/** Plantilla a la que respondió el contacto y el flujo que tenía asignado. */
interface RepliedTemplate extends TemplateReplyInfo {
  campaignId: string | null;
  replyFlowId: string | null;
  replyFlowSource: FlowDirectStartSource | null;
}

/** Qué inició el flujo en este turno (se registra en flow_starts). */
interface FlowStartInfo {
  source: FlowStartSource;
  ref: string | null;
}

/** Ventana del «Flujo al responder» (campañas y plantillas enviadas para iniciar un flujo). */
const CAMPAIGN_REPLY_WINDOW_MS = 72 * 3_600_000;

/** Plantilla para iniciar un flujo con la ventana de 24 h cerrada. */
export interface FlowStartTemplate {
  name: string;
  language?: string;
  /** Variables del cuerpo {{1}}, {{2}}… en orden */
  params?: string[];
}

export interface FlowStartResult {
  /** started = el flujo ya envió su primer paso; template_sent = empezará cuando el contacto responda */
  status: 'started' | 'template_sent';
  conversationId: string;
  messageId?: string;
}

const START_SOURCE_NOTE: Record<FlowDirectStartSource, string> = {
  manual: 'desde el chat',
  automation: 'por una automatización',
  api: 'por la API',
  webhook: 'por webhook',
};

/** Variables de entrada de un inicio directo: claves {{válidas}}, valores de texto. */
function cleanStartVariables(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 50) break;
    if (!VARIABLE_KEY_RE.test(k) || k.length > 50) continue;
    if (v === null || v === undefined || typeof v === 'object') continue;
    out[k] = String(v).slice(0, 1000);
  }
  return out;
}

/** Nombre de la plantilla de un mensaje saliente (columna nueva o formatos anteriores). */
function templateNameOf(msg: {
  templateName?: string | null;
  mediaUrl?: string | null;
  content?: string | null;
}): string | null {
  if (msg.templateName) return msg.templateName;
  if (msg.mediaUrl?.startsWith('{')) {
    try {
      const name = JSON.parse(msg.mediaUrl)?.name;
      if (typeof name === 'string' && name) return name;
    } catch {
      // no es JSON: se intenta con el contenido
    }
  }
  const m = /^(?:\[Plantilla: (.+)\]|📋 (\S+))/.exec(msg.content ?? '');
  return m ? (m[1] ?? m[2]) : null;
}

@Injectable()
export class ChatsService {
  // Debounce timers for bot replies (conversationId -> timeout)
  private botReplyTimers = new Map<string, NodeJS.Timeout>();
  // Candados por external_id de mensajes entrantes de Meta. Serializan el
  // procesamiento de un MISMO mensaje cuando Meta reenvía el webhook duplicado
  // (reintentos/eventos duplicados, común con botones/interactive). Sin esto, el
  // chequeo de idempotencia (findOne) y el guardado (save) están separados por
  // operaciones async, dejando una ventana en la que dos entregas concurrentes
  // pasan el findOne y ambas disparan las automatizaciones (p. ej. plantilla x2).
  private inboundMessageLocks = new Map<string, Promise<void>>();

  /**
   * Ejecuta `fn` de forma serializada por clave (external_id). Si ya hay una
   * ejecución en curso para la misma clave, encola la nueva para que corra
   * DESPUÉS, garantizando que el segundo webhook duplicado vea el mensaje ya
   * guardado por el primero y lo salte. Libera el candado al terminar.
   */
  private async withInboundLock(
    key: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    const previous = this.inboundMessageLocks.get(key) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    // El nuevo candado es "esperar al anterior y luego mantener el turno".
    const chained = previous.then(() => current);
    this.inboundMessageLocks.set(key, chained);
    try {
      await previous.catch(() => {}); // esperar turno (ignorar errores previos)
      await fn();
    } finally {
      release();
      // Limpiar el Map solo si nadie más encadenó después de nosotros.
      if (this.inboundMessageLocks.get(key) === chained) {
        this.inboundMessageLocks.delete(key);
      }
    }
  }
  constructor(
    @InjectRepository(Inbox)
    private readonly inboxRepo: Repository<Inbox>,
    @InjectRepository(Conversation)
    private readonly conversationRepo: Repository<Conversation>,
    @InjectRepository(Message)
    private readonly messageRepo: Repository<Message>,
    @InjectRepository(ClientRecord)
    private readonly clientRecordRepo: Repository<ClientRecord>,
    @InjectRepository(Label)
    private readonly labelRepo: Repository<Label>,
    @InjectRepository(InboxCollaborator)
    private readonly collaboratorRepo: Repository<InboxCollaborator>,
    private readonly chatsGateway: ChatsGateway,
    private readonly chatWidgetGateway: ChatWidgetGateway,
    private readonly mediaStorageService: MediaStorageService,
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
    private readonly webhooksService: WebhooksService,
    private readonly notificationsService: NotificationsService,
    private readonly conversionsService: ConversionsService,
    private readonly botsService: BotsService,
    private readonly sequentialFlowEngine: SequentialFlowEngine,
    @InjectRepository(Activity)
    private readonly activityRepo: Repository<Activity>,
    @InjectRepository(CampaignSendLog)
    private readonly campaignSendLogRepo: Repository<CampaignSendLog>,
    @InjectRepository(CampaignSend)
    private readonly campaignSendRepo: Repository<CampaignSend>,
    @InjectRepository(UserTenant)
    private readonly userTenantRepo: Repository<UserTenant>,
    @Inject(forwardRef(() => EvolutionService))
    private readonly evolutionService: EvolutionService,
    @Inject(forwardRef(() => SendPulseService))
    private readonly sendPulseService: SendPulseService,
    private readonly mailgunService: MailgunService,
    private readonly emailDomainService: EmailDomainService,
    private readonly emailUnsubscribeService: EmailUnsubscribeService,
    private readonly flowSubmissionsService: FlowSubmissionsService,
    private readonly conversationFlowsService: ConversationFlowsService,
    private readonly conversationFlowEngine: ConversationFlowEngine,
    private readonly flowLinksService: FlowLinksService,
    @InjectRepository(SyncTombstone)
    private readonly tombstoneRepo: Repository<SyncTombstone>,
    private readonly flowTimersService: FlowTimersService,
    private readonly flowStartsService: FlowStartsService,
    @InjectRepository(Campaign)
    private readonly campaignRepo: Repository<Campaign>,

    @Optional()
    private readonly recordLists?: RecordListsService,
  ) {}

  /**
   * Avisos de un mensaje entrante (no bloquea ni lanza):
   * - Campana de la web: a los colaboradores de la bandeja, una por conversación sin leer
   *   (si ya existe se actualiza el texto). Sin push.
   * - Push al móvil: a los usuarios asignados al contacto (responsable y equipo asignado).
   */
  private notifyInboundMessage(
    inbox: Inbox,
    conversation: Conversation,
    contactPhone: string | null | undefined,
    content: string | null | undefined,
    messageType: string,
  ): void {
    const body = (content || `[${messageType}]`).substring(0, 120);

    void (async () => {
      let contactLabel = conversation.contactName || contactPhone || 'Contacto';
      if (conversation.recordId) {
        const record = await this.clientRecordRepo.findOne({ where: { id: conversation.recordId } });
        if (record) contactLabel = record.fullName || record.firstName || contactLabel;
      }
      const title = `Nuevo mensaje de ${contactLabel}`;

      void this.notificationsService.pushNewMessage({
        tenantId: inbox.tenantId,
        recordId: conversation.recordId,
        conversationId: conversation.id,
        inboxId: inbox.id,
        title,
        body,
      });

      const userIds = await this.notificationsService.getInboxCollaboratorUserIds(inbox.id);
      for (const uid of userIds) {
        const existing = await this.notificationsService
          .findUnreadByConversation(uid, conversation.id)
          .catch(() => null);
        if (existing) {
          this.notificationsService.updateBody(existing.id, body, { push: false }).catch(() => {});
        } else {
          this.notificationsService
            .notify(
              {
                tenantId: inbox.tenantId,
                userId: uid,
                type: 'message_received',
                title,
                body,
                link: `/${inbox.tenantId}/comunicaciones/conversaciones/${conversation.id}`,
                metadata: { conversationId: conversation.id, inboxId: inbox.id, messageType },
              },
              { push: false },
            )
            .catch(() => {});
        }
      }
    })().catch(() => {});
  }

  // === INBOXES ===

  async getInboxes(tenantId: string): Promise<Inbox[]> {
    return this.inboxRepo.find({
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });
  }

  /** Canales que pueden usarse como origen de una campaña. */
  private static readonly CAMPAIGN_CHANNELS = new Set([
    'sms',
    'whatsapp',
    'llamada',
    'email',
    'email_transaccional',
  ]);

  /**
   * Inboxes elegibles para crear campañas, con la elegibilidad ya resuelta.
   *
   * Un inbox de `email_transaccional` (Mailgun) no marca su estado en
   * `Inbox.status`; su verificación vive en `EmailDomainConfig.domainStatus`.
   * Por eso aquí resolvemos `connected` combinando ambas fuentes:
   *   - email_transaccional → conectado si su dominio está verificado.
   *   - resto de canales     → conectado si `Inbox.status === 'connected'`.
   *
   * El frontend ya no necesita conocer esta regla: recibe `connected` listo.
   */
  async getCampaignInboxes(tenantId: string): Promise<
    Array<{
      id: string;
      name: string;
      channel: string;
      channelName: string | null;
      connected: boolean;
    }>
  > {
    const inboxes = await this.inboxRepo.find({
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });

    const campaignInboxes = inboxes.filter((i) =>
      ChatsService.CAMPAIGN_CHANNELS.has(i.channel),
    );
    if (campaignInboxes.length === 0) return [];

    // Resolver verificación de dominio solo para los inboxes de email transaccional.
    const emailTxInboxIds = campaignInboxes
      .filter((i) => i.channel === 'email_transaccional')
      .map((i) => i.id);

    const verifiedInboxIds = new Set<string>();
    if (emailTxInboxIds.length > 0) {
      const configs = await this.emailDomainService.findByTenant(tenantId);
      for (const cfg of configs) {
        if (
          cfg.domainStatus === 'verified' &&
          emailTxInboxIds.includes(cfg.inboxId)
        ) {
          verifiedInboxIds.add(cfg.inboxId);
        }
      }
    }

    return campaignInboxes.map((i) => ({
      id: i.id,
      name: i.name,
      channel: i.channel,
      channelName: i.channelName,
      connected:
        i.channel === 'email_transaccional'
          ? verifiedInboxIds.has(i.id)
          : i.status === 'connected',
    }));
  }

  /**
   * Bootstrap de la vista de conversaciones: consolida en una sola respuesta
   * los datos que el frontend necesita al abrir el chat (inboxes, primera
   * página de conversaciones, labels y miembros del tenant). Ejecuta las
   * consultas en paralelo para minimizar la latencia total.
   */
  async getBootstrap(
    tenantId: string,
    opts: {
      inboxIds?: string[];
      labelIds?: string[];
      hideCampaign?: boolean;
      assignment?: AssignmentFilter;
      view?: ConvViewFilter;
      assignedTo?: string;
      userId?: string;
      search?: string;
      recordFilters?: Array<{ field: string; operator: string; value: string }>;

      limit: number;
      offset: number;
    },
  ): Promise<{
    inboxes: Inbox[];
    conversations: { data: Conversation[]; total: number };
    labels: Label[];
    members: UserTenant[];
  }> {
    const convOpts: ConvListOpts = {
      limit: opts.limit,
      offset: opts.offset,
      labelIds: opts.labelIds ?? [],
      hideCampaign: opts.hideCampaign,
      assignment: opts.assignment,
      view: opts.view,
      assignedTo: opts.assignedTo,
      userId: opts.userId,
      search: opts.search,
      recordFilters: opts.recordFilters,

    };
    const conversationsPromise =
      opts.inboxIds && opts.inboxIds.length > 0
        ? this.getConversationsByInboxes(opts.inboxIds, convOpts)
        : this.getConversationsByTenantPaginated(tenantId, convOpts);

    const [inboxes, conversations, labels, members] = await Promise.all([
      this.getInboxes(tenantId),
      conversationsPromise,
      this.getLabels(tenantId),
      this.userTenantRepo.find({
        where: [
          { tenantId, status: 'active' },
          { tenantId, status: 'pending' },
        ],
        relations: { user: true },
        order: { createdAt: 'ASC' },
      }),
    ]);

    return { inboxes, conversations, labels, members };
  }

  async createInbox(data: {
    tenantId: string;
    name: string;
    channel: string;
  }): Promise<Inbox> {
    const defaultSchedule = {
      lunes: { enabled: true, start: '08:00', end: '18:00' },
      martes: { enabled: true, start: '08:00', end: '18:00' },
      miercoles: { enabled: true, start: '08:00', end: '18:00' },
      jueves: { enabled: true, start: '08:00', end: '18:00' },
      viernes: { enabled: true, start: '08:00', end: '18:00' },
      sabado: { enabled: false, start: '09:00', end: '13:00' },
      domingo: { enabled: false, start: '09:00', end: '13:00' },
      festivos: { enabled: false, start: '09:00', end: '13:00' },
    };
    const alwaysConnected = ['sms', 'llamada', 'form', 'email', 'chat'];
    const status = alwaysConnected.includes(data.channel)
      ? 'connected'
      : 'disconnected';
    const inbox = this.inboxRepo.create({
      ...data,
      status,
      metadata: { schedule: defaultSchedule },
    });
    return this.inboxRepo.save(inbox);
  }

  async deleteInbox(id: string): Promise<{ softDeleted: boolean }> {
    const inbox = await this.inboxRepo.findOne({ where: { id } });

    // Si es un inbox de Evolution, eliminar la instancia en Evolution API
    if (
      inbox &&
      inbox.channel === 'evolution' &&
      inbox.metadata?.evolutionInstanceName
    ) {
      try {
        await this.evolutionService.deleteInstance(
          inbox.metadata.evolutionInstanceName,
        );
      } catch (err: any) {
        console.warn(
          `[DeleteInbox] Failed to delete Evolution instance: ${err.message}`,
        );
      }
    }

    const conversationCount = await this.conversationRepo.count({
      where: { inboxId: id },
    });
    if (conversationCount > 0) {
      // Soft delete — inbox has conversations
      await this.inboxRepo.softDelete(id);
      return { softDeleted: true };
    }
    // Hard delete — no conversations
    await this.inboxRepo.delete(id);
    return { softDeleted: false };
  }

  // === INBOX COLLABORATORS ===

  async getCollaborators(inboxId: string): Promise<InboxCollaborator[]> {
    return this.collaboratorRepo.find({
      where: { inboxId },
      order: { createdAt: 'ASC' },
    });
  }

  async addCollaborator(
    inboxId: string,
    type: string,
    referenceId: string,
  ): Promise<InboxCollaborator> {
    const existing = await this.collaboratorRepo.findOne({
      where: { inboxId, type, referenceId },
    });
    if (existing) return existing;
    const collab = this.collaboratorRepo.create({ inboxId, type, referenceId });
    return this.collaboratorRepo.save(collab);
  }

  async removeCollaborator(collaboratorId: string): Promise<void> {
    await this.collaboratorRepo.delete(collaboratorId);
  }

  async updateInbox(id: string, data: Partial<Inbox>): Promise<Inbox> {
    const inbox = await this.findInboxById(id);
    Object.assign(inbox, data);
    return this.inboxRepo.save(inbox);
  }

  /**
   * Guarda las reglas de automatización por palabra clave del canal. Hace merge
   * sobre inbox.metadata.automations sin pisar el resto de metadata. Normaliza y
   * limpia cada regla (keywords sin vacíos, matchType válido, acciones válidas).
   */
  async updateAutomations(id: string, rules: any[]): Promise<Inbox> {
    const inbox = await this.findInboxById(id);
    const VALID_MATCH = new Set(['exact', 'contains', 'startsWith']);
    const VALID_ACTIONS = new Set([
      'set_status',
      'set_opt_in_whatsapp',
      'set_opt_in_email',
      'add_tag',
      'remove_tag',
      'set_conversation_status',
      'assign_agent',
      'assign_team',
      'reply',
      'reply_template',
    ]);

    const clean = (Array.isArray(rules) ? rules : []).map((r, i) => {
      const keywords = (Array.isArray(r?.keywords) ? r.keywords : [])
        .map((k: any) => String(k || '').trim())
        .filter((k: string) => k.length > 0);
      const actions = (Array.isArray(r?.actions) ? r.actions : [])
        .filter((a: any) => a && VALID_ACTIONS.has(a.type))
        .map((a: any) => ({
          type: a.type,
          ...(a.value !== undefined ? { value: a.value } : {}),
          ...(a.message !== undefined
            ? { message: String(a.message || '') }
            : {}),
          // Campos de la acción "reply_template" (responder con plantilla de WhatsApp)
          ...(a.templateName !== undefined
            ? { templateName: String(a.templateName || '') }
            : {}),
          ...(a.templateLanguage !== undefined
            ? { templateLanguage: String(a.templateLanguage || 'es') }
            : {}),
          ...(a.templateCategory !== undefined
            ? { templateCategory: String(a.templateCategory || '') }
            : {}),
          ...(Array.isArray(a.templateComponents)
            ? { templateComponents: a.templateComponents }
            : {}),
          ...(a.templateVariables && typeof a.templateVariables === 'object'
            ? {
                templateVariables: Object.fromEntries(
                  Object.entries(a.templateVariables).map(([k, v]) => [
                    String(k),
                    String(v ?? ''),
                  ]),
                ),
              }
            : {}),
        }));
      return {
        id: r?.id || `rule_${Date.now()}_${i}`,
        name: String(r?.name || `Regla ${i + 1}`).trim(),
        enabled: r?.enabled !== false,
        matchType: VALID_MATCH.has(r?.matchType) ? r.matchType : 'exact',
        keywords,
        actions,
      };
    });

    inbox.metadata = { ...(inbox.metadata || {}), automations: clean };
    return this.inboxRepo.save(inbox);
  }

  /**
   * Guarda la configuración de la "plantilla de bienvenida" del canal: la
   * plantilla de WhatsApp que se envía automáticamente cuando un contacto
   * escribe por PRIMERA vez (conversación nueva). Hace merge sobre
   * inbox.metadata.firstMessageTemplate sin pisar el resto de metadata.
   *
   * Solo aplica a canales de WhatsApp. Si `enabled` es true, `templateName` es
   * obligatorio. La forma del config espeja la acción `reply_template` de las
   * automatizaciones para poder reutilizar el mismo envío.
   */
  async updateFirstMessageTemplate(
    id: string,
    cfg: {
      enabled?: boolean;
      templateName?: string;
      templateLanguage?: string;
      templateCategory?: string;
      templateComponents?: any[];
      templateVariables?: Record<string, string>;
    },
  ): Promise<Inbox> {
    const inbox = await this.findInboxById(id);
    if (inbox.channel !== 'whatsapp') {
      throw new BadRequestException(
        'La plantilla de bienvenida solo está disponible para canales de WhatsApp.',
      );
    }

    const enabled = cfg?.enabled === true;
    const templateName = String(cfg?.templateName || '').trim();
    if (enabled && !templateName) {
      throw new BadRequestException(
        'Debes seleccionar una plantilla para activar la bienvenida automática.',
      );
    }

    const clean = {
      enabled,
      templateName,
      templateLanguage: String(cfg?.templateLanguage || 'es').trim() || 'es',
      templateCategory: String(cfg?.templateCategory || '').trim(),
      templateComponents: Array.isArray(cfg?.templateComponents)
        ? cfg!.templateComponents
        : [],
      templateVariables:
        cfg?.templateVariables && typeof cfg.templateVariables === 'object'
          ? Object.fromEntries(
              Object.entries(cfg.templateVariables).map(([k, v]) => [
                String(k),
                String(v ?? ''),
              ]),
            )
          : {},
    };

    inbox.metadata = { ...(inbox.metadata || {}), firstMessageTemplate: clean };
    return this.inboxRepo.save(inbox);
  }

  async findInboxById(id: string): Promise<Inbox> {
    const inbox = await this.inboxRepo.findOne({ where: { id } });
    if (!inbox) throw new NotFoundException('Inbox not found');
    return inbox;
  }

  /**
   * Regla A: un tenant solo puede estar vinculado a UNA WABA.
   *
   * Verifica que, al conectar un número de WhatsApp, el tenant no tenga ya
   * otro inbox de WhatsApp vinculado a una WABA distinta. Un mismo tenant SÍ
   * puede tener varios números/inboxes de la MISMA WABA (por eso solo se
   * rechaza cuando el `wabaId` existente es diferente). Varios tenants pueden
   * compartir la misma WABA; esta regla no lo impide.
   *
   * @param currentInboxId Inbox que se está conectando (se excluye de la
   *   comparación para permitir reconectar el mismo número).
   */
  private async assertSingleWabaPerTenant(
    tenantId: string,
    wabaId: string,
    currentInboxId: string,
  ): Promise<void> {
    const whatsappInboxes = await this.inboxRepo.find({
      where: { tenantId, channel: 'whatsapp' },
    });
    const conflict = whatsappInboxes.find(
      (i) => i.id !== currentInboxId && i.wabaId && i.wabaId !== wabaId,
    );
    if (conflict) {
      throw new BadRequestException(
        `Este tenant ya está vinculado a la WABA ${conflict.wabaId}. ` +
          `No se puede conectar un número de una WABA distinta (${wabaId}).`,
      );
    }
  }

  async getTenantByInboxId(inboxId: string): Promise<{ slug: string } | null> {
    const inbox = await this.inboxRepo.findOne({
      where: { id: inboxId },
      relations: { tenant: true },
    });
    return inbox?.tenant || null;
  }

  // === OAUTH ===

  getOAuthUrl(inboxId: string, channel: string): string {
    const appId = this.configService.get<string>('META_APP_ID');
    const baseUrl =
      this.configService.get<string>('META_BASE_URL') ||
      'http://localhost:3001';
    const redirectUri = `${baseUrl}/api/chats/oauth/callback`;

    if (channel === 'instagram') {
      // Instagram uses its own OAuth flow
      const igAppId = this.configService.get<string>('INSTAGRAM_APP_ID');
      const scopes =
        'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments';
      const state = JSON.stringify({ inboxId, channel });
      return `https://www.instagram.com/oauth/authorize?client_id=${igAppId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes}&state=${encodeURIComponent(state)}`;
    }

    let scopes: string;
    switch (channel) {
      case 'whatsapp':
        scopes =
          'whatsapp_business_management,whatsapp_business_messaging,business_management';
        break;
      case 'messenger':
        scopes = 'pages_messaging,pages_show_list,pages_manage_metadata';
        break;
      default:
        scopes = 'pages_show_list';
    }

    const state = JSON.stringify({ inboxId, channel });
    return `https://www.facebook.com/v21.0/dialog/oauth?client_id=${appId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${scopes}&state=${encodeURIComponent(state)}&response_type=code`;
  }

  async handleOAuthCallback(code: string, state: string): Promise<Inbox> {
    const { inboxId, channel } = JSON.parse(state);
    const baseUrl =
      this.configService.get<string>('META_BASE_URL') ||
      'http://localhost:3001';
    const redirectUri = `${baseUrl}/api/chats/oauth/callback`;

    if (channel === 'instagram') {
      // Instagram OAuth: exchange code using Instagram app credentials
      const igAppId = this.configService.get<string>('INSTAGRAM_APP_ID');
      const igAppSecret = this.configService.get<string>(
        'INSTAGRAM_APP_SECRET',
      );

      // Exchange code for short-lived token
      const tokenRes = await fetch(
        'https://api.instagram.com/oauth/access_token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: igAppId!,
            client_secret: igAppSecret!,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
            code,
          }),
        },
      );
      const tokenData = await tokenRes.json();

      if (!tokenData.access_token) {
        console.error('[Instagram OAuth] Token exchange failed:', tokenData);
        throw new Error('Failed to exchange code for token');
      }

      // Exchange for long-lived token
      const longRes = await fetch(
        `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${igAppSecret}&access_token=${tokenData.access_token}`,
      );
      const longData = await longRes.json();
      const igLongToken = longData.access_token || tokenData.access_token;

      // Get Instagram user info
      const inbox = await this.findInboxById(inboxId);
      const igUserId = tokenData.user_id;

      try {
        const profileRes = await fetch(
          `https://graph.instagram.com/v21.0/${igUserId}?fields=username,name,profile_picture_url&access_token=${igLongToken}`,
        );
        const profile = await profileRes.json();
        inbox.channelName = profile.username ? `@${profile.username}` : null;
        inbox.metadata = {
          ...inbox.metadata,
          instagramUserId: igUserId,
          instagramUsername: profile.username,
        };
      } catch (err) {
        console.error('[Instagram OAuth] Failed to get profile:', err);
      }

      inbox.accessToken = igLongToken;
      inbox.pageId = String(igUserId); // Use IG user ID as pageId for message routing
      inbox.status = 'connected';

      // Subscribe Instagram account to webhook for messages
      try {
        await fetch(
          `https://graph.instagram.com/v21.0/${igUserId}/subscribed_apps`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subscribed_fields: ['messages'],
              access_token: igLongToken,
            }),
          },
        );
        console.log(`[Instagram] Subscribed account ${igUserId} to webhook`);
      } catch (err) {
        console.error('[Instagram] Failed to subscribe to webhook:', err);
      }

      return this.inboxRepo.save(inbox);
    }

    // Facebook OAuth (Messenger/WhatsApp)
    const appId = this.configService.get<string>('META_APP_ID');
    const appSecret = this.configService.get<string>('META_APP_SECRET');

    // Exchange code for short-lived token
    const tokenUrl = `https://graph.facebook.com/v21.0/oauth/access_token?client_id=${appId}&redirect_uri=${encodeURIComponent(redirectUri)}&client_secret=${appSecret}&code=${code}`;
    const tokenRes = await fetch(tokenUrl);
    const tokenData = await tokenRes.json();

    if (!tokenData.access_token) {
      console.error('[OAuth] Token exchange failed:', tokenData);
      throw new Error('Failed to exchange code for token');
    }

    // Exchange for long-lived token
    const fbLongUrl = `https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id=${appId}&client_secret=${appSecret}&fb_exchange_token=${tokenData.access_token}`;
    const fbLongRes = await fetch(fbLongUrl);
    const fbLongData = await fbLongRes.json();
    const fbLongToken = fbLongData.access_token || tokenData.access_token;

    const inbox = await this.findInboxById(inboxId);

    if (channel === 'whatsapp') {
      // Get WABA info
      const wabaRes = await fetch(
        `https://graph.facebook.com/v21.0/me/businesses?access_token=${fbLongToken}`,
      );
      const wabaData = await wabaRes.json();
      // Try to get WABA and phone number
      // For now store the token — user can configure phone number separately
      inbox.accessToken = fbLongToken;
      inbox.status = 'connected';
      inbox.metadata = { ...inbox.metadata, businesses: wabaData.data };
    } else if (channel === 'messenger') {
      // Get pages
      const pagesRes = await fetch(
        `https://graph.facebook.com/v21.0/me/accounts?access_token=${fbLongToken}`,
      );
      const pagesData = await pagesRes.json();
      const pages = pagesData.data || [];

      if (pages.length > 0) {
        const page = pages[0]; // Use first page — could let user pick
        inbox.pageId = page.id;
        inbox.accessToken = page.access_token; // Page token is already long-lived
        inbox.channelName = page.name;
        inbox.status = 'connected';

        if (channel === 'instagram') {
          // Get Instagram Business Account linked to this page
          try {
            const igRes = await fetch(
              `https://graph.facebook.com/v21.0/${page.id}?fields=instagram_business_account&access_token=${page.access_token}`,
            );
            const igData = await igRes.json();
            if (igData.instagram_business_account?.id) {
              inbox.metadata = {
                ...inbox.metadata,
                instagramAccountId: igData.instagram_business_account.id,
              };
              // Get Instagram username
              const igProfileRes = await fetch(
                `https://graph.facebook.com/v21.0/${igData.instagram_business_account.id}?fields=username,name&access_token=${page.access_token}`,
              );
              const igProfile = await igProfileRes.json();
              inbox.channelName = igProfile.username
                ? `@${igProfile.username}`
                : page.name;
            }
          } catch (err) {
            console.error('[OAuth] Failed to get Instagram account:', err);
          }
        }

        // Subscribe page to webhook
        const subscribedFields =
          channel === 'messenger'
            ? ['messages', 'messaging_postbacks']
            : ['messages', 'messaging_postbacks'];

        await fetch(
          `https://graph.facebook.com/v21.0/${page.id}/subscribed_apps`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              access_token: page.access_token,
              subscribed_fields: subscribedFields,
            }),
          },
        );
      }
    }

    return this.inboxRepo.save(inbox);
  }

  // === WHATSAPP EMBEDDED SIGNUP ===

  async manualConnect(
    inboxId: string,
    data: {
      accessToken: string;
      phoneNumberId?: string;
      wabaId?: string;
      pageId?: string;
    },
  ): Promise<Inbox> {
    const inbox = await this.findInboxById(inboxId);

    // Regla A: el tenant solo puede estar vinculado a una WABA.
    if (data.wabaId) {
      await this.assertSingleWabaPerTenant(
        inbox.tenantId,
        data.wabaId,
        inbox.id,
      );
    }

    inbox.accessToken = data.accessToken;
    inbox.status = 'connected';

    if (data.phoneNumberId) inbox.phoneNumberId = data.phoneNumberId;
    if (data.wabaId) inbox.wabaId = data.wabaId;
    if (data.pageId) inbox.pageId = data.pageId;

    // Try to get phone display name for WhatsApp
    if (inbox.channel === 'whatsapp' && data.phoneNumberId) {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${data.phoneNumberId}?fields=display_phone_number,verified_name&access_token=${data.accessToken}`,
        );
        const phoneData = await res.json();
        inbox.channelName =
          phoneData.display_phone_number || phoneData.verified_name || null;
      } catch (error) {
        console.error('[Manual Connect] Error fetching phone info:', error);
      }

      // Subscribe WABA to webhook if we have wabaId
      if (data.wabaId) {
        await this.subscribeWabaToWebhook(
          data.wabaId,
          data.accessToken,
          'Manual Connect',
        );
      }
    }

    return this.inboxRepo.save(inbox);
  }

  // === EMAIL SMTP ===

  async configureSmtp(
    inboxId: string,
    smtpConfig: {
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
      fromName: string;
      fromEmail: string;
      defaultSubject?: string;
    },
  ) {
    const inbox = await this.findInboxById(inboxId);
    inbox.metadata = {
      ...inbox.metadata,
      smtp: smtpConfig,
    };
    inbox.channelName = smtpConfig.fromEmail;
    inbox.status = 'connected';
    await this.inboxRepo.save(inbox);
    return { status: 'configured', channelName: smtpConfig.fromEmail };
  }

  async testSmtp(smtpConfig: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    fromName: string;
    fromEmail: string;
  }) {
    try {
      const nodemailer = await import('nodemailer');
      const transporter = nodemailer.createTransport({
        host: smtpConfig.host,
        port: smtpConfig.port || 465,
        secure: smtpConfig.secure ?? true,
        auth: { user: smtpConfig.user, pass: smtpConfig.pass },
      });
      await transporter.verify();
      return { success: true };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  }

  async sendTestEmail(
    inboxId: string,
    options: {
      to: string;
      subject: string;
      html: string;
      variables?: Record<string, string>;
      fromName?: string;
    },
  ) {
    const inbox = await this.findInboxById(inboxId);
    const smtpConfig = inbox.metadata?.smtp;
    if (!smtpConfig?.host || !smtpConfig?.user || !smtpConfig?.pass) {
      return { success: false, error: 'SMTP no configurado para esta bandeja' };
    }

    // Replace variables in subject and html
    let { subject, html } = options;
    if (options.variables) {
      for (const [key, value] of Object.entries(options.variables)) {
        const regex = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
        subject = subject.replace(regex, value);
        html = html.replace(regex, value);
      }
    }

    // Resolve the unsubscribe token so the test email shows the real link.
    // Canonical {{unsubscribe_url}} plus the {{unsuscribe_url}} typo alias.
    // In the HTML body it becomes a clickable link (collapsing any wrapping
    // <u>…</u>); in the subject, where HTML is not allowed, it becomes the raw URL.
    const unsubscribeUrl = this.emailUnsubscribeService.getUnsubscribeUrl(
      inbox.tenantId,
      options.to,
    );
    const unsubRegex = /\{\{\s*(?:unsubscribe_url|unsuscribe_url)\s*\}\}/gi;
    const unsubscribeLink = `<a href="${unsubscribeUrl}" style="color:inherit;text-decoration:underline;">Cancelar suscripción</a>`;
    subject = subject.replace(unsubRegex, unsubscribeUrl);
    html = html
      .replace(
        /<u>\s*\{\{\s*(?:unsubscribe_url|unsuscribe_url)\s*\}\}\s*<\/u>/gi,
        unsubscribeLink,
      )
      .replace(unsubRegex, unsubscribeLink);

    try {
      const nodemailer = await import('nodemailer');
      const transporter = nodemailer.createTransport({
        host: smtpConfig.host,
        port: smtpConfig.port || 465,
        secure: smtpConfig.secure ?? true,
        auth: { user: smtpConfig.user, pass: smtpConfig.pass },
      });

      const senderName =
        options.fromName?.trim() || smtpConfig.fromName || 'Smartee';
      const from = `"${senderName}" <${smtpConfig.fromEmail || smtpConfig.user}>`;
      await transporter.sendMail({ from, to: options.to, subject, html });
      return { success: true };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  }

  async handleWhatsAppEmbeddedSignup(
    code: string,
    inboxId: string,
  ): Promise<Inbox> {
    const appId = this.configService.get<string>('META_APP_ID');
    const appSecret = this.configService.get<string>('META_APP_SECRET');

    // Exchange code for token
    const tokenUrl = `https://graph.facebook.com/v21.0/oauth/access_token?client_id=${appId}&client_secret=${appSecret}&code=${code}`;
    const tokenRes = await fetch(tokenUrl);
    const tokenData = await tokenRes.json();

    if (!tokenData.access_token) {
      console.error('[WhatsApp Embedded] Token exchange failed:', tokenData);
      throw new Error('Failed to exchange code for token');
    }

    // Exchange for a long-lived token (60 days, auto-renewable by the system user)
    let accessToken = tokenData.access_token;
    try {
      const longLivedRes = await fetch(
        `https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id=${appId}&client_secret=${appSecret}&fb_exchange_token=${accessToken}`,
      );
      const longLivedData = await longLivedRes.json();
      if (longLivedData.access_token) {
        accessToken = longLivedData.access_token;
        console.log('[WhatsApp Embedded] Exchanged for long-lived token');
      } else {
        console.warn(
          '[WhatsApp Embedded] Long-lived token exchange failed, using short-lived:',
          longLivedData,
        );
      }
    } catch (err) {
      console.warn('[WhatsApp Embedded] Long-lived token exchange error:', err);
    }
    let wabaId: string | null = null;
    let phoneNumberId: string | null = null;
    let phoneDisplay: string | null = null;

    try {
      // Debug token to get granular scopes and target IDs
      const sharedRes = await fetch(
        `https://graph.facebook.com/v21.0/debug_token?input_token=${accessToken}&access_token=${appId}|${appSecret}`,
      );
      const sharedData = await sharedRes.json();
      const granularScopes = sharedData.data?.granular_scopes || [];

      const waScope = granularScopes.find(
        (s: any) => s.scope === 'whatsapp_business_management',
      );
      if (waScope?.target_ids?.length > 0) wabaId = waScope.target_ids[0];

      const msgScope = granularScopes.find(
        (s: any) => s.scope === 'whatsapp_business_messaging',
      );
      if (msgScope?.target_ids?.length > 0) {
        // This might be phone number ID or WABA ID depending on the token type
        // We'll verify it below by fetching phone numbers from WABA
        phoneNumberId = msgScope.target_ids[0];
      }

      // Always fetch phone numbers from WABA to get the correct phone number ID
      if (wabaId) {
        const phonesRes = await fetch(
          `https://graph.facebook.com/v21.0/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name&access_token=${accessToken}`,
        );
        const phonesData = await phonesRes.json();
        if (phonesData.data?.length > 0) {
          phoneNumberId = phonesData.data[0].id;
          phoneDisplay =
            phonesData.data[0].display_phone_number ||
            phonesData.data[0].verified_name;
        }
      }

      if (phoneNumberId && !phoneDisplay) {
        const phoneRes = await fetch(
          `https://graph.facebook.com/v21.0/${phoneNumberId}?fields=display_phone_number,verified_name&access_token=${accessToken}`,
        );
        const phoneData = await phoneRes.json();
        phoneDisplay =
          phoneData.display_phone_number || phoneData.verified_name || null;
      }
    } catch (error) {
      console.error('[WhatsApp Embedded] Error getting WABA info:', error);
    }

    const inbox = await this.findInboxById(inboxId);

    // Regla A: el tenant solo puede estar vinculado a una WABA.
    if (wabaId) {
      await this.assertSingleWabaPerTenant(inbox.tenantId, wabaId, inbox.id);
    }

    inbox.accessToken = accessToken;
    // Cuenta de mensajes con la que se envía: la de la WABA conectada. Sin ella Meta la elige según el token y puede
    // tomar una a la que el token no llega (#10 «Viewer cannot access the provided Paid Message Account»).
    if (wabaId && (inbox.wabaId !== wabaId || !inbox.messagingAccountId)) inbox.messagingAccountId = wabaId;
    inbox.wabaId = wabaId;
    inbox.phoneNumberId = phoneNumberId;
    inbox.channelName = phoneDisplay;
    inbox.status = phoneNumberId ? 'connected' : 'pending';
    inbox.metadata = { ...inbox.metadata, embeddedSignup: true };

    // Coexistencia: el número también está en la app WhatsApp Business. Se
    // detecta con `is_on_biz_app` en el número (no depende de lo que envíe el
    // frontend). En ese caso NO se registra el número (ya está registrado).
    const isCoexistence = phoneNumberId
      ? await this.isPhoneOnBusinessApp(phoneNumberId, accessToken)
      : false;
    if (isCoexistence) {
      const coexistence: CoexistenceMetadata = {
        enabled: true,
        onboardedAt: new Date().toISOString(),
        historyStatus: 'pending',
      };
      inbox.metadata = { ...inbox.metadata, coexistence };
    }

    // Subscribe WABA to webhook
    if (wabaId) {
      await this.subscribeWabaToWebhook(
        wabaId,
        accessToken,
        'WhatsApp Embedded',
        isCoexistence ? COEXISTENCE_SUBSCRIBED_FIELDS : undefined,
      );
    }

    const saved = await this.inboxRepo.save(inbox);

    // Meta da 24 h para iniciar la sincronización: se lanza de inmediato y en
    // segundo plano para no bloquear la respuesta del onboarding.
    if (isCoexistence && phoneNumberId) {
      this.runCoexistenceSync(saved.id).catch((err) =>
        console.error(
          `[Coexistence] Sync falló para inbox ${saved.id}:`,
          err?.message || err,
        ),
      );
    }
    return saved;
  }

  /**
   * True si el número está en uso a la vez en la app WhatsApp Business y en la
   * Cloud API (`is_on_biz_app`).
   */
  private async isPhoneOnBusinessApp(
    phoneNumberId: string,
    accessToken: string,
  ): Promise<boolean> {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${phoneNumberId}?fields=is_on_biz_app,platform_type`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      const data = await res.json().catch(() => ({}));
      return data?.is_on_biz_app === true;
    } catch (err) {
      console.warn('[Coexistence] No se pudo leer is_on_biz_app:', err);
      return false;
    }
  }

  /**
   * Suscribe la app a los webhooks de una WABA, pidiendo EXPLÍCITAMENTE el campo
   * `messages` (mensajes entrantes + estados). Sin `subscribed_fields`, Meta
   * puede no entregar los mensajes entrantes, con lo que la bandeja nunca los
   * recibe. Verifica además qué campos quedaron suscritos para dejar rastro.
   */
  private async subscribeWabaToWebhook(
    wabaId: string,
    accessToken: string,
    tag: string,
    fields: string[] = ['messages'],
  ): Promise<void> {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${wabaId}/subscribed_apps`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            access_token: accessToken,
            subscribed_fields: fields,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        console.error(
          `[${tag}] subscribed_apps falló para WABA ${wabaId}:`,
          JSON.stringify(data).slice(0, 300),
        );
      } else {
        console.log(`[${tag}] Suscrito WABA ${wabaId} a: ${fields.join(', ')}`);
      }

      // Verificar qué campos quedaron suscritos (diagnóstico).
      try {
        const check = await fetch(
          `https://graph.facebook.com/v21.0/${wabaId}/subscribed_apps?access_token=${accessToken}`,
        );
        const checkData = await check.json().catch(() => ({}));
        console.log(
          `[${tag}] subscribed_apps actuales de WABA ${wabaId}:`,
          JSON.stringify(checkData).slice(0, 400),
        );
      } catch {
        /* no-op */
      }
    } catch (err) {
      console.error(`[${tag}] Error al suscribir WABA ${wabaId}:`, err);
    }
  }

  /**
   * Re-suscribe la WABA de un inbox de WhatsApp ya conectado al campo `messages`
   * y devuelve el estado actual de suscripción que reporta Meta. Pensado para
   * reparar números que están conectados pero no reciben mensajes entrantes.
   */
  async resubscribeInboxWebhook(
    inboxId: string,
  ): Promise<{ ok: boolean; reason?: string; subscribed?: any }> {
    const inbox = await this.findInboxById(inboxId);

    if (inbox.channel !== 'whatsapp') {
      return { ok: false, reason: 'El canal no es de WhatsApp' };
    }
    if (!inbox.wabaId || !inbox.accessToken) {
      return {
        ok: false,
        reason: 'Falta wabaId o accessToken en el canal. Reconecta el número.',
      };
    }

    await this.subscribeWabaToWebhook(
      inbox.wabaId,
      inbox.accessToken,
      'Resubscribe',
      inbox.metadata?.coexistence?.enabled
        ? COEXISTENCE_SUBSCRIBED_FIELDS
        : undefined,
    );

    // Devolver los campos suscritos actuales para diagnóstico desde el frontend.
    try {
      const check = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.wabaId}/subscribed_apps?access_token=${inbox.accessToken}`,
      );
      const subscribed = await check.json().catch(() => ({}));
      return { ok: true, subscribed };
    } catch (err: any) {
      return {
        ok: true,
        reason: `Suscrito, pero no se pudo verificar: ${err?.message || err}`,
      };
    }
  }

  // === WEBHOOK ===

  async handleWebhook(body: any): Promise<void> {
    console.log('[Webhook] Received:', JSON.stringify(body).substring(0, 500));
    const entries = body.entry || [];

    for (const entry of entries) {
      // WhatsApp webhook
      if (entry.changes) {
        for (const change of entry.changes) {
          if (change.field === 'messages' && change.value?.messages) {
            await this.handleWhatsAppMessages(change.value);
          }
          // Status updates
          if (change.field === 'messages' && change.value?.statuses) {
            await this.handleWhatsAppStatuses(change.value.statuses);
          }
          // Coexistencia (número también en la app WhatsApp Business). Se
          // encolan y no se esperan: un `history` puede traer miles de mensajes
          // y Meta reintenta si el webhook tarda en responder.
          if (change.field === 'smb_message_echoes') {
            this.enqueueCoexistenceTask(change.value, () =>
              this.handleWhatsAppMessageEchoes(change.value),
            );
          }
          if (change.field === 'history') {
            this.enqueueCoexistenceTask(change.value, () =>
              this.handleWhatsAppHistory(change.value),
            );
          }
          if (change.field === 'smb_app_state_sync') {
            this.enqueueCoexistenceTask(change.value, () =>
              this.handleWhatsAppStateSync(change.value),
            );
          }
          if (
            change.field === 'account_update' &&
            change.value?.event === 'PARTNER_REMOVED'
          ) {
            await this.handleWhatsAppPartnerRemoved(change.value);
          }
          // Instagram messages (new API format)
          if (
            change.field === 'messages' &&
            change.value?.sender &&
            change.value?.message
          ) {
            await this.handleInstagramMessage(entry.id, change.value);
          }
        }
      }

      // Messenger webhook (legacy format with entry.messaging)
      if (entry.messaging) {
        for (const event of entry.messaging) {
          if (event.message) {
            await this.handleMessengerMessage(entry.id, event);
          }
        }
      }
    }
  }

  /**
   * Determina si un identificador de contacto de WhatsApp corresponde al nuevo
   * modelo de identidad de Meta (user_id, p. ej. "CO.2116087075782558" o su forma
   * numérica larga sin prefijo) en lugar de un número de teléfono E.164 clásico.
   *
   * Un Business-Scoped User ID (BSUID) del nuevo modelo de identidad de Meta
   * SIEMPRE llega con prefijo de país + punto (p. ej. "CO.2116087075782558" o un
   * parent BSUID "US.ENT.xxxx"). Meta lo entrega en los campos `user_id` /
   * `from_user_id`, nunca en `wa_id`.
   *
   * IMPORTANTE: un `wa_id` puramente numérico NO es un BSUID aunque tenga 16+
   * dígitos. Algunos wa_id son largos y siguen siendo teléfonos/identificadores
   * válidos que deben enviarse verbatim en `to`. Por eso la detección se basa
   * exclusivamente en el prefijo con punto, no en la longitud numérica: clasificar
   * un wa_id largo como identidad y anteponerle "CO." produce un destinatario
   * inexistente y Meta lo rechaza con 131026 ("Message undeliverable").
   */
  private isWhatsAppIdentityId(contactId: string | null | undefined): boolean {
    if (!contactId) return false;
    // Un BSUID tiene el formato "{PREFIJO}.{id}", con al menos un prefijo alfabético
    // seguido de punto (CO., US.ENT., etc.). Un identificador puramente numérico
    // (aunque sea largo) es un wa_id/teléfono, no un BSUID.
    return /^[A-Z]{2,}(\.[A-Z]{2,})*\.\d+$/.test(contactId);
  }

  /**
   * Canonicaliza el identificador de un contacto de WhatsApp del modelo de
   * identidad (BSUID). Meta a veces entrega el BSUID con prefijo ("CO.123...") y
   * a veces la forma numérica cruda ("123...") en el mismo webhook (wa_id vs
   * user_id). Para que el saliente y el entrante coincidan, cuando disponemos del
   * BSUID con prefijo lo usamos como forma canónica.
   *
   * @param waId  wa_id/teléfono numérico (puede ser la forma cruda del BSUID)
   * @param userId  user_id de identidad (normalmente con prefijo "CO.")
   * @returns el identificador canónico a usar como contactId de la conversación.
   */
  private canonicalWhatsAppContactId(
    waId: string | null,
    userId: string | null,
  ): string | null {
    // Si hay un BSUID con prefijo, esa es la forma canónica (identidad sin teléfono).
    if (userId && this.isWhatsAppIdentityId(userId)) return userId;
    // Si el userId vino sin prefijo pero el waId numérico coincide, y NO hay un
    // teléfono real distinto, seguimos prefiriendo el waId (teléfono real).
    // Teléfono real (o wa_id) tiene prioridad cuando no hay BSUID de identidad.
    return waId || userId || null;
  }

  /**
   * Construye los campos de destinatario del payload de la Cloud API según el tipo
   * de contacto.
   *
   * - Teléfono / wa_id: se envía verbatim en `to`.
   * - BSUID (identidad): se envía en el campo `recipient` (con su prefijo y punto
   *   intactos), que es lo que Meta requiere para el nuevo modelo de identidad.
   *   NO debe ir en `to`.
   */
  private buildWhatsAppRecipient(contactId: string): Record<string, any> {
    if (this.isWhatsAppIdentityId(contactId)) {
      return { recipient: contactId };
    }
    return { to: contactId };
  }

  /**
   * Resuelve el mejor destinatario para una conversación de WhatsApp.
   *
   * Prioridad de destinatario:
   *   1. Teléfono real del ClientRecord → se envía en `to` (entrega preferente).
   *   2. BSUID (whatsappId) del ClientRecord → se envía en `recipient`.
   *   3. Fallback: el contactId con el que se creó la conversación.
   *
   * Conservamos phone y whatsappId por separado en el contacto, de modo que el
   * teléfono se use cuando esté disponible y el BSUID cuando solo tengamos identidad.
   */
  private async resolveWhatsAppRecipient(
    conversation: Conversation,
  ): Promise<Record<string, any>> {
    if (conversation.recordId) {
      const record = await this.clientRecordRepo.findOne({
        where: { id: conversation.recordId },
      });
      const phone = record?.phone?.trim();
      // 1) Preferir SIEMPRE el teléfono real del contacto (entrega por `to`).
      if (phone && !this.isWhatsAppIdentityId(phone)) {
        return { to: phone.replace(/^\+/, '') };
      }
      // 2) Si no hay teléfono pero sí BSUID guardado, enviar por identidad.
      const whatsappId = record?.whatsappId?.trim();
      if (whatsappId && this.isWhatsAppIdentityId(whatsappId)) {
        return { recipient: whatsappId };
      }
    }
    // 3) Fallback: el identificador con el que se creó la conversación.
    return this.buildWhatsAppRecipient(conversation.contactId);
  }

  /**
   * Devuelve los últimos `n` dígitos de un teléfono (solo dígitos), que
   * representan el número nacional sin código de país. Se usa para comparar
   * teléfonos de forma tolerante al código de país (ej. "3203191584" debe
   * coincidir con "573203191584").
   */
  private phoneSuffix(phone: string | null | undefined, n = 10): string | null {
    if (!phone) return null;
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return null; // demasiado corto para ser fiable
    return digits.slice(-n);
  }

  /**
   * Busca un ClientRecord del tenant cuyo teléfono coincida con `phone` de forma
   * tolerante al código de país (compara los últimos 10 dígitos). Devuelve null si
   * no hay match o si el sufijo no es fiable.
   */
  private async findRecordByPhoneFlexible(
    phone: string,
    tenantId: string,
  ): Promise<ClientRecord | null> {
    const suffix = this.phoneSuffix(phone);
    if (!suffix) return null;
    return this.clientRecordRepo
      .createQueryBuilder('client')
      .where('client.tenant_id = :tenantId', { tenantId })
      .andWhere(
        "RIGHT(regexp_replace(client.phone, '\\D', '', 'g'), 10) = :suffix",
        { suffix },
      )
      .getOne();
  }

  // === COEXISTENCIA (WhatsApp Business app + Cloud API) ===

  private coexistenceQueues?: Map<string, Promise<void>>;

  /**
   * Encola una tarea de coexistencia por número (`phone_number_id`) para que
   * eco, historial y contactos se procesen de a uno y no dupliquen
   * conversaciones. No se espera: el webhook responde de inmediato.
   */
  private enqueueCoexistenceTask(
    value: any,
    task: () => Promise<void>,
  ): void {
    const queues = (this.coexistenceQueues ??= new Map());
    const key = String(value?.metadata?.phone_number_id ?? 'global');
    const prev = queues.get(key) ?? Promise.resolve();
    const next: Promise<void> = prev
      .then(task)
      .catch((err) =>
        console.error('[Coexistence] Error procesando webhook:', err),
      )
      .then(() => {
        if (queues.get(key) === next) queues.delete(key);
      });
    queues.set(key, next);
  }

  /** Mezcla cambios en `inbox.metadata.coexistence` sin tocar el resto del inbox. */
  private async patchCoexistenceMetadata(
    inboxId: string,
    patch: (current: CoexistenceMetadata) => Partial<CoexistenceMetadata>,
  ): Promise<void> {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    if (!inbox) return;
    const current = (inbox.metadata?.coexistence ?? {
      enabled: true,
      onboardedAt: new Date().toISOString(),
    }) as CoexistenceMetadata;
    await this.inboxRepo.update(inboxId, {
      metadata: {
        ...(inbox.metadata ?? {}),
        coexistence: { ...current, ...patch(current) },
      } as any,
    });
  }

  private async findWhatsAppInboxByPhoneNumberId(
    phoneNumberId: string | undefined,
  ): Promise<Inbox | null> {
    if (!phoneNumberId) return null;
    const inbox = await this.inboxRepo.findOne({ where: { phoneNumberId } });
    if (!inbox) {
      console.warn(
        `[Coexistence] No hay inbox para phone_number_id: ${phoneNumberId}`,
      );
    }
    return inbox;
  }

  /** POST /{phone-number-id}/smb_app_data. Devuelve el request_id de Meta. */
  private async requestSmbAppData(
    inbox: Inbox,
    syncType: 'smb_app_state_sync' | 'history',
  ): Promise<string | null> {
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/smb_app_data`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${inbox.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          sync_type: syncType,
        }),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) {
      throw new Error(
        data?.error?.message || `smb_app_data ${syncType} HTTP ${res.status}`,
      );
    }
    return data?.request_id ?? null;
  }

  /**
   * Inicia la sincronización de contactos y de historial tras el onboarding.
   * Cada paso solo se puede hacer una vez: los pasos que ya salieron bien se
   * omiten, así que es seguro reintentar tras un fallo (dentro de las 24 h).
   */
  async runCoexistenceSync(inboxId: string): Promise<{
    ok: boolean;
    reason?: string;
    contacts?: string;
    history?: string;
  }> {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    const co = inbox?.metadata?.coexistence as CoexistenceMetadata | undefined;
    if (!inbox || !co?.enabled) {
      return { ok: false, reason: 'El canal no está en modo coexistencia' };
    }
    if (!inbox.phoneNumberId || !inbox.accessToken) {
      return { ok: false, reason: 'Falta phoneNumberId o accessToken' };
    }
    if (Date.now() - new Date(co.onboardedAt).getTime() > COEXISTENCE_SYNC_WINDOW_MS) {
      return {
        ok: false,
        reason:
          'Pasaron más de 24 h desde el onboarding. El cliente debe desconectarse y repetir Embedded Signup.',
      };
    }
    const steps = [
      ['contactsSync', 'smb_app_state_sync'],
      ['historySync', 'history'],
    ] as const;
    const result: Record<string, string> = {};
    for (const [key, syncType] of steps) {
      if (co[key]?.status === 'ok') {
        result[key === 'contactsSync' ? 'contacts' : 'history'] = 'already_done';
        continue;
      }
      let step: CoexistenceMetadata['contactsSync'];
      try {
        const requestId = await this.requestSmbAppData(inbox, syncType);
        step = { status: 'ok', at: new Date().toISOString(), requestId };
        console.log(
          `[Coexistence] ${syncType} iniciado para inbox ${inbox.id} (request_id=${requestId})`,
        );
      } catch (err: any) {
        step = {
          status: 'failed',
          at: new Date().toISOString(),
          error: String(err?.message || err).slice(0, 300),
        };
        console.error(
          `[Coexistence] ${syncType} falló para inbox ${inbox.id}:`,
          step.error,
        );
      }
      await this.patchCoexistenceMetadata(inbox.id, () => ({ [key]: step }));
      result[key === 'contactsSync' ? 'contacts' : 'history'] = step!.status;
    }
    return {
      ok: result.contacts !== 'failed' && result.history !== 'failed',
      ...result,
    };
  }

  /**
   * Busca o crea la conversación de un contacto para mensajes que no llegaron
   * como `messages` (ecos e historial). Reconcilia con un contacto existente
   * por BSUID o teléfono, igual que el flujo de mensajes entrantes.
   */
  private async findOrCreateCoexistenceConversation(
    inbox: Inbox,
    waIdRaw: string | null,
    userId: string | null,
    contactName: string | null,
  ): Promise<Conversation | null> {
    const waId = waIdRaw ? waIdRaw.replace(/^\+/, '') : null;
    const contactId = this.canonicalWhatsAppContactId(waId, userId);
    if (!contactId) return null;

    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId },
    });
    if (conversation) return conversation;

    const bsuid = this.isWhatsAppIdentityId(userId)
      ? userId
      : this.isWhatsAppIdentityId(contactId)
        ? contactId
        : null;
    const phone = waId && !this.isWhatsAppIdentityId(waId) ? waId : null;

    let record: ClientRecord | null = null;
    if (bsuid) {
      record = await this.clientRecordRepo.findOne({
        where: { tenantId: inbox.tenantId, whatsappId: bsuid },
      });
    }
    if (!record && phone) {
      record = await this.findRecordByPhoneFlexible(phone, inbox.tenantId);
    }
    if (record) {
      conversation =
        (await this.conversationRepo.findOne({
          where: { inboxId: inbox.id, recordId: record.id },
        })) ||
        (phone
          ? await this.conversationRepo.findOne({
              where: { inboxId: inbox.id, contactId: phone },
            })
          : null);
      if (conversation) {
        if (!conversation.recordId) conversation.recordId = record.id;
        conversation.contactId = contactId;
        return this.conversationRepo.save(conversation);
      }
    }

    conversation = await this.conversationRepo.save(
      this.conversationRepo.create({
        inboxId: inbox.id,
        contactId,
        contactName: contactName || contactId,
        status: 'open',
      }),
    );
    try {
      const linked =
        record ??
        (await this.findOrCreateRecordByPhone(
          contactId,
          inbox.tenantId,
          contactName || undefined,
          inbox.id,
          userId,
          phone,
        ));
      conversation.recordId = linked.id;
      conversation = await this.conversationRepo.save(conversation);
    } catch (err: any) {
      console.error(
        '[Coexistence] No se pudo vincular el contacto (se continúa):',
        err?.message || err,
      );
    }
    return conversation;
  }

  /** Descarga el archivo de un mensaje y lo guarda en el storage. Nunca lanza. */
  private async storeCoexistenceMedia(
    inbox: Inbox,
    conversationId: string,
    messageId: string,
    n: ReturnType<typeof normalizeWhatsAppMessage>,
  ): Promise<{ mediaUrl: string | null; mimeType: string | null }> {
    if (!n.mediaId || !inbox.accessToken) {
      return { mediaUrl: null, mimeType: n.mediaMimeType };
    }
    try {
      const stored = await this.mediaStorageService.processWhatsAppMedia(
        n.mediaId,
        inbox.accessToken,
        {
          channel: 'whatsapp',
          tenantId: inbox.tenantId,
          conversationId,
          messageId,
          mimeType: n.mediaMimeType || undefined,
          filename: n.filename || undefined,
        },
      );
      return {
        mediaUrl: stored?.url || null,
        mimeType: stored?.mimeType || n.mediaMimeType,
      };
    } catch (err: any) {
      console.warn('[Coexistence] No se pudo guardar el archivo:', err?.message);
      return { mediaUrl: null, mimeType: n.mediaMimeType };
    }
  }

  /**
   * `smb_message_echoes`: mensajes que el negocio envía desde la app WhatsApp
   * Business o un dispositivo vinculado. Se guardan como salientes. No se
   * ejecutan bots, automatizaciones ni plantillas: no son mensajes del contacto.
   */
  private async handleWhatsAppMessageEchoes(value: any): Promise<void> {
    const inbox = await this.findWhatsAppInboxByPhoneNumberId(
      value?.metadata?.phone_number_id,
    );
    if (!inbox) return;

    for (const echo of value?.message_echoes ?? []) {
      // Reacción hecha desde la app WhatsApp Business: se aplica al mensaje.
      if (echo?.type === 'reaction') {
        await this.handleWhatsAppReaction(inbox, echo, 'outbound');
        continue;
      }
      if (!echo?.id) continue;
      const already = await this.messageRepo.findOne({
        where: { externalId: echo.id },
        select: { id: true },
      });
      if (already) continue;

      const { waId, userId, name } = resolveEchoContact(echo, value.contacts);
      const conversation = await this.findOrCreateCoexistenceConversation(
        inbox,
        waId,
        userId,
        name,
      );
      if (!conversation) {
        console.warn(
          `[Coexistence] Eco sin contacto resoluble: ${JSON.stringify(echo).slice(0, 200)}`,
        );
        continue;
      }

      const n = normalizeWhatsAppMessage(echo);
      const media = await this.storeCoexistenceMedia(
        inbox,
        conversation.id,
        echo.id,
        n,
      );
      const sentAt = unixToDate(echo.timestamp);
      const message = await this.messageRepo.save(
        this.messageRepo.create({
          conversationId: conversation.id,
          direction: 'outbound',
          messageType: n.messageType,
          content: n.content,
          mediaUrl: media.mediaUrl,
          mediaMimeType: media.mimeType,
          externalId: echo.id,
          replyToExternalId: echo.context?.id || null,
          status: 'sent',
          source: 'app',
          createdAt: sentAt,
        }),
      );

      conversation.lastMessage = n.content || `[${n.messageType}]`;
      conversation.lastMessageAt = sentAt;
      conversation.lastMessageSource = 'app';
      await this.conversationRepo.save(conversation);

      if (!conversation.inbox) conversation.inbox = inbox;
      this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
      this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);
    }
  }

  /**
   * `history`: historial de chats (hasta 180 días) que el negocio aceptó
   * compartir, o el aviso de que lo rechazó (error 2593109). También llega por
   * aquí el archivo de los mensajes multimedia (en `value.messages`).
   */
  private async handleWhatsAppHistory(value: any): Promise<void> {
    const inbox = await this.findWhatsAppInboxByPhoneNumberId(
      value?.metadata?.phone_number_id,
    );
    if (!inbox) return;
    const businessPhone = value?.metadata?.display_phone_number ?? null;

    if (Array.isArray(value.messages) && value.messages.length) {
      await this.attachHistoryMedia(inbox, value.messages);
    }

    for (const block of value?.history ?? []) {
      if (block?.errors?.length) {
        const declined = block.errors.some(
          (e: any) => Number(e?.code) === HISTORY_SHARING_DECLINED_CODE,
        );
        console.warn(
          `[Coexistence] history con error para inbox ${inbox.id}:`,
          JSON.stringify(block.errors).slice(0, 300),
        );
        await this.patchCoexistenceMetadata(inbox.id, () => ({
          historyStatus: declined ? 'declined' : 'failed',
        }));
        continue;
      }

      let imported = 0;
      for (const thread of block?.threads ?? []) {
        try {
          imported += await this.importHistoryThread(inbox, thread, businessPhone);
        } catch (err: any) {
          console.error(
            '[Coexistence] Error importando hilo (se continúa):',
            err?.message || err,
          );
        }
      }
      const progress = block?.metadata?.progress;
      await this.patchCoexistenceMetadata(inbox.id, (cur) => ({
        historyStatus: 'shared',
        historyProgress: typeof progress === 'number' ? progress : cur.historyProgress,
        historyMessagesImported: (cur.historyMessagesImported ?? 0) + imported,
      }));
    }
  }

  /** Importa los mensajes de un hilo del historial. Devuelve cuántos guardó. */
  private async importHistoryThread(
    inbox: Inbox,
    thread: any,
    businessPhone: string | null,
  ): Promise<number> {
    const msgs: any[] = (thread?.messages ?? []).filter((m: any) => m?.id);
    if (!msgs.length) return 0;

    const existing = new Set(
      (
        await this.messageRepo.find({
          where: { externalId: In(msgs.map((m) => m.id)) },
          select: { externalId: true },
        })
      ).map((m) => m.externalId),
    );
    const fresh = msgs
      .filter((m) => !existing.has(m.id))
      .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    if (!fresh.length) return 0;

    const { waId, userId, name } = resolveThreadContact(thread);
    const conversation = await this.findOrCreateCoexistenceConversation(
      inbox,
      waId,
      userId,
      name,
    );
    if (!conversation) return 0;

    const rows = fresh.map((m) => {
      const n = normalizeWhatsAppMessage(m);
      const outbound = isBusinessHistoryMessage(m, businessPhone);
      return this.messageRepo.create({
        conversationId: conversation.id,
        direction: outbound ? 'outbound' : 'inbound',
        messageType: n.messageType,
        content: n.content,
        externalId: m.id,
        replyToExternalId: m.context?.id || null,
        status: outbound
          ? mapHistoryStatus(m.history_context?.status)
          : 'delivered',
        source: outbound ? 'app' : null,
        createdAt: unixToDate(m.timestamp),
      });
    });
    await this.messageRepo.save(rows, { chunk: 200 });

    // Vista previa: solo si lo importado es más reciente que lo que ya hay.
    const last = rows[rows.length - 1];
    if (
      !conversation.lastMessageAt ||
      last.createdAt > conversation.lastMessageAt
    ) {
      conversation.lastMessage = last.content || `[${last.messageType}]`;
      conversation.lastMessageAt = last.createdAt;
      conversation.lastMessageSource = last.direction === 'outbound' ? 'app' : null;
      await this.conversationRepo.save(conversation);
    }
    return rows.length;
  }

  /**
   * Webhook `history` con `messages`: trae el archivo de un mensaje multimedia
   * que antes llegó como `media_placeholder`. Se actualiza ese mensaje.
   */
  private async attachHistoryMedia(inbox: Inbox, messages: any[]): Promise<void> {
    for (const m of messages) {
      if (!m?.id) continue;
      const saved = await this.messageRepo.findOne({
        where: { externalId: m.id },
      });
      if (!saved) continue;
      const n = normalizeWhatsAppMessage(m);
      if (!n.mediaId) continue;
      const media = await this.storeCoexistenceMedia(
        inbox,
        saved.conversationId,
        m.id,
        n,
      );
      if (!media.mediaUrl) continue;
      saved.messageType = n.messageType;
      saved.mediaUrl = media.mediaUrl;
      saved.mediaMimeType = media.mimeType;
      saved.content = n.content;
      await this.messageRepo.save(saved);
    }
  }

  /**
   * `smb_app_state_sync`: contactos de la libreta de la app WhatsApp Business.
   * `add` crea o completa el contacto; `remove` no borra nada del CRM.
   */
  private async handleWhatsAppStateSync(value: any): Promise<void> {
    const inbox = await this.findWhatsAppInboxByPhoneNumberId(
      value?.metadata?.phone_number_id,
    );
    if (!inbox) return;

    let imported = 0;
    for (const item of value?.state_sync ?? []) {
      const c = parseStateSyncContact(item);
      if (!c || c.action !== 'add' || (!c.phone && !c.userId)) continue;
      try {
        let record: ClientRecord | null = null;
        if (c.userId) {
          record = await this.clientRecordRepo.findOne({
            where: { tenantId: inbox.tenantId, whatsappId: c.userId },
          });
        }
        if (!record && c.phone) {
          record = await this.findRecordByPhoneFlexible(c.phone, inbox.tenantId);
        }
        const parts = (c.fullName || '').split(' ');
        if (!record) {
          await this.clientRecordRepo.save(
            this.clientRecordRepo.create({
              tenantId: inbox.tenantId,
              phone: c.phone,
              whatsappId: this.isWhatsAppIdentityId(c.userId) ? c.userId : null,
              firstName: parts[0] || null,
              lastName: parts.slice(1).join(' ') || null,
              status: 'active',
              channelSource: inbox.id,
            } as Partial<ClientRecord>),
          );
          imported++;
        } else if (!record.firstName && parts[0]) {
          // Solo completa el nombre si el contacto no lo tenía.
          record.firstName = parts[0];
          record.lastName = record.lastName || parts.slice(1).join(' ');
          await this.clientRecordRepo.save(record);
        }
      } catch (err: any) {
        console.error(
          '[Coexistence] Error importando contacto (se continúa):',
          err?.message || err,
        );
      }
    }
    if (imported) {
      await this.patchCoexistenceMetadata(inbox.id, (cur) => ({
        contactsImported: (cur.contactsImported ?? 0) + imported,
      }));
    }
  }

  /**
   * `account_update` con `PARTNER_REMOVED`: el cliente desconectó la cuenta
   * desde la app WhatsApp Business. Solo afecta canales en coexistencia.
   */
  private async handleWhatsAppPartnerRemoved(value: any): Promise<void> {
    const wabaId = value?.waba_info?.waba_id;
    if (!wabaId) return;
    const inboxes = await this.inboxRepo.find({
      where: { wabaId: String(wabaId) },
    });
    for (const inbox of inboxes) {
      if (!inbox.metadata?.coexistence?.enabled) continue;
      await this.inboxRepo.update(inbox.id, {
        status: 'disconnected',
        metadata: {
          ...inbox.metadata,
          coexistence: {
            ...inbox.metadata.coexistence,
            disconnectedAt: new Date().toISOString(),
            disconnection: value.disconnection_info ?? null,
          },
        },
      });
      console.warn(
        `[Coexistence] Inbox ${inbox.id} desconectado por PARTNER_REMOVED`,
        JSON.stringify(value.disconnection_info ?? {}),
      );
    }
  }

  private async handleWhatsAppMessages(value: any): Promise<void> {
    const phoneNumberId = value.metadata?.phone_number_id;
    if (!phoneNumberId) return;

    const inbox = await this.inboxRepo.findOne({ where: { phoneNumberId } });
    if (!inbox) {
      console.warn(
        `[Webhook] No inbox found for phone_number_id: ${phoneNumberId}`,
      );
      return;
    }

    for (const msg of value.messages) {
      // Las reacciones no son mensajes: se guardan sobre el mensaje reaccionado.
      if (msg.type === 'reaction') {
        await this.handleWhatsAppReaction(inbox, msg);
        continue;
      }
      // Serializar el procesamiento por external_id: si Meta reenvía el MISMO
      // mensaje de forma concurrente (reintentos/duplicados), la segunda entrega
      // espera a que la primera termine y así ve el mensaje ya guardado, evitando
      // duplicar el guardado y re-disparar automatizaciones/notificaciones.
      if (msg.id) {
        await this.withInboundLock(String(msg.id), () =>
          this.processWhatsAppInboundMessage(inbox, value, msg),
        );
      } else {
        await this.processWhatsAppInboundMessage(inbox, value, msg);
      }
    }
  }

  /**
   * Reacción entrante: se guarda en `reactions` del mensaje reaccionado y se
   * avisa en tiempo real. Sin `emoji` el contacto quitó su reacción.
   */
  private async handleWhatsAppReaction(
    inbox: Inbox,
    msg: any,
    direction: 'inbound' | 'outbound' = 'inbound',
  ): Promise<void> {
    const targetId = msg.reaction?.message_id;
    if (!targetId) return;
    const target = await this.messageRepo.findOne({
      where: { externalId: targetId },
      relations: { conversation: true },
    });
    // Solo mensajes de esta bandeja (el wamid es único, pero se valida igual).
    if (!target || target.conversation?.inboxId !== inbox.id) return;
    target.reactions = applyMessageReaction(
      target.reactions,
      direction,
      msg.reaction?.emoji,
      msg.timestamp ? unixToDate(msg.timestamp) : new Date(),
    );
    await this.messageRepo.update(
      { id: target.id },
      { reactions: target.reactions },
    );
    this.chatsGateway.emitMessageReaction(
      target.conversationId,
      target.id,
      target.reactions,
    );
  }

  /**
   * Reacciona (o quita la reacción con `emoji` vacío) a un mensaje de WhatsApp
   * desde la bandeja.
   */
  async reactToMessage(
    conversationId: string,
    messageId: string,
    emoji: string,
  ): Promise<{ reactions: any[] }> {
    const message = await this.messageRepo.findOne({
      where: { id: messageId, conversationId },
      relations: { conversation: { inbox: true } },
    });
    if (!message) throw new NotFoundException('Mensaje no encontrado');
    const inbox = message.conversation?.inbox;
    if (!inbox || inbox.channel !== 'whatsapp')
      throw new BadRequestException(
        'Las reacciones solo están disponibles en WhatsApp.',
      );
    if (!message.externalId || message.status === 'failed')
      throw new BadRequestException('No se puede reaccionar a este mensaje.');
    if (!inbox.accessToken) throw new BadRequestException('Bandeja no conectada.');
    const clean = (emoji ?? '').trim();
    if (clean.length > 16)
      throw new BadRequestException('Emoji no válido.');
    const recipient = await this.resolveWhatsAppRecipient(
      message.conversation,
    );
    const payload = withMessagingAccount(
      {
        messaging_product: 'whatsapp',
        ...recipient,
        type: 'reaction',
        // Con emoji vacío Meta quita la reacción.
        reaction: { message_id: message.externalId, emoji: clean },
      },
      inbox.messagingAccountId,
    );
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${inbox.accessToken}`,
        },
        body: JSON.stringify(payload),
      },
    );
    const data = await readJsonSafe(res);
    if (!res.ok) {
      console.error('[Chat] WhatsApp reaction failed:', JSON.stringify(data));
      throw new BadRequestException(
        `WhatsApp API error: ${data.error?.error_data?.details || data.error?.message || `HTTP ${res.status}`}`,
      );
    }
    const reactions = applyMessageReaction(message.reactions, 'outbound', clean);
    await this.messageRepo.update({ id: message.id }, { reactions });
    this.chatsGateway.emitMessageReaction(conversationId, message.id, reactions);
    return { reactions };
  }

  /**
   * Procesa un único mensaje entrante de WhatsApp: idempotencia por external_id,
   * resolución/creación de conversación y contacto, guardado del mensaje,
   * automatizaciones, notificaciones y bot auto-reply.
   *
   * IMPORTANTE: para un mismo external_id, este método se invoca serializado por
   * `withInboundLock`, de modo que el chequeo de idempotencia (findOne) y el
   * guardado (save) no compiten con una entrega duplicada concurrente.
   */
  private async processWhatsAppInboundMessage(
    inbox: Inbox,
    value: any,
    msg: any,
  ): Promise<void> {
    // Idempotencia: Meta puede reenviar el mismo webhook (reintentos o eventos
    // duplicados, común con botones/interactive). Si ya guardamos un mensaje con
    // este external_id (msg.id), lo saltamos para no duplicarlo ni re-disparar
    // automatizaciones/notificaciones.
    if (msg.id) {
      const already = await this.messageRepo.findOne({
        where: { externalId: msg.id },
        select: { id: true },
      });
      if (already) {
        console.log(
          `[Webhook] Duplicate message skipped (external_id already exists): ${msg.id}`,
        );
        return;
      }
    }

    const contact = value.contacts?.[0];
    // Meta puede enviar el teléfono (wa_id/from) y/o el BSUID de identidad
    // (user_id/from_user_id) según si el contacto usa username. Capturamos ambos
    // por separado para conservar phone y whatsappId de forma independiente.
    const waId: string | null = msg.from || contact?.wa_id || null;
    const userId: string | null = msg.from_user_id || contact?.user_id || null;

    // contactId canónico: si el contacto usa identidad (BSUID con prefijo),
    // usamos el BSUID como forma canónica para que coincida con el guardado al
    // enviar; si no, el teléfono/wa_id. Nunca debe quedar undefined.
    const contactPhone = this.canonicalWhatsAppContactId(waId, userId);

    if (!contactPhone) {
      console.warn(
        `[Webhook] Skipping message with no resolvable contact id: ${JSON.stringify(msg).substring(0, 300)}`,
      );
      return;
    }

    const contactName = contact?.profile?.name || contactPhone;
    const isIdentityContact = this.isWhatsAppIdentityId(contactPhone);

    // 1) Buscar conversación por contactId exacto.
    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId: contactPhone },
    });

    // Identificadores útiles para reconciliar: BSUID (si aplica) y teléfono real.
    const inboundBsuid = this.isWhatsAppIdentityId(userId)
      ? userId
      : isIdentityContact
        ? contactPhone
        : null;
    const inboundPhone =
      waId && !this.isWhatsAppIdentityId(waId) ? waId.replace(/^\+/, '') : null;

    // 2) Reconciliación: si no se encontró la conversación por contactId exacto,
    // intentar encontrar el ClientRecord existente por BSUID o por TELÉFONO y
    // reusar su conversación en este inbox. Esto cubre el caso de un contacto
    // agregado manualmente con teléfono, al que se le envió una plantilla
    // (conversación creada con contactId=teléfono) y que responde con su BSUID
    // (webhook con user_id de identidad). Evita duplicar conversación y contacto.
    if (!conversation && (inboundBsuid || inboundPhone)) {
      // Match por BSUID exacto o por teléfono tolerante al código de país
      // (últimos 10 dígitos), para reconciliar contactos guardados como
      // "3203191584" con webhooks que traen "573203191584".
      const phoneSuffix = this.phoneSuffix(inboundPhone);
      const qb = this.clientRecordRepo
        .createQueryBuilder('client')
        .where('client.tenant_id = :tenantId', { tenantId: inbox.tenantId });
      if (inboundBsuid && phoneSuffix) {
        qb.andWhere(
          "(client.whatsapp_id = :bsuid OR RIGHT(regexp_replace(client.phone, '\\D', '', 'g'), 10) = :suffix)",
          { bsuid: inboundBsuid, suffix: phoneSuffix },
        );
      } else if (inboundBsuid) {
        qb.andWhere('client.whatsapp_id = :bsuid', { bsuid: inboundBsuid });
      } else {
        qb.andWhere(
          "RIGHT(regexp_replace(client.phone, '\\D', '', 'g'), 10) = :suffix",
          { suffix: phoneSuffix },
        );
      }
      const existingRecord = await qb.getOne();

      if (existingRecord) {
        // Buscar la conversación existente del contacto en este inbox.
        conversation = await this.conversationRepo.findOne({
          where: { inboxId: inbox.id, recordId: existingRecord.id },
        });
        // Si el record no tenía conversación vinculada, buscar por el contactId
        // con el que se creó la saliente (teléfono) antes de crear una nueva.
        if (!conversation && inboundPhone) {
          conversation = await this.conversationRepo.findOne({
            where: { inboxId: inbox.id, contactId: inboundPhone },
          });
          if (conversation && !conversation.recordId) {
            conversation.recordId = existingRecord.id;
          }
        }
        // Canonicalizar el contactId de la conversación reencontrada al valor
        // entrante (para futuras coincidencias directas).
        if (conversation && conversation.contactId !== contactPhone) {
          conversation.contactId = contactPhone;
        }
        if (conversation) await this.conversationRepo.save(conversation);
      }
    }

    // "Primer mensaje" = conversación nueva O conversación existente que aún
    // no tiene ningún mensaje (p. ej. se vació o se creó sin actividad). En
    // ambos casos el mensaje entrante actual es, de hecho, el primero.
    let isNewConversation = false;
    if (!conversation) {
      conversation = this.conversationRepo.create({
        inboxId: inbox.id,
        contactId: contactPhone,
        contactName,
        status: 'open',
      });
      conversation = await this.conversationRepo.save(conversation);
      isNewConversation = true;
    } else {
      // Conversación existente: comprobar si está vacía (0 mensajes) ANTES de
      // guardar el entrante actual. Si lo está, se trata como primer mensaje.
      const existingMsgCount = await this.messageRepo.count({
        where: { conversationId: conversation.id },
      });
      if (existingMsgCount === 0) isNewConversation = true;
    }

    // Determine message type and content
    let messageType = msg.type || 'text';
    let content: string | null = null;
    let mediaUrl: string | null = null;
    let mediaMimeType: string | null = null;
    // id del botón/fila pulsado (lo usan los flujos para seguir la rama correcta)
    let interactivePayload: string | null = null;

    // Log non-text messages for debugging
    if (messageType !== 'text') {
      console.log(
        `[Webhook] Message type: ${messageType}, payload:`,
        JSON.stringify(msg).substring(0, 500),
      );
    }

    switch (messageType) {
      case 'text':
        content = msg.text?.body || '';
        break;
      case 'button':
        // User tapped a quick reply button from a template
        // Meta sends: msg.button.text or msg.button.payload
        content =
          msg.button?.text ||
          msg.button?.payload ||
          msg.text?.body ||
          '[button]';
        interactivePayload = msg.button?.payload || null;
        messageType = 'text';
        break;
      case 'interactive':
        // User tapped an interactive button or list item
        if (msg.interactive?.type === 'button_reply') {
          content = msg.interactive.button_reply?.title || '[interactive]';
          interactivePayload = msg.interactive.button_reply?.id || null;
        } else if (msg.interactive?.type === 'list_reply') {
          content = msg.interactive.list_reply?.title || '[interactive]';
          interactivePayload = msg.interactive.list_reply?.id || null;
        } else if (msg.interactive?.type === 'nfm_reply') {
          // El usuario COMPLETÓ un WhatsApp Flow (acción "complete"). Meta no
          // envía el "complete" al endpoint data_exchange, sino aquí como
          // nfm_reply con el response_json (incluye flow_token + datos finales).
          //
          // El mensaje se guarda como messageType='flow' con el NOMBRE del
          // flow/encuesta en `content` (para que el preview y el chat lo
          // muestren) y una referencia JSON a la submission en `mediaUrl`
          // (mismo patrón que las plantillas), para que el frontend pueda
          // abrir un modal con las respuestas al hacer clic.
          messageType = 'flow';
          content = 'Formulario completado';
          try {
            const raw = msg.interactive.nfm_reply?.response_json;
            const parsed =
              typeof raw === 'string' ? JSON.parse(raw) : raw || {};
            const flowToken = parsed.flow_token || parsed.flowToken;
            if (flowToken) {
              const submission = await this.flowSubmissionsService.recordScreen(
                {
                  flowToken,
                  screen: 'FLOW_COMPLETE',
                  data: parsed,
                  completed: true,
                  tenantIdFallback: inbox.tenantId,
                },
              );
              // Nombre a mostrar: el del Flow/encuesta vinculado al token.
              const flowDef = await this.flowSubmissionsService
                .resolveFlowByToken(flowToken)
                .catch(() => null);
              const flowName = flowDef?.name?.trim() || 'Formulario';
              content = flowName;
              mediaUrl = JSON.stringify({
                kind: 'flow_completed',
                submissionId: submission?.id || null,
                flowToken,
                flowName,
              });
            } else {
              console.warn(
                '[Flow] nfm_reply sin flow_token:',
                JSON.stringify(parsed).slice(0, 200),
              );
            }
          } catch (err: any) {
            console.error('[Flow] Error procesando nfm_reply:', err.message);
          }
          break;
        } else {
          content =
            msg.interactive?.button_reply?.title ||
            msg.interactive?.list_reply?.title ||
            '[interactive]';
        }
        messageType = 'text';
        break;
      case 'image':
      case 'video':
      case 'audio':
      case 'document':
      case 'sticker': {
        content = msg[messageType]?.caption || null;
        const mediaId = msg[messageType]?.id || null;
        mediaMimeType = msg[messageType]?.mime_type || null;
        const originalFilename = msg[messageType]?.filename || null;

        // Download and store in Firebase
        if (mediaId && inbox.accessToken) {
          const stored = await this.mediaStorageService.processWhatsAppMedia(
            mediaId,
            inbox.accessToken,
            {
              channel: 'whatsapp',
              tenantId: inbox.tenantId,
              conversationId: conversation.id,
              messageId: msg.id,
              mimeType: mediaMimeType || undefined,
              filename: originalFilename || undefined,
            },
          );
          mediaUrl = stored?.url || null;
          if (stored?.mimeType) mediaMimeType = stored.mimeType;
        }
        break;
      }
      case 'location':
        content = `📍 ${msg.location?.latitude}, ${msg.location?.longitude}`;
        break;
      default:
        content = `[${messageType}]`;
    }

    // Save message
    const replyToExternalId = msg.context?.id || null;
    const message = this.messageRepo.create({
      conversationId: conversation.id,
      direction: 'inbound',
      messageType,
      content,
      mediaUrl,
      mediaMimeType,
      externalId: msg.id,
      replyToExternalId,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    // Update conversation
    conversation.lastMessage = content || `[${messageType}]`;
    conversation.lastMessageAt = new Date();
    conversation.lastMessageSource = null;
    conversation.unreadCount = (conversation.unreadCount || 0) + 1;
    if (contactName && !conversation.contactName)
      conversation.contactName = contactName;
    // Conversación creada con el teléfono como nombre: reemplazarlo por el
    // nombre del perfil de WhatsApp.
    if (
      contact?.profile?.name &&
      conversation.contactName?.replace(/\D/g, '') === contactPhone
    )
      conversation.contactName = contact.profile.name;

    // Link conversation to client record. La vinculación/reconciliación de
    // identidades NUNCA debe abortar el procesamiento del mensaje ni el emit en
    // tiempo real: si falla (p. ej. teléfono duplicado), se registra y se sigue.
    try {
      if (!conversation.recordId) {
        // Pasar el teléfono entrante (inboundPhone) para reconciliar con un
        // contacto agregado manualmente que solo tenga teléfono.
        const record = await this.findOrCreateRecordByPhone(
          contactPhone,
          inbox.tenantId,
          contactName,
          inbox.id,
          userId,
          inboundPhone,
        );
        conversation.recordId = record.id;
      } else {
        // Update lastContactAt y completar identidades que falten (phone/BSUID).
        const record = await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        });
        if (record) {
          // Contacto creado sin nombre (p. ej. por la API de plantillas): usar el
          // nombre del perfil de WhatsApp en cuanto el contacto escribe.
          const profileName = contact?.profile?.name?.trim();
          if (profileName && !record.firstName && !record.lastName) {
            const parts = profileName.split(' ');
            record.firstName = parts[0] || null;
            record.lastName = parts.slice(1).join(' ') || null;
          }
          if (waId && !this.isWhatsAppIdentityId(waId) && !record.phone) {
            // Evitar violar uq_clients_tenant_phone si el teléfono ya es de otro contacto.
            if (
              !(await this.phoneBelongsToAnotherRecord(
                waId,
                inbox.tenantId,
                record.id,
              ))
            ) {
              record.phone = waId.replace(/^\+/, '');
            }
          }
          if (
            userId &&
            this.isWhatsAppIdentityId(userId) &&
            record.whatsappId !== userId
          ) {
            record.whatsappId = userId;
          }
          record.lastContactAt = new Date();
          await this.clientRecordRepo.save(record);
        }
      }
    } catch (err: any) {
      console.error(
        '[Webhook] Record link/reconcile failed (continuing):',
        err?.message || err,
      );
    }

    // Automatizaciones por palabra clave configuradas en el canal.
    if (conversation.recordId && content) {
      await this.runInboxAutomations(inbox, conversation, content).catch(
        (err) =>
          console.warn('[Webhook] Automations failed:', err?.message || err),
      );
    }

    // Mark ad tracking if from Meta ad. El contacto se actualiza (first/last
    // touch y contadores) dentro de conversionsService.trackEvent más abajo.
    if (msg.referral) {
      conversation.hasAdTracking = true;
      conversation.adPlatform = 'meta';
    }

    // Check if message contains a tracking code (from pixel/link tracker)
    if (!msg.referral && content) {
      const platform = await this.conversionsService
        .matchAndLinkTrackingCode(
          inbox.tenantId,
          content,
          conversation.recordId!,
        )
        .catch(() => null);
      if (platform) {
        conversation.hasAdTracking = true;
        conversation.adPlatform = platform;
      }
    }

    await this.conversationRepo.save(conversation);

    // Capture ad attribution if message comes from a Meta ad (click-to-WhatsApp)
    if (msg.referral) {
      const referral = msg.referral;
      this.conversionsService
        .trackEvent({
          tenantId: inbox.tenantId,
          recordId: conversation.recordId!,
          platform: 'meta',
          clickId: referral.ctwa_clid || undefined,
          clickIdType: referral.ctwa_clid ? 'fbclid' : undefined,
          utmSource: 'meta',
          utmMedium: 'paid',
          utmCampaign: referral.headline || referral.source_id || undefined,
          metadata: {
            sourceType: referral.source_type,
            sourceId: referral.source_id,
            sourceUrl: referral.source_url,
            headline: referral.headline,
            body: referral.body,
            mediaType: referral.media_type,
            mediaUrl: referral.image_url || referral.video_url,
            ctwaClid: referral.ctwa_clid,
            conversationId: conversation.id,
            inboxId: inbox.id,
            phone: contactPhone,
          },
        })
        .catch((err) =>
          console.error(
            `[Webhook] Failed to track ad event (conversation ${conversation.id}, ctwa_clid ${referral.ctwa_clid ?? 'n/a'}):`,
            err?.message || err,
          ),
        );
    }

    // Emit real-time events. Adjuntar la relación `inbox` para que el frontend
    // pueda mostrar la bandeja (nombre/canal) en conversaciones nuevas sin
    // necesidad de recargar; el objeto guardado solo trae inboxId.
    if (!conversation.inbox) conversation.inbox = inbox;
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    this.notifyInboundMessage(inbox, conversation, contactPhone, content, messageType);

    // Dispatch webhooks with full context
    const contactRecord = conversation.recordId
      ? await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        })
      : null;
    this.webhooksService
      .dispatch(inbox.tenantId, 'message_created', {
        message,
        conversation: {
          id: conversation.id,
          contactId: conversation.contactId,
          contactName: conversation.contactName,
          status: conversation.status,
          recordId: conversation.recordId,
          inboxId: conversation.inboxId,
          lastMessage: conversation.lastMessage,
          lastMessageAt: conversation.lastMessageAt,
        },
        contact: contactRecord,
        inbox: { id: inbox.id, name: inbox.name, channel: inbox.channel },
      })
      .catch(() => {});

    // Plantilla de bienvenida: si es el PRIMER mensaje del contacto en esta
    // conversación (conversación nueva, o existente pero sin mensajes previos)
    // y el canal tiene configurada una plantilla de bienvenida activa, se
    // envía automáticamente. Devuelve true si se envió, en cuyo caso se
    // SUPRIME el bot en este primer turno: el bot responde del 2º mensaje.
    let welcomeSent = false;
    if (isNewConversation) {
      welcomeSent = await this.sendFirstMessageTemplate(
        inbox,
        conversation,
      ).catch((err) => {
        console.warn('[Welcome Template] Failed:', err?.message || err);
        return false;
      });
    }

    // Trigger bot auto-reply if a bot is assigned (salvo que ya se haya
    // enviado la plantilla de bienvenida en este primer turno).
    if (!welcomeSent) {
      this.scheduleBotReply(inbox, conversation, content, {
        messageType,
        mediaUrl,
        mediaMimeType,
        interactivePayload,
        flowSignals: {
          replyToExternalId: msg.context?.id || null,
          templateButton:
            msg.type === 'button' ? msg.button?.text || null : null,
          referral: msg.referral
            ? {
                sourceId: msg.referral.source_id || null,
                headline: msg.referral.headline || null,
              }
            : null,
        },
      }).catch((err) => {
        console.error('[Bot Auto-Reply] Failed:', err?.message || err);
      });
    }
  }

  /**
   * Envía la plantilla de bienvenida configurada en el canal (inbox) cuando un
   * contacto escribe por primera vez. Reutiliza la misma construcción de
   * `components` que la acción `reply_template` de las automatizaciones y el
   * envío vía `sendTemplateMessage`.
   *
   * - Solo aplica a canales de WhatsApp con `metadata.firstMessageTemplate.enabled`.
   * - Ignora el opt-in del contacto (skipOptIn=true): es una respuesta inmediata
   *   al mensaje que el propio contacto acaba de enviar (decisión 4).
   *
   * @returns true si la plantilla se envió (para suprimir el bot en este turno).
   */
  private async sendFirstMessageTemplate(
    inbox: Inbox,
    conversation: Conversation,
  ): Promise<boolean> {
    if (inbox.channel !== 'whatsapp') return false;
    const cfg = inbox.metadata?.firstMessageTemplate;
    if (!cfg?.enabled) return false;

    const templateName = String(cfg.templateName || '').trim();
    if (!templateName) return false;

    const requestedLanguage =
      String(cfg.templateLanguage || 'es').trim() || 'es';
    const languageCode = await this.resolveTemplateLanguage(
      inbox,
      templateName,
      requestedLanguage,
    );
    const templateDef = Array.isArray(cfg.templateComponents)
      ? cfg.templateComponents
      : undefined;

    const record = conversation.recordId
      ? await this.clientRecordRepo
          .findOne({ where: { id: conversation.recordId } })
          .catch(() => null)
      : null;
    const sendComponents = this.buildAutomationTemplateComponents(
      templateDef,
      record,
      cfg.templateVariables || {},
    );

    await this.sendTemplateMessage(
      conversation.id,
      templateName,
      languageCode,
      sendComponents,
      undefined,
      `[Plantilla de bienvenida: ${templateName}]`,
      templateDef,
      cfg.templateCategory || undefined,
      undefined,
      true, // skipOptIn — ignora el opt-in para la bienvenida
    );

    await this.createSystemNote(
      conversation.id,
      `Bienvenida automática: se envió la plantilla "${templateName}" al primer mensaje del contacto.`,
      inbox.tenantId,
    ).catch(() => {});

    return true;
  }

  /**
   * Normaliza texto para comparación de palabras clave: minúsculas, sin acentos,
   * sin signos de puntuación al borde y sin espacios extra.
   */
  private normalizeKeyword(text: string): string {
    return (text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // quitar acentos
      .replace(/[^\p{L}\p{N}\s]/gu, ' ') // signos -> espacio
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * ¿El texto entrante coincide con alguna de las keywords según el matchType?
   * matchType: 'exact' (por defecto) | 'contains' | 'startsWith'
   */
  private matchesKeywords(
    content: string,
    keywords: string[],
    matchType: string,
  ): boolean {
    const norm = this.normalizeKeyword(content);
    if (!norm) return false;
    return (keywords || []).some((kw) => {
      const k = this.normalizeKeyword(kw);
      if (!k) return false;
      if (matchType === 'contains') return norm.includes(k);
      if (matchType === 'startsWith') return norm.startsWith(k);
      return norm === k; // exact
    });
  }

  /**
   * Motor de automatizaciones por palabra clave configuradas en el canal (inbox).
   *
   * Config en inbox.metadata.automations: AutomationRule[]
   *   AutomationRule = {
   *     id, name, enabled, keywords: string[], matchType: 'exact'|'contains'|'startsWith',
   *     actions: AutomationAction[]
   *   }
   *   AutomationAction.type:
   *     'set_status'            value: string (estado del contacto)
   *     'set_opt_in_whatsapp'   value: boolean
   *     'set_opt_in_email'      value: boolean
   *     'add_tag' / 'remove_tag' value: string
   *     'set_conversation_status' value: 'open'|'resolved'|'archived'
   *     'reply'                 message: string
   *     'reply_template'        templateName, templateLanguage, templateCategory, templateComponents (solo WhatsApp)
   *     'assign_agent'          value: userId
   *     'assign_team'           value: teamId
   *
   * Ejecuta TODAS las reglas habilitadas que coincidan, en orden.
   */
  private async runInboxAutomations(
    inbox: Inbox,
    conversation: Conversation,
    content: string,
  ): Promise<void> {
    const rules = inbox.metadata?.automations as any[] | undefined;
    if (!Array.isArray(rules) || rules.length === 0) return;
    if (!conversation.recordId || !content) return;

    for (const rule of rules) {
      if (!rule?.enabled) continue;
      if (!Array.isArray(rule.keywords) || rule.keywords.length === 0) continue;
      if (!Array.isArray(rule.actions) || rule.actions.length === 0) continue;
      if (
        !this.matchesKeywords(content, rule.keywords, rule.matchType || 'exact')
      )
        continue;

      for (const action of rule.actions) {
        try {
          await this.executeAutomationAction(
            inbox,
            conversation,
            action,
            rule,
            content,
          );
        } catch (err: any) {
          console.warn(
            `[Automation] Action ${action?.type} failed:`,
            err?.message || err,
          );
        }
      }
    }
  }

  private async executeAutomationAction(
    inbox: Inbox,
    conversation: Conversation,
    action: {
      type: string;
      value?: any;
      message?: string;
      templateName?: string;
      templateLanguage?: string;
      templateCategory?: string;
      templateComponents?: any[];
      templateVariables?: Record<string, string>;
    },
    rule: { name?: string },
    triggerContent: string,
  ): Promise<void> {
    const recordId = conversation.recordId!;
    const ruleName = rule?.name || 'Automatización';

    switch (action.type) {
      case 'set_status':
        if (action.value) {
          await this.clientRecordRepo.update(recordId, {
            status: String(action.value),
          });
          await this.createSystemNote(
            conversation.id,
            `${ruleName}: estado del contacto cambiado a "${action.value}".`,
          ).catch(() => {});
        }
        break;

      case 'set_opt_in_whatsapp':
        await this.clientRecordRepo.update(recordId, {
          optInWhatsapp: !!action.value,
        });
        await this.createSystemNote(
          conversation.id,
          `${ruleName}: Opt-in WhatsApp ${action.value ? 'activado' : 'desactivado'}.`,
        ).catch(() => {});
        break;

      case 'set_opt_in_email': {
        const optIn = !!action.value;
        const client = await this.clientRecordRepo.findOne({
          where: { id: recordId },
        });
        // Delegate to the unsubscribe service so the suppression list and the
        // optInEmail flag stay in sync regardless of which path toggled it.
        if (client?.email) {
          if (optIn) {
            await this.emailUnsubscribeService.resubscribe(
              inbox.tenantId,
              client.email,
            );
          } else {
            await this.emailUnsubscribeService.unsubscribe(
              inbox.tenantId,
              client.email,
              'manual',
              `automation:${ruleName}`,
            );
          }
        } else {
          // No email on the contact: just set the flag directly.
          await this.clientRecordRepo.update(recordId, { optInEmail: optIn });
        }
        await this.createSystemNote(
          conversation.id,
          `${ruleName}: Opt-in Email ${optIn ? 'activado' : 'desactivado'}.`,
        ).catch(() => {});
        break;
      }

      case 'add_tag':
      case 'remove_tag': {
        const tag = String(action.value || '').trim();
        if (!tag) break;
        const record = await this.clientRecordRepo.findOne({
          where: { id: recordId },
        });
        if (!record) break;
        const current = Array.isArray(record.tags) ? record.tags : [];
        const next =
          action.type === 'add_tag'
            ? [...new Set([...current, tag])]
            : current.filter((t) => t !== tag);
        record.tags = next;
        await this.clientRecordRepo.save(record);
        await this.createSystemNote(
          conversation.id,
          `${ruleName}: etiqueta "${tag}" ${action.type === 'add_tag' ? 'agregada' : 'removida'}.`,
        ).catch(() => {});
        break;
      }

      case 'set_conversation_status':
        if (action.value) {
          await this.updateConversationStatus(
            conversation.id,
            String(action.value),
            ruleName,
          ).catch(() => {});
        }
        break;

      case 'assign_agent':
        if (action.value) {
          const before = await this.clientRecordRepo.findOne({ where: { id: recordId }, select: { id: true, assignedTo: true } });
          await this.clientRecordRepo.update(recordId, {
            assignedTo: String(action.value),
          });
          if (before?.assignedTo !== String(action.value)) {
            await this.logAgentAssignment(inbox.tenantId, recordId, before?.assignedTo ?? null, String(action.value), {
              kind: 'rule',
              name: ruleName,
            });
          }
          await this.createSystemNote(
            conversation.id,
            `${ruleName}: contacto asignado a un agente.`,
          ).catch(() => {});
        }
        break;

      case 'assign_team':
        if (action.value) {
          await this.clientRecordRepo.update(recordId, {
            assignedTeamId: String(action.value),
          });
          await this.createSystemNote(
            conversation.id,
            `${ruleName}: contacto asignado a un equipo.`,
          ).catch(() => {});
        }
        break;

      case 'reply':
        if (action.message?.trim()) {
          await this.sendAutomationReply(
            inbox,
            conversation,
            action.message.trim(),
          ).catch((err) =>
            console.warn('[Automation] reply failed:', err?.message || err),
          );
        }
        break;

      case 'reply_template': {
        // Solo canales de WhatsApp pueden responder con plantilla.
        if (inbox.channel !== 'whatsapp') {
          console.warn(
            `[Automation] reply_template ignorado: el canal "${inbox.channel}" no soporta plantillas.`,
          );
          break;
        }
        const templateName = String(action.templateName || '').trim();
        if (!templateName) break;
        const requestedLanguage =
          String(action.templateLanguage || 'es').trim() || 'es';
        // Resolver el idioma REAL con el que la plantilla está aprobada en Meta,
        // para evitar el error #132001 cuando el guardado (p. ej. "es") no coincide
        // con la traducción aprobada (p. ej. "es_CO").
        const languageCode = await this.resolveTemplateLanguage(
          inbox,
          templateName,
          requestedLanguage,
        );
        const templateDef = Array.isArray(action.templateComponents)
          ? action.templateComponents
          : undefined;
        try {
          // Construir los parámetros (components) que Meta espera a partir de la
          // definición de la plantilla, resolviendo variables con datos del
          // contacto o con los ejemplos de la propia plantilla. Sin esto, Meta
          // rechaza plantillas con variables/botones con el error #132000.
          const record = await this.clientRecordRepo
            .findOne({ where: { id: recordId } })
            .catch(() => null);
          const sendComponents = this.buildAutomationTemplateComponents(
            templateDef,
            record,
            action.templateVariables || {},
          );
          await this.sendTemplateMessage(
            conversation.id,
            templateName,
            languageCode,
            sendComponents,
            undefined,
            `[Plantilla: ${templateName}]`,
            templateDef,
            action.templateCategory || undefined,
          );
          await this.createSystemNote(
            conversation.id,
            `${ruleName}: respuesta automática con plantilla "${templateName}".`,
          ).catch(() => {});
        } catch (err: any) {
          console.warn(
            '[Automation] reply_template failed:',
            err?.message || err,
          );
        }
        break;
      }

      default:
        console.warn(
          `[Automation] Unknown action type: ${action.type} (trigger: "${triggerContent.substring(0, 40)}")`,
        );
    }
  }

  /**
   * Construye los `components` (parámetros) que la WhatsApp Cloud API espera al
   * enviar una plantilla, a partir de su DEFINICIÓN (templateComponents de Meta) y
   * de los valores configurados en la regla (`vars`).
   *
   * Resolución de cada variable de texto:
   *   1. Valor configurado en la regla (texto fijo o placeholder de contacto).
   *   2. Si es un placeholder ({{firstName}}, {{fullName}}...), se sustituye por
   *      el dato del contacto.
   *   3. Fallback: el ejemplo de la propia plantilla o el nombre del contacto.
   *
   * Claves esperadas en `vars`: body_1.., header_1.., button_<idx>, header_media.
   * Cubre header de texto/imagen/video/documento, body y botones dinámicos.
   * Devuelve `undefined` si la plantilla no requiere ningún parámetro.
   */
  private buildAutomationTemplateComponents(
    def: any[] | undefined,
    record: ClientRecord | null,
    vars: Record<string, string> = {},
  ): any[] | undefined {
    if (!Array.isArray(def) || def.length === 0) return undefined;

    const components: any[] = [];

    const contactFullName = record
      ? [record.firstName, record.lastName].filter(Boolean).join(' ').trim()
      : '';

    // Sustituye placeholders de contacto por sus valores reales.
    const resolveContactField = (val: string): string => {
      switch (val.trim()) {
        case '{{firstName}}':
          return record?.firstName || '';
        case '{{lastName}}':
          return record?.lastName || '';
        case '{{fullName}}':
          return contactFullName;
        case '{{phone}}':
          return record?.phone || '';
        case '{{email}}':
          return record?.email || '';
        default:
          return val;
      }
    };

    // Resuelve el valor final de una variable de texto.
    const resolveText = (
      key: string,
      example: string | undefined,
      index: number,
    ): string => {
      const configured = vars[key];
      if (configured !== undefined && configured !== '') {
        const resolved = resolveContactField(configured);
        if (resolved && resolved.trim()) return resolved;
      }
      // Sin valor configurado: heurística de saludo + ejemplo de la plantilla.
      if (index === 0 && contactFullName) return contactFullName;
      if (example && String(example).trim()) return String(example);
      if (contactFullName) return contactFullName;
      return ' '; // Meta no acepta cadenas vacías
    };

    const countVars = (text?: string): number =>
      text ? (text.match(/\{\{\d+\}\}/g) || []).length : 0;

    for (const comp of def) {
      const type = String(comp?.type || '').toUpperCase();

      if (type === 'HEADER') {
        const format = String(comp?.format || 'TEXT').toUpperCase();
        if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format)) {
          // Si el usuario configuró una media propia, se envía aquí. Si no, el
          // fallback de header_handle en sendTemplateMessage la resuelve.
          const media = (vars['header_media'] || '').trim();
          if (media) {
            const fmt = format.toLowerCase(); // image | video | document
            components.push({
              type: 'header',
              parameters: [{ type: fmt, [fmt]: { link: media } }],
            });
          }
          continue;
        }
        const varCount = countVars(comp?.text);
        if (varCount > 0) {
          const examples: string[] = comp?.example?.header_text || [];
          components.push({
            type: 'header',
            parameters: Array.from({ length: varCount }, (_, i) => ({
              type: 'text',
              text: resolveText(`header_${i + 1}`, examples[i], i),
            })),
          });
        }
      } else if (type === 'BODY') {
        const varCount = countVars(comp?.text);
        if (varCount > 0) {
          const examples: string[] = comp?.example?.body_text?.[0] || [];
          components.push({
            type: 'body',
            parameters: Array.from({ length: varCount }, (_, i) => ({
              type: 'text',
              text: resolveText(`body_${i + 1}`, examples[i], i),
            })),
          });
        }
      } else if (type === 'BUTTONS') {
        const buttons: any[] = Array.isArray(comp?.buttons) ? comp.buttons : [];
        buttons.forEach((btn: any, idx: number) => {
          const btnType = String(btn?.type || '').toUpperCase();
          const example =
            btnType === 'URL'
              ? urlButtonExampleSuffix(btn)
              : Array.isArray(btn?.example)
                ? btn.example[0]
                : btn?.example;
          // Botón URL dinámico: la URL contiene una variable {{1}}.
          if (btnType === 'URL' && countVars(btn?.url) > 0) {
            components.push({
              type: 'button',
              sub_type: 'url',
              index: idx,
              parameters: [
                {
                  type: 'text',
                  text: resolveText(`button_${idx}`, example, -1),
                },
              ],
            });
          } else if (btnType === 'COPY_CODE') {
            components.push({
              type: 'button',
              sub_type: 'copy_code',
              index: idx,
              parameters: [
                {
                  type: 'coupon_code',
                  coupon_code: resolveText(`button_${idx}`, example, -1),
                },
              ],
            });
          }
          // QUICK_REPLY, PHONE_NUMBER y URL estáticos no requieren parámetros.
        });
      }
    }

    return components.length > 0 ? components : undefined;
  }

  /**
   * Envía una respuesta automática de texto por el canal correspondiente y la
   * guarda como mensaje saliente en la conversación.
   */
  private async sendAutomationReply(
    inbox: Inbox,
    conversation: Conversation,
    text: string,
  ): Promise<void> {
    let externalId: string | null = null;

    if (
      inbox.channel === 'whatsapp' &&
      inbox.phoneNumberId &&
      inbox.accessToken
    ) {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${inbox.accessToken}`,
          },
          body: JSON.stringify(
            withMessagingAccount(
              {
                messaging_product: 'whatsapp',
                ...this.buildWhatsAppRecipient(conversation.contactId),
                type: 'text',
                text: { body: text },
              },
              inbox.messagingAccountId,
            ),
          ),
        },
      );
      const data = await res.json();
      externalId = data.messages?.[0]?.id || null;
    } else if (
      (inbox.channel === 'messenger' || inbox.channel === 'instagram') &&
      inbox.pageId &&
      inbox.accessToken
    ) {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.pageId}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${inbox.accessToken}`,
          },
          body: JSON.stringify({
            recipient: { id: conversation.contactId },
            message: { text },
          }),
        },
      );
      const data = await res.json();
      externalId = data.message_id || null;
    } else if (
      inbox.channel === 'evolution' &&
      inbox.metadata?.evolutionInstanceName
    ) {
      const result = await this.evolutionService.sendText(
        inbox.metadata.evolutionInstanceName,
        conversation.contactId,
        text,
        inbox.accessToken || undefined,
      );
      externalId = result?.key?.id || null;
    } else {
      return; // canal no soporta respuesta automática de texto
    }

    // Guardar el mensaje saliente en la conversación
    const message = this.messageRepo.create({
      conversationId: conversation.id,
      direction: 'outbound',
      messageType: 'text',
      content: text,
      externalId,
      status: externalId ? 'sent' : 'failed',
    });
    await this.messageRepo.save(message);
    conversation.lastMessage = text;
    conversation.lastMessageAt = new Date();
    conversation.lastMessageSource = 'api';
    await this.conversationRepo.save(conversation);
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);
  }

  private async findOrCreateRecordByPhone(
    contactId: string,
    tenantId: string,
    contactName?: string,
    inboxId?: string,
    bsuid?: string | null,
    explicitPhone?: string | null,
  ): Promise<ClientRecord> {
    // Meta puede darnos teléfono (wa_id) y/o BSUID de identidad. El `contactId`
    // que llega aquí es el identificador con el que se creó la conversación,
    // `bsuid` (opcional) es el BSUID de identidad, y `explicitPhone` (opcional) es
    // el teléfono real cuando Meta lo envía junto al BSUID. Guardamos AMBOS por
    // separado: teléfono en `phone`, BSUID en `whatsappId`. Un valor con prefijo
    // de país + punto (CO.xxx) es BSUID; cualquier otro (numérico) es teléfono.
    const contactIsIdentity = this.isWhatsAppIdentityId(contactId);
    // El teléfono real puede venir explícito (explicitPhone) o ser el propio
    // contactId cuando este es numérico.
    const phone =
      explicitPhone?.replace(/^\+/, '') ||
      (contactIsIdentity ? null : contactId.replace(/^\+/, ''));
    // El BSUID puede venir explícito en `bsuid` o ser el propio contactId si este
    // tiene formato de identidad.
    const identityId = this.isWhatsAppIdentityId(bsuid)
      ? bsuid!
      : contactIsIdentity
        ? contactId
        : null;

    let record: ClientRecord | null = null;

    // Match por BSUID primero (identidad primaria), luego por teléfono.
    if (identityId) {
      record = await this.clientRecordRepo
        .createQueryBuilder('client')
        .where('client.tenant_id = :tenantId', { tenantId })
        .andWhere('client.whatsapp_id = :identityId', { identityId })
        .getOne();
    }
    if (!record && phone) {
      // Match de teléfono tolerante al código de país (últimos 10 dígitos), para
      // reconciliar "3203191584" con "573203191584" y no duplicar el contacto.
      record = await this.findRecordByPhoneFlexible(phone, tenantId);
    }

    if (!record) {
      // Create a new record with the info we have
      const nameParts = (contactName || '').split(' ');
      record = this.clientRecordRepo.create({
        tenantId,
        phone,
        whatsappId: identityId,
        firstName: nameParts[0] || null,
        lastName: nameParts.slice(1).join(' ') || null,
        status: 'active',
        channelSource: inboxId || 'whatsapp',
        lastContactAt: new Date(),
      } as Partial<ClientRecord>);
      record = await this.clientRecordRepo.save(record);
      console.log(
        `[Chat] Created new record (phone=${phone ?? '—'}, whatsappId=${identityId ?? '—'}) in tenant ${tenantId}`,
      );
    } else {
      // Restore if soft-deleted
      if (record.deletedAt) {
        record.deletedAt = null;
        record.status = 'active';
      }
      // Conservar AMBAS identidades: rellenar la que falte sin pisar la existente.
      if (identityId && record.whatsappId !== identityId) {
        record.whatsappId = identityId;
      }
      // Solo asignar el teléfono si el record no lo tiene Y ese teléfono no
      // pertenece ya a OTRO contacto del tenant (evita violar uq_clients_tenant_phone).
      if (
        phone &&
        !record.phone &&
        !(await this.phoneBelongsToAnotherRecord(phone, tenantId, record.id))
      ) {
        record.phone = phone;
      }
      record.lastContactAt = new Date();
      await this.clientRecordRepo.save(record);
    }

    return record;
  }

  /**
   * True si el teléfono ya está asignado a un contacto distinto de `excludeId`
   * dentro del tenant. Se usa para no reescribir un teléfono duplicado (lo que
   * violaría la restricción única uq_clients_tenant_phone).
   */
  private async phoneBelongsToAnotherRecord(
    phone: string,
    tenantId: string,
    excludeId: string,
  ): Promise<boolean> {
    const normalized = phone.replace(/^\+/, '');
    const other = await this.clientRecordRepo
      .createQueryBuilder('client')
      .where('client.tenant_id = :tenantId', { tenantId })
      .andWhere("REPLACE(client.phone, '+', '') = :phone", {
        phone: normalized,
      })
      .andWhere('client.id != :excludeId', { excludeId })
      .getOne();
    return !!other;
  }

  /**
   * Traduce los códigos de error de entrega de la WhatsApp Cloud API a un mensaje
   * accionable para el agente. El 131026 ("Message undeliverable") es un fallo de
   * entrega asíncrono: Meta aceptó el envío pero luego no pudo entregarlo. Con
   * contactos del modelo de identidad (BSUID / username, p. ej. "CO.xxxx") sin
   * teléfono, la entrega de plantillas suele fallar, por lo que se orienta al
   * agente a solicitar el número de teléfono del contacto.
   */
  private explainWhatsAppDeliveryError(
    code: number | undefined,
    rawDetail: string,
    contactId?: string | null,
  ): string {
    const isIdentityContact = this.isWhatsAppIdentityId(contactId);
    switch (code) {
      case 131026:
        if (isIdentityContact) {
          return 'WhatsApp no pudo entregar el mensaje. Este contacto usa identidad por username (sin teléfono), y WhatsApp no permite entregarle plantillas de forma fiable. Solicita su número de teléfono y agrégalo al contacto para poder escribirle.';
        }
        return 'WhatsApp no pudo entregar el mensaje. Posibles causas: el número no está activo en WhatsApp, el destinatario no aceptó los términos de servicio, o WhatsApp bloqueó la entrega por políticas o calidad. Verifica que el número sea correcto.';
      case 131047:
        return 'No se puede enviar un mensaje de texto libre porque la ventana de 24 horas está cerrada. Envía una plantilla aprobada para reabrir la conversación.';
      case 131049:
        return 'WhatsApp limitó la entrega de este mensaje de marketing por políticas de calidad. Intenta con una plantilla de tipo utility o espera antes de reintentar.';
      case 131051:
        return 'Tipo de mensaje no soportado para este destinatario.';
      case 131053:
        return 'No se pudo cargar el archivo multimedia del mensaje. Revisa el formato y el tamaño.';
      case 132000:
      case 132001:
      case 132005:
      case 132007:
      case 132012:
      case 132015:
        return `Problema con la plantilla: ${rawDetail}. Verifica que la plantilla esté aprobada, con el idioma correcto y los parámetros completos.`;
      default:
        return rawDetail;
    }
  }

  private async handleWhatsAppStatuses(statuses: any[]): Promise<void> {
    for (const status of statuses) {
      if (!status.id) continue;

      const message = await this.messageRepo.findOne({
        where: { externalId: status.id },
        relations: { conversation: { inbox: true } },
      });

      // Datos de error normalizados (si el estado es failed). Se calculan una
      // sola vez para reutilizarlos en la nota de sistema y en el log de campaña.
      const errObj =
        status.status === 'failed' ? status.errors?.[0] : undefined;
      const errorCodeNum: number | undefined = errObj?.code;
      const errorTitle: string | null = errObj?.title || null;
      const rawDetail: string =
        errObj?.message || errObj?.title || 'Error desconocido de WhatsApp';
      // Meta incluye el motivo específico en error_data.details (p. ej. por qué
      // no pudo cargar el multimedia). Es lo más útil para diagnosticar.
      const metaDetails: string | null = errObj?.error_data?.details || null;

      if (message) {
        message.status = status.status; // sent, delivered, read, failed
        await this.messageRepo.save(message);

        // If failed, create a system note with the error details
        if (status.status === 'failed') {
          const errorCode = errorCodeNum ? ` (código: ${errorCodeNum})` : '';
          console.error(
            '[Webhook] WhatsApp message failed:',
            JSON.stringify({ externalId: status.id, errors: status.errors }),
          );
          const tenantId = message.conversation?.inbox?.tenantId;
          const friendlyDetail = this.explainWhatsAppDeliveryError(
            errorCodeNum,
            rawDetail,
            message.conversation?.contactId,
          );
          const detailSuffix = metaDetails ? ` — Detalle: ${metaDetails}` : '';
          await this.createSystemNote(
            message.conversationId,
            `⚠️ Mensaje no entregado: ${friendlyDetail}${detailSuffix}${errorCode}`,
            tenantId,
          );
        }

        // Emit status update to frontend
        this.chatsGateway.emitMessageStatus(
          message.conversationId,
          message.id,
          status.status,
        );
      }

      // Write-back al log de campaña (si este wamid provino de un envío de
      // campaña). El `providerMessageId` del log es el mismo wamid que
      // `message.externalId`, así que sirve de clave de correlación aunque no
      // haya mensaje en el chat. Esto alimenta los contadores de la ejecución y
      // deja el detalle del error para reintentos selectivos.
      await this.updateCampaignLogFromWhatsAppStatus(status.id, status.status, {
        errorCodeNum,
        errorTitle,
        rawDetail,
        metaDetails,
      });
    }
  }

  /**
   * Refleja el estado de entrega de WhatsApp en `campaign_send_logs` y recalcula
   * los contadores agregados de la ejecución (`campaign_sends`).
   *
   * - delivered/read → status='delivered' + delivered_at (no se degrada).
   * - failed         → status='undelivered' + código/título/detalle + failed_at.
   *
   * Se distingue 'undelivered' (la API aceptó el mensaje pero luego no se pudo
   * entregar, p. ej. 131026) de 'failed' por rechazo síncrono en el envío, para
   * poder reintentar por tipo de fallo.
   */
  private async updateCampaignLogFromWhatsAppStatus(
    wamid: string,
    waStatus: string,
    err: {
      errorCodeNum?: number;
      errorTitle: string | null;
      rawDetail: string;
      metaDetails: string | null;
    },
  ): Promise<void> {
    try {
      const log = await this.campaignSendLogRepo.findOne({
        where: { providerMessageId: wamid },
      });
      if (!log) return; // No proviene de una campaña

      if (waStatus === 'delivered' || waStatus === 'read') {
        // No degradar: si ya está entregado, no reescribir.
        if (log.status !== 'delivered') {
          log.status = 'delivered';
          log.deliveredAt = log.deliveredAt || new Date();
          await this.campaignSendLogRepo.save(log);
          await this.recalcCampaignSendCounters(log.sendId);
        }
        return;
      }

      if (waStatus === 'failed') {
        log.status = 'undelivered';
        // Código numérico de Meta como string (clave para reintentos selectivos).
        if (err.errorCodeNum != null) {
          log.errorCode = String(err.errorCodeNum).substring(0, 50);
        }
        log.errorTitle = (err.errorTitle || 'Message Undeliverable').substring(
          0,
          255,
        );
        const detail = err.metaDetails
          ? `${err.rawDetail} — ${err.metaDetails}`
          : err.rawDetail;
        log.errorDetail = detail;
        log.failedAt = new Date();
        await this.campaignSendLogRepo.save(log);
        await this.recalcCampaignSendCounters(log.sendId);
      }
    } catch (e) {
      // No romper el procesamiento del webhook por un fallo de write-back.
      console.error(
        '[Webhook] Error actualizando campaign_send_log desde estado WA:',
        e,
      );
    }
  }

  /**
   * Recalcula los contadores agregados de una ejecución a partir de sus logs.
   * Hacerlo por agregación (en vez de incrementos) evita condiciones de carrera
   * entre webhooks concurrentes del mismo envío.
   */
  private async recalcCampaignSendCounters(sendId: string): Promise<void> {
    const row = await this.campaignSendLogRepo
      .createQueryBuilder('l')
      .select(`COUNT(*) FILTER (WHERE l.status = 'delivered')`, 'delivered')
      .addSelect(
        `COUNT(*) FILTER (WHERE l.status = 'undelivered')`,
        'undelivered',
      )
      .where('l.send_id = :sendId', { sendId })
      .getRawOne<{ delivered: string; undelivered: string }>();

    await this.campaignSendRepo.update(sendId, {
      totalDelivered: parseInt(row?.delivered ?? '0', 10),
      totalUndelivered: parseInt(row?.undelivered ?? '0', 10),
    });
  }

  private async handleMessengerMessage(
    pageId: string,
    event: any,
  ): Promise<void> {
    // Try finding inbox by pageId (Messenger) or by instagram account ID stored in metadata
    let inbox = await this.inboxRepo.findOne({ where: { pageId } });
    if (!inbox) {
      // Try Instagram: entry.id might be the Instagram-scoped page ID
      const allInboxes = await this.inboxRepo.find({
        where: { channel: 'instagram' },
      });
      inbox =
        allInboxes.find(
          (i) =>
            i.pageId === pageId ||
            (i.metadata as any)?.instagramAccountId === pageId,
        ) || null;
    }
    if (!inbox) return;

    const senderId = event.sender?.id;
    if (!senderId) return;

    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId: senderId },
    });

    if (!conversation) {
      // Try to get sender name and profile picture
      let contactName = senderId;
      let contactAvatar: string | null = null;
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${senderId}?fields=name,profile_pic&access_token=${inbox.accessToken}`,
        );
        const data = await res.json();
        if (data.name) contactName = data.name;
        if (data.profile_pic) contactAvatar = data.profile_pic;
      } catch {}

      conversation = this.conversationRepo.create({
        inboxId: inbox.id,
        contactId: senderId,
        contactName,
        contactAvatar,
        status: 'open',
      });
      conversation = await this.conversationRepo.save(conversation);
    }

    const content = event.message.text || '';
    let messageType = 'text';
    let mediaUrl: string | null = null;

    if (event.message.attachments?.length > 0) {
      const attachment = event.message.attachments[0];
      if (attachment.type === 'image') messageType = 'image';
      else if (attachment.type === 'video') messageType = 'video';
      else if (attachment.type === 'audio') messageType = 'audio';
      else if (attachment.type === 'file') messageType = 'document';
      mediaUrl = attachment.payload?.url || null;
    }

    // Capture reply_to reference
    const replyToExternalId = event.message.reply_to?.mid || null;

    const message = this.messageRepo.create({
      conversationId: conversation.id,
      direction: 'inbound',
      messageType,
      content: content || null,
      mediaUrl,
      externalId: event.message.mid,
      replyToExternalId,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    conversation.lastMessage = content || `[${messageType}]`;
    conversation.lastMessageAt = new Date();
    conversation.unreadCount = (conversation.unreadCount || 0) + 1;

    // Link conversation to client record (Messenger)
    if (!conversation.recordId) {
      const contactName = conversation.contactName || senderId;
      const nameParts = contactName.split(' ');

      // Search by Messenger PSID in customData
      let record = await this.clientRecordRepo
        .createQueryBuilder('client')
        .where('client.tenant_id = :tenantId', { tenantId: inbox.tenantId })
        .andWhere("client.custom_data ->> 'messengerPsid' = :psid", {
          psid: senderId,
        })
        .getOne();

      if (!record) {
        record = this.clientRecordRepo.create({
          tenantId: inbox.tenantId,
          firstName: nameParts[0] || null,
          lastName: nameParts.slice(1).join(' ') || null,
          avatarUrl: conversation.contactAvatar || null,
          status: 'active',
          channelSource: inbox.id,
          lastContactAt: new Date(),
          customData: { messengerPsid: senderId },
        } as Partial<ClientRecord>);
        record = await this.clientRecordRepo.save(record);
      } else {
        record.lastContactAt = new Date();
        if (!record.avatarUrl && conversation.contactAvatar) {
          record.avatarUrl = conversation.contactAvatar;
        }
        await this.clientRecordRepo.save(record);
      }
      conversation.recordId = record.id;
    } else {
      await this.clientRecordRepo.update(conversation.recordId, {
        lastContactAt: new Date(),
      });
    }

    await this.conversationRepo.save(conversation);

    // Automatizaciones por palabra clave
    if (conversation.recordId && content) {
      await this.runInboxAutomations(inbox, conversation, content).catch(
        (err) =>
          console.warn(
            '[Webhook] Automations (messenger) failed:',
            err?.message || err,
          ),
      );
    }

    // Emit real-time events (adjuntar inbox para mostrar la bandeja sin recargar)
    if (!conversation.inbox) conversation.inbox = inbox;
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    // Trigger bot auto-reply if a bot is assigned (quick_reply.payload = botón de un flujo)
    this.scheduleBotReply(inbox, conversation, content, {
      messageType,
      mediaUrl,
      interactivePayload: event.message.quick_reply?.payload || null,
    }).catch(() => {});
  }

  private async handleInstagramMessage(
    igAccountId: string,
    value: any,
  ): Promise<void> {
    const senderId = value.sender?.id;
    const recipientId = value.recipient?.id;
    if (!senderId || !recipientId) return;

    // Find inbox by the Instagram account ID (stored as pageId)
    let inbox = await this.inboxRepo.findOne({
      where: { pageId: recipientId, channel: 'instagram' },
    });
    if (!inbox) {
      inbox = await this.inboxRepo.findOne({
        where: { pageId: igAccountId, channel: 'instagram' },
      });
    }
    if (!inbox) {
      console.warn(
        `[Webhook] No Instagram inbox found for account: ${recipientId} or ${igAccountId}`,
      );
      return;
    }

    // Find or create conversation
    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId: senderId },
    });

    if (!conversation) {
      // Try to get sender name and profile picture via Instagram API
      let contactName = senderId;
      let contactAvatar: string | null = null;
      try {
        const res = await fetch(
          `https://graph.instagram.com/v21.0/${senderId}?fields=username,name,profile_picture_url&access_token=${inbox.accessToken}`,
        );
        const data = await res.json();
        contactName = data.username
          ? `@${data.username}`
          : data.name || senderId;
        if (data.profile_picture_url) contactAvatar = data.profile_picture_url;
      } catch {}

      conversation = this.conversationRepo.create({
        inboxId: inbox.id,
        contactId: senderId,
        contactName,
        contactAvatar,
        status: 'open',
      });
      conversation = await this.conversationRepo.save(conversation);
    }

    const msg = value.message;
    let content = msg.text || null;
    let messageType = 'text';
    let mediaUrl: string | null = null;

    if (msg.attachments?.length > 0) {
      const attachment = msg.attachments[0];
      if (attachment.type === 'image') messageType = 'image';
      else if (attachment.type === 'video') messageType = 'video';
      else if (attachment.type === 'audio') messageType = 'audio';
      else messageType = 'document';
      mediaUrl = attachment.payload?.url || null;
    }

    const replyToExternalId = msg.reply_to?.mid || null;

    const message = this.messageRepo.create({
      conversationId: conversation.id,
      direction: 'inbound',
      messageType,
      content,
      mediaUrl,
      externalId: msg.mid,
      replyToExternalId,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    conversation.lastMessage = content || `[${messageType}]`;
    conversation.lastMessageAt = new Date();
    conversation.unreadCount = (conversation.unreadCount || 0) + 1;

    // Link conversation to client record (Instagram — por IG-scoped ID en customData)
    if (!conversation.recordId) {
      const nameParts = (conversation.contactName || senderId)
        .replace(/^@/, '')
        .split(' ');
      let record = await this.clientRecordRepo
        .createQueryBuilder('client')
        .where('client.tenant_id = :tenantId', { tenantId: inbox.tenantId })
        .andWhere("client.custom_data ->> 'instagramId' = :igid", {
          igid: senderId,
        })
        .getOne();
      if (!record) {
        record = this.clientRecordRepo.create({
          tenantId: inbox.tenantId,
          firstName: nameParts[0] || null,
          lastName: nameParts.slice(1).join(' ') || null,
          avatarUrl: conversation.contactAvatar || null,
          status: 'active',
          channelSource: inbox.id,
          lastContactAt: new Date(),
          customData: { instagramId: senderId },
        } as Partial<ClientRecord>);
        record = await this.clientRecordRepo.save(record);
      } else {
        record.lastContactAt = new Date();
        await this.clientRecordRepo.save(record);
      }
      conversation.recordId = record.id;
    } else {
      await this.clientRecordRepo.update(conversation.recordId, {
        lastContactAt: new Date(),
      });
    }

    await this.conversationRepo.save(conversation);

    // Automatizaciones por palabra clave
    if (conversation.recordId && content) {
      await this.runInboxAutomations(inbox, conversation, content).catch(
        (err) =>
          console.warn(
            '[Webhook] Automations (instagram) failed:',
            err?.message || err,
          ),
      );
    }

    // Emit real-time events (adjuntar inbox para mostrar la bandeja sin recargar)
    if (!conversation.inbox) conversation.inbox = inbox;
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    // Trigger bot auto-reply if a bot is assigned (quick_reply.payload = botón de un flujo)
    this.scheduleBotReply(inbox, conversation, content, {
      messageType,
      mediaUrl,
      interactivePayload: msg.quick_reply?.payload || null,
    }).catch(() => {});
  }

  // === CONVERSATION FLOWS ===

  /** Canales donde se ejecutan flujos (mensajería en ventana de conversación). */
  private static readonly FLOW_CHANNELS = new Set([
    'whatsapp',
    'messenger',
    'instagram',
    'chat',
    'evolution',
  ]);

  /**
   * Ejecuta los flujos conversacionales para un mensaje entrante. Orden:
   *   1) Pulsación de un botón de flujo (aunque el flujo ya hubiera terminado).
   *   2) Respuesta a una plantilla: el «Flujo al responder» de la campaña que
   *      la envió y, si no, los disparadores «Respuesta a plantilla».
   *   3) Llegada desde un anuncio de Meta (Click-to-WhatsApp).
   *   4) Palabra clave de un flujo activo.
   *   5) Continuación del flujo en curso (respuesta a botón o entrada de texto).
   *   6) Flujo configurado para conversaciones nuevas.
   * En 2–4 y 6 se aplican las reglas del flujo (bandejas, horario, audiencia,
   * frecuencia y «si está en otro flujo») y, a igual tipo, gana la prioridad.
   * Devuelve true si un flujo atendió el mensaje.
   */
  private async runConversationFlows(
    inbox: Inbox,
    conversationRef: any,
    content: string | null,
    payload: string | null,
    media: FlowInputMedia | null = null,
    signals: FlowInboundSignals = {},
  ): Promise<boolean> {
    if (!ChatsService.FLOW_CHANNELS.has(inbox.channel)) return false;
    // Un archivo sin texto solo le interesa a un flujo que espera una respuesta
    // (entrada de archivo o nota de voz); no inicia flujos por sí solo.
    if (!content && !payload && !media?.url) return false;
    let handled = false;
    // Serializa por conversación: dos mensajes seguidos no deben avanzar el flujo en paralelo.
    await this.withInboundLock(`flow:${conversationRef.id}`, async () => {
      const conversation = await this.conversationRepo.findOne({
        where: { id: conversationRef.id },
      });
      if (!conversation) return;
      // Conversación tomada por un agente: las acciones explícitas del contacto
      // (botones de flujo, palabras clave, respuesta a una plantilla) siguen
      // funcionando; los inicios automáticos (anuncio, conversación nueva) no.
      // Si el agente escribe a mano, el flujo en curso se cancela en sendMessage.
      const handedOff = conversation.botStatus === 'handed_off';
      const loader = (flowId: string) =>
        this.conversationFlowsService.loadForTenant(inbox.tenantId, flowId);
      // El contacto del CRM se carga solo si un flujo va a ejecutarse (y una vez):
      // la mayoría de mensajes entrantes no lo necesitan.
      let contextPromise: Promise<FlowContext> | null = null;
      const getContext = () =>
        (contextPromise ??= this.buildFlowContext(
          inbox,
          conversation,
          content || '',
        ));
      const variables = conversation.flowVariables || {};
      const input = { text: content, payload, media };
      const now = new Date();
      let result: FlowRunResult | null = null;
      // Origen del flujo que se inicia en este turno (para flow_starts).
      let startInfo: FlowStartInfo | null = null;

      /** Primer flujo candidato que pasa las reglas que dependen de la conversación. */
      const tryStart = async (event: FlowTriggerEvent): Promise<void> => {
        const candidates =
          await this.conversationFlowsService.findTriggerCandidates(
            inbox.tenantId,
            inbox.id,
            event,
            now,
          );
        for (const c of candidates) {
          const running = conversation.flowState?.flowId;
          if (
            running &&
            running !== c.flow.id &&
            c.triggers.ifRunning === 'skip'
          )
            continue;
          if (
            c.triggers.audience &&
            !this.conversationFlowEngine.matchesAudience(
              c.triggers.audience,
              variables,
              await getContext(),
            )
          )
            continue;
          if (
            !(await this.flowStartsService.allows(
              c.flow.id,
              c.triggers.frequency,
              {
                recordId: conversation.recordId ?? null,
                conversationId: conversation.id,
              },
              now,
            ))
          )
            continue;
          result = await this.conversationFlowEngine.start(
            c.flow,
            { ...variables, ...c.variables },
            loader,
            await getContext(),
          );
          if (result.handled) {
            startInfo = { source: c.trigger.type, ref: c.trigger.id };
            return;
          }
        }
      };
      const notHandled = () => !(result as FlowRunResult | null)?.handled;

      // 1) Botón de un flujo.
      if (parseButtonPayload(payload)) {
        result = await this.conversationFlowEngine.resume(
          conversation.flowState,
          variables,
          input,
          loader,
          await getContext(),
        );
      }
      // 2) Respuesta a una plantilla (solo WhatsApp Cloud envía plantillas).
      if (notHandled() && inbox.channel === 'whatsapp') {
        const reply = await this.findRepliedTemplate(
          conversation,
          signals,
        ).catch(() => null);
        // Texto libre tras una plantilla: si hay un flujo esperando respuesta, es para él.
        if (reply && (reply.button !== null || !conversation.flowState)) {
          if (reply.replyFlowId || reply.campaignId) {
            const started = await this.startAssignedReplyFlow(
              inbox,
              reply,
              variables,
              loader,
              getContext,
              now,
            );
            if (started) {
              result = started.result;
              startInfo = started.info;
            }
          }
          if (notHandled())
            await tryStart({ kind: 'template_reply', reply });
        }
      }
      // 3) Llegada desde un anuncio de Meta.
      if (notHandled() && !handedOff && signals.referral) {
        await tryStart({
          kind: 'ad_click',
          ad: {
            sourceId: signals.referral.sourceId ?? null,
            headline: signals.referral.headline ?? null,
          },
        });
      }
      // 4) Palabra clave. Una nota de voz se transcribe solo si algún flujo de
      //    la bandeja tiene una palabra clave que lo pida.
      if (notHandled() && content)
        await tryStart({ kind: 'keyword', text: content });
      else if (notHandled() && !content && media?.url) {
        const voiceFlowId = await this.conversationFlowsService
          .voiceKeywordFlowId(inbox.tenantId, inbox.id)
          .catch(() => null);
        if (voiceFlowId) {
          const transcript = await this.conversationFlowEngine
            .transcribeVoice(inbox.tenantId, voiceFlowId, media)
            .catch(() => null);
          if (transcript)
            await tryStart({
              kind: 'keyword',
              text: transcript,
              viaAudio: true,
            });
        }
      }
      // 5) Flujo en curso.
      if (notHandled() && conversation.flowState) {
        result = await this.conversationFlowEngine.resume(
          conversation.flowState,
          variables,
          { text: content, payload: null, media },
          loader,
          await getContext(),
        );
      }
      // 6) Conversación nueva.
      if (notHandled() && !handedOff && content) {
        const inboundCount = await this.messageRepo.count({
          where: { conversationId: conversation.id, direction: 'inbound' },
        });
        if (inboundCount <= 1) await tryStart({ kind: 'new_conversation' });
      }

      const final = result as FlowRunResult | null;
      if (!final?.handled) {
        // El flujo soltó la conversación (o no había ninguno): limpiar estado si quedó colgado.
        if (conversation.flowState && final && final.state === null) {
          conversation.flowState = null;
          await this.conversationRepo.save(conversation);
          conversationRef.flowState = null;
          await this.flowTimersService
            .cancelForConversation(conversation.id)
            .catch(() => {});
        }
        return;
      }
      handled = true;
      await this.applyFlowResult(inbox, conversation, conversationRef, final, {
        startInfo,
        input: content,
      });
    });
    return handled;
  }

  /**
   * Plantilla a la que responde el mensaje entrante, o null si no responde a
   * ninguna. Un botón de plantilla trae el id del mensaje original (context);
   * un texto libre cuenta si la plantilla es el último mensaje enviado y esta
   * es la primera respuesta del contacto después de ella.
   */
  private async findRepliedTemplate(
    conversation: Conversation,
    signals: FlowInboundSignals,
  ): Promise<RepliedTemplate | null> {
    const button = signals.templateButton?.trim() || null;
    let msg: Message | null = null;
    if (signals.replyToExternalId) {
      msg = await this.messageRepo.findOne({
        where: {
          conversationId: conversation.id,
          externalId: signals.replyToExternalId,
          direction: 'outbound',
        },
      });
      // Citó un mensaje que no es una plantilla: no es una respuesta a plantilla.
      if (msg && msg.messageType !== 'template') return null;
    }
    if (!msg) {
      const last = await this.messageRepo.findOne({
        where: {
          conversationId: conversation.id,
          direction: 'outbound',
          messageType: Not(In(['system', 'note'])),
        },
        order: { createdAt: 'DESC' },
      });
      if (last?.messageType !== 'template') return null;
      if (!button) {
        const repliesSince = await this.messageRepo.count({
          where: {
            conversationId: conversation.id,
            direction: 'inbound',
            createdAt: MoreThan(last.createdAt),
          },
        });
        if (repliesSince > 1) return null;
      }
      msg = last;
    }
    return {
      templateName: templateNameOf(msg),
      button,
      sentAt: msg.createdAt,
      campaignId: msg.campaignId ?? null,
      replyFlowId: msg.replyFlowId ?? null,
      replyFlowSource: (msg.replyFlowSource as FlowDirectStartSource) ?? null,
    };
  }

  /**
   * Flujo asignado a la plantilla respondida: el que quedó pendiente al
   * iniciarlo con la ventana cerrada (chat, automatización o API) o, si no, el
   * «Flujo al responder» de la campaña que la envió. Es una asignación
   * explícita: no usa los disparadores ni las reglas del flujo, solo exige que
   * esté activo y que la respuesta llegue en las 72 h siguientes.
   */
  private async startAssignedReplyFlow(
    inbox: Inbox,
    reply: RepliedTemplate,
    variables: Record<string, string>,
    loader: (flowId: string) => Promise<ConversationFlow | null>,
    getContext: () => Promise<FlowContext>,
    now: Date,
  ): Promise<{ result: FlowRunResult; info: FlowStartInfo } | null> {
    if (now.getTime() - reply.sentAt.getTime() > CAMPAIGN_REPLY_WINDOW_MS)
      return null;
    let flowId: string | null = null;
    let info: FlowStartInfo | null = null;
    const entry: Record<string, string> = {
      template_name: reply.templateName ?? '',
      template_button: reply.button ?? '',
    };
    if (reply.replyFlowId) {
      flowId = reply.replyFlowId;
      const source = reply.replyFlowSource ?? 'manual';
      info = { source, ref: null };
      entry.trigger_type = source;
    } else if (reply.campaignId) {
      const campaign = await this.campaignRepo.findOne({
        where: { id: reply.campaignId, tenantId: inbox.tenantId },
        select: { id: true, name: true, replyFlowId: true },
      });
      if (!campaign?.replyFlowId) return null;
      flowId = campaign.replyFlowId;
      info = { source: 'campaign', ref: campaign.id };
      entry.trigger_type = 'campaign';
      entry.campaign_name = campaign.name;
    }
    if (!flowId || !info) return null;
    const flow = await loader(flowId);
    if (!flow || flow.status !== 'active') return null;
    const result = await this.conversationFlowEngine.start(
      flow,
      { ...variables, ...entry },
      loader,
      await getContext(),
    );
    return result.handled ? { result, info } : null;
  }

  /**
   * Inicia un flujo en una conversación por orden explícita: un agente desde
   * el chat, una automatización o la API. No aplica disparadores ni reglas
   * (horario, audiencia, frecuencia): quien lo inicia ya decidió.
   *
   * Con la ventana de 24 h cerrada los mensajes libres no se pueden enviar:
   * en WhatsApp se envía la plantilla indicada y el flujo empieza cuando el
   * contacto responda (en las 72 h siguientes). Sin plantilla, o en canales
   * sin plantillas, se rechaza.
   */
  async startFlowInConversation(
    conversationId: string,
    flowId: string,
    opts: {
      source: FlowDirectStartSource;
      variables?: Record<string, unknown>;
      template?: FlowStartTemplate | null;
      performedBy?: string | null;
      performedByName?: string | null;
      /** Referencia del inicio (p. ej. el disparador webhook); por defecto, quien lo ordenó */
      startRef?: string | null;
      /** Si se indica, la conversación debe ser de una de estas bandejas */
      allowedInboxIds?: string[];
    },
  ): Promise<FlowStartResult> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');
    const inbox = conversation.inbox;
    if (opts.allowedInboxIds?.length && !opts.allowedInboxIds.includes(inbox.id))
      throw new BadRequestException('Esa bandeja no está permitida en este disparador');
    if (!ChatsService.FLOW_CHANNELS.has(inbox.channel))
      throw new BadRequestException(
        'Los flujos solo funcionan en WhatsApp, Messenger, Instagram y el chat web.',
      );
    const flow = await this.conversationFlowsService.loadForTenant(
      inbox.tenantId,
      flowId,
    );
    if (!flow) throw new NotFoundException('Flujo no encontrado');
    if (flow.status !== 'active')
      throw new BadRequestException(
        `El flujo «${flow.name}» no está activo. Actívalo antes de iniciarlo.`,
      );
    const who =
      opts.source === 'manual' && opts.performedByName
        ? `por ${opts.performedByName}`
        : START_SOURCE_NOTE[opts.source];

    const windowOpen = await this.isServiceWindowOpen(
      conversation.id,
      inbox.channel,
    );
    const entry = {
      ...cleanStartVariables(opts.variables),
      trigger_type: opts.source,
      window_status: windowOpen ? 'open' : 'closed',
    };
    if (!windowOpen) {
      if (inbox.channel !== 'whatsapp')
        throw new BadRequestException(
          'La ventana de 24 horas está cerrada y este canal no admite plantillas. El flujo podrá iniciarse cuando el contacto vuelva a escribir.',
        );
      const name = String(opts.template?.name || '').trim();
      if (!name)
        throw new BadRequestException(
          'La ventana de 24 horas está cerrada: indica una plantilla aprobada. El flujo empezará cuando el contacto la responda.',
        );
      const params = (opts.template?.params ?? []).map((p) =>
        String(p ?? '').slice(0, 1000),
      );
      const sent = await this.sendTemplateMessage(
        conversation.id,
        name,
        String(opts.template?.language || '').trim() || 'es',
        params.length
          ? [
              {
                type: 'body',
                parameters: params.map((text) => ({ type: 'text', text })),
              },
            ]
          : undefined,
        opts.performedBy || undefined,
      );
      if (sent.status === 'failed')
        throw new BadRequestException(
          `No se pudo enviar la plantilla «${name}». Revisa la nota en la conversación.`,
        );
      await this.messageRepo.update(sent.id, {
        replyFlowId: flow.id,
        replyFlowSource: opts.source,
      });
      // Las variables viven en la conversación: el flujo las verá al empezar.
      await this.withInboundLock(`flow:${conversation.id}`, async () => {
        const fresh = await this.conversationRepo.findOne({
          where: { id: conversation.id },
        });
        if (!fresh) return;
        fresh.flowVariables = { ...(fresh.flowVariables || {}), ...entry };
        // Un flujo anterior que siguiera esperando ya no aplica: la respuesta
        // a esta plantilla es para el flujo nuevo.
        if (fresh.flowState) {
          fresh.flowState = null;
          await this.flowTimersService
            .cancelForConversation(fresh.id)
            .catch(() => {});
        }
        await this.conversationRepo.save(fresh);
      });
      await this.createSystemNote(
        conversation.id,
        `▶ Flujo «${flow.name}» programado ${who}: se envió la plantilla «${name}» y empezará cuando el contacto responda.`,
        inbox.tenantId,
      );
      return {
        status: 'template_sent',
        conversationId: conversation.id,
        messageId: sent.id,
      };
    }

    let started = false;
    await this.withInboundLock(`flow:${conversation.id}`, async () => {
      const fresh = await this.conversationRepo.findOne({
        where: { id: conversation.id },
      });
      if (!fresh) return;
      const loader = (id: string) =>
        this.conversationFlowsService.loadForTenant(inbox.tenantId, id);
      const result = await this.conversationFlowEngine.start(
        flow,
        { ...(fresh.flowVariables || {}), ...entry },
        loader,
        await this.buildFlowContext(inbox, fresh, ''),
      );
      if (!result.handled) return;
      await this.createSystemNote(
        conversation.id,
        `▶ Flujo «${flow.name}» iniciado ${who}.`,
        inbox.tenantId,
      );
      await this.applyFlowResult(inbox, fresh, fresh, result, {
        startInfo: { source: opts.source, ref: opts.startRef ?? opts.performedBy ?? null },
      });
      started = true;
    });
    if (!started)
      throw new BadRequestException(
        `El flujo «${flow.name}» no tiene pasos conectados al Inicio.`,
      );
    return { status: 'started', conversationId: conversation.id };
  }

  /**
   * Efectos de validación telefónica de los flujos (acciones de reclutamiento). Lo registra el módulo de
   * reclutamiento al iniciar; sin él, esas acciones no hacen nada.
   */
  validationEffectsHandler:
    | ((tenantId: string, conversationId: string, items: NonNullable<FlowRunResult['effects']['validations']>) => Promise<void>)
    | null = null;

  /**
   * Validación telefónica (reclutamiento): envía la plantilla al encuestado y deja el flujo asignado para cuando
   * responda (en las 72 h siguientes), con las variables de la validación en la conversación. Busca el contacto
   * por teléfono en la cuenta; si no existe lo crea con `flags` en sus datos (p. ej. para que no entre a la red).
   */
  async sendValidationTemplate(opts: {
    tenantId: string;
    inboxId: string;
    phone: string;
    name: string | null;
    flowId: string | null;
    template: { name: string; language: string; category?: string; components?: any[] };
    values: Record<string, string>;
    variables: Record<string, string>;
    flags: Record<string, unknown>;
  }): Promise<{ conversationId: string; recordId: string; messageId: string }> {
    const inbox = await this.inboxRepo.findOne({ where: { id: opts.inboxId, tenantId: opts.tenantId } });
    if (!inbox || inbox.channel !== 'whatsapp') throw new BadRequestException('El canal de WhatsApp de la validación ya no existe');
    let flow: ConversationFlow | null = null;
    if (opts.flowId) {
      flow = await this.conversationFlowsService.loadForTenant(opts.tenantId, opts.flowId);
      if (!flow || flow.status !== 'active') throw new BadRequestException('El flujo de la validación no existe o no está activo');
    }
    let record = await this.findRecordByPhoneFlexible(opts.phone, opts.tenantId);
    if (!record) {
      const parts = (opts.name || '').trim().split(/\s+/).filter(Boolean);
      record = await this.clientRecordRepo.save(
        this.clientRecordRepo.create({
          tenantId: opts.tenantId,
          phone: opts.phone,
          firstName: parts[0] || null,
          lastName: parts.slice(1).join(' ') || null,
          status: 'active',
          channelSource: inbox.id,
          customData: { ...opts.flags },
        } as Partial<ClientRecord>),
      );
    } else if (record.deletedAt) {
      record.deletedAt = null;
      await this.clientRecordRepo.save(record);
    }
    const conv = await this.findOrCreateConversationForRecord(inbox.id, record.id);
    const sent = await this.sendTemplateMessage(
      conv.id,
      opts.template.name,
      opts.template.language || 'es',
      this.buildAutomationTemplateComponents(opts.template.components, record, opts.values),
      undefined,
      `[Plantilla: ${opts.template.name}]`,
      opts.template.components,
      opts.template.category,
    );
    if (sent.status === 'failed') throw new BadRequestException(`WhatsApp no aceptó la plantilla «${opts.template.name}» (revisa la nota en la conversación)`);
    if (flow) await this.messageRepo.update(sent.id, { replyFlowId: flow.id, replyFlowSource: 'automation' });
    // Las variables viven en la conversación: el flujo las verá al empezar. Un flujo anterior que siguiera
    // esperando ya no aplica.
    await this.withInboundLock(`flow:${conv.id}`, async () => {
      const fresh = await this.conversationRepo.findOne({ where: { id: conv.id } });
      if (!fresh) return;
      fresh.flowVariables = { ...(fresh.flowVariables || {}), ...opts.variables, trigger_type: 'automation' };
      if (flow && fresh.flowState) {
        fresh.flowState = null;
        await this.flowTimersService.cancelForConversation(fresh.id).catch(() => {});
      }
      await this.conversationRepo.save(fresh);
    });
    await this.createSystemNote(
      conv.id,
      `📞 Validación telefónica: se envió la plantilla «${opts.template.name}»${flow ? ` y el flujo «${flow.name}» empezará cuando responda` : ''}.`,
      opts.tenantId,
    ).catch(() => undefined);
    return { conversationId: conv.id, recordId: record.id, messageId: sent.id };
  }

  /**
   * Conversación donde iniciar un flujo desde la API: por id, por contacto del
   * CRM o por teléfono (en una bandeja). Con teléfono se busca el contacto por
   * los últimos 10 dígitos; si no existe, una conversación con ese número.
   */
  async resolveConversationForFlowStart(
    tenantId: string,
    q: {
      conversationId?: string;
      inboxId?: string;
      recordId?: string;
      phone?: string;
    },
  ): Promise<string> {
    const uuid = /^[0-9a-f-]{36}$/i;
    if (q.conversationId) {
      if (!uuid.test(q.conversationId))
        throw new BadRequestException('conversationId no es válido');
      const conv = await this.conversationRepo.findOne({
        where: { id: q.conversationId },
        relations: { inbox: true },
      });
      if (!conv || conv.inbox?.tenantId !== tenantId)
        throw new NotFoundException('Conversación no encontrada');
      return conv.id;
    }
    if (!q.inboxId || !uuid.test(q.inboxId))
      throw new BadRequestException(
        'Indica conversationId, o inboxId junto con recordId o phone',
      );
    const inbox = await this.inboxRepo.findOne({
      where: { id: q.inboxId, tenantId },
    });
    if (!inbox) throw new NotFoundException('Bandeja no encontrada');
    let recordId = q.recordId && uuid.test(q.recordId) ? q.recordId : null;
    if (q.recordId && !recordId)
      throw new BadRequestException('recordId no es válido');
    const phone = String(q.phone || '').replace(/\D/g, '');
    if (!recordId && phone.length >= 7) {
      const record = await this.clientRecordRepo
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .andWhere('c.deletedAt IS NULL')
        .andWhere(
          "RIGHT(regexp_replace(c.phone, '\\D', '', 'g'), 10) = :suffix",
          { suffix: phone.slice(-10) },
        )
        .getOne();
      recordId = record?.id ?? null;
      if (!recordId) {
        const conv = await this.conversationRepo.findOne({
          where: { inboxId: inbox.id, contactId: phone },
        });
        if (conv) return conv.id;
        throw new NotFoundException(
          'No hay un contacto con ese teléfono. Créalo primero con la API de contactos.',
        );
      }
    }
    if (!recordId) throw new BadRequestException('Indica recordId o phone');
    const record = await this.clientRecordRepo.findOne({
      where: { id: recordId, tenantId },
    });
    if (!record) throw new NotFoundException('Contacto no encontrado');
    const conv = await this.findOrCreateConversationForRecord(
      inbox.id,
      record.id,
    );
    return conv.id;
  }

  /**
   * Acción «Enviar plantilla» de un flujo. Resuelve los destinatarios (el
   * contacto de la conversación, contactos elegidos o los de una lista), rellena
   * las variables de la plantilla y la envía por el canal elegido. Las
   * variables ({{email}}, {{firstName}}…) son siempre las del contacto de la
   * conversación, el que escribe al flujo, y no las de quien recibe la plantilla:
   * así se puede avisar a un asesor sobre un lead.
   * El resultado, incluidos los fallos, queda en una nota de la conversación.
   */
  private async runFlowTemplateSend(
    origin: Inbox,
    conversation: Conversation,
    send: FlowTemplateSend,
  ): Promise<void> {
    const MAX_RECIPIENTS = 200;
    const note = (text: string) =>
      this.createSystemNote(conversation.id, text, origin.tenantId).catch(() => undefined);
    const label = `«${send.templateName}»`;

    const target = await this.inboxRepo.findOne({
      where: { id: send.inboxId, tenantId: origin.tenantId },
    });
    if (!target || target.channel !== 'whatsapp') {
      await note(`⚠ Flujo: no se envió la plantilla ${label} porque el canal de WhatsApp ya no existe.`);
      return;
    }

    // ── Destinatarios (siempre de la cuenta del flujo) ──
    let records: ClientRecord[] = [];
    const { mode, recordIds, listId } = send.recipients;
    if (mode === 'current') {
      const r = conversation.recordId
        ? await this.clientRecordRepo.findOne({ where: { id: conversation.recordId, tenantId: origin.tenantId } })
        : null;
      if (r) records = [r];
    } else if (mode === 'contacts') {
      records = (recordIds ?? []).length
        ? await this.clientRecordRepo.find({
            where: { id: In(recordIds!), tenantId: origin.tenantId, deletedAt: IsNull() },
          })
        : [];
    } else if (mode === 'list' && listId && this.recordLists) {
      const list = await this.recordLists.findOne(listId).catch(() => null);
      if (list && list.tenantId === origin.tenantId) {
        const page = await this.recordLists.getRecords(listId, 1, MAX_RECIPIENTS + 1);
        if (page.total > MAX_RECIPIENTS) {
          await note(`⚠ Flujo: la lista tiene ${page.total} contactos; la plantilla ${label} se envió solo a los primeros ${MAX_RECIPIENTS}.`);
        }
        records = page.data.slice(0, MAX_RECIPIENTS).filter((r) => !r.deletedAt);
      }
    }
    if (!records.length) {
      await note(`⚠ Flujo: no se envió la plantilla ${label}: no hay contactos a quienes enviarla.`);
      return;
    }

    // Los valores se resuelven una sola vez, con las variables del flujo y los
    // datos del contacto de la conversación.
    const source = conversation.recordId
      ? await this.clientRecordRepo.findOne({ where: { id: conversation.recordId, tenantId: origin.tenantId } })
      : null;
    const ctx: FlowContext = {
      conversationId: conversation.id,
      contactName: conversation.contactName,
      contact: buildContactVariables(source),
    };

    let sent = 0;
    const failures: string[] = [];
    for (const record of records) {
      const who = record.fullName || record.phone || record.email || record.id;
      try {
        const values: Record<string, string> = {};
        let empty: string | null = null;
        for (const [key, raw] of Object.entries(send.templateVariables)) {
          const v = this.conversationFlowEngine.interpolate(raw, send.variables, ctx).trim();
          // Una variable que queda vacía no se manda: la plantilla usaría su texto de ejemplo.
          if (!v && key !== 'header_media') empty = key;
          values[key] = v;
        }
        if (empty) throw new Error('una variable de la plantilla quedó vacía');

        const conv =
          conversation.recordId === record.id && conversation.inboxId === target.id
            ? conversation
            : await this.findOrCreateConversationForRecord(target.id, record.id);
        await this.sendTemplateMessage(
          conv.id,
          send.templateName,
          send.templateLanguage,
          this.buildAutomationTemplateComponents(send.templateComponents, source, values),
          undefined,
          `[Plantilla: ${send.templateName}]`,
          send.templateComponents,
          send.templateCategory,
        );
        sent++;
      } catch (err: any) {
        failures.push(`${who} (${err?.message || 'error'})`);
      }
    }

    if (sent) {
      await note(`📨 Flujo envió la plantilla ${label} a ${sent} ${sent === 1 ? 'contacto' : 'contactos'}.`);
    }
    if (failures.length) {
      const shown = failures.slice(0, 5).join('; ');
      const more = failures.length > 5 ? ` y ${failures.length - 5} más` : '';
      await note(`⚠ Flujo: no se pudo enviar la plantilla ${label} a ${failures.length}: ${shown}${more}.`);
    }
  }

  /**
   * Contexto con el que el motor resuelve las {{variables}}: nombre del chat,
   * canal y los campos del CRM del contacto vinculado (sistema y personalizados).
   */
  private async buildFlowContext(
    inbox: Inbox,
    conversation: Conversation,
    lastMessage = '',
  ): Promise<FlowContext> {
    const [record, inboundCount] = await Promise.all([
      conversation.recordId
        ? this.clientRecordRepo.findOne({
            where: { id: conversation.recordId },
          })
        : Promise.resolve(null),
      // Los mensajes del contacto ya incluyen el que está procesando el flujo.
      this.messageRepo.count({
        where: { conversationId: conversation.id, direction: 'inbound' },
      }),

    ]);
    return {
      conversationId: conversation.id,
      contactName: conversation.contactName,
      contact: buildContactVariables(record),
      // Datos que usan las reglas del nodo Condición.
      lastMessage,
      channel: inbox.channel,
      inboxId: inbox.id,
      labelIds: conversation.labelIds || [],
      conversationStatus: conversation.status,
      inboundCount,
      hasContact: !!record,
      // Nodo «Generación IA»: solo se consultan si el nodo los pide.
      recentMessages: (limit) => this.flowRecentMessages(conversation.id, limit),

      // La paginación «Más opciones» solo aplica a WhatsApp Cloud nativo.
      whatsappCloud:
        inbox.channel === 'whatsapp' && !isBridgeActive(inbox.metadata),
    };
  }

  /**
   * Últimos mensajes de la conversación para el nodo «Generación IA», en orden
   * cronológico. Sin notas internas ni avisos del sistema; los archivos sin
   * texto se describen («[imagen]») para que la IA sepa que existieron.
   */
  private async flowRecentMessages(
    conversationId: string,
    limit: number,
  ): Promise<{ from: 'contacto' | 'negocio'; text: string }[]> {
    const rows = await this.messageRepo.find({
      where: {
        conversationId,
        messageType: Not(In(['system', 'note'])),
      },
      select: { id: true, direction: true, messageType: true, content: true, createdAt: true },
      order: { createdAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 50),
    });
    const media: Record<string, string> = {
      image: '[imagen]',
      video: '[video]',
      audio: '[audio]',
      ptt: '[nota de voz]',
      document: '[documento]',
      sticker: '[sticker]',
      location: '[ubicación]',
    };
    return rows
      .reverse()
      .map((m) => ({
        from: (m.direction === 'inbound' ? 'contacto' : 'negocio') as 'contacto' | 'negocio',
        text: (m.content || '').trim() || media[m.messageType] || '',
      }))
      .filter((m) => m.text);
  }

  /** Persiste el estado del flujo, aplica sus efectos y envía sus mensajes. */
  /**
   * El contacto estaba esperando (nodo «Esperar evento») la ejecución de un
   * flujo que acaba de iniciarse: ese flujo continúa en silencio y los cambios
   * que haga a las variables pasan al flujo nuevo, salvo los que este ya tocó.
   */
  private async continueFlowsAwaitingStart(
    inbox: Inbox,
    conversation: Conversation,
    conversationRef: any,
    started: FlowRunResult,
  ): Promise<void> {
    if (conversation.flowState?.waitingFor !== 'event') return;
    if (!started.startedFlowIds?.length) return;
    try {
      const before = { ...(conversation.flowVariables || {}) };
      const cont = await this.conversationFlowEngine.resumeAfterFlowStart(
        conversation.flowState,
        before,
        started.startedFlowIds,
        (id) => this.conversationFlowsService.loadForTenant(inbox.tenantId, id),
        await this.buildFlowContext(inbox, conversation),
      );
      if (!cont.handled) return;
      await this.createSystemNote(
        conversation.id,
        '▶ Flujo en espera: continuó en silencio porque se ejecutó el flujo que esperaba.',
        inbox.tenantId,
      ).catch(() => {});
      await this.applyFlowResult(inbox, conversation, conversationRef, cont);
      for (const [key, value] of Object.entries(cont.variables)) {
        if (before[key] !== value && started.variables[key] === before[key])
          started.variables[key] = value;
      }
    } catch (err: any) {
      console.warn(
        '[ConversationFlow] No se pudo continuar el flujo en espera:',
        err?.message || err,
      );
    }
  }

  /** Publica el turno para quien sigue el flujo en vivo en el editor (si hay alguien). */
  private emitFlowTrace(
    conversationId: string,
    result: FlowRunResult,
    opts: { startInfo?: FlowStartInfo | null; input?: string | null },
  ) {
    try {
      if (!this.chatsGateway.hasFlowWatchers(conversationId)) return;
      const steps = result.trace ?? [];
      this.chatsGateway.emitFlowTrace(conversationId, {
        conversationId,
        at: new Date().toISOString(),
        input: opts.input ?? null,
        source: opts.startInfo?.source ?? null,
        steps,
        messages: result.messages.map((m) => ({
          nodeId: m.source?.nodeId ?? null,
          text: m.text,
          buttons: (m.buttons ?? []).map((b) => b.title),
        })),
        variables: result.variables,
        waiting: result.state
          ? {
              flowId: result.state.flowId,
              nodeId: result.state.nodeId,
              waitingFor: result.state.waitingFor,
            }
          : null,
        ended: !result.state,
        effects: {
          handoff: result.effects.handoff,
          resolve: result.effects.resolve,
          labelsAdded: result.effects.addLabelIds.length,
          labelsRemoved: result.effects.removeLabelIds.length,
          templates: result.effects.templateSends.map((t) => t.templateName),
        },
      });
    } catch {
      // El seguimiento nunca debe afectar a la conversación.
    }
  }

  private async applyFlowResult(
    inbox: Inbox,
    conversation: Conversation,
    conversationRef: any,
    result: FlowRunResult,
    opts: {
      suppressMessages?: boolean;
      startInfo?: FlowStartInfo | null;
      input?: string | null;
    } = {},
  ): Promise<void> {
    // Si este inicio es el flujo que otro estaba esperando, ese continúa en silencio antes.
    if (opts.startInfo)
      await this.continueFlowsAwaitingStart(inbox, conversation, conversationRef, result);
    const { effects } = result;
    this.emitFlowTrace(conversation.id, result, opts);
    const previousState = conversation.flowState;
    const previousToken = previousState?.token;
    conversation.flowState = result.state;
    conversation.flowVariables = result.variables;

    if (effects.addLabelIds.length || effects.removeLabelIds.length) {
      const validLabels = await this.labelRepo.find({
        where: { tenantId: inbox.tenantId },
      });
      const validIds = new Set(validLabels.map((l) => l.id));
      const labels = new Set(conversation.labelIds || []);
      effects.addLabelIds
        .filter((id) => validIds.has(id))
        .forEach((id) => labels.add(id));
      effects.removeLabelIds.forEach((id) => labels.delete(id));
      conversation.labelIds = [...labels];
    }
    if (effects.resolve) conversation.status = 'resolved';
    if (effects.handoff) conversation.botStatus = 'handed_off';

    await this.conversationRepo.save(conversation);
    // La espera cambió: se cancelan los temporizadores anteriores y se arman los
    // del nodo en el que quedó esperando («Si no responde»).
    if (result.state?.token !== previousToken) {
      // Otro flujo tomó la conversación mientras esperaba un evento externo: la
      // espera, sus recordatorios y su «Sin respuesta» quedan cancelados.
      if (opts.startInfo && previousState?.waitingFor === 'event')
        await this.createSystemNote(
          conversation.id,
          '⏹ Flujo: se canceló la espera del evento porque se inició otro flujo.',
          inbox.tenantId,
        ).catch(() => {});
      await this.flowTimersService
        .replace(inbox.tenantId, conversation.id, result.timers || [])
        .catch((err) =>
          console.warn(
            '[ConversationFlow] No se pudieron guardar los temporizadores:',
            err?.message || err,
          ),
        );
    }
    if (Object.keys(result.contactUpdates || {}).length) {
      await this.applyFlowContactUpdates(
        inbox,
        conversation,
        result.contactUpdates,
      ).catch((err) =>
        console.warn(
          '[ConversationFlow] Contact update failed:',
          err?.message || err,
        ),
      );
    }
    if (result.effects.createContacts?.length) {
      await this.applyFlowCreateContacts(
        inbox,
        conversation,
        result.effects.createContacts,
      ).catch((err) =>
        console.warn('[ConversationFlow] Create contact failed:', err?.message || err),
      );
    }
    // Sincronizar el objeto del pipeline para que un save posterior no pise el estado.
    Object.assign(conversationRef, {
      flowState: conversation.flowState,
      flowVariables: conversation.flowVariables,
      labelIds: conversation.labelIds,
      status: conversation.status,
      botStatus: conversation.botStatus,
    });

    if (opts.suppressMessages && result.messages.length) {
      await this.createSystemNote(
        conversation.id,
        `⚠️ Flujo: no se enviaron ${result.messages.length === 1 ? '1 mensaje' : `${result.messages.length} mensajes`} porque la ventana de 24 horas está cerrada.`,
        inbox.tenantId,
      );
    }
    for (const msg of opts.suppressMessages ? [] : result.messages) {
      try {
        await this.sendMessage(
          conversation.id,
          msg.text || '',
          'text',
          undefined,
          undefined,
          {
            buttons: msg.buttons,
            actions: await this.trackFlowLinks(inbox, conversation.id, msg),
            header: msg.header,
            footer: msg.footer,
            headerMedia: msg.headerMedia,
          },
        );
      } catch (err: any) {
        console.warn('[ConversationFlow] Send failed:', err?.message || err);
        await this.createSystemNote(
          conversation.id,
          `⚠️ Flujo: no se pudo enviar un mensaje (${err?.message || 'error'})`,
          inbox.tenantId,
        );
        break;
      }
    }

    // «Enviar plantilla»: después de los mensajes del turno. Al contacto de la
    // conversación se le envía ya; a otros contactos o listas, en segundo plano.
    for (const send of effects.templateSends ?? []) {
      if (send.recipients.mode === 'current') {
        await this.runFlowTemplateSend(inbox, conversation, send).catch((err) =>
          console.warn('[ConversationFlow] Template send failed:', err?.message || err),
        );
      } else {
        void this.runFlowTemplateSend(inbox, conversation, send).catch((err) =>
          console.warn('[ConversationFlow] Template send failed:', err?.message || err),
        );
      }
    }

    if (effects.assignAgent) {
      await this.applyFlowAssignAgent(inbox, conversation, effects.assignAgent).catch((err) =>
        console.warn('[ConversationFlow] Assign agent failed:', err?.message || err),
      );
    }
    // Validación telefónica (reclutamiento): resultado y respuestas que marcó el flujo.
    if (effects.validations?.length) {
      if (this.validationEffectsHandler) {
        await this.validationEffectsHandler(inbox.tenantId, conversation.id, effects.validations).catch((err) =>
          console.warn('[ConversationFlow] Validation effects failed:', err?.message || err),
        );
      }
    }
    if (effects.handoff) {
      await this.createSystemNote(
        conversation.id,
        '🔀 Flujo: conversación transferida a un agente.',
        inbox.tenantId,
      );
    }
    if (effects.resolve) {
      await this.createSystemNote(
        conversation.id,
        '✅ Flujo: conversación marcada como resuelta.',
        inbox.tenantId,
      );
    }
    if (
      effects.handoff ||
      effects.resolve ||
      effects.assignAgent ||
      effects.addLabelIds.length ||
      effects.removeLabelIds.length
    ) {
      const convForEmit = await this.conversationRepo.findOne({
        where: { id: conversation.id },
        relations: { inbox: true, record: true },
      });
      if (convForEmit)
        this.chatsGateway.emitConversationUpdate(inbox.tenantId, convForEmit);
    }
    if (result.startedFlowIds.length) {
      this.conversationFlowsService
        .incrementRunCount(result.startedFlowIds)
        .catch(() => {});
      // El primero es el que inició el disparador; los demás (o todos, si el
      // turno continuó un flujo) llegaron por el nodo «Iniciar flujo».
      this.flowStartsService
        .record(
          result.startedFlowIds.map((flowId, i) => ({
            tenantId: inbox.tenantId,
            flowId,
            conversationId: conversation.id,
            recordId: conversation.recordId ?? null,
            source: i === 0 && opts.startInfo ? opts.startInfo.source : 'subflow',
            sourceRef: i === 0 && opts.startInfo ? opts.startInfo.ref : null,
          })),
        )
        .catch((err) =>
          console.warn(
            '[ConversationFlow] No se pudo registrar el inicio:',
            err?.message || err,
          ),
        );
    }
  }

  /**
   * Guarda en el contacto del CRM las respuestas de los nodos Entrada con
   * «Guardar también en el CRM». Mismas reglas que los datos que recoge el bot:
   * no se escriben valores vacíos ni iguales, y en WhatsApp no se cambia el
   * teléfono (es el identificador del contacto). Deja una nota con lo guardado.
   */
  /**
   * Deja en la línea de tiempo del contacto quién lo asignó a quién y por qué vía (flujo, regla…), igual que
   * una asignación manual. Con esto se puede saber qué agente lo tenía en una fecha.
   */
  private async logAgentAssignment(
    tenantId: string,
    recordId: string,
    from: string | null,
    to: string | null,
    source: { kind: 'flow' | 'rule'; id?: string; name: string },
  ): Promise<void> {
    await this.activityRepo
      .save(
        this.activityRepo.create({
          tenantId,
          recordId,
          type: 'assigned',
          description: to ? 'Agente asignado' : 'Asignación removida',
          metadata: {
            assignedTo: to,
            previousAssignedTo: from,
            source: source.kind,
            sourceId: source.id ?? null,
            sourceName: source.name,
          },
          actorId: null,
          actorName: source.kind === 'flow' ? `Flujo: ${source.name}` : `Regla: ${source.name}`,
        }),
      )
      .catch(() => {});
  }

  /** «Asignar agente»: asigna el contacto de la conversación a un miembro activo de la cuenta. */
  private async applyFlowAssignAgent(
    inbox: Inbox,
    conversation: Conversation,
    assign: { agentId: string; flowId: string; flowName: string },
  ): Promise<void> {
    const agentId = assign.agentId;
    const record = conversation.recordId
      ? await this.clientRecordRepo.findOne({ where: { id: conversation.recordId } })
      : null;
    if (!record) {
      await this.createSystemNote(
        conversation.id,
        '👤 Flujo: no se asignó el agente porque la conversación no tiene un contacto vinculado.',
        inbox.tenantId,
      );
      return;
    }
    const member = await this.userTenantRepo.findOne({
      where: { tenantId: inbox.tenantId, userId: agentId, status: 'active' },
      relations: { user: true },
    });
    if (!member) {
      await this.createSystemNote(
        conversation.id,
        '👤 Flujo: no se asignó el agente porque ya no es parte de la cuenta.',
        inbox.tenantId,
      );
      return;
    }
    if (record.assignedTo === agentId) return;
    await this.clientRecordRepo.update(record.id, { assignedTo: agentId });
    await this.logAgentAssignment(inbox.tenantId, record.id, record.assignedTo, agentId, {
      kind: 'flow',
      id: assign.flowId,
      name: assign.flowName,
    });
    await this.createSystemNote(
      conversation.id,
      `👤 Flujo: contacto asignado a ${member.user?.name || 'un agente'}.`,
      inbox.tenantId,
    );
    const contactName =
      [record.firstName, record.lastName].filter(Boolean).join(' ') || record.phone || 'Contacto';
    this.notificationsService
      .notify({
        tenantId: inbox.tenantId,
        userId: agentId,
        type: 'contact_assigned',
        title: `Te asignaron a ${contactName}`,
        link: `/${inbox.tenantId}/clients/${record.id}`,
        metadata: { recordId: record.id },
      })
      .catch(() => {});
  }
  private async applyFlowContactUpdates(
    inbox: Inbox,
    conversation: Conversation,
    updates: Record<string, string>,
  ): Promise<void> {
    const entries = Object.entries(updates).filter(([, v]) => v?.trim());
    if (!entries.length) return;
    const record = conversation.recordId
      ? await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        })
      : null;
    if (!record) {
      await this.createSystemNote(
        conversation.id,
        '📋 Flujo: no se guardaron datos en el CRM porque la conversación no tiene un contacto vinculado.',
        inbox.tenantId,
      );
      return;
    }

    const catalog = await this.conversationFlowsService.getVariableCatalog(
      inbox.tenantId,
    );
    const isPhoneChannel =
      inbox.channel === 'whatsapp' || inbox.channel === 'evolution';
    const { saved, skipped, nameChanged } = this.assignContactFields(
      record,
      entries,
      catalog,
      { skipPhone: isPhoneChannel },
    );

    if (nameChanged && !updates.fullName) {
      record.fullName = [record.firstName, record.lastName]
        .filter(Boolean)
        .join(' ');
    }
    if (saved.length) {
      await this.clientRecordRepo.save(record);
      await this.createSystemNote(
        conversation.id,
        `📋 Flujo guardó en el CRM: ${saved.join(', ')}`,
        inbox.tenantId,
      );
    }
    if (skipped.length) {
      await this.createSystemNote(
        conversation.id,
        `⚠️ Flujo: no se guardó en el CRM ${skipped.join('; ')}`,
        inbox.tenantId,
      );
    }
  }

  /**
   * Escribe en `record` (sin guardarlo) los campos del CRM indicados. Los de
   * sistema se validan contra las opciones de la cuenta; los personalizados por
   * su tipo. Con `onlyEmpty` no pisa los que ya tienen valor.
   */
  private assignContactFields(
    record: ClientRecord,
    entries: [string, string][],
    catalog: Awaited<ReturnType<ConversationFlowsService['getVariableCatalog']>>,
    opts: { skipPhone: boolean; onlyEmpty?: boolean },
  ): { saved: string[]; skipped: string[]; nameChanged: boolean } {
    const r = record as unknown as Record<string, unknown>;
    const saved: string[] = [];
    const skipped: string[] = [];
    let nameChanged = false;
    const sameAs = (a: unknown, b: unknown) =>
      String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    const systemByKey = new Map(catalog.crm.map((f) => [f.key, f]));
    const customByKey = new Map(catalog.custom.map((f) => [f.key, f]));
    for (const [key, raw] of entries) {
      const value = raw.trim();
      const system = systemByKey.get(key);
      // Los campos de solo acción llegan únicamente desde «Actualizar contacto»:
      // al guardar el flujo se descartan en los nodos Entrada y de IA.
      if (
        system &&
        (WRITABLE_CONTACT_KEYS.has(key) || ACTION_ONLY_CONTACT_KEYS.has(key))
      ) {
        if (key === 'phone' && opts.skipPhone) {
          skipped.push(
            `${system.label} (es el identificador del contacto en WhatsApp)`,
          );
          continue;
        }
        let toStore: string | null = value;
        if (key === 'birthDate') {
          const day = parseDay(value);
          toStore =
            day === null
              ? null
              : new Date(day * 86_400_000).toISOString().slice(0, 10);
        } else if (system.options?.length) {
          // Campos de selección: solo un valor de la lista (sin distinguir mayúsculas ni tildes).
          const norm = (x: string) =>
            x
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .trim();
          toStore = system.options.find((o) => norm(o) === norm(value)) ?? null;
        }
        if (toStore === null) {
          skipped.push(`${system.label} («${value}» no es un valor válido)`);
          continue;
        }
        const current =
          r[key] instanceof Date
            ? (r[key] as Date).toISOString().slice(0, 10)
            : r[key];
        if (sameAs(toStore, current)) continue;
        if (opts.onlyEmpty && String(current ?? '').trim()) continue;
        r[key] = toStore;
        if (key === 'firstName' || key === 'lastName') nameChanged = true;
        saved.push(`${system.label}: ${toStore}`);
        continue;
      }
      const custom = customByKey.get(key);
      if (custom) {
        const stored: string | number =
          custom.fieldType === 'number' && Number.isFinite(Number(value))
            ? Number(value)
            : value;
        if (sameAs(stored, record.customData?.[key])) continue;
        if (opts.onlyEmpty && String(record.customData?.[key] ?? '').trim()) continue;
        record.customData = { ...(record.customData || {}), [key]: stored };
        saved.push(`${custom.label}: ${value}`);
      }
      // Claves que ya no existen (campo borrado): se ignoran.
    }
    return { saved, skipped, nameChanged };
  }

  /**
   * «Crear contacto»: crea en el CRM cada contacto que pidió el flujo. El teléfono
   * es obligatorio y es lo que evita duplicados: si ya existe, no se crea otro y
   * solo se completan los campos que tenía vacíos.
   */
  private async applyFlowCreateContacts(
    inbox: Inbox,
    conversation: Conversation,
    contacts: Record<string, string>[],
  ): Promise<void> {
    const catalog = await this.conversationFlowsService.getVariableCatalog(inbox.tenantId);
    for (const fields of contacts) {
      // Solo dígitos; un número de 10 dígitos se toma como colombiano (+57).
      let phone = (fields.phone || '').replace(/\D/g, '');
      if (phone.length === 10) phone = `57${phone}`;
      if (phone.length < 8 || phone.length > 15) {
        await this.createSystemNote(
          conversation.id,
          fields.phone
            ? `⚠ Flujo: no se creó el contacto porque el teléfono «${fields.phone}» no es válido.`
            : '⚠ Flujo: no se creó el contacto porque no llegó un teléfono.',
          inbox.tenantId,
        );
        continue;
      }
      const entries = Object.entries(fields).filter(([k]) => k !== 'phone') as [string, string][];
      let record = await this.findRecordByPhoneFlexible(phone, inbox.tenantId);
      const existed = !!record;
      if (!record) {
        record = this.clientRecordRepo.create({
          tenantId: inbox.tenantId,
          phone,
          status: 'lead',
          channelSource: inbox.id,
        } as Partial<ClientRecord>);
        // Solo «nombre completo»: se reparte en nombre y apellido para que se vea en el CRM.
        const full = (fields.fullName || '').trim();
        if (full && !fields.firstName && !fields.lastName) {
          const [first, ...rest] = full.split(/\s+/);
          record.firstName = first;
          record.lastName = rest.join(' ');
        }
      }
      const { saved, skipped, nameChanged } = this.assignContactFields(record, entries, catalog, {
        skipPhone: false,
        onlyEmpty: existed,
      });
      if (nameChanged && !fields.fullName) {
        record.fullName = [record.firstName, record.lastName].filter(Boolean).join(' ');
      }
      if (!existed || saved.length) record = await this.clientRecordRepo.save(record);
      const who = [record.firstName, record.lastName].filter(Boolean).join(' ') || phone;
      await this.createSystemNote(
        conversation.id,
        existed
          ? `👤 Flujo: el contacto ${who} (${phone}) ya existía, no se creó otro${saved.length ? `. Se completó: ${saved.join(', ')}` : ''}`
          : `👤 Flujo creó el contacto ${who} (${phone})${saved.length ? ` con: ${saved.join(', ')}` : ''}`,
        inbox.tenantId,
      );
      if (skipped.length) {
        await this.createSystemNote(
          conversation.id,
          `⚠ Flujo: al crear el contacto no se guardó ${skipped.join('; ')}`,
          inbox.tenantId,
        );
      }
    }
  }

  /**
   * Llegó el evento externo que esperaba el flujo (nodo «Esperar evento»).
   * Lanza 409 si la conversación no está esperando en ese flujo (p. ej. el
   * plazo ya venció o el contacto salió del flujo).
   */
  async resumeFlowEvent(
    conversationId: string,
    flowId: string,
    opts: { variables?: Record<string, unknown> },
  ): Promise<{ status: 'resumed'; conversationId: string; windowOpen: boolean }> {
    const found = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    const inbox = found?.inbox;
    if (!found || !inbox) throw new NotFoundException('Conversación no encontrada');
    let windowOpen = false;
    let resumed = false;
    await this.withInboundLock(`flow:${conversationId}`, async () => {
      const conversation = await this.conversationRepo.findOne({
        where: { id: conversationId },
      });
      if (!conversation) return;
      const result = await this.conversationFlowEngine.resumeFromEvent(
        flowId,
        conversation.flowState,
        conversation.flowVariables || {},
        cleanStartVariables(opts.variables),
        (id) => this.conversationFlowsService.loadForTenant(inbox.tenantId, id),
        await this.buildFlowContext(inbox, conversation),
      );
      if (!result.handled) return;
      resumed = true;
      windowOpen = await this.isServiceWindowOpen(conversation.id, inbox.channel);
      await this.createSystemNote(
        conversation.id,
        '▶ Flujo: llegó el evento que esperaba.',
        inbox.tenantId,
      );
      // Fuera de la ventana de 24 h no se pueden enviar mensajes libres: se
      // aplican los efectos y queda una nota (usa «Enviar plantilla» para avisar).
      await this.applyFlowResult(inbox, conversation, conversation, result, {
        suppressMessages: !windowOpen,
      });
    });
    if (!resumed)
      throw new ConflictException(
        'La conversación no está esperando un evento en este flujo.',
      );
    return { status: 'resumed', conversationId, windowOpen };
  }

  // === TEMPORIZADORES DE FLUJOS («Si no responde») ===

  /**
   * Ejecuta un temporizador vencido. Devuelve 'done' si hizo algo o
   * 'cancelled' si ya no aplicaba. Solo actúa si:
   *   - la conversación sigue esperando en ese nodo con la misma ficha;
   *   - el contacto no escribió desde que se armó;
   *   - no la tomó un agente ni está resuelta.
   * Con la ventana de 24 h cerrada, un recordatorio usa su plantilla (o se
   * omite) y «Sin respuesta» aplica sus efectos sin enviar mensajes libres.
   */
  async fireFlowTimer(timer: FlowTimer): Promise<'done' | 'cancelled'> {
    const found = await this.conversationRepo.findOne({
      where: { id: timer.conversationId },
      relations: { inbox: true },
    });
    const inbox = found?.inbox;
    if (!found || !inbox || !ChatsService.FLOW_CHANNELS.has(inbox.channel))
      return 'cancelled';

    let outcome: 'done' | 'cancelled' = 'cancelled';
    await this.withInboundLock(`flow:${timer.conversationId}`, async () => {
      const conversation = await this.conversationRepo.findOne({
        where: { id: timer.conversationId },
      });
      if (!conversation) return;
      if (
        conversation.botStatus === 'handed_off' ||
        conversation.status === 'resolved' ||
        conversation.flowState?.token !== timer.token
      )
        return;
      // Respaldo de la ficha: si el contacto escribió después de armarse, no aplica.
      const repliedSince = await this.messageRepo.count({
        where: {
          conversationId: conversation.id,
          direction: 'inbound',
          createdAt: MoreThan(timer.createdAt),
        },
      });
      // Esperando un evento externo, lo que escriba el contacto no cancela la espera.
      if (repliedSince > 0 && conversation.flowState?.waitingFor !== 'event')
        return;

      const result = await this.conversationFlowEngine.resumeFromTimer(
        timer,
        conversation.flowState,
        conversation.flowVariables || {},
        (flowId) =>
          this.conversationFlowsService.loadForTenant(inbox.tenantId, flowId),
        await this.buildFlowContext(inbox, conversation),
      );
      if (!result.handled) return;

      // Reserva atómica: si otro servidor avanzó la conversación en este
      // instante (cambió la ficha), este temporizador se descarta.
      const claimed: unknown = await this.conversationRepo.query(
        `UPDATE conversations SET updated_at = now()
          WHERE id = $1 AND flow_state->>'token' = $2`,
        [conversation.id, timer.token],
      );
      const affected = Array.isArray(claimed) ? Number(claimed[1]) : 0;
      if (!affected) return;

      outcome = 'done';
      const windowOpen = await this.isServiceWindowOpen(
        conversation.id,
        inbox.channel,
      );

      if (timer.kind === 'reminder') {
        if (windowOpen) {
          await this.applyFlowResult(inbox, conversation, conversation, result);
          return;
        }
        const tpl = result.templateFallback;
        if (!tpl || inbox.channel !== 'whatsapp') {
          await this.createSystemNote(
            conversation.id,
            '⏰ Flujo: no se envió el recordatorio porque la ventana de 24 horas está cerrada.',
            inbox.tenantId,
          );
          return;
        }
        try {
          await this.sendTemplateMessage(
            conversation.id,
            tpl.name,
            tpl.language,
            tpl.params.length
              ? [
                  {
                    type: 'body',
                    parameters: tpl.params.map((text) => ({ type: 'text', text })),
                  },
                ]
              : undefined,
            undefined,
            tpl.text,
          );
        } catch (err: any) {
          await this.createSystemNote(
            conversation.id,
            `⚠️ Flujo: no se pudo enviar la plantilla «${tpl.name}» del recordatorio (${err?.message || 'error'}).`,
            inbox.tenantId,
          );
        }
        return;
      }

      await this.createSystemNote(
        conversation.id,
        '⏰ Flujo: el contacto no respondió a tiempo; sigue por «Sin respuesta».',
        inbox.tenantId,
      );
      await this.applyFlowResult(inbox, conversation, conversation, result, {
        suppressMessages: !windowOpen,
      });
    });
    return outcome;
  }

  // === SEGUIMIENTO DE CLICS EN ENLACES DE FLUJOS ===

  /**
   * Cambia los botones de enlace rastreados por un enlace corto propio, para
   * poder saber cuándo el contacto los abre. El destino real queda en
   * `displayUrl` (lo que se guarda y ve el agente, sin pasar por el rastreo).
   * Si no se puede crear el enlace se envía el original: mejor sin seguimiento
   * que perder el enlace.
   */
  private async trackFlowLinks(
    inbox: Inbox,
    conversationId: string,
    msg: FlowRunResult['messages'][number],
  ): Promise<OutgoingAction[] | undefined> {
    if (!msg.actions?.length) return undefined;
    const source = msg.source;
    const canTrack = !!source && this.flowLinksService.trackingAvailable();

    return Promise.all(
      msg.actions.map(async (a): Promise<OutgoingAction> => {
        if (a.type !== 'url' || !a.url || !a.track || !a.buttonId || !canTrack)
          return a;
        try {
          const link = await this.flowLinksService.createLink({
            tenantId: inbox.tenantId,
            conversationId,
            flowId: source!.flowId,
            nodeId: source!.nodeId,
            buttonId: a.buttonId,
            title: a.title,
            url: a.url,
          });
          return {
            ...a,
            url: this.flowLinksService.urlFor(link.code),
            displayUrl: a.url,
          };
        } catch (err: any) {
          console.warn(
            '[FlowLink] No se pudo crear el enlace rastreado:',
            err?.message || err,
          );
          return a;
        }
      }),
    );
  }

  /** true si se pueden enviar mensajes libres (ventana de 24 h de WhatsApp/Messenger/Instagram). */
  private async isServiceWindowOpen(
    conversationId: string,
    channel: string,
  ): Promise<boolean> {
    if (!['whatsapp', 'messenger', 'instagram'].includes(channel)) return true;
    const lastInbound = await this.messageRepo.findOne({
      where: { conversationId, direction: 'inbound' },
      order: { createdAt: 'DESC' },
    });
    if (!lastInbound) return false;
    return (
      Date.now() - new Date(lastInbound.createdAt).getTime() <=
      24 * 60 * 60 * 1000
    );
  }

  /**
   * Registra un clic en un enlace rastreado (lo llama el endpoint público que
   * redirige). Solo el primer clic deja nota en la conversación, avisa a los
   * webhooks y continúa el flujo; los siguientes suman al contador.
   */
  async registerFlowLinkClick(code: string): Promise<void> {
    const registered = await this.flowLinksService.registerClick(code);
    if (!registered?.first) return;
    const { link } = registered;

    const conversation = await this.conversationRepo.findOne({
      where: { id: link.conversationId },
      relations: { inbox: true },
    });
    const inbox = conversation?.inbox;
    if (!conversation || !inbox) return;

    await this.createSystemNote(
      conversation.id,
      `🔗 El contacto abrió «${link.title}».`,
      inbox.tenantId,
    ).catch(() => {});
    this.webhooksService
      .dispatch(inbox.tenantId, 'link_clicked', {
        link: {
          id: link.id,
          title: link.title,
          url: link.url,
          flowId: link.flowId,
          clickedAt: link.firstClickAt,
        },
        conversation: {
          id: conversation.id,
          contactId: conversation.contactId,
          contactName: conversation.contactName,
          recordId: conversation.recordId,
          inboxId: conversation.inboxId,
        },
        inbox: { id: inbox.id, name: inbox.name, channel: inbox.channel },
      })
      .catch(() => {});

    await this.continueFlowAfterClick(inbox, conversation.id, link);
  }

  /**
   * Ejecuta lo conectado a la salida «Al hacer clic». Se serializa con el resto
   * de mensajes de la conversación para no pisar un flujo en curso.
   */
  private async continueFlowAfterClick(
    inbox: Inbox,
    conversationId: string,
    link: { flowId: string; nodeId: string; buttonId: string; title: string },
  ): Promise<void> {
    await this.withInboundLock(`flow:${conversationId}`, async () => {
      const conversation = await this.conversationRepo.findOne({
        where: { id: conversationId },
      });
      if (!conversation) return;
      // Un agente atiende la conversación: se registra el clic pero no se envía nada automático.
      if (conversation.botStatus === 'handed_off') return;

      const result = await this.conversationFlowEngine.resumeFromClick(
        link,
        conversation.flowVariables || {},
        (flowId) =>
          this.conversationFlowsService.loadForTenant(inbox.tenantId, flowId),
        await this.buildFlowContext(inbox, conversation),
        conversation.flowState?.token,
      );
      // Sin nada conectado a «Al hacer clic»: solo queda registrado.
      if (!result.handled) return;

      // El seguimiento es un mensaje libre: solo cabe dentro de la ventana de 24 h.
      if (!(await this.isServiceWindowOpen(conversation.id, inbox.channel))) {
        await this.createSystemNote(
          conversation.id,
          `⚠️ Flujo: no se envió el seguimiento de «${link.title}» porque la ventana de 24 horas está cerrada.`,
          inbox.tenantId,
        ).catch(() => {});
        return;
      }
      await this.applyFlowResult(inbox, conversation, conversation, result);
    });
  }

  // === BOT AUTO-REPLY ===

  private async scheduleBotReply(
    inbox: Inbox,
    conversation: any,
    content: string | null,
    mediaInfo?: {
      messageType?: string;
      mediaUrl?: string | null;
      mediaMimeType?: string | null;
      interactivePayload?: string | null;
      flowSignals?: FlowInboundSignals;
    },
  ): Promise<void> {
    // Los flujos conversacionales tienen prioridad sobre el bot: si un flujo
    // atiende el mensaje, el bot no responde en este turno.
    const flowHandled = await this.runConversationFlows(
      inbox,
      conversation,
      content,
      mediaInfo?.interactivePayload ?? null,
      mediaInfo?.messageType &&
        mediaInfo.messageType !== 'text' &&
        (mediaInfo.mediaUrl || mediaInfo.messageType === 'location')
        ? {
            type: mediaInfo.messageType,
            url: mediaInfo.mediaUrl ?? null,
            mimeType: mediaInfo.mediaMimeType ?? null,
          }
        : null,
      mediaInfo?.flowSignals,
    ).catch((err) => {
      console.error('[ConversationFlow] Failed:', err?.message || err);
      return false;
    });
    if (flowHandled) {
      const pending = this.botReplyTimers.get(conversation.id);
      if (pending) {
        clearTimeout(pending);
        this.botReplyTimers.delete(conversation.id);
      }
      return;
    }

    if (!inbox.botId) return;

    // Allow through if there's text content OR if there's media
    const hasMedia =
      mediaInfo?.messageType &&
      mediaInfo.messageType !== 'text' &&
      mediaInfo.mediaUrl;
    if (!content && !hasMedia) return;

    const bot = await this.botsService.findOne(inbox.botId);
    if (!bot || bot.status !== 'active') return;

    // If it's a media-only message (no text), check if bot has media handling configured
    if (!content && hasMedia) {
      const mediaHandling = bot.mediaHandling;
      if (!mediaHandling) return; // No media config = ignore
      const mType = mediaInfo!.messageType!;
      const mode =
        mType === 'image'
          ? mediaHandling.image
          : mType === 'audio' || mType === 'ptt'
            ? mediaHandling.audio
            : mType === 'document' || mType === 'video'
              ? mediaHandling.document
              : null;
      if (!mode || mode === 'ignore') return;
    }

    const delay = (bot.replyDelay ?? 4) * 1000; // default 4 seconds

    // If delay is 0, respond immediately
    if (delay <= 0) {
      return this.triggerBotReply(inbox, conversation, content, mediaInfo);
    }

    const conversationId = conversation.id;

    // Cancel existing timer for this conversation
    const existing = this.botReplyTimers.get(conversationId);
    if (existing) clearTimeout(existing);

    // Set new timer
    const timer = setTimeout(() => {
      this.botReplyTimers.delete(conversationId);
      this.triggerBotReply(inbox, conversation, content, mediaInfo).catch(
        (err) => {
          console.error(
            '[Bot Auto-Reply] Debounced reply failed:',
            err?.message || err,
          );
        },
      );
    }, delay);

    this.botReplyTimers.set(conversationId, timer);
  }

  private async triggerBotReply(
    inbox: Inbox,
    conversation: any,
    inboundContent: string | null,
    mediaInfo?: {
      messageType?: string;
      mediaUrl?: string | null;
      mediaMimeType?: string | null;
    },
  ): Promise<void> {
    if (!inbox.botId) return;
    // Allow through if there's content OR media
    const hasMedia =
      mediaInfo?.messageType &&
      mediaInfo.messageType !== 'text' &&
      mediaInfo.mediaUrl;
    if (!inboundContent && !hasMedia) return;

    try {
      // Verify bot exists and is active
      const bot = await this.botsService.findOne(inbox.botId);
      if (!bot || bot.status !== 'active') return;

      // Check conversation bot status
      if (conversation.botStatus === 'handed_off') return;

      // Check credits before calling AI
      try {
        const balance = await this.billingService.getBalance(inbox.tenantId);
        if (balance && balance.available <= 0) {
          await this.createSystemNote(
            conversation.id,
            '⚠️ Bot pausado: créditos insuficientes.',
            inbox.tenantId,
          );
          conversation.botStatus = 'paused';
          await this.conversationRepo.save(conversation);
          return;
        }
      } catch {}

      // Check bot schedule
      if (bot.schedule?.enabled) {
        const now = new Date();
        const tz = bot.schedule.timezone || 'America/Bogota';
        const localTime = new Date(
          now.toLocaleString('en-US', { timeZone: tz }),
        );
        const dayNames = [
          'domingo',
          'lunes',
          'martes',
          'miercoles',
          'jueves',
          'viernes',
          'sabado',
        ];
        const dayConfig = bot.schedule.days?.[dayNames[localTime.getDay()]];

        if (!dayConfig?.active) {
          if (bot.schedule.offMessage)
            await this.sendMessage(
              conversation.id,
              bot.schedule.offMessage,
              'text',
              undefined,
            );
          return;
        }

        const currentMinutes =
          localTime.getHours() * 60 + localTime.getMinutes();
        const [startH, startM] = (dayConfig.start || '00:00')
          .split(':')
          .map(Number);
        const [endH, endM] = (dayConfig.end || '23:59').split(':').map(Number);
        const startMinutes = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;

        if (currentMinutes < startMinutes || currentMinutes > endMinutes) {
          if (bot.schedule.offMessage)
            await this.sendMessage(
              conversation.id,
              bot.schedule.offMessage,
              'text',
              undefined,
            );
          return;
        }
      }

      // Check rate limit
      if (bot.rateLimit && bot.rateLimit.maxMessages > 0) {
        const windowStart = new Date(
          Date.now() - bot.rateLimit.windowMinutes * 60 * 1000,
        );
        const recentBotMessages = await this.messageRepo.count({
          where: {
            conversationId: conversation.id,
            direction: 'outbound',
            botId: inbox.botId,
            createdAt: MoreThan(windowStart),
          },
        });
        if (recentBotMessages >= bot.rateLimit.maxMessages) {
          if (bot.rateLimit.limitMessage)
            await this.sendMessage(
              conversation.id,
              bot.rateLimit.limitMessage,
              'text',
              undefined,
            );
          return;
        }
      }

      // Check handoff keywords
      if (
        bot.handoffKeywords &&
        bot.handoffKeywords.length > 0 &&
        inboundContent
      ) {
        const lowerContent = inboundContent.toLowerCase();
        const triggered = bot.handoffKeywords.some((kw) =>
          lowerContent.includes(kw.toLowerCase()),
        );
        if (triggered) {
          // Hand off to human
          conversation.botStatus = 'handed_off';
          await this.conversationRepo.save(conversation);

          const handoffMsg =
            bot.handoffMessage ||
            'Te conecto con un agente humano. Un momento por favor.';
          await this.sendMessage(
            conversation.id,
            handoffMsg,
            'text',
            undefined,
          );
          await this.createSystemNote(
            conversation.id,
            '🤖→👤 Bot desactivado: el contacto pidió un agente humano.',
            inbox.tenantId,
          );
          return;
        }
      }

      // Check max bot messages limit
      if (bot.maxBotMessages > 0) {
        const botMessageCount = await this.messageRepo.count({
          where: {
            conversationId: conversation.id,
            direction: 'outbound',
            botId: inbox.botId,
          },
        });
        if (botMessageCount >= bot.maxBotMessages) {
          conversation.botStatus = 'paused';
          await this.conversationRepo.save(conversation);
          await this.createSystemNote(
            conversation.id,
            `🤖 Bot pausado: se alcanzó el límite de ${bot.maxBotMessages} mensajes.`,
            inbox.tenantId,
          );
          return;
        }
      }

      // === MEDIA HANDLING ===
      const hasMediaMsg =
        mediaInfo?.messageType &&
        mediaInfo.messageType !== 'text' &&
        mediaInfo.mediaUrl;
      let mediaContentForBot: string | null = null;
      let mediaUsage: {
        prompt_tokens: number;
        completion_tokens: number;
      } | null = null;

      if (hasMediaMsg && bot.mediaHandling) {
        const mType = mediaInfo!.messageType!;
        const mode =
          mType === 'image'
            ? bot.mediaHandling.image
            : mType === 'audio' || mType === 'ptt'
              ? bot.mediaHandling.audio
              : mType === 'document' || mType === 'video'
                ? bot.mediaHandling.document
                : 'ignore';

        if (mode === 'ignore') {
          // Do nothing for this media type
          if (!inboundContent) return;
        } else if (mode === 'acknowledge') {
          // Send a canned response and stop
          const ackMsg =
            bot.mediaHandling.acknowledgeMessage ||
            this.getDefaultAcknowledgeMessage(mType);
          await this.sendMessage(conversation.id, ackMsg, 'text', undefined);
          return;
        } else if (mode === 'forward') {
          // Hand off to a human agent
          conversation.botStatus = 'handed_off';
          await this.conversationRepo.save(conversation);
          const fwdMsg =
            bot.mediaHandling.forwardMessage ||
            'Te conecto con un agente para que pueda revisar tu archivo.';
          await this.sendMessage(conversation.id, fwdMsg, 'text', undefined);
          await this.createSystemNote(
            conversation.id,
            `🤖→👤 Bot desactivado: se recibió un archivo (${mType}) que requiere atención humana.`,
            inbox.tenantId,
          );
          return;
        } else if (mode === 'describe' && mType === 'image') {
          // Use vision model to describe the image
          try {
            const result = await this.botsService.describeImage(
              mediaInfo!.mediaUrl!,
              bot.tenantId,
            );
            mediaContentForBot = result.text;
            mediaUsage = result.usage;
          } catch (err) {
            console.error('[Bot Media] Failed to describe image:', err);
            mediaContentForBot =
              '[El usuario envió una imagen que no pudo ser analizada]';
          }
        } else if (
          mode === 'transcribe' &&
          (mType === 'audio' || mType === 'ptt')
        ) {
          // Transcribe audio to text
          try {
            const result = await this.botsService.transcribeAudio(
              mediaInfo!.mediaUrl!,
              bot.tenantId,
            );
            mediaContentForBot = result.text;
            mediaUsage = result.usage;
          } catch (err) {
            console.error('[Bot Media] Failed to transcribe audio:', err);
            mediaContentForBot =
              '[El usuario envió un audio que no pudo ser transcrito]';
          }
        }
      }

      // Build effective inbound content (text + media context)
      let effectiveContent = inboundContent || '';
      if (mediaContentForBot) {
        const prefix =
          mediaInfo?.messageType === 'image'
            ? '[Imagen enviada por el usuario - Descripción: '
            : '[Audio enviado por el usuario - Transcripción: ';
        effectiveContent = effectiveContent
          ? `${effectiveContent}\n\n${prefix}${mediaContentForBot}]`
          : `${prefix}${mediaContentForBot}]`;
      }

      // If after all processing we still have no content, bail out
      if (!effectiveContent.trim()) return;

      // Load recent messages for context (last N messages, ordered chronologically)
      const contextLimit = bot.contextMessages || 20;
      const recentMessages = await this.messageRepo.find({
        where: { conversationId: conversation.id },
        order: { createdAt: 'DESC' },
        take: contextLimit,
      });
      recentMessages.reverse(); // Back to chronological order

      // Build messages array for the bot
      const messages = recentMessages
        .map((m) => ({
          role: m.direction === 'inbound' ? 'user' : 'assistant',
          content: m.content || '',
        }))
        .filter((m) => m.content);

      // If we enriched the last inbound message with media context, replace it
      if (mediaContentForBot && messages.length > 0) {
        const lastIdx = messages.length - 1;
        if (messages[lastIdx].role === 'user') {
          messages[lastIdx].content = effectiveContent;
        } else {
          // Last message in context was from assistant, append user message with media
          messages.push({ role: 'user', content: effectiveContent });
        }
      } else if (!inboundContent && effectiveContent) {
        // Pure media message that was processed - ensure it's in context
        if (
          messages.length === 0 ||
          messages[messages.length - 1].role !== 'user'
        ) {
          messages.push({ role: 'user', content: effectiveContent });
        }
      }

      // Build collectedData from existing record to avoid re-asking
      let collectedData: Record<string, string> | undefined;
      if (bot.dataCollectionEnabled && conversation.recordId) {
        const record = await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        });
        if (record) {
          collectedData = {};
          const standardFields: Record<string, string> = {
            firstName: record.firstName,
            lastName: record.lastName,
            email: record.email,
            phone: record.phone,
            company: record.company,
            city: record.city,
            jobTitle: record.jobTitle,
            address: record.address,
          };
          for (const f of bot.dataCollectionFields) {
            const key = f.field;
            if (key.startsWith('custom:')) {
              const customKey = key.replace('custom:', '');
              const val = record.customData?.[customKey];
              if (val) collectedData[key] = String(val);
            } else if (standardFields[key]) {
              collectedData[key] = standardFields[key];
            }
          }
        }
      }

      // === CONSENT GATE ===
      if (bot.consentConfig?.enabled && !conversation.botConsentGiven) {
        const consent = bot.consentConfig;
        const lower = effectiveContent.toLowerCase().trim();

        // Check for explicit rejection keywords
        const rejectWords = consent.rejectKeywords?.length
          ? consent.rejectKeywords.map((k) => k.toLowerCase())
          : ['no acepto', 'no autorizo', 'rechazo'];

        const rejected = rejectWords.some((w) => lower.includes(w));

        if (rejected) {
          const rejectMsg =
            consent.rejectMessage ||
            'Entendido. Sin tu autorización no podemos continuar.';
          const sentMessage = await this.sendMessage(
            conversation.id,
            rejectMsg,
            'text',
            undefined,
          );
          sentMessage.botId = inbox.botId;
          await this.messageRepo.save(sentMessage);

          if (consent.rejectAction === 'handoff') {
            conversation.botStatus = 'handed_off';
            await this.conversationRepo.save(conversation);
            await this.createSystemNote(
              conversation.id,
              '🤖→👤 Bot desactivado: el contacto rechazó el consentimiento.',
              inbox.tenantId,
            );
          } else {
            conversation.botStatus = 'paused';
            await this.conversationRepo.save(conversation);
          }
          return;
        }

        // Not a rejection — check if this is the very first bot interaction (consent not yet sent)
        // We detect this by checking if there are any outbound bot messages in this conversation
        const botMessageCount = await this.messageRepo.count({
          where: {
            conversationId: conversation.id,
            direction: 'outbound',
            botId: inbox.botId,
          },
        });

        if (botMessageCount === 0) {
          // First interaction — send consent message as a separate message first
          let consentText = consent.message || '';
          if (consent.termsUrl)
            consentText += `\n\n📎 Términos y condiciones: ${consent.termsUrl}`;
          if (consent.ageVerification)
            consentText += `\n\n${consent.ageMessage || '⚠️ Al continuar, declaro ser mayor de edad.'}`;
          if (consent.mode !== 'implicit') {
            consentText += '\n\nResponde "Acepto" o "No acepto".';
          } else {
            consentText +=
              '\n\nAl continuar la conversación, aceptas estos términos.';
          }

          const consentMsg = await this.sendMessage(
            conversation.id,
            consentText,
            'text',
            undefined,
          );
          consentMsg.botId = inbox.botId;
          await this.messageRepo.save(consentMsg);

          if (consent.mode === 'implicit') {
            // Implicit: mark consent as given immediately and continue to normal response
            conversation.botConsentGiven = true;
            await this.conversationRepo.save(conversation);
            // Fall through to normal bot response below
          } else {
            // Explicit: wait for acceptance, don't respond yet
            return;
          }
        } else {
          // Consent was already sent previously but user hasn't accepted yet (explicit mode)
          if (consent.mode !== 'implicit') {
            // Check for acceptance
            const acceptWords = consent.acceptKeywords?.length
              ? consent.acceptKeywords.map((k) => k.toLowerCase())
              : ['si', 'sí', 'acepto', 'autorizo', 'ok', 'dale', 'de acuerdo'];
            const accepted = acceptWords.some((w) => lower.includes(w));

            if (accepted) {
              conversation.botConsentGiven = true;
              await this.conversationRepo.save(conversation);
              await this.createSystemNote(
                conversation.id,
                '✅ Consentimiento otorgado por el contacto.',
                inbox.tenantId,
              );
              // Fall through to normal bot response
            } else {
              // Re-ask
              let consentText =
                consent.message || 'Necesito tu autorización para continuar.';
              if (consent.termsUrl)
                consentText += `\n\n📎 Términos y condiciones: ${consent.termsUrl}`;
              consentText += '\n\nResponde "Acepto" o "No acepto".';
              const sentMessage = await this.sendMessage(
                conversation.id,
                consentText,
                'text',
                undefined,
              );
              sentMessage.botId = inbox.botId;
              await this.messageRepo.save(sentMessage);
              return;
            }
          } else {
            // Implicit mode and not first message — consent already given
            conversation.botConsentGiven = true;
            await this.conversationRepo.save(conversation);
          }
        }
      }

      // Get bot response — route by bot type
      let response: {
        content: string;
        usage?: any;
        extractedData?: Record<string, string>;
        handedOff?: boolean;
        toolsExecuted?: { name: string; result: string }[];
        flowCompleted?: boolean;
      } | null = null;

      if (bot.type === 'sequential') {
        // Sequential flow: deterministic step-by-step data collection
        const flowResponse = conversation.botFlowState
          ? await this.sequentialFlowEngine.processMessage(
              bot,
              conversation,
              effectiveContent,
            )
          : await this.sequentialFlowEngine.startFlow(bot, conversation);

        response = flowResponse
          ? {
              content: flowResponse.content,
              usage: flowResponse.usage,
              extractedData: flowResponse.extractedData,
              handedOff: flowResponse.handedOff || false,
              flowCompleted: flowResponse.flowCompleted,
            }
          : null;
      } else {
        // Freeform (default) and hybrid: AI-driven conversation
        response = await this.botsService.chat(
          inbox.botId,
          messages,
          collectedData,
        );
      }

      if (!response?.content) return;

      // Log tool executions as system notes (before the bot reply)
      if (response.toolsExecuted && response.toolsExecuted.length > 0) {
        for (const t of response.toolsExecuted) {
          if (t.name === 'save_contact_data') continue;
          if (t.name === 'handoff_to_human' || t.name === 'mark_resolved')
            continue;
          await this.createSystemNote(
            conversation.id,
            `🔧 Herramienta ejecutada: ${t.name}`,
            inbox.tenantId,
          );
        }
      }

      // Send the bot reply through the normal send flow
      const sentMessage = await this.sendMessage(
        conversation.id,
        response.content,
        'text',
        undefined,
      );

      // Attach bot metadata to the saved message
      sentMessage.botId = inbox.botId;
      if (response.usage) {
        const totalPromptTokens =
          (response.usage.prompt_tokens || 0) +
          (mediaUsage?.prompt_tokens || 0);
        const totalCompletionTokens =
          (response.usage.completion_tokens || 0) +
          (mediaUsage?.completion_tokens || 0);
        sentMessage.aiUsage = {
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          model: response.usage.model || 'unknown',
          cost: response.usage.cost ?? 0,
          credits: response.usage.credits ?? 0,
        };
        sentMessage.creditsCost = response.usage.credits ?? 0;
      } else if (mediaUsage) {
        sentMessage.aiUsage = {
          promptTokens: mediaUsage.prompt_tokens,
          completionTokens: mediaUsage.completion_tokens,
          model: 'media-processing',
          cost: 0,
          credits: 0,
        };
      }
      await this.messageRepo.save(sentMessage);

      // Handle bot self-handoff (bot decided to transfer or resolved)
      if (response.handedOff) {
        conversation.botStatus = 'handed_off';
        await this.conversationRepo.save(conversation);

        const wasResolved =
          response.toolsExecuted?.some((t) => t.name === 'mark_resolved') ||
          (response as any).flowCompleted;
        if (wasResolved) {
          await this.createSystemNote(
            conversation.id,
            '✅ Bot: objetivo cumplido, conversación resuelta.',
            inbox.tenantId,
          );

          // Execute on-resolved actions
          if (bot.onResolvedActions && conversation.recordId) {
            const record = await this.clientRecordRepo.findOne({
              where: { id: conversation.recordId },
            });
            if (record) {
              if (bot.onResolvedActions.changeStatus) {
                const prevStatus = record.status;
                record.status = bot.onResolvedActions.changeStatus;
                // Create timeline activity
                this.activityRepo
                  .save(
                    this.activityRepo.create({
                      tenantId: inbox.tenantId,
                      recordId: record.id,
                      type: 'status_changed',
                      description: `Estado cambiado a ${bot.onResolvedActions.changeStatus} (por bot "${bot.name}")`,
                      metadata: {
                        from: prevStatus,
                        to: bot.onResolvedActions.changeStatus,
                        botId: bot.id,
                        botName: bot.name,
                      },
                    }),
                  )
                  .catch(() => {});
              }
              if (bot.onResolvedActions.assignTeamId) {
                record.assignedTeamId = bot.onResolvedActions.assignTeamId;
                this.activityRepo
                  .save(
                    this.activityRepo.create({
                      tenantId: inbox.tenantId,
                      recordId: record.id,
                      type: 'assigned',
                      description: `Equipo asignado por bot "${bot.name}" al resolver`,
                      metadata: {
                        assignedTeamId: bot.onResolvedActions.assignTeamId,
                        botId: bot.id,
                        botName: bot.name,
                        trigger: 'bot_resolved',
                      },
                    }),
                  )
                  .catch(() => {});
              }
              await this.clientRecordRepo.save(record);
            }
            // Add labels to conversation
            if (
              bot.onResolvedActions.addTags &&
              bot.onResolvedActions.addTags.length > 0
            ) {
              const existingLabels = conversation.labelIds || [];
              conversation.labelIds = [
                ...new Set([
                  ...existingLabels,
                  ...bot.onResolvedActions.addTags,
                ]),
              ];
              await this.conversationRepo.save(conversation);
            }
          }
        } else {
          await this.createSystemNote(
            conversation.id,
            '🤖→👤 Bot desactivado: transferido a un agente humano.',
            inbox.tenantId,
          );
        }
      }

      // Handle extracted data — update CRM record and insert system note
      if (
        response.extractedData &&
        Object.keys(response.extractedData).length > 0 &&
        conversation.recordId
      ) {
        const record = await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        });
        if (record) {
          const standardFieldMap: Record<string, string> = {
            firstName: 'firstName',
            lastName: 'lastName',
            email: 'email',
            phone: 'phone',
            company: 'company',
            city: 'city',
            jobTitle: 'jobTitle',
            address: 'address',
            birthDate: 'birthDate',
          };

          const newData: Record<string, string> = {};

          // Overwrite existing data only when the new value differs (except phone on WA/evolution channels)
          const isPhoneChannel =
            inbox.channel === 'whatsapp' || inbox.channel === 'evolution';

          // Overwrite only when the incoming value is non-empty AND different
          // from the currently stored value (case-insensitive, trimmed compare).
          const isDifferent = (
            incoming: unknown,
            current: unknown,
          ): boolean => {
            const a = String(incoming ?? '').trim();
            const b = String(current ?? '').trim();
            if (!a) return false; // never write empty values
            return a.toLowerCase() !== b.toLowerCase();
          };

          for (const [key, rawValue] of Object.entries(
            response.extractedData,
          )) {
            const value =
              typeof rawValue === 'string' ? rawValue.trim() : rawValue;
            if (!value) continue;

            if (key.startsWith('custom:')) {
              // Custom field — store in customData jsonb
              const customKey = key.replace('custom:', '');
              if (!record.customData) record.customData = {};
              if (isDifferent(value, record.customData[customKey])) {
                record.customData[customKey] = value;
                newData[key] = value;
              }
            } else {
              // Standard field
              const recordField = standardFieldMap[key];
              if (!recordField) continue;

              // Never overwrite phone on WhatsApp/Evolution (it's the contact identifier)
              if (recordField === 'phone' && isPhoneChannel) continue;

              if (isDifferent(value, record[recordField])) {
                record[recordField] = value;
                newData[key] = value;
              }
            }
          }

          // Update fullName if we got first/last name
          if (newData.firstName || newData.lastName) {
            record.fullName = [record.firstName, record.lastName]
              .filter(Boolean)
              .join(' ');
          }

          if (Object.keys(newData).length > 0) {
            await this.clientRecordRepo.save(record);

            // Insert system note in conversation — use flow steps labels if sequential, otherwise dataCollectionFields
            const fieldLabelMap = Object.fromEntries(
              bot.type === 'sequential'
                ? (bot.flowSteps || []).map((f) => [
                    f.field,
                    f.question?.substring(0, 30) || f.field,
                  ])
                : (bot.dataCollectionFields || []).map((f) => [
                    f.field,
                    f.label,
                  ]),
            );
            const collected = Object.entries(newData)
              .map(([k, v]) => `${fieldLabelMap[k] || k}: ${v}`)
              .join(', ');
            await this.createSystemNote(
              conversation.id,
              `📋 Dato recopilado: ${collected}`,
              inbox.tenantId,
            );
          }
        }
      }
    } catch (err) {
      console.error(
        `[Bot Auto-Reply] Error for inbox ${inbox.id}:`,
        err?.message || err,
      );
    }
  }

  private getDefaultAcknowledgeMessage(messageType: string): string {
    switch (messageType) {
      case 'image':
        return 'Recibí tu imagen. Sin embargo, no puedo analizarla directamente. ¿Puedes describirme lo que contiene?';
      case 'audio':
      case 'ptt':
        return 'Recibí tu mensaje de voz. Por el momento no puedo escuchar audios. ¿Podrías escribirme tu mensaje?';
      case 'document':
        return 'Recibí tu documento. No puedo procesarlo directamente. ¿Puedes indicarme de qué se trata o qué necesitas?';
      case 'video':
        return 'Recibí tu video. No puedo reproducirlo, pero dime en qué puedo ayudarte.';
      default:
        return 'Recibí tu archivo. ¿Puedes indicarme en qué puedo ayudarte?';
    }
  }

  // === CONVERSATIONS ===

  async getConversations(inboxId: string): Promise<Conversation[]> {
    return this.conversationRepo.find({
      where: { inboxId },
      relations: { inbox: true, record: true },
      order: { lastMessageAt: 'DESC' },
    });
  }

  async findConversationById(id: string): Promise<Conversation | null> {
    return this.conversationRepo.findOne({
      where: { id },
      relations: { inbox: true, record: true },
    });
  }

  async getUnreadCount(
    tenantId: string,
    userId?: string,
    role?: string,
  ): Promise<{ count: number }> {
    // Admin/Owner sees all unread for the tenant
    if (isAdminRole(role) || !userId) {
      const result = await this.conversationRepo.query(
        `SELECT COALESCE(SUM(conv.unread_count), 0) as count
         FROM conversations conv
         JOIN inboxes i ON i.id = conv.inbox_id
         WHERE i.tenant_id = $1 AND conv.unread_count > 0 AND conv.status = 'open'`,
        [tenantId],
      );
      return { count: parseInt(result[0]?.count || '0') };
    }

    // Agent sees unread only from inboxes they collaborate on (directly or via team)
    const result = await this.conversationRepo.query(
      `SELECT COALESCE(SUM(conv.unread_count), 0) as count
       FROM conversations conv
       JOIN inboxes i ON i.id = conv.inbox_id
       WHERE i.tenant_id = $1
         AND conv.unread_count > 0
         AND conv.status = 'open'
         AND (
           EXISTS (SELECT 1 FROM inbox_collaborators ic WHERE ic.inbox_id = i.id AND ic.type = 'user' AND ic.reference_id = $2)
           OR EXISTS (SELECT 1 FROM inbox_collaborators ic JOIN team_members tm ON tm.team_id = ic.reference_id WHERE ic.inbox_id = i.id AND ic.type = 'team' AND tm.user_id = $2)
         )`,
      [tenantId, userId],
    );
    return { count: parseInt(result[0]?.count || '0') };
  }

  async getConversationsPaginated(
    inboxId: string,
    opts: ConvListOpts,
  ): Promise<{ data: Conversation[]; total: number }> {
    const qb = this.conversationRepo
      .createQueryBuilder('conv')
      .leftJoinAndSelect('conv.inbox', 'inbox')
      .leftJoinAndSelect('conv.record', 'record')
      .where('conv.inbox_id = :inboxId', { inboxId })
      .orderBy('conv.last_message_at', 'DESC')
      .take(opts.limit)
      .skip(opts.offset);

    this.applyConvListFilters(qb, opts);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async getConversationsByTenant(tenantId: string): Promise<Conversation[]> {
    const inboxes = await this.inboxRepo.find({ where: { tenantId } });
    if (inboxes.length === 0) return [];
    return this.conversationRepo.find({
      where: inboxes.map((i) => ({ inboxId: i.id })),
      relations: { inbox: true, record: true },
      order: { lastMessageAt: 'DESC' },
    });
  }

  async getConversationsByTenantPaginated(
    tenantId: string,
    opts: ConvListOpts,
  ): Promise<{ data: Conversation[]; total: number }> {
    const inboxes = await this.inboxRepo.find({ where: { tenantId } });
    if (inboxes.length === 0) return { data: [], total: 0 };
    const inboxIds = inboxes.map((i) => i.id);

    const qb = this.conversationRepo
      .createQueryBuilder('conv')
      .leftJoinAndSelect('conv.inbox', 'inbox')
      .leftJoinAndSelect('conv.record', 'record')
      .where('conv.inbox_id IN (:...inboxIds)', { inboxIds })
      .orderBy('conv.last_message_at', 'DESC')
      .take(opts.limit)
      .skip(opts.offset);

    this.applyConvListFilters(qb, opts);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async getConversationsByInboxes(
    inboxIds: string[],
    opts: ConvListOpts,
  ): Promise<{ data: Conversation[]; total: number }> {
    if (inboxIds.length === 0) return { data: [], total: 0 };

    const qb = this.conversationRepo
      .createQueryBuilder('conv')
      .leftJoinAndSelect('conv.inbox', 'inbox')
      .leftJoinAndSelect('conv.record', 'record')
      .where('conv.inbox_id IN (:...inboxIds)', { inboxIds })
      .orderBy('conv.last_message_at', 'DESC')
      .take(opts.limit)
      .skip(opts.offset);

    this.applyConvListFilters(qb, opts);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  /**
   * Aplica los filtros comunes de la lista de conversaciones (etiquetas,
   * ocultar campañas y asignación) sobre un QueryBuilder que ya tiene unido
   * `conv.record` como `record`.
   */
  private applyConvListFilters(
    qb: SelectQueryBuilder<Conversation>,
    opts: ConvListOpts,
  ): void {
    if (opts.labelIds && opts.labelIds.length > 0) {
      const conditions = opts.labelIds
        .map((_, i) => `conv.label_ids @> :lbl${i}`)
        .join(' OR ');
      const params: Record<string, string> = {};
      opts.labelIds.forEach((id, i) => {
        params[`lbl${i}`] = JSON.stringify([id]);
      });
      qb.andWhere(`(${conditions})`, params);
    }

    if (opts.hideCampaign) {
      qb.andWhere(
        '(conv.last_message_source != :campaignSource OR conv.last_message_source IS NULL)',
        { campaignSource: 'campaign' },
      );
    }

    // Filtro de asignación basado en record.assigned_to
    if (opts.assignment === 'unassigned') {
      qb.andWhere('record.assigned_to IS NULL');
    } else if (opts.assignment === 'mine' && opts.userId) {
      qb.andWhere('record.assigned_to = :assignedUserId', {
        assignedUserId: opts.userId,
      });
    }


    if (opts.assignedTo) {
      qb.andWhere('record.assigned_to = :filterAgentId', { filterAgentId: opts.assignedTo });
    }
    if (opts.view === 'unread') {
      qb.andWhere('conv.unread_count > 0');
    } else if (opts.view === 'unanswered') {
      // Sin responder: el último mensaje de la conversación (sin contar notas internas) es del contacto.
      qb.andWhere(
        `(SELECT m.direction FROM messages m WHERE m.conversation_id = conv.id AND m.message_type <> 'note' ORDER BY m.created_at DESC LIMIT 1) = 'inbound'`,
      );
    }
    // Reglas de filtro sobre campos del contacto vinculado (record).
    if (opts.recordFilters && opts.recordFilters.length > 0) {
      this.applyRecordFilters(qb, opts.recordFilters);
    }

    // Búsqueda por nombre de contacto o por texto dentro de los mensajes.
    const term = opts.search?.trim();
    if (term) {
      // Escapa comodines de LIKE para tratar el término como texto literal.
      const escaped = term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const like = `%${escaped}%`;
      qb.andWhere(
        `(
          conv.contact_name ILIKE :searchLike ESCAPE '\\'
          OR conv.contact_id ILIKE :searchLike ESCAPE '\\'
          OR record.first_name ILIKE :searchLike ESCAPE '\\'
          OR record.last_name ILIKE :searchLike ESCAPE '\\'
          OR (COALESCE(record.first_name, '') || ' ' || COALESCE(record.last_name, '')) ILIKE :searchLike ESCAPE '\\'
          OR record.phone ILIKE :searchLike ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM messages m
            WHERE m.conversation_id = conv.id
              AND m.content ILIKE :searchLike ESCAPE '\\'
          )
        )`,
        { searchLike: like },
      );
    }
  }

  // Columnas de sistema del contacto (mismas que records.service). El resto se
  // trata como campo personalizado dentro de record.custom_data.
  private readonly RECORD_SYSTEM_COLUMNS = new Set([
    'id',
    'firstName',
    'lastName',
    'fullName',
    'documentType',
    'documentNumber',
    'phone',
    'countryCode',
    'email',
    'gender',
    'birthDate',
    'city',
    'region',
    'status',
    'channelSource',
    'source',
    'score',
    'optInWhatsapp',
    'optInEmail',
    'assignedTo',
    'lastContactAt',
    'lastActivityAt',
    'tags',
  ]);
  private readonly RECORD_TIMESTAMP_FIELDS = new Set([
    'lastContactAt',
    'lastActivityAt',
    'birthDate',
    'createdAt',
    'updatedAt',
  ]);

  private recordFieldToSnake(field: string): string {
    const map: Record<string, string> = {
      firstName: 'first_name',
      lastName: 'last_name',
      fullName: 'full_name',
      documentType: 'document_type',
      documentNumber: 'document_number',
      countryCode: 'country_code',
      birthDate: 'birth_date',
      channelSource: 'channel_source',
      optInWhatsapp: 'opt_in_whatsapp',
      optInEmail: 'opt_in_email',
      assignedTo: 'assigned_to',
      lastContactAt: 'last_contact_at',
      lastActivityAt: 'last_activity_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
      avatarUrl: 'avatar_url',
    };
    return map[field] || field;
  }

  /**
   * Aplica reglas de filtro sobre el contacto vinculado (alias `record`).
   * Replica la semántica de operadores de records.service. Los campos que no
   * son columnas de sistema se buscan dentro de record.custom_data (jsonb).
   */
  private applyRecordFilters(
    qb: SelectQueryBuilder<Conversation>,
    filters: Array<{ field: string; operator: string; value: string }>,
  ): void {
    filters.forEach((f, idx) => {
      if (!f?.field || !f?.operator) return;
      const paramKey = `rf_${idx}`;
      const isCustom = !this.RECORD_SYSTEM_COLUMNS.has(f.field);
      const col = isCustom
        ? customDataText('record', f.field)
        : `record.${this.recordFieldToSnake(f.field)}`;
      const isTimestamp = this.RECORD_TIMESTAMP_FIELDS.has(f.field);
      const value = f.value ?? '';

      switch (f.operator) {
        case 'equals':
          if (!value.trim()) qb.andWhere(`${col} IS NULL`);
          else qb.andWhere(`${col} = :${paramKey}`, { [paramKey]: value });
          break;
        case 'not_equals':
          if (!value.trim()) qb.andWhere(`${col} IS NOT NULL`);
          else qb.andWhere(`${col} != :${paramKey}`, { [paramKey]: value });
          break;
        case 'contains':
          qb.andWhere(`LOWER(${col}::text) LIKE :${paramKey}`, {
            [paramKey]: `%${value.toLowerCase()}%`,
          });
          break;
        case 'starts_with':
          qb.andWhere(`LOWER(${col}::text) LIKE :${paramKey}`, {
            [paramKey]: `${value.toLowerCase()}%`,
          });
          break;
        case 'greater_than':
          if (!value.trim()) break;
          if (isTimestamp)
            qb.andWhere(`${col} > :${paramKey}`, { [paramKey]: value });
          else
            qb.andWhere(`${col}::numeric > :${paramKey}`, {
              [paramKey]: Number(value),
            });
          break;
        case 'less_than':
          if (!value.trim()) break;
          if (isTimestamp)
            qb.andWhere(`${col} < :${paramKey}`, { [paramKey]: value });
          else
            qb.andWhere(`${col}::numeric < :${paramKey}`, {
              [paramKey]: Number(value),
            });
          break;
        case 'is_empty':
          if (isTimestamp) qb.andWhere(`${col} IS NULL`);
          else qb.andWhere(`(${col} IS NULL OR ${col} = '')`);
          break;
        case 'is_not_empty':
          if (isTimestamp) qb.andWhere(`${col} IS NOT NULL`);
          else qb.andWhere(`(${col} IS NOT NULL AND ${col} != '')`);
          break;
      }
    });
  }

  async getConversationsByRecordId(
    recordId: string,
    opts: { limit: number; offset: number },
  ): Promise<{ data: Conversation[]; total: number }> {
    const [data, total] = await this.conversationRepo.findAndCount({
      where: { recordId },
      relations: { inbox: true, record: true },
      order: { lastMessageAt: 'DESC' },
      take: opts.limit,
      skip: opts.offset,
    });
    return { data, total };
  }

  /**
   * Chat de un número de WhatsApp en una bandeja, para escribirle por primera vez (p. ej. el Research Platform
   * enviando una plantilla de validación a un número que nunca ha escrito). Si ya hay conversación con ese número
   * en la bandeja, la devuelve; si no, busca o crea el contacto por teléfono y abre la conversación.
   */
  async openWhatsappConversationByPhone(
    inboxId: string,
    phone: string,
    contactName?: string,
  ): Promise<Conversation> {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    if (!inbox) throw new NotFoundException('Canal no encontrado');
    if (inbox.channel !== 'whatsapp')
      throw new BadRequestException('La bandeja no es de WhatsApp');
    const digits = phone.replace(/\D/g, '');
    const existing = await this.conversationRepo.findOne({
      where: { inboxId, contactId: digits },
      relations: { inbox: true, record: true },
    });
    if (existing) return existing;
    const record = await this.findOrCreateRecordByPhone(
      digits,
      inbox.tenantId,
      contactName || undefined,
      inboxId,
    );
    return this.findOrCreateConversationForRecord(inboxId, record.id);
  }

  /**
   * Busca o crea una conversación para un contacto (record) en una bandeja (canal)
   * concreta. Se usa desde la ficha del contacto para abrir/crear la conversación
   * al elegir un canal disponible. Si ya existe una conversación para ese
   * inbox + record (o inbox + contactId), la devuelve; si no, la crea.
   */
  async findOrCreateConversationForRecord(
    inboxId: string,
    recordId: string,
  ): Promise<Conversation> {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    if (!inbox) throw new NotFoundException('Canal no encontrado');

    const record = await this.clientRecordRepo.findOne({
      where: { id: recordId },
    });
    if (!record) throw new NotFoundException('Contacto no encontrado');

    if (record.tenantId !== inbox.tenantId) {
      throw new BadRequestException(
        'El canal no pertenece al mismo tenant que el contacto',
      );
    }

    // 1) Conversación ya vinculada al record en este inbox
    let conversation = await this.conversationRepo.findOne({
      where: { inboxId, recordId },
      relations: { inbox: true, record: true },
    });
    if (conversation) return conversation;

    // 2) Resolver el identificador externo del contacto según el canal.
    const contactId = this.resolveContactIdForChannel(inbox.channel, record);
    if (!contactId) {
      throw new BadRequestException(
        'El contacto no tiene un identificador válido para este canal',
      );
    }

    // 3) Conversación existente por inbox + contactId (aún no vinculada al record)
    conversation = await this.conversationRepo.findOne({
      where: { inboxId, contactId },
      relations: { inbox: true, record: true },
    });
    if (conversation) {
      if (!conversation.recordId) {
        conversation.recordId = record.id;
        conversation = await this.conversationRepo.save(conversation);
      }
      return conversation;
    }

    // 4) Crear nueva conversación
    const contactName = record.fullName || record.firstName || contactId;
    conversation = this.conversationRepo.create({
      inboxId,
      recordId: record.id,
      contactId,
      contactName,
      status: 'open',
    });
    conversation = await this.conversationRepo.save(conversation);

    // Recargar con relaciones para que el frontend reciba inbox + record
    return (await this.conversationRepo.findOne({
      where: { id: conversation.id },
      relations: { inbox: true, record: true },
    })) as Conversation;
  }

  /** Devuelve el identificador externo de contacto adecuado para el canal dado. */
  private resolveContactIdForChannel(
    channel: string,
    record: ClientRecord,
  ): string | null {
    const custom = (record.customData || {}) as Record<string, any>;
    switch (channel) {
      case 'whatsapp':
        // Preferir el teléfono; si no hay, usar el WhatsApp Business-Scoped User
        // ID (BSUID) del contacto que usa username y no expone su teléfono.
        return record.phone
          ? record.phone.replace(/^\+/, '')
          : record.whatsappId || custom.whatsappIdentityId || null;
      case 'sms':
      case 'llamada':
        return record.phone
          ? record.phone.replace(/^\+/, '')
          : custom.whatsappIdentityId || null;
      case 'messenger':
        return custom.messengerPsid || null;
      case 'instagram':
        return custom.instagramIgsid || null;
      case 'email':
        return record.email || null;
      default:
        return record.phone
          ? record.phone.replace(/^\+/, '')
          : record.email || null;
    }
  }

  // === MESSAGES ===

  async getMessages(
    conversationId: string,
    limit = 50,
    before?: string,
  ): Promise<Message[]> {
    const qb = this.messageRepo
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.sender', 'sender')
      .where('m.conversation_id = :conversationId', { conversationId })
      .orderBy('m.created_at', 'DESC')
      .take(limit);

    if (before) {
      // Use the before message's created_at to get older messages
      const beforeMsg = await this.messageRepo.findOne({
        where: { id: before },
      });
      if (beforeMsg) {
        qb.andWhere('m.created_at < :beforeDate', {
          beforeDate: beforeMsg.createdAt,
        });
      }
    }

    const messages = await qb.getMany();
    return messages.reverse(); // Return in chronological order
  }

  /**
   * Lista los mensajes con media (imagen, video, audio, documento, sticker) de
   * una conversación, más recientes primero. Se usa para la sección de
   * "archivos compartidos" del panel de información del contacto.
   */
  async getConversationMedia(
    conversationId: string,
    limit = 100,
  ): Promise<Message[]> {
    return this.messageRepo
      .createQueryBuilder('m')
      .where('m.conversation_id = :conversationId', { conversationId })
      .andWhere('m.message_type IN (:...types)', {
        types: ['image', 'video', 'audio', 'document', 'sticker'],
      })
      .andWhere('m.media_url IS NOT NULL')
      .orderBy('m.created_at', 'DESC')
      .take(limit)
      .getMany();
  }

  /**
   * Busca mensajes de texto dentro de una conversación cuyo contenido contenga
   * `query` (case-insensitive). Devuelve los mensajes completos (con sender) en
   * orden cronológico ascendente para navegar entre coincidencias.
   */
  async searchMessages(
    conversationId: string,
    query: string,
    limit = 200,
  ): Promise<Message[]> {
    const term = query.trim();
    if (!term) return [];

    // Escapa comodines de LIKE para tratar el término como texto literal.
    const escaped = term.replace(/[\\%_]/g, (ch) => `\\${ch}`);

    const messages = await this.messageRepo
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.sender', 'sender')
      .where('m.conversation_id = :conversationId', { conversationId })
      .andWhere("m.content ILIKE :term ESCAPE '\\'", { term: `%${escaped}%` })
      .orderBy('m.created_at', 'ASC')
      .take(limit)
      .getMany();

    return messages;
  }

  async markAsRead(conversationId: string): Promise<void> {
    await this.conversationRepo.update(conversationId, { unreadCount: 0 });
  }

  async reactivateBot(
    conversationId: string,
    agentName?: string,
  ): Promise<{ botStatus: string }> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    conversation.botStatus = 'active';
    await this.conversationRepo.save(conversation);
    await this.createSystemNote(
      conversationId,
      `🤖 Bot reactivado por ${agentName || 'un agente'}.`,
      conversation.inbox?.tenantId,
    );
    this.chatsGateway.emitConversationUpdate(
      conversation.inbox?.tenantId,
      conversation,
    );
    return { botStatus: 'active' };
  }

  async pauseBot(
    conversationId: string,
    agentName?: string,
  ): Promise<{ botStatus: string }> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    conversation.botStatus = 'handed_off';
    await this.conversationRepo.save(conversation);
    await this.createSystemNote(
      conversationId,
      `🤖 Bot desactivado por ${agentName || 'un agente'}.`,
      conversation.inbox?.tenantId,
    );
    this.chatsGateway.emitConversationUpdate(
      conversation.inbox?.tenantId,
      conversation,
    );
    return { botStatus: 'handed_off' };
  }

  async updateConversationStatus(
    conversationId: string,
    status: string,
    agentName?: string,
  ): Promise<{ status: string }> {
    // 'closed' se mantiene como alias legado de 'resolved' para datos existentes
    const allowed = ['open', 'resolved', 'closed', 'archived'];
    if (!allowed.includes(status)) {
      throw new BadRequestException('Estado de conversación inválido');
    }
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    const prevStatus = conversation.status;
    if (prevStatus === status) return { status };
    conversation.status = status;
    await this.conversationRepo.save(conversation);
    const labels: Record<string, string> = {
      open: 'abierta',
      resolved: 'resuelta',
      closed: 'resuelta',
      archived: 'archivada',
    };
    await this.createSystemNote(
      conversationId,
      `📁 Conversación marcada como ${labels[status] || status} por ${agentName || 'un agente'}.`,
      conversation.inbox?.tenantId,
    );
    this.chatsGateway.emitConversationUpdate(
      conversation.inbox?.tenantId,
      conversation,
    );
    return { status };
  }

  /** Deja constancia del borrado para que los clientes offline lo reciban al sincronizar. */
  private async recordTombstone(
    conversationId: string,
    kind: SyncTombstone['kind'],
  ): Promise<void> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
      select: { id: true, inbox: { id: true, tenantId: true } },
    });
    const tenantId = conversation?.inbox?.tenantId;
    if (!tenantId) return;
    await this.tombstoneRepo.save(
      this.tombstoneRepo.create({ tenantId, kind, entityId: conversationId }),
    );
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.recordTombstone(conversationId, 'conversation');
    await this.messageRepo.delete({ conversationId });
    await this.conversationRepo.delete(conversationId);
  }

  /**
   * Elimina un mensaje de la conversación en Smarter. Si era el último, la conversación muestra el anterior.
   */
  async deleteMessage(conversationId: string, messageId: string): Promise<{ deleted: true }> {
    const message = await this.messageRepo.findOne({ where: { id: messageId, conversationId } });
    if (!message) throw new NotFoundException('Mensaje no encontrado');
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
      select: { id: true, lastMessageAt: true, inbox: { id: true, tenantId: true } },
    });
    const tenantId = conversation?.inbox?.tenantId;
    if (tenantId) await this.tombstoneRepo.save(this.tombstoneRepo.create({ tenantId, kind: 'message', entityId: messageId }));
    await this.messageRepo.delete({ id: messageId, conversationId });
    // ¿Era el último? La conversación pasa a mostrar el anterior.
    const last = await this.messageRepo.findOne({ where: { conversationId }, order: { createdAt: 'DESC' }, select: { id: true, content: true, messageType: true, createdAt: true } });
    if (!last || (conversation?.lastMessageAt && message.createdAt >= conversation.lastMessageAt)) {
      await this.conversationRepo.update(conversationId, {
        lastMessage: last ? (last.content ?? (last.messageType && last.messageType !== 'text' ? `[${last.messageType}]` : null)) : null,
        lastMessageAt: last?.createdAt ?? null,
      } as any);
    }
    if (tenantId) {
      this.chatsGateway.emitMessageDeleted(tenantId, conversationId, messageId);
      const updated = await this.conversationRepo.findOne({ where: { id: conversationId } });
      if (updated) this.chatsGateway.emitConversationUpdate(tenantId, updated);
    }
    return { deleted: true };
  }

  async clearMessages(conversationId: string): Promise<void> {
    await this.recordTombstone(conversationId, 'messages_cleared');
    await this.messageRepo.delete({ conversationId });
    // Update conversation to clear last message and reset bot flow state
    await this.conversationRepo.update(conversationId, {
      lastMessage: null,
      lastMessageAt: null,
      botFlowState: null,
      botConsentGiven: false,
    } as any);
  }

  // === SEND MESSAGE ===

  // Envíos en curso por clientMessageId (evita duplicados si el cliente reintenta
  // mientras la primera petición aún está hablando con el canal).
  private inflightSends = new Map<string, Promise<Message>>();

  /**
   * Envía un mensaje. Si se indica `opts.clientMessageId` la operación es
   * idempotente: repetir la misma petición (p. ej. reintento de la app móvil
   * tras perder la respuesta) devuelve el mensaje ya creado en lugar de enviar
   * otro al contacto.
   */
  async sendMessage(
    conversationId: string,
    content: string,
    messageType = 'text',
    senderId?: string,
    replyToExternalId?: string,
    opts?: SendMessageOptions,
  ): Promise<Message> {
    const clientMessageId = opts?.clientMessageId;
    if (!clientMessageId) {
      return this.sendMessageUnchecked(
        conversationId,
        content,
        messageType,
        senderId,
        replyToExternalId,
        opts,
      );
    }

    const key = `${conversationId}:${clientMessageId}`;
    const inflight = this.inflightSends.get(key);
    if (inflight) return inflight;

    const existing = await this.messageRepo.findOne({
      where: { conversationId, clientMessageId },
    });
    if (existing) return existing;

    const promise = this.sendMessageUnchecked(
      conversationId,
      content,
      messageType,
      senderId,
      replyToExternalId,
      opts,
    ).finally(() => this.inflightSends.delete(key));
    this.inflightSends.set(key, promise);
    return promise;
  }

  private async sendMessageUnchecked(
    conversationId: string,
    content: string,
    messageType = 'text',
    senderId?: string,
    replyToExternalId?: string,
    opts?: SendMessageOptions,
  ): Promise<Message> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const inbox = conversation.inbox;

    // Botones, enlaces, encabezado y pie (flujos). Cada canal los traduce a su
    // formato nativo (ver flow-message.util.ts); los canales sin botones reciben
    // las opciones numeradas en el texto y el flujo acepta el número como respuesta.
    const buttons = opts?.buttons?.length ? opts.buttons.slice(0, 10) : null;
    const actions = (opts?.actions || []).slice(0, 3);
    const headerMedia =
      opts?.headerMedia && /^https:\/\//i.test(opts.headerMedia.url)
        ? opts.headerMedia
        : null;
    const header = headerMedia
      ? null
      : truncateText(opts?.header || '', 60) || null;
    const footer = truncateText(opts?.footer || '', 60) || null;
    const parts: FlowMessageParts = {
      content,
      buttons,
      actions,
      header,
      footer,
      headerMedia,
    };
    // Lo que se guarda y ve el agente lleva la URL real: si abriera el enlace
    // corto contaría como un clic del contacto y continuaría el flujo.
    const storedActions = actions.map((a) => ({
      type: a.type,
      title: a.title,
      ...(a.type === 'url'
        ? { url: a.displayUrl || a.url }
        : { phone: a.phone }),
    }));
    const waFormatting =
      inbox.channel === 'whatsapp' ||
      inbox.channel === 'evolution' ||
      isBridgeActive(inbox.metadata);
    // Texto para canales sin botones nativos (chat web, Evolution, puente SendPulse).
    const textWithOptions = buildPlainText(
      parts,
      waFormatting ? WHATSAPP_FORMAT : PLAIN_FORMAT,
    );
    // Estos canales no envían el archivo del encabezado por link: va como enlace en el texto.
    const textWithMediaLink = headerMedia
      ? `${headerMedia.url}\n\n${textWithOptions}`.trim()
      : textWithOptions;

    // Check 24h messaging window for social channels
    if (['whatsapp', 'messenger', 'instagram'].includes(inbox.channel)) {
      const lastInbound = await this.messageRepo.findOne({
        where: { conversationId, direction: 'inbound' },
        order: { createdAt: 'DESC' },
      });
      if (!lastInbound) {
        throw new BadRequestException(
          'No se puede enviar un mensaje libre sin un mensaje previo del contacto. Usa una plantilla para iniciar la conversación.',
        );
      }
      const hoursSinceLastInbound =
        (Date.now() - new Date(lastInbound.createdAt).getTime()) /
        (1000 * 60 * 60);
      if (hoursSinceLastInbound > 24) {
        throw new BadRequestException(
          'La ventana de conversación de 24 horas está cerrada. Usa una plantilla para reabrir la conversación.',
        );
      }
    }

    let externalId: string | null = null;
    let sendError: string | null = null;

    // === MODO PUENTE SENDPULSE ===
    // Si la bandeja tiene el puente activo, el envío sale por SendPulse en lugar
    // de por el canal nativo (Meta/Evolution). El número permanece en SendPulse.
    if (isBridgeActive(inbox.metadata)) {
      const bridge = getBridgeConfig(inbox.metadata);
      if (!inbox.accessToken || !bridge) {
        throw new Error(
          'Modo puente SendPulse mal configurado (falta API key)',
        );
      }
      try {
        const result = await this.sendPulseService.sendText(
          inbox.accessToken,
          conversation.contactId,
          textWithMediaLink,
        );
        externalId = result.messageId;
      } catch (err: any) {
        console.error('[Chat] SendPulse send error:', err);
        sendError = err.message || 'Error de conexión con SendPulse API';
      }
    } else if (inbox.channel === 'email') {
      // Send via SMTP configured in inbox metadata
      const smtpConfig = inbox.metadata?.smtp;
      if (!smtpConfig?.host || !smtpConfig?.user || !smtpConfig?.pass) {
        throw new Error('SMTP no configurado para esta bandeja');
      }

      // Get contact email from record
      const record = conversation.recordId
        ? await this.clientRecordRepo.findOne({
            where: { id: conversation.recordId },
          })
        : null;
      const toEmail = record?.email || conversation.contactId;
      if (!toEmail || !toEmail.includes('@')) {
        throw new Error('El contacto no tiene email configurado');
      }

      const nodemailer = await import('nodemailer');
      const transporter = nodemailer.createTransport({
        host: smtpConfig.host,
        port: smtpConfig.port || 465,
        secure: smtpConfig.secure ?? true,
        auth: { user: smtpConfig.user, pass: smtpConfig.pass },
      });

      const from = `"${smtpConfig.fromName || 'Smartee'}" <${smtpConfig.fromEmail || smtpConfig.user}>`;
      const subject =
        smtpConfig.defaultSubject ||
        'Mensaje de ' + (smtpConfig.fromName || 'Smartee');

      try {
        const info = await transporter.sendMail({
          from,
          to: toEmail,
          subject,
          html: content.replace(/\n/g, '<br>'),
          text: content,
        });
        externalId = info.messageId || null;
      } catch (err: any) {
        console.error('[Chat] Email send failed:', err);
        sendError = err.message || 'Error desconocido al enviar email';
      }
    } else if (inbox.channel === 'email_transaccional') {
      // Send via Mailgun API
      const emailConfig = await this.emailDomainService.findByInbox(inbox.id);
      if (!emailConfig || !emailConfig.domain) {
        throw new Error('Dominio de email no configurado para esta bandeja');
      }

      // Get contact email from record
      const record = conversation.recordId
        ? await this.clientRecordRepo.findOne({
            where: { id: conversation.recordId },
          })
        : null;
      const toEmail = record?.email || conversation.contactId;
      if (!toEmail || !toEmail.includes('@')) {
        throw new Error('El contacto no tiene email configurado');
      }

      const from = `"${emailConfig.fromName}" <${emailConfig.fromEmail}>`;
      const subject =
        inbox.metadata?.defaultSubject || 'Mensaje de ' + emailConfig.fromName;

      try {
        const result = await this.mailgunService.sendEmail({
          domain: emailConfig.domain,
          from,
          to: toEmail,
          subject,
          html: content.replace(/\n/g, '<br>'),
          text: content,
          variables: {
            conversationId: conversation.id,
            inboxId: inbox.id,
          },
          tags: ['transactional', `inbox:${inbox.id}`],
          tracking: true,
          unsubscribeUrl: this.emailUnsubscribeService.getUnsubscribeUrl(
            inbox.tenantId,
            toEmail,
          ),
        });
        externalId = result.id || null;
      } catch (err: any) {
        console.error('[Chat] Mailgun email send failed:', err);
        sendError =
          err.message || 'Error desconocido al enviar email vía Mailgun';
      }
    } else if (inbox.channel === 'whatsapp') {
      if (!inbox.accessToken) throw new Error('Inbox not connected');
      // WhatsApp Cloud API. Un mensaje de flujo puede requerir varias llamadas
      // (p. ej. el archivo del encabezado antes de una lista); el id del último
      // es el que se guarda.
      const recipient = await this.resolveWhatsAppRecipient(conversation);
      const bodies = buildWhatsAppMessages(parts);
      if (!bodies.length)
        bodies.push({ type: 'text', text: { body: content } });
      try {
        for (let i = 0; i < bodies.length; i++) {
          const isLast = i === bodies.length - 1;
          const payload: any = withMessagingAccount(
            {
              messaging_product: 'whatsapp',
              ...recipient,
              ...bodies[i],
            },
            inbox.messagingAccountId,
          );
          if (isLast && replyToExternalId)
            payload.context = { message_id: replyToExternalId };
          const res = await fetch(
            `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${inbox.accessToken}`,
              },
              body: JSON.stringify(payload),
            },
          );
          const data = await readJsonSafe(res);
          if (!res.ok) {
            console.error('[Chat] WhatsApp send failed:', JSON.stringify(data));
            if (isLast) {
              const errDetail =
                data.error?.message ||
                data.error?.error_data?.details ||
                `HTTP ${res.status}`;
              sendError = `WhatsApp API error: ${errDetail}`;
            }
          }
          if (isLast) externalId = data.messages?.[0]?.id || null;
        }
      } catch (err: any) {
        console.error('[Chat] WhatsApp send error:', err);
        sendError = err.message || 'Error de conexión con WhatsApp API';
      }
    } else if (inbox.channel === 'messenger' || inbox.channel === 'instagram') {
      if (!inbox.accessToken) throw new Error('Inbox not connected');
      // Page Send API. Un mensaje de flujo puede llevar un adjunto previo (el
      // archivo del encabezado) y luego el mensaje con botones/respuestas rápidas.
      const outgoing = buildMessengerMessages(parts, inbox.channel);
      if (!outgoing.length) outgoing.push({ text: textWithOptions || content });
      try {
        for (let i = 0; i < outgoing.length; i++) {
          const isLast = i === outgoing.length - 1;
          const payload: any = {
            recipient: { id: conversation.contactId },
            message: outgoing[i],
          };
          if (isLast && replyToExternalId)
            payload.reply_to = { mid: replyToExternalId };
          const res = await fetch(
            `https://graph.facebook.com/v21.0/${inbox.pageId}/messages`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${inbox.accessToken}`,
              },
              body: JSON.stringify(payload),
            },
          );
          const data = await readJsonSafe(res);
          if (!data.message_id) {
            console.error(
              `[Chat] ${inbox.channel} send failed:`,
              JSON.stringify(data),
            );
            if (isLast) {
              const errDetail = data.error?.message || `HTTP ${res.status}`;
              sendError = `${inbox.channel === 'instagram' ? 'Instagram' : 'Messenger'} API error: ${errDetail}`;
            }
          }
          if (isLast) externalId = data.message_id || null;
        }
      } catch (err: any) {
        console.error(`[Chat] ${inbox.channel} send error:`, err);
        sendError = err.message || `Error de conexión con ${inbox.channel} API`;
      }
    } else if (inbox.channel === 'chat') {
      // Chat widget — no external API needed, message will be pushed via WebSocket
      externalId = `chat_${Date.now()}`;
    } else if (inbox.channel === 'evolution') {
      // Evolution API (Chat Genérico / WhatsApp no oficial)
      const instanceName = inbox.metadata?.evolutionInstanceName;
      if (!instanceName) throw new Error('Evolution instance not configured');
      try {
        // Construir quoted si es una respuesta a otro mensaje
        let quoted:
          | {
              key: { remoteJid: string; fromMe: boolean; id: string };
              message?: any;
            }
          | undefined;
        if (replyToExternalId) {
          const replyMsg = await this.messageRepo.findOne({
            where: { externalId: replyToExternalId },
          });
          quoted = {
            key: {
              remoteJid: `${conversation.contactId}@s.whatsapp.net`,
              fromMe: replyMsg?.direction === 'outbound',
              id: replyToExternalId,
            },
          };
        }

        const result = await this.evolutionService.sendText(
          instanceName,
          conversation.contactId,
          textWithMediaLink,
          inbox.accessToken || undefined,
          quoted,
        );
        externalId = result?.key?.id || null;
      } catch (err: any) {
        console.error('[Chat] Evolution send error:', err);
        sendError = err.message || 'Error de conexión con Evolution API';
      }
    }

    // Save outbound message
    const message = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType,
      content,
      externalId,
      senderId: senderId || null,
      replyToExternalId: replyToExternalId || null,
      clientMessageId: opts?.clientMessageId || null,
      status: externalId ? 'sent' : 'failed',
      // El encabezado multimedia se guarda como media del mensaje para verlo en el chat.
      ...(headerMedia
        ? {
            mediaUrl: headerMedia.url,
            mediaMimeType:
              headerMedia.type === 'image'
                ? 'image/jpeg'
                : headerMedia.type === 'video'
                  ? 'video/mp4'
                  : /\.pdf$/i.test(headerMedia.filename || headerMedia.url)
                    ? 'application/pdf'
                    : 'application/octet-stream',
          }
        : {}),
      interactive:
        buttons || actions.length || header || footer
          ? {
              buttons: buttons || [],
              ...(actions.length ? { actions: storedActions } : {}),
              ...(header ? { header } : {}),
              ...(footer ? { footer } : {}),
            }
          : null,
    });
    const saved = await this.messageRepo.save(message);

    // If send failed, create a system note with the error details
    if (!externalId && sendError) {
      await this.createSystemNote(
        conversationId,
        `⚠️ Error al enviar mensaje: ${sendError}`,
        inbox.tenantId,
      );
    }

    // Update conversation
    conversation.lastMessage =
      content || (headerMedia ? `[${headerMedia.type}]` : content);
    conversation.lastMessageAt = new Date();

    // Auto-pause bot when a human agent sends a message
    if (senderId && senderId !== 'bot' && conversation.botStatus === 'active') {
      conversation.botStatus = 'handed_off';
    }
    // Un agente escribiendo a mano cancela el flujo en curso (no se pisan).
    let flowCancelled = false;
    if (senderId && senderId !== 'bot' && conversation.flowState) {
      conversation.flowState = null;
      flowCancelled = true;
    }

    await this.conversationRepo.save(conversation);
    if (flowCancelled) {
      await this.flowTimersService
        .cancelForConversation(conversation.id)
        .catch(() => {});
    }

    // Auto-assign agent to record if not already assigned
    if (senderId && senderId !== 'bot' && conversation.recordId) {
      const record = await this.clientRecordRepo.findOne({
        where: { id: conversation.recordId },
      });
      if (record && !record.assignedTo) {
        record.assignedTo = senderId;
        await this.clientRecordRepo.save(record);
        // Log assignment to timeline
        this.activityRepo
          .save(
            this.activityRepo.create({
              tenantId: inbox.tenantId,
              recordId: record.id,
              type: 'assigned',
              description: 'Agente asignado automáticamente al responder',
              metadata: { assignedTo: senderId, trigger: 'auto_reply' },
            }),
          )
          .catch(() => {});
      }
    }

    // Emit real-time events
    // Emitir el mensaje con la relación `sender` poblada, para que el frontend
    // pueda mostrar el avatar del agente sin esperar a recargar la página.
    const savedForEmit = senderId
      ? (await this.messageRepo.findOne({
          where: { id: saved.id },
          relations: { sender: true },
        })) || saved
      : saved;
    this.chatsGateway.emitNewMessage(
      inbox.tenantId,
      conversationId,
      savedForEmit,
    );
    // Load record for the conversation update event
    const convForEmit = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true, record: true },
    });
    this.chatsGateway.emitConversationUpdate(
      inbox.tenantId,
      convForEmit || conversation,
    );

    // Send to chat widget visitor via WebSocket
    if (inbox.channel === 'chat') {
      this.chatWidgetGateway.sendToVisitor(conversationId, {
        type: 'message',
        content: textWithMediaLink,
        direction: 'out',
        messageId: saved.id,
      });
    }

    // Dispatch webhooks with full context
    const contactRecord = conversation.recordId
      ? await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        })
      : null;
    this.webhooksService
      .dispatch(inbox.tenantId, 'message_created', {
        message: saved,
        conversation: {
          id: conversation.id,
          contactId: conversation.contactId,
          contactName: conversation.contactName,
          status: conversation.status,
          recordId: conversation.recordId,
          inboxId: conversation.inboxId,
          lastMessage: conversation.lastMessage,
          lastMessageAt: conversation.lastMessageAt,
        },
        contact: contactRecord,
        inbox: { id: inbox.id, name: inbox.name, channel: inbox.channel },
      })
      .catch(() => {});

    return saved;
  }

  async createNote(
    conversationId: string,
    content: string,
    senderId?: string,
  ): Promise<Message> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const message = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType: 'note',
      content,
      senderId: senderId || null,
      status: 'delivered',
    });
    return this.messageRepo.save(message);
  }

  /**
   * Creates a system note (visible in the conversation) to inform about errors or events.
   * Used across all channels when a send operation fails.
   */
  private async createSystemNote(
    conversationId: string,
    content: string,
    tenantId?: string,
  ): Promise<void> {
    const note = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType: 'system',
      content,
      senderId: null,
      status: 'delivered',
    });
    const saved = await this.messageRepo.save(note);

    // Emit in real-time so the agent sees the error immediately
    if (tenantId) {
      this.chatsGateway.emitNewMessage(tenantId, conversationId, saved);
    }
  }

  /** Igual que `sendMessage`: con `clientMessageId` repetir la petición no reenvía el archivo. */
  async sendMediaMessage(
    conversationId: string,
    file: Express.Multer.File,
    senderId?: string,
    caption?: string,
    clientMessageId?: string,
  ): Promise<Message> {
    if (!clientMessageId) {
      return this.sendMediaMessageUnchecked(conversationId, file, senderId, caption);
    }

    const key = `${conversationId}:${clientMessageId}`;
    const inflight = this.inflightSends.get(key);
    if (inflight) return inflight;

    const existing = await this.messageRepo.findOne({
      where: { conversationId, clientMessageId },
    });
    if (existing) return existing;

    const promise = this.sendMediaMessageUnchecked(
      conversationId,
      file,
      senderId,
      caption,
      clientMessageId,
    ).finally(() => this.inflightSends.delete(key));
    this.inflightSends.set(key, promise);
    return promise;
  }

  private async sendMediaMessageUnchecked(
    conversationId: string,
    file: Express.Multer.File,
    senderId?: string,
    caption?: string,
    clientMessageId?: string,
  ): Promise<Message> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const inbox = conversation.inbox;

    // Check 24h messaging window for social channels
    if (['whatsapp', 'messenger', 'instagram'].includes(inbox.channel)) {
      const lastInbound = await this.messageRepo.findOne({
        where: { conversationId, direction: 'inbound' },
        order: { createdAt: 'DESC' },
      });
      if (!lastInbound) {
        throw new BadRequestException(
          'No se puede enviar archivos sin un mensaje previo del contacto.',
        );
      }
      const hoursSinceLastInbound =
        (Date.now() - new Date(lastInbound.createdAt).getTime()) /
        (1000 * 60 * 60);
      if (hoursSinceLastInbound > 24) {
        throw new BadRequestException(
          'La ventana de conversación de 24 horas está cerrada. No se pueden enviar archivos.',
        );
      }
    } // Determine message type from mime
    let messageType = 'document';
    if (file.mimetype.startsWith('image/')) messageType = 'image';
    else if (file.mimetype.startsWith('video/')) messageType = 'video';
    else if (file.mimetype.startsWith('audio/')) messageType = 'audio';

    // Upload to Firebase Storage
    const stored = await this.mediaStorageService.uploadBuffer(file.buffer, {
      channel: inbox.channel,
      tenantId: inbox.tenantId,
      conversationId,
      messageId: `outbound-${Date.now()}`,
      mimeType: file.mimetype,
      filename: file.originalname,
    });

    // For WhatsApp, we need to upload media to Meta first, then send
    let externalId: string | null = null;
    let sendError: string | null = null;
    // === MODO PUENTE SENDPULSE ===
    // Si el puente está activo, el media sale por SendPulse usando la URL pública
    // ya subida a storage (SendPulse acepta media por link, no por upload).
    if (isBridgeActive(inbox.metadata)) {
      const bridge = getBridgeConfig(inbox.metadata);
      if (!inbox.accessToken || !bridge) {
        sendError = 'Modo puente SendPulse mal configurado (falta API key)';
      } else {
        try {
          // SendPulse soporta image | document | audio por link. Video se envía
          // como documento (SendPulse no expone tipo video por link en la API).
          const spType: 'image' | 'document' | 'audio' =
            messageType === 'image'
              ? 'image'
              : messageType === 'audio'
                ? 'audio'
                : 'document';

          // WhatsApp no acepta WebP como imagen (stored.url es WebP por la
          // optimización). Para imágenes generamos y enviamos un JPEG desde el
          // buffer original. El resto de tipos usa la URL ya subida.
          let link = stored?.url;
          if (messageType === 'image') {
            const jpeg = await this.mediaStorageService.uploadImageAsJpeg(
              file.buffer,
              {
                channel: inbox.channel,
                tenantId: inbox.tenantId,
                conversationId,
                messageId: `outbound-sp-${Date.now()}`,
              },
            );
            if (jpeg?.url) link = jpeg.url;
          }

          if (!link) {
            sendError = 'No se pudo obtener la URL pública del archivo';
          } else {
            const result = await this.sendPulseService.sendMedia(
              inbox.accessToken,
              conversation.contactId,
              spType,
              link,
              caption || undefined,
            );
            externalId = result.messageId;
            if (!externalId) sendError = 'SendPulse no devolvió id de mensaje';
          }
        } catch (err: any) {
          console.error('[Chat] SendPulse media send error:', err);
          sendError = err.message || 'Error de conexión con SendPulse API';
        }
      }
    } else if (
      inbox.accessToken &&
      inbox.channel === 'whatsapp' &&
      inbox.phoneNumberId
    ) {
      try {
        // WhatsApp accepts: audio/aac, audio/mp4, audio/mpeg, audio/amr, audio/ogg (opus)
        // Los navegadores graban audio/webm (contenedor WebM) o un OGG no estándar.
        // Solo cambiar la etiqueta MIME NO basta: Meta inspecciona el contenido real y
        // responde 131053 (application/octet-stream). Se re-empaqueta a OGG/Opus real.
        let whatsappBuffer: Buffer = file.buffer as Buffer;
        let whatsappMime = file.mimetype.split(';')[0].trim();
        let whatsappFilename = file.originalname;
        if (
          messageType === 'audio' &&
          (whatsappMime === 'audio/webm' ||
            whatsappMime === 'audio/ogg' ||
            whatsappMime === 'video/webm')
        ) {
          try {
            whatsappBuffer = await convertAudioToOggOpus(file.buffer as Buffer);
            whatsappMime = 'audio/ogg';
            whatsappFilename =
              file.originalname.replace(/\.[^.]+$/, '') + '.ogg';
          } catch (convErr: any) {
            console.error(
              '[Chat] Audio conversion to ogg/opus failed:',
              convErr?.message || convErr,
            );
            throw new Error(
              `No se pudo convertir el audio a OGG/Opus (¿ffmpeg instalado?): ${convErr?.message || convErr}`,
            );
          }
        }

        // Video: WhatsApp solo acepta MP4 (H.264 + AAC) de hasta 16MB y Android
        // falla con perfiles High/Main o dimensiones no múltiplo de 16. Se
        // re-codifica siempre a un perfil compatible, igual que en campañas.
        if (messageType === 'video') {
          console.log(
            `[Chat] Re-codificando video (${whatsappBuffer.length} bytes) para WhatsApp...`,
          );
          try {
            whatsappBuffer = await compressVideoForWhatsApp(
              whatsappBuffer,
              WA_VIDEO_LIMIT,
              (msg) => console.warn(`[Chat] ${msg}`),
            );
          } catch (convErr: any) {
            console.error(
              '[Chat] Video transcode failed:',
              convErr?.message || convErr,
            );
            throw new Error(
              `No se pudo convertir el video para WhatsApp: ${convErr?.message || convErr}`,
            );
          }
          console.log(
            `[Chat] Video re-codificado a ${whatsappBuffer.length} bytes.`,
          );
          if (whatsappBuffer.length > WA_VIDEO_LIMIT) {
            throw new Error(
              `El video no se pudo comprimir por debajo de 16MB (quedó en ${(whatsappBuffer.length / 1048576).toFixed(1)}MB). Envía un video más corto.`,
            );
          }
          whatsappMime = 'video/mp4';
          whatsappFilename = file.originalname.replace(/\.[^.]+$/, '') + '.mp4';
        }

        // Upload media to WhatsApp using raw multipart
        const boundary = `----FormBoundary${Date.now()}`;
        const parts: Buffer[] = [];

        parts.push(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${whatsappFilename}"\r\nContent-Type: ${whatsappMime}\r\n\r\n`,
          ),
        );
        parts.push(whatsappBuffer);
        parts.push(Buffer.from('\r\n'));
        parts.push(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="messaging_product"\r\n\r\nwhatsapp\r\n`,
          ),
        );
        parts.push(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\n${whatsappMime}\r\n`,
          ),
        );
        parts.push(Buffer.from(`--${boundary}--\r\n`));

        const uploadBody = Buffer.concat(parts);

        const uploadRes = await fetch(
          `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/media`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${inbox.accessToken}`,
              'Content-Type': `multipart/form-data; boundary=${boundary}`,
            },
            body: uploadBody,
          },
        );
        // Meta puede responder con cuerpo vacío o no-JSON (p. ej. 413 por tamaño),
        // así que se lee como texto y se parsea de forma segura.
        const uploadText = await uploadRes.text();
        let uploadData: any = {};
        try {
          uploadData = uploadText ? JSON.parse(uploadText) : {};
        } catch {
          uploadData = {};
        }
        const mediaId = uploadData.id;

        if (!mediaId) {
          console.error(
            `[Chat] WhatsApp media upload failed (HTTP ${uploadRes.status}):`,
            uploadText.slice(0, 500),
          );
          sendError = `Error al subir archivo a WhatsApp: ${uploadData.error?.message || `HTTP ${uploadRes.status} ${uploadRes.statusText}`.trim()}`;
        }

        if (mediaId) {
          // Send media message
          const messageBody: any = {
            messaging_product: 'whatsapp',
            ...(await this.resolveWhatsAppRecipient(conversation)),
            type: messageType,
          };

          if (messageType === 'image') {
            messageBody.image = { id: mediaId, caption: caption || undefined };
          } else if (messageType === 'video') {
            messageBody.video = { id: mediaId, caption: caption || undefined };
          } else if (messageType === 'audio') {
            messageBody.audio = { id: mediaId };
          } else {
            messageBody.document = {
              id: mediaId,
              caption: caption || undefined,
              filename: file.originalname,
            };
          }

          const sendRes = await fetch(
            `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${inbox.accessToken}`,
              },
              body: JSON.stringify(
                withMessagingAccount(messageBody, inbox.messagingAccountId),
              ),
            },
          );
          const sendText = await sendRes.text();
          let sendData: any = {};
          try {
            sendData = sendText ? JSON.parse(sendText) : {};
          } catch {
            sendData = {};
          }
          externalId = sendData.messages?.[0]?.id || null;
          if (!externalId) {
            const errDetail =
              sendData.error?.message ||
              `HTTP ${sendRes.status} ${sendRes.statusText}`.trim();
            sendError = `WhatsApp API error: ${errDetail}`;
          }
        }
      } catch (err: any) {
        console.error('[Chat] Failed to send media via WhatsApp:', err);
        sendError = err.message || 'Error de conexión con WhatsApp API';
      }
    } else if (
      inbox.accessToken &&
      (inbox.channel === 'messenger' || inbox.channel === 'instagram') &&
      inbox.pageId
    ) {
      // Messenger/Instagram: send media using the Firebase URL directly
      try {
        const messagePayload: any = {
          recipient: { id: conversation.contactId },
          message: {},
        };

        if (messageType === 'image') {
          messagePayload.message = {
            attachment: {
              type: 'image',
              payload: { url: stored?.url, is_reusable: true },
            },
          };
        } else if (messageType === 'video') {
          messagePayload.message = {
            attachment: {
              type: 'video',
              payload: { url: stored?.url, is_reusable: true },
            },
          };
        } else if (messageType === 'audio') {
          messagePayload.message = {
            attachment: {
              type: 'audio',
              payload: { url: stored?.url, is_reusable: true },
            },
          };
        } else {
          messagePayload.message = {
            attachment: {
              type: 'file',
              payload: { url: stored?.url, is_reusable: true },
            },
          };
        }

        const sendRes = await fetch(
          `https://graph.facebook.com/v21.0/${inbox.pageId}/messages`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${inbox.accessToken}`,
            },
            body: JSON.stringify(messagePayload),
          },
        );
        const sendData = await sendRes.json();
        externalId = sendData.message_id || null;
        if (!externalId) {
          console.error(
            '[Chat] Messenger media send failed:',
            JSON.stringify(sendData),
          );
          const errDetail = sendData.error?.message || 'Error desconocido';
          sendError = `${inbox.channel === 'instagram' ? 'Instagram' : 'Messenger'} API error: ${errDetail}`;
        }
      } catch (err: any) {
        console.error(`[Chat] Failed to send media via ${inbox.channel}:`, err);
        sendError = err.message || `Error de conexión con ${inbox.channel} API`;
      }
    } else if (
      inbox.channel === 'evolution' &&
      inbox.metadata?.evolutionInstanceName
    ) {
      // Evolution API — send media via URL
      const instanceName = inbox.metadata.evolutionInstanceName;
      try {
        const evoMediaType =
          messageType === 'image'
            ? 'image'
            : messageType === 'video'
              ? 'video'
              : messageType === 'audio'
                ? 'audio'
                : 'document';
        const result = await this.evolutionService.sendMedia(
          instanceName,
          conversation.contactId,
          stored?.url || '',
          evoMediaType,
          caption || undefined,
          file.originalname,
          inbox.accessToken || undefined,
        );
        externalId = result?.key?.id || null;
      } catch (err: any) {
        console.error('[Chat] Evolution media send error:', err);
        sendError = err.message || 'Error de conexión con Evolution API';
      }
    }

    // Save message in DB
    const message = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType,
      content: caption || null,
      mediaUrl: stored?.url || null,
      mediaMimeType: file.mimetype,
      externalId,
      senderId: senderId || null,
      clientMessageId: clientMessageId || null,
      status: externalId ? 'sent' : 'failed',
    });
    const saved = await this.messageRepo.save(message);

    // If send failed, create a system note with the error details
    if (!externalId && sendError) {
      await this.createSystemNote(
        conversationId,
        `⚠️ Error al enviar archivo: ${sendError}`,
        inbox.tenantId,
      );
    }

    // Update conversation
    conversation.lastMessage = caption || `[${messageType}]`;
    conversation.lastMessageAt = new Date();
    await this.conversationRepo.save(conversation);

    // Emit real-time events. Poblamos la relación `sender` para que el frontend
    // muestre el avatar del agente sin esperar a recargar (mismo criterio que
    // sendMessage).
    const savedForEmit = senderId
      ? (await this.messageRepo.findOne({
          where: { id: saved.id },
          relations: { sender: true },
        })) || saved
      : saved;
    this.chatsGateway.emitNewMessage(
      inbox.tenantId,
      conversationId,
      savedForEmit,
    );
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    return saved;
  }

  async uploadMediaOnly(
    file: Express.Multer.File,
    conversationId?: string,
  ): Promise<{ url: string }> {
    const stored = await this.mediaStorageService.uploadBuffer(file.buffer, {
      channel: 'template',
      tenantId: 'shared',
      conversationId: conversationId || 'template-media',
      messageId: `upload-${Date.now()}`,
      mimeType: file.mimetype,
      filename: file.originalname,
      // Email-builder images are shown full-width / on retina; keep high fidelity.
      imageProfile: 'email',
    });
    return { url: stored?.url || '' };
  }

  // === TEMPLATES ===

  // === WHATSAPP TEMPLATE MEDIA UPLOAD ===

  async uploadTemplateMedia(
    inboxId: string,
    file: {
      buffer: Buffer;
      originalname: string;
      mimetype: string;
      size: number;
    },
  ): Promise<{ handle: string }> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.accessToken) throw new Error('Inbox not configured');

    const appId = this.configService.get<string>('META_APP_ID');

    // Step 1: Create upload session
    const sessionRes = await fetch(
      `https://graph.facebook.com/v21.0/${appId}/uploads?file_name=${encodeURIComponent(file.originalname)}&file_length=${file.size}&file_type=${encodeURIComponent(file.mimetype)}&access_token=${inbox.accessToken}`,
      { method: 'POST' },
    );
    const sessionData = await sessionRes.json();
    if (sessionData.error) {
      console.error(
        '[Chat] uploadTemplateMedia session error:',
        JSON.stringify(sessionData.error),
      );
      throw new Error(
        sessionData.error.error_user_msg ||
          sessionData.error.message ||
          'Failed to create upload session',
      );
    }

    const uploadSessionId = sessionData.id; // "upload:SESSION_ID"

    // Step 2: Upload the file binary
    const uploadRes = await fetch(
      `https://graph.facebook.com/v21.0/${uploadSessionId}`,
      {
        method: 'POST',
        headers: {
          Authorization: `OAuth ${inbox.accessToken}`,
          file_offset: '0',
          'Content-Type': file.mimetype,
        },
        body: new Uint8Array(file.buffer),
      },
    );
    const uploadData = await uploadRes.json();
    if (uploadData.error) {
      console.error(
        '[Chat] uploadTemplateMedia upload error:',
        JSON.stringify(uploadData.error),
      );
      throw new Error(
        uploadData.error.error_user_msg ||
          uploadData.error.message ||
          'Failed to upload file',
      );
    }
    if (!uploadData.h) {
      console.error(
        '[Chat] uploadTemplateMedia: no handle returned:',
        JSON.stringify(uploadData),
      );
      throw new Error(
        'Meta no devolvió un handle para la imagen. Verifica el formato (JPG/PNG) y el tamaño.',
      );
    }

    return { handle: uploadData.h };
  }

  // === WHATSAPP SYNC PHONE NUMBER ===

  async syncWhatsAppPhoneNumber(inboxId: string): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.wabaId || !inbox.accessToken)
      throw new Error('WABA ID or access token not configured');

    // Fetch phone numbers from WABA
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating&access_token=${inbox.accessToken}`,
    );
    const data = await res.json();

    if (data.error)
      throw new Error(data.error.message || 'Failed to fetch phone numbers');

    const phones = data.data || [];
    if (phones.length === 0)
      throw new Error('No hay números de teléfono asociados a esta WABA');

    // Use first phone number (or match existing if possible)
    const phone =
      inbox.phoneNumberId &&
      phones.find((p: any) => p.id === inbox.phoneNumberId)
        ? phones.find((p: any) => p.id === inbox.phoneNumberId)
        : phones[0];

    // Update inbox with correct phone number data
    inbox.phoneNumberId = phone.id;
    inbox.channelName = phone.display_phone_number || inbox.channelName;
    await this.inboxRepo.save(inbox);

    return {
      phoneNumberId: phone.id,
      displayPhoneNumber: phone.display_phone_number,
      verifiedName: phone.verified_name,
      qualityRating: phone.quality_rating,
      totalPhoneNumbers: phones.length,
    };
  }

  async registerWhatsAppPhoneNumber(
    inboxId: string,
    pin: string,
  ): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.phoneNumberId || !inbox.accessToken)
      throw new Error('Phone Number ID or access token not configured');

    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/register`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${inbox.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          pin,
        }),
      },
    );
    const data = await res.json();

    if (data.error)
      throw new Error(data.error.message || 'Failed to register phone number');

    // Update inbox status
    inbox.status = 'connected';
    await this.inboxRepo.save(inbox);

    return { success: true, ...data };
  }

  // === WHATSAPP BUSINESS PROFILE UPDATE ===

  async updateWhatsAppBusinessProfile(
    inboxId: string,
    profileData: {
      about?: string;
      description?: string;
      address?: string;
      email?: string;
      websites?: string[];
      vertical?: string;
      profile_picture_handle?: string;
    },
  ): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.phoneNumberId || !inbox.accessToken)
      throw new Error('Inbox not configured');

    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/whatsapp_business_profile`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${inbox.accessToken}`,
        },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...profileData }),
      },
    );
    const data = await res.json();
    if (data.error) {
      // Loguear el error completo de Meta para diagnóstico (el mensaje genérico
      // "An unknown error occurred" ocultaba la causa real).
      console.error(
        '[Chat] updateWhatsAppBusinessProfile Meta error:',
        JSON.stringify(data.error),
      );
      const err = data.error;
      const detail =
        err.error_user_msg ||
        err.message ||
        err.error_data?.details ||
        'Failed to update business profile';
      const code = err.code
        ? ` (código ${err.code}${err.error_subcode ? '/' + err.error_subcode : ''})`
        : '';
      throw new Error(`${detail}${code}`);
    }
    return data;
  }

  async uploadWhatsAppProfilePicture(
    inboxId: string,
    file: {
      buffer: Buffer;
      originalname: string;
      mimetype: string;
      size: number;
    },
  ): Promise<{ handle: string }> {
    // Same as template media upload — reuse the resumable upload API to get a handle
    return this.uploadTemplateMedia(inboxId, file);
  }

  // === WHATSAPP ACCOUNT STATUS ===

  async getWhatsAppAccountStatus(inboxId: string): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.accessToken) return { error: 'No access token configured' };

    const result: any = {
      phoneNumberId: inbox.phoneNumberId,
      wabaId: inbox.wabaId,
    };

    // Fetch phone number details (quality, status, name, messaging limits)
    if (inbox.phoneNumberId) {
      try {
        const fields =
          'verified_name,display_phone_number,quality_rating,status,name_status,code_verification_status,platform_type,throughput,last_onboarded_time,is_official_business_account,account_mode,messaging_limit_tier';
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}?fields=${fields}&access_token=${inbox.accessToken}`,
        );
        const data = await res.json();
        result.phoneNumber = data;
      } catch (err) {
        console.error('[WA Status] Failed to fetch phone number info:', err);
        result.phoneNumber = { error: 'Failed to fetch' };
      }

      // Fetch business profile (about, address, description, email, profile picture, etc.)
      try {
        const profileFields =
          'about,address,description,email,profile_picture_url,websites,vertical';
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/whatsapp_business_profile?fields=${profileFields}&access_token=${inbox.accessToken}`,
        );
        const data = await res.json();
        result.businessProfile = data.data?.[0] || null;
      } catch (err) {
        console.error('[WA Status] Failed to fetch business profile:', err);
        result.businessProfile = null;
      }
    }

    // Fetch WABA info (name, currency, payment method, etc.)
    if (inbox.wabaId) {
      try {
        const wabaFields =
          'name,currency,message_template_namespace,account_review_status,business_verification_status,ownership_type';
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${inbox.wabaId}?fields=${wabaFields}&access_token=${inbox.accessToken}`,
        );
        const data = await res.json();
        result.waba = data;
      } catch (err) {
        console.error('[WA Status] Failed to fetch WABA info:', err);
        result.waba = { error: 'Failed to fetch' };
      }
    }

    return result;
  }

  // === TEMPLATES ===

  async getWhatsAppTemplates(inboxId: string): Promise<any[]> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.wabaId || !inbox.accessToken) return [];

    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates?fields=id,name,language,status,category,components,quality_score,rejected_reason,message_send_ttl_seconds&limit=250&access_token=${inbox.accessToken}`,
      );
      const data = await res.json();
      return data.data || [];
    } catch (err) {
      console.error('[Templates] Failed to fetch:', err);
      return [];
    }
  }

  /**
   * Resuelve el código de idioma REAL con el que una plantilla está aprobada en
   * Meta. Meta rechaza el envío con #132001 ("Template name does not exist in the
   * translation") cuando el language.code enviado no coincide EXACTAMENTE con el
   * de la traducción aprobada (p. ej. se envía "es" pero la plantilla está en
   * "es_CO"). Este helper consulta las plantillas del WABA y devuelve:
   *   1. El idioma preferido si existe una traducción con ese código exacto.
   *   2. Una variante que comparte la base (es -> es_CO, o es_CO -> es).
   *   3. La única traducción aprobada si solo hay una.
   *   4. El idioma preferido tal cual (fallback) si no se pudo resolver.
   */
  private async resolveTemplateLanguage(
    inbox: Inbox,
    templateName: string,
    preferredLanguage: string,
  ): Promise<string> {
    return (await this.resolveTemplate(inbox, templateName, preferredLanguage))
      .language;
  }
  /**
   * Resuelve el idioma REAL de la plantilla en Meta (evita #132001 cuando el
   * idioma pedido no coincide con la traducción aprobada, es vs es_CO) y devuelve
   * los componentes de esa traducción, si se pudieron leer.
   */
  private async resolveTemplate(
    inbox: Inbox,
    templateName: string,
    preferredLanguage: string,
  ): Promise<{ language: string; components?: any[]; category?: string }> {
    const preferred = (preferredLanguage || '').trim();
    if (!inbox.wabaId || !inbox.accessToken) return { language: preferred || 'es' };
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates?fields=name,language,status,category,components&name=${encodeURIComponent(templateName)}&limit=50&access_token=${inbox.accessToken}`,
      );
      const data = await res.json();
      const all: any[] = Array.isArray(data.data) ? data.data : [];
      // Solo las traducciones de ESTA plantilla (por nombre exacto).
      const translations = all.filter((t) => t?.name === templateName);
      if (translations.length === 0) return { language: preferred || 'es' };
      const langs: string[] = translations.map((t) => String(t.language));
      const base = (preferred || 'es').split(/[_-]/)[0].toLowerCase();
      // 1) Coincidencia exacta. 2) Misma base de idioma (es <-> es_CO, es_MX...).
      // 3) Única traducción disponible. 4) Fallback: lo pedido (Meta decidirá).
      const language =
        (preferred && langs.includes(preferred) && preferred) ||
        langs.find((l) => l.split(/[_-]/)[0].toLowerCase() === base) ||
        (langs.length === 1 && langs[0]) ||
        preferred ||
        langs[0] ||
        'es';
      const match = translations.find((t) => String(t.language) === language);
      return {
        language,
        components: match?.components,
        category: match?.category,
      };
    } catch (err) {
      console.warn(
        '[Templates] resolveTemplateLanguage failed:',
        (err as any)?.message || err,
      );
      return { language: preferred || 'es' };
    }
  }
  /**
   * Verifica contra Meta que un Flow esté en estado PUBLISHED. Devuelve el
   * estado real (PUBLISHED | DRAFT | DEPRECATED | ...) o null si no se pudo
   * consultar. Se usa para PRE-VALIDAR botones FLOW antes de crear la plantilla
   * y así evitar intentos fallidos de creación (Meta penaliza el abuso).
   */
  private async getFlowStatus(
    inbox: Inbox,
    flowId: string,
  ): Promise<string | null> {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${flowId}?fields=status&access_token=${inbox.accessToken}`,
      );
      const data = await res.json();
      if (data?.error) {
        console.warn(
          '[Templates] No se pudo consultar el estado del Flow:',
          JSON.stringify(data.error),
        );
        return null;
      }
      return data?.status ? String(data.status).toUpperCase() : null;
    } catch (err: any) {
      console.warn('[Templates] getFlowStatus error:', err?.message || err);
      return null;
    }
  }

  async createWhatsAppTemplate(
    inboxId: string,
    templateData: {
      name: string;
      category: string;
      language: string;
      components: any[];
    },
  ): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.wabaId || !inbox.accessToken)
      throw new Error('Inbox not configured for WhatsApp');

    // PRE-VALIDACIÓN de botones FLOW (encuestas): Meta exige que el Flow esté
    // PUBLISHED, de lo contrario rechaza la plantilla ("Debe publicarse el flujo
    // asociado con el botón"). Verificamos ANTES de llamar al endpoint de
    // creación para no acumular intentos fallidos.
    const flowButtons: Array<{ id: string }> = [];
    for (const comp of templateData.components || []) {
      if (comp?.type === 'BUTTONS' && Array.isArray(comp.buttons)) {
        for (const b of comp.buttons) {
          if (String(b?.type).toUpperCase() === 'FLOW' && b?.flow_id) {
            flowButtons.push({ id: String(b.flow_id) });
          }
        }
      }
    }
    for (const fb of flowButtons) {
      const status = await this.getFlowStatus(inbox, fb.id);
      if (status !== 'PUBLISHED') {
        throw new BadRequestException(
          status
            ? `La encuesta asociada al botón no está publicada en WhatsApp (estado: ${status}). Publícala antes de crear la plantilla.`
            : 'No se pudo verificar el estado de la encuesta asociada al botón. Asegúrate de que esté publicada en WhatsApp e inténtalo de nuevo.',
        );
      }
    }

    // Ensure example values exist for components with variables (fallback if frontend didn't provide them)
    const components = templateData.components.map((comp: any) => {
      if (comp.type === 'BODY' && comp.text && !comp.example) {
        const vars = comp.text.match(/\{\{\d+\}\}/g);
        if (vars && vars.length > 0) {
          comp.example = {
            body_text: [vars.map((_: string, i: number) => `ejemplo_${i + 1}`)],
          };
        }
      }
      if (
        comp.type === 'HEADER' &&
        comp.format === 'TEXT' &&
        comp.text &&
        !comp.example
      ) {
        const vars = comp.text.match(/\{\{\d+\}\}/g);
        if (vars && vars.length > 0) {
          comp.example = {
            header_text: vars.map((_: string, i: number) => `ejemplo_${i + 1}`),
          };
        }
      }
      // Normaliza los botones FLOW (encuestas) para enviar a Meta SOLO los
      // campos válidos. Un `icon` o `navigate_screen` vacío provoca el error
      // genérico "Invalid parameter" (#100), por eso se omiten si no tienen
      // valor. Se fuerza flow_action: "navigate".
      if (comp.type === 'BUTTONS' && Array.isArray(comp.buttons)) {
        comp.buttons = comp.buttons.map((btn: any) => {
          if (String(btn?.type).toUpperCase() !== 'FLOW') return btn;
          const flowBtn: any = {
            type: 'FLOW',
            text: String(btn.text || '').trim(),
            flow_id: String(btn.flow_id || '').trim(),
            flow_action: 'navigate',
          };
          const screen = String(btn.navigate_screen || '').trim();
          if (screen) flowBtn.navigate_screen = screen;
          const icon = String(btn.icon || '')
            .trim()
            .toUpperCase();
          if (['DOCUMENT', 'PROMOTION', 'REVIEW'].includes(icon))
            flowBtn.icon = icon;
          return flowBtn;
        });
      }
      return comp;
    });

    const payload = { ...templateData, components };
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${inbox.accessToken}`,
        },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json();
    if (data.error) {
      // Meta devuelve "Invalid parameter" como mensaje genérico; el detalle real
      // viene en error_user_msg / error_data.details / error_subcode. Lo
      // registramos completo y lo propagamos para poder diagnosticar.
      const err = data.error;
      console.error(
        '[Templates] Meta rejected template creation:',
        JSON.stringify(err),
      );
      console.error('[Templates] Payload sent:', JSON.stringify(payload));
      const detail =
        err.error_user_msg ||
        err.error_data?.details ||
        err.error_user_title ||
        err.message ||
        'Failed to create template';
      throw new Error(detail);
    }
    return data;
  }

  async updateWhatsAppTemplate(
    inboxId: string,
    templateId: string,
    templateData: { components: any[]; category?: string },
  ): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.accessToken) throw new BadRequestException('El canal no está configurado para WhatsApp');
    if (!/^\d+$/.test(String(templateId))) throw new BadRequestException('Id de plantilla no válido');
    if (!Array.isArray(templateData?.components) || !templateData.components.length) throw new BadRequestException('La plantilla necesita su contenido');
    const res = await fetch(`https://graph.facebook.com/v21.0/${templateId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${inbox.accessToken}`,
      },
      body: JSON.stringify(templateData),
    });
    const data = await res.json();
    // El mensaje de Meta al usuario (límite de ediciones, contenido rechazado…) es el que sirve para corregir.
    if (data.error)
      throw new BadRequestException(data.error.error_user_msg || data.error.message || 'Meta no aceptó la edición de la plantilla');
    return data;
  }
  async deleteWhatsAppTemplate(
    inboxId: string,
    templateName: string,
  ): Promise<any> {
    const inbox = await this.findInboxById(inboxId);
    if (!inbox.wabaId || !inbox.accessToken)
      throw new Error('Inbox not configured');

    const res = await fetch(
      `https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates?name=${encodeURIComponent(templateName)}&access_token=${inbox.accessToken}`,
      { method: 'DELETE' },
    );
    const data = await res.json();
    if (data.error)
      throw new Error(data.error.message || 'Failed to delete template');
    return data;
  }

  /**
   * Descarga una imagen desde una URL pública y la vuelve a subir a la Media API
   * de WhatsApp para obtener un media id. Enviar plantillas con `id` es más
   * confiable que con `link`, porque Meta no siempre puede alcanzar URLs firmadas
   * o protegidas (causa típica del error 131053).
   *
   * Lanza un error descriptivo si la descarga o la subida fallan, para que el
   * llamador pueda exponer el motivo real en lugar de continuar con un link roto.
   */
  private async uploadWhatsAppMediaFromUrl(
    phoneNumberId: string,
    accessToken: string,
    url: string,
  ): Promise<string> {
    // 1) Descargar la imagen desde la URL de origen
    let rawBuffer: Buffer;
    try {
      const imgRes = await fetch(url);
      if (!imgRes.ok) {
        throw new Error(
          `No se pudo descargar la imagen (HTTP ${imgRes.status})`,
        );
      }
      rawBuffer = Buffer.from(await imgRes.arrayBuffer());
      if (rawBuffer.length === 0) {
        throw new Error('La imagen descargada está vacía');
      }
    } catch (err: any) {
      throw new Error(
        `Error al descargar la imagen del header: ${err.message || err}`,
      );
    }

    // 2) Normalizar la imagen a un formato que WhatsApp acepte sin ambigüedad.
    // Meta exige JPG/PNG RGB(A) de 8 bits/canal. Muchas imágenes fallan con 131053
    // por ser PNG de 16 bits, en paleta/escala de grises, o con perfiles de color
    // exóticos (CMYK). Re-codificamos a JPEG aplanando alfa sobre fondo blanco, lo
    // que garantiza RGB 8-bit. También limitamos el tamaño para no exceder límites.
    let imgBuffer: Buffer;
    const contentType = 'image/jpeg';
    const ext = 'jpg';
    try {
      imgBuffer = await sharp(rawBuffer)
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize({
          width: 1600,
          height: 1600,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 85, chromaSubsampling: '4:2:0' })
        .toBuffer();
    } catch (err: any) {
      throw new Error(
        `No se pudo procesar la imagen del header: ${err.message || err}`,
      );
    }
    const boundary = `----FormBoundary${Date.now()}${Math.floor(Math.random() * 1e9)}`;
    const parts: Buffer[] = [];
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="messaging_product"\r\n\r\nwhatsapp\r\n`,
      ),
    );
    // El campo "type" debe ser el MIME real del archivo (p.ej. image/jpeg)
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\n${contentType}\r\n`,
      ),
    );
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="header.${ext}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      ),
    );
    parts.push(imgBuffer);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));

    // 2) Subir a la Media API de WhatsApp
    let uploadData: any;
    try {
      const uploadRes = await fetch(
        `https://graph.facebook.com/v21.0/${phoneNumberId}/media`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: Buffer.concat(parts),
        },
      );
      uploadData = await uploadRes.json();
    } catch (err: any) {
      throw new Error(
        `Error de red al subir la imagen a WhatsApp: ${err.message || err}`,
      );
    }

    if (!uploadData?.id) {
      const metaMsg =
        uploadData?.error?.message ||
        uploadData?.error?.error_data?.details ||
        JSON.stringify(uploadData);
      throw new Error(`WhatsApp rechazó la subida de la imagen: ${metaMsg}`);
    }

    return uploadData.id;
  }

  /**
   * Devuelve el índice del botón de tipo FLOW dentro de la definición de la
   * plantilla, o -1 si no hay. El índice es la posición dentro del array de
   * botones del componente BUTTONS.
   */
  private findFlowButtonIndex(templateComponents?: any[]): number {
    const buttons = (templateComponents || []).find(
      (c: any) => (c?.type || '').toUpperCase() === 'BUTTONS',
    )?.buttons;
    if (!Array.isArray(buttons)) return -1;
    return buttons.findIndex(
      (b: any) => (b?.type || '').toUpperCase() === 'FLOW',
    );
  }

  /**
   * Extrae el flow_id del botón de Flow de la definición de la plantilla.
   */
  private getFlowId(templateComponents?: any[]): string | null {
    const buttons = (templateComponents || []).find(
      (c: any) => (c?.type || '').toUpperCase() === 'BUTTONS',
    )?.buttons;
    const flowBtn = (buttons || []).find(
      (b: any) => (b?.type || '').toUpperCase() === 'FLOW',
    );
    return flowBtn?.flow_id ? String(flowBtn.flow_id) : null;
  }

  async sendTemplateMessage(
    conversationId: string,
    templateName: string,
    languageCode: string,
    components?: any[],
    senderId?: string,
    renderedContent?: string,
    templateComponents?: any[],
    category?: string,
    performedBy?: string,
    skipOptIn = false,
  ): Promise<Message> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
      relations: { inbox: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const inbox = conversation.inbox;
    if (!inbox.accessToken || inbox.channel !== 'whatsapp')
      throw new Error('Inbox not configured for templates');

    // Resolver el idioma REAL de la plantilla en Meta para evitar #132001 cuando
    // el idioma solicitado no coincide con la traducción aprobada (es vs es_CO).
    const resolvedTemplate = await this.resolveTemplate(
      inbox,
      templateName,
      languageCode,
    );
    languageCode = resolvedTemplate.language;

    // Respetar consentimiento (opt-in) del contacto: si tiene el opt-in de
    // WhatsApp desactivado, no se le pueden enviar plantillas. Solo se permiten
    // mensajes libres dentro de la ventana de conversación de 24h (validada en
    // sendMessage).
    //
    // Excepción (skipOptIn): la plantilla de bienvenida al primer mensaje se
    // envía como respuesta inmediata al contacto que ACABA de escribir, por lo
    // que se omite la verificación de opt-in para ese caso puntual.
    if (!skipOptIn && conversation.recordId) {
      const record = await this.clientRecordRepo.findOne({
        where: { id: conversation.recordId },
      });
      if (record && record.optInWhatsapp === false) {
        throw new BadRequestException(
          'El contacto tiene desactivado el opt-in de WhatsApp. No se pueden enviar plantillas; solo mensajes dentro de la ventana de conversación de 24 horas.',
        );
      }
    }

    // Consumir créditos según categoría de plantilla
    const categoryLower = (category || 'utility').toLowerCase();
    const actionMap: Record<string, string> = {
      utility: 'whatsapp_utility',
      marketing: 'whatsapp_marketing',
      authentication: 'whatsapp_authentication',
    };
    const billingAction = actionMap[categoryLower] || 'whatsapp_utility';

    let templateCreditsCost = 0;
    try {
      const cost = await this.billingService.getEffectiveActionCost(
        inbox.tenantId,
        billingAction,
      );
      templateCreditsCost = cost ?? 0;
      await this.billingService.consumeByAction(
        inbox.tenantId,
        billingAction,
        conversationId,
        performedBy,
      );
    } catch (err) {
      throw new BadRequestException(
        err.message?.includes('insuficientes')
          ? 'Créditos insuficientes para enviar esta plantilla. Recarga tu saldo para continuar.'
          : `No se pudo enviar la plantilla: ${err.message}`,
      );
    }

    // Send template via WhatsApp Cloud API
    const messageBody: any = {
      messaging_product: 'whatsapp',
      ...(await this.resolveWhatsAppRecipient(conversation)),
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
      },
    };

    // Motivo de fallo (subida de media o envío). Si se puebla, no se llama a Meta.
    let sendError: string | null = null;

    // Plantillas de autenticación: el botón "Copiar código" exige el mismo código
    // del cuerpo; sin él Meta responde 131008. Se usa la definición de Meta (ya
    // leída al resolver el idioma) y, si no, la que envió el llamador.
    components = withOtpButtonComponents(
      resolvedTemplate.components || templateComponents,
      components,
    );

    // Fallback de header media: si la plantilla define un header IMAGE/VIDEO/DOCUMENT
    // pero NO se proveyó su componente en el envío (el agente no subió archivo),
    // WhatsApp rechaza la entrega (p. ej. 131053) porque el header media es
    // obligatorio. En ese caso reutilizamos la imagen de ejemplo (header_handle)
    // de la definición de la plantilla para que la plantilla se pueda entregar.
    try {
      const defHeader = (templateComponents || []).find(
        (c: any) =>
          c?.type === 'HEADER' &&
          ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(c?.format),
      );
      if (defHeader) {
        const providedHeader = (components || []).find(
          (c: any) =>
            c?.type === 'header' &&
            ['image', 'video', 'document'].includes(c?.parameters?.[0]?.type),
        );
        if (!providedHeader) {
          const exampleHandle = defHeader.example?.header_handle?.[0];
          if (exampleHandle) {
            const fmt = defHeader.format.toLowerCase(); // image | video | document
            const headerComp = {
              type: 'header',
              parameters: [{ type: fmt, [fmt]: { link: exampleHandle } }],
            };
            components = [headerComp, ...(components || [])];
          } else {
            sendError = `La plantilla "${templateName}" requiere una imagen en el encabezado y no se proporcionó ninguna. Sube una imagen antes de enviar.`;
          }
        }
      }
    } catch (err) {
      console.error('[Templates] Header fallback error:', err);
    }

    if (!sendError && components && components.length > 0) {
      // Las imágenes de header (carousel y single) se re-suben a la Media API de
      // WhatsApp para obtener un media id fiable. Si alguna subida falla, se marca
      // el mensaje como fallido con el motivo real en lugar de lanzar un 500.
      try {
        if (!inbox.phoneNumberId) {
          throw new Error(
            'La bandeja no tiene un número de WhatsApp configurado',
          );
        }
        const phoneNumberId = inbox.phoneNumberId;
        for (const comp of components) {
          if (comp.type === 'carousel' && comp.cards) {
            for (const card of comp.cards) {
              if (card.components) {
                for (const cardComp of card.components) {
                  if (
                    cardComp.type === 'header' &&
                    cardComp.parameters?.[0]?.type === 'image'
                  ) {
                    const imgParam = cardComp.parameters[0];
                    if (imgParam.image?.link) {
                      const mediaId = await this.uploadWhatsAppMediaFromUrl(
                        phoneNumberId,
                        inbox.accessToken,
                        imgParam.image.link,
                      );
                      imgParam.image = { id: mediaId };
                    }
                  }
                }
              }
            }
          }
          // Also handle single header images
          if (
            comp.type === 'header' &&
            comp.parameters?.[0]?.type === 'image' &&
            comp.parameters[0].image?.link
          ) {
            const mediaId = await this.uploadWhatsAppMediaFromUrl(
              phoneNumberId,
              inbox.accessToken,
              comp.parameters[0].image.link,
            );
            comp.parameters[0].image = { id: mediaId };
          }
        }
      } catch (err: any) {
        console.error('[Templates] Media upload failed:', err);
        sendError =
          err.message || 'No se pudo preparar la imagen de la plantilla';
      }
      messageBody.template.components = components;
    }

    // Botón de WhatsApp Flow: si la definición de la plantilla incluye un botón
    // tipo FLOW, Meta exige enviar su componente runtime con un flow_token (de lo
    // contrario rechaza con #131009 "Parameter value is not valid"). Generamos el
    // token, registramos la submission (para vincular las respuestas al contacto)
    // e inyectamos el componente del botón.
    if (!sendError) {
      try {
        const flowButtonIndex = this.findFlowButtonIndex(templateComponents);
        if (flowButtonIndex !== -1) {
          const flowToken = `flw_${crypto.randomBytes(16).toString('hex')}`;
          const existing = messageBody.template.components || [];
          const alreadyHasFlowButton = existing.some(
            (c: any) => c?.type === 'button' && c?.sub_type === 'flow',
          );
          if (!alreadyHasFlowButton) {
            existing.push({
              type: 'button',
              sub_type: 'flow',
              index: String(flowButtonIndex),
              parameters: [
                { type: 'action', action: { flow_token: flowToken } },
              ],
            });
            messageBody.template.components = existing;
          }

          // Registrar la submission para correlacionar las respuestas del Flow.
          await this.flowSubmissionsService
            .startSubmission({
              tenantId: inbox.tenantId,
              flowToken,
              inboxId: inbox.id,
              recordId: conversation.recordId ?? null,
              conversationId: conversation.id,
              contactIdentifier: conversation.contactId ?? null,
              metaFlowId: this.getFlowId(templateComponents),
            })
            .catch((err) =>
              console.warn(
                '[Templates] No se pudo registrar la submission del Flow:',
                err.message,
              ),
            );
        }
      } catch (err: any) {
        console.error('[Templates] Flow button injection error:', err);
      }
    }

    let data: any = null;
    let externalId: string | null = null;

    // Solo se llama a Meta si la preparación de la media no falló
    if (!sendError) {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${inbox.accessToken}`,
          },
          body: JSON.stringify(
            withMessagingAccount(messageBody, inbox.messagingAccountId),
          ),
        },
      );
      data = await res.json();
      externalId = data.messages?.[0]?.id || null;

      if (!externalId) {
        console.error('[Templates] Send failed:', JSON.stringify(data));
        console.error(
          '[Templates] Payload sent:',
          JSON.stringify(messageBody, null, 2),
        );
        sendError =
          data.error?.message ||
          data.error?.error_data?.details ||
          'Error desconocido al enviar plantilla';
      }
    }

    // Save message with rendered content
    const displayContent = renderedContent || `[Plantilla: ${templateName}]`;
    const message = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType: 'template',
      templateName,
      content: displayContent,
      mediaUrl: templateComponents
        ? JSON.stringify({
            name: templateName,
            language: languageCode,
            components: templateComponents,
          })
        : null,
      externalId,
      senderId: senderId || null,
      status: externalId ? 'sent' : 'failed',
      creditsCost: templateCreditsCost,
    });
    const saved = await this.messageRepo.save(message);

    // If send failed, create a system note with the error details
    if (!externalId && sendError) {
      await this.createSystemNote(
        conversationId,
        `⚠️ Error al enviar plantilla "${templateName}": ${sendError}`,
        inbox.tenantId,
      );
    }

    conversation.lastMessage = `📋 ${templateName}`;
    conversation.lastMessageAt = new Date();
    await this.conversationRepo.save(conversation);

    return saved;
  }

  /**
   * Envía una plantilla de WhatsApp a un teléfono (API pública). Si el teléfono
   * no está en contactos crea el contacto (con `name` si se envió; si no, el
   * nombre del perfil de WhatsApp se completa cuando el contacto escribe) y su
   * conversación en la bandeja. Arma los components de Meta a partir de la
   * definición aprobada de la plantilla y de las variables recibidas.
   */
  async sendTemplateToPhone(params: {
    tenantId: string;
    inboxId: string;
    phone: string;
    name?: string;
    templateName: string;
    languageCode?: string;
    variables?: string[] | Record<string, string>;
    header?: string;
    buttons?: string[];
    performedBy?: string;
  }): Promise<{
    message: Message;
    conversationId: string;
    recordId: string;
    contactCreated: boolean;
  }> {
    const inbox = await this.inboxRepo.findOne({
      where: { id: params.inboxId },
    });
    if (!inbox || inbox.tenantId !== params.tenantId)
      throw new NotFoundException('Bandeja no encontrada');
    if (inbox.channel !== 'whatsapp' || !inbox.accessToken)
      throw new BadRequestException(
        'La bandeja no es un canal de WhatsApp conectado',
      );
    const phone = params.phone.replace(/\D/g, '');
    // Validar la plantilla ANTES de crear contacto/conversación.
    const resolved = await this.resolveTemplate(
      inbox,
      params.templateName,
      params.languageCode || 'es',
    );
    if (!resolved.components)
      throw new BadRequestException(
        `No se encontró la plantilla "${params.templateName}" en Meta`,
      );
    const { components, renderedContent } = this.buildTemplateComponents(
      resolved.components,
      params,
    );
    const existing = await this.findRecordByPhoneFlexible(
      phone,
      params.tenantId,
    );
    const record = await this.findOrCreateRecordByPhone(
      phone,
      params.tenantId,
      existing ? undefined : params.name?.trim() || undefined,
      inbox.id,
      null,
      phone,
    );
    const conversation = await this.findOrCreateConversationForRecord(
      inbox.id,
      record.id,
    );
    const message = await this.sendTemplateMessage(
      conversation.id,
      params.templateName,
      resolved.language,
      components,
      undefined,
      renderedContent,
      resolved.components,
      resolved.category,
      params.performedBy,
    );
    if (message.status === 'failed') {
      const note = await this.messageRepo.findOne({
        where: { conversationId: conversation.id, messageType: 'system' },
        order: { createdAt: 'DESC' },
      });
      throw new BadRequestException(
        note?.content ||
          `No se pudo enviar la plantilla "${params.templateName}"`,
      );
    }
    return {
      message,
      conversationId: conversation.id,
      recordId: record.id,
      contactCreated: !existing,
    };
  }

  /**
   * Convierte las variables recibidas por la API en los `components` de la
   * Cloud API de Meta, validando contra la definición de la plantilla.
   * `variables` array = parámetros posicionales ({{1}}, {{2}}...); objeto =
   * parámetros con nombre ({{nombre}}). `header`: texto de la variable del
   * encabezado, o URL si el encabezado es imagen/video/documento.
   * `buttons`: valor de la variable de cada botón URL, en orden.
   */
  private buildTemplateComponents(
    def: any[],
    input: {
      variables?: string[] | Record<string, string>;
      header?: string;
      buttons?: string[];
    },
  ): { components: any[]; renderedContent: string } {
    const upper = (v: any) => String(v || '').toUpperCase();
    const components: any[] = [];
    const vars = input.variables;
    let rendered = '';

    const bodyDef = def.find((c) => upper(c?.type) === 'BODY');
    if (bodyDef) {
      const text: string = bodyDef.text || '';
      const found: string[] = (text.match(/\{\{\s*([^}\s]+)\s*\}\}/g) || []).map(
        (m) => m.replace(/[{}\s]/g, ''),
      );
      const unique = [...new Set(found)];
      const isNamed = unique.some((n) => !/^\d+$/.test(n));
      const values: Record<string, string> = {};
      if (unique.length) {
        if (isNamed) {
          if (!vars || Array.isArray(vars))
            throw new BadRequestException(
              `La plantilla usa variables con nombre; envía "variables" como objeto con: ${unique.join(', ')}`,
            );
          const obj = vars as Record<string, string>;
          const missing = unique.filter((n) => obj[n] == null);
          if (missing.length)
            throw new BadRequestException(
              `Faltan variables: ${missing.join(', ')}`,
            );
          unique.forEach((n) => (values[n] = String(obj[n])));
        } else {
          const list = Array.isArray(vars)
            ? vars
            : vars
              ? unique.map((n) => (vars as Record<string, string>)[n])
              : [];
          if (list.length < unique.length || list.some((v) => v == null))
            throw new BadRequestException(
              `La plantilla requiere ${unique.length} variable(s) en "variables"`,
            );
          unique.forEach((n, i) => (values[n] = String(list[i])));
        }
        components.push({
          type: 'body',
          parameters: unique.map((n) => ({
            type: 'text',
            ...(isNamed ? { parameter_name: n } : {}),
            text: values[n],
          })),
        });
      }
      rendered = text.replace(
        /\{\{\s*([^}\s]+)\s*\}\}/g,
        (m, n) => values[n] ?? m,
      );
    }

    const headerDef = def.find((c) => upper(c?.type) === 'HEADER');
    if (headerDef) {
      const fmt = upper(headerDef.format);
      if (fmt === 'TEXT' && /\{\{/.test(headerDef.text || '')) {
        if (!input.header)
          throw new BadRequestException(
            'La plantilla requiere "header" (variable del encabezado)',
          );
        components.push({
          type: 'header',
          parameters: [{ type: 'text', text: String(input.header) }],
        });
        rendered = `${String(headerDef.text).replace(/\{\{[^}]+\}\}/, String(input.header))}\n${rendered}`;
      } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(fmt) && input.header) {
        const kind = fmt.toLowerCase();
        components.push({
          type: 'header',
          parameters: [{ type: kind, [kind]: { link: String(input.header) } }],
        });
      }
    }

    const buttonsDef: any[] =
      def.find((c) => upper(c?.type) === 'BUTTONS')?.buttons || [];
    let urlIdx = 0;
    buttonsDef.forEach((b, index) => {
      if (upper(b?.type) === 'URL' && /\{\{/.test(b?.url || '')) {
        const value = input.buttons?.[urlIdx++];
        if (value == null)
          throw new BadRequestException(
            `La plantilla requiere un valor en "buttons" para el botón "${b.text || index}"`,
          );
        components.push({
          type: 'button',
          sub_type: 'url',
          index: String(index),
          parameters: [{ type: 'text', text: String(value) }],
        });
      }
    });

    return { components, renderedContent: rendered };
  }

  // === LABELS ===

  async getLabels(tenantId: string): Promise<Label[]> {
    return this.labelRepo.find({
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });
  }

  async createLabel(data: {
    tenantId: string;
    slug: string;
    label: string;
    description?: string;
    color?: string;
    showInSidebar?: boolean;
  }): Promise<Label> {
    const label = this.labelRepo.create({
      tenantId: data.tenantId,
      slug: data.slug,
      label: data.label,
      description: data.description || null,
      color: data.color || '#6b7280',
      showInSidebar: data.showInSidebar ?? false,
    });
    return this.labelRepo.save(label);
  }

  async updateLabel(
    id: string,
    data: Partial<{
      label: string;
      description: string;
      color: string;
      showInSidebar: boolean;
    }>,
  ): Promise<Label> {
    const label = await this.labelRepo.findOne({ where: { id } });
    if (!label) throw new NotFoundException('Label not found');
    Object.assign(label, data);
    return this.labelRepo.save(label);
  }

  async deleteLabel(id: string): Promise<void> {
    await this.labelRepo.delete(id);
  }

  async toggleConversationLabel(
    conversationId: string,
    labelId: string,
    action: 'add' | 'remove',
    userId?: string,
    userName?: string,
  ): Promise<{ labelIds: string[] }> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const label = await this.labelRepo.findOne({ where: { id: labelId } });
    if (!label) throw new NotFoundException('Label not found');

    let labelIds = conversation.labelIds || [];

    if (action === 'add') {
      if (!labelIds.includes(labelId)) labelIds.push(labelId);
    } else {
      labelIds = labelIds.filter((id) => id !== labelId);
    }

    conversation.labelIds = labelIds;
    await this.conversationRepo.save(conversation);

    // Create a system note in the chat
    const actionText = action === 'add' ? 'agregó' : 'quitó';
    const noteContent = `${userName || 'Un agente'} ${actionText} ${label.label}`;

    const message = this.messageRepo.create({
      conversationId,
      direction: 'outbound',
      messageType: 'system',
      content: noteContent,
      senderId: userId || null,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    return { labelIds };
  }

  // === CHAT WIDGET ===

  async getOrCreateChatWidgetSession(
    inbox: Inbox,
    visitorId?: string,
    name?: string,
    email?: string,
    attribution?: Record<string, string>,
  ): Promise<{ conversationId: string; messages: any[] }> {
    const contactId = visitorId || `visitor_${Date.now()}`;

    // Find existing conversation
    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId },
    });

    let isNewConversation = false;

    if (!conversation) {
      isNewConversation = true;
      conversation = this.conversationRepo.create({
        inboxId: inbox.id,
        contactId,
        contactName: name || 'Visitante',
        status: 'open',
      });
      conversation = await this.conversationRepo.save(conversation);

      // Link to client record
      const record = await this.findOrCreateRecordForWidget(
        inbox.tenantId,
        contactId,
        name,
        email,
      );
      conversation.recordId = record.id;
      await this.conversationRepo.save(conversation);

      // Emit conversation update to agents
      this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

      // Track ad attribution from URL params
      if (attribution && conversation.recordId) {
        if (hasAttributionData(attribution)) {
          this.conversionsService
            .trackFromUrlParams(inbox.tenantId, attribution, {
              recordId: conversation.recordId,
              referrer: attribution.referrer,
              landingPage: attribution.landingPage,
              sessionId: `chat_${conversation.id}`,
            })
            .then((adEvent) => {
              if (adEvent) {
                // Mark conversation with ad tracking
                conversation!.hasAdTracking = true;
                conversation!.adPlatform = adEvent.platform;
                this.conversationRepo.save(conversation!).catch(() => {});
                // El contacto ya se actualiza dentro de trackFromUrlParams -> trackEvent
                // (se pasa recordId), así que no se repite el UPDATE aquí.
              }
            })
            .catch((err) => {
              console.warn(
                '[ChatWidget] Failed to track attribution:',
                err?.message || err,
              );
            });
        }
      }
    }

    // Load recent messages
    const messages = await this.messageRepo.find({
      where: { conversationId: conversation.id },
      order: { createdAt: 'ASC' },
      take: 50,
    });

    return {
      conversationId: conversation.id,
      messages: messages.map((m) => ({
        id: m.id,
        content: m.content,
        direction: m.direction === 'inbound' ? 'in' : 'out',
        createdAt: m.createdAt,
      })),
    };
  }

  async createChatWidgetMessage(
    inbox: Inbox,
    conversationId: string,
    visitorId: string,
    content: string,
  ): Promise<{
    id: string;
    content: string;
    direction: string;
    createdAt: Date;
  }> {
    const conversation = await this.conversationRepo.findOne({
      where: { id: conversationId, inboxId: inbox.id },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    // Save the inbound message
    const message = this.messageRepo.create({
      conversationId,
      direction: 'inbound',
      messageType: 'text',
      content,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    // Update conversation
    conversation.lastMessage = content;
    conversation.lastMessageAt = new Date();
    conversation.unreadCount = (conversation.unreadCount || 0) + 1;
    await this.conversationRepo.save(conversation);

    // Automatizaciones por palabra clave (si la conversación tiene contacto vinculado)
    if (conversation.recordId && content) {
      await this.runInboxAutomations(inbox, conversation, content).catch(
        (err) =>
          console.warn(
            '[Webhook] Automations (chat) failed:',
            err?.message || err,
          ),
      );
    }

    // Emit to agents via main gateway
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversationId, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    // Trigger bot auto-reply if configured
    this.scheduleBotReply(inbox, conversation, content).catch(() => {});

    return {
      id: message.id,
      content: message.content!,
      direction: 'in',
      createdAt: message.createdAt,
    };
  }

  private async findOrCreateRecordForWidget(
    tenantId: string,
    visitorId: string,
    name?: string,
    email?: string,
  ): Promise<ClientRecord> {
    // Try to find by visitorId in customData
    let record = await this.clientRecordRepo
      .createQueryBuilder('client')
      .where('client.tenant_id = :tenantId', { tenantId })
      .andWhere("client.custom_data ->> 'chatVisitorId' = :visitorId", {
        visitorId,
      })
      .getOne();

    if (!record && email) {
      record = await this.clientRecordRepo.findOne({
        where: { tenantId, email },
      });
    }

    if (!record) {
      const nameParts = (name || 'Visitante').split(' ');
      record = this.clientRecordRepo.create({
        tenantId,
        firstName: nameParts[0] || null,
        lastName: nameParts.slice(1).join(' ') || null,
        email: email || null,
        status: 'active',
        channelSource: 'chat',
        lastContactAt: new Date(),
        customData: { chatVisitorId: visitorId },
      } as Partial<ClientRecord>);
      record = await this.clientRecordRepo.save(record);
    }

    return record;
  }

  // === EVOLUTION API (Chat Genérico) ===

  /**
   * Procesa un mensaje entrante de Evolution API.
   * Crea o actualiza la conversación y guarda el mensaje.
   */
  async handleEvolutionInboundMessage(
    inboxId: string,
    data: {
      contactPhone: string;
      contactName: string;
      messageType: string;
      content: string | null;
      mediaUrl: string | null;
      mediaMimeType: string | null;
      externalId: string | null;
      replyToExternalId: string | null;
    },
  ): Promise<void> {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    if (!inbox) {
      console.warn(`[Evolution Webhook] No inbox found: ${inboxId}`);
      return;
    }

    const {
      contactPhone,
      contactName,
      messageType,
      content,
      mediaUrl,
      mediaMimeType,
      externalId,
      replyToExternalId,
    } = data;

    // Buscar o crear conversación
    let conversation = await this.conversationRepo.findOne({
      where: { inboxId: inbox.id, contactId: contactPhone },
    });

    if (!conversation) {
      conversation = this.conversationRepo.create({
        inboxId: inbox.id,
        contactId: contactPhone,
        contactName,
        status: 'open',
      });
      conversation = await this.conversationRepo.save(conversation);
    }

    // Guardar media en storage si viene como base64 data URL
    let storedMediaUrl = mediaUrl;
    if (mediaUrl && mediaUrl.startsWith('data:')) {
      try {
        const matches = mediaUrl.match(/^data:(.+);base64,(.+)$/);
        if (matches) {
          const mimeType = matches[1];
          const base64Data = matches[2];
          const buffer = Buffer.from(base64Data, 'base64');
          const stored = await this.mediaStorageService.uploadBuffer(buffer, {
            channel: 'evolution',
            tenantId: inbox.tenantId,
            conversationId: conversation.id,
            messageId: externalId || `evo-${Date.now()}`,
            mimeType,
            filename: `media_${Date.now()}`,
          });
          storedMediaUrl = stored?.url || null;
        }
      } catch (err) {
        console.error('[Evolution] Failed to store media:', err);
        storedMediaUrl = null;
      }
    }

    // Guardar mensaje
    const message = this.messageRepo.create({
      conversationId: conversation.id,
      direction: 'inbound',
      messageType,
      content,
      mediaUrl: storedMediaUrl,
      mediaMimeType,
      externalId,
      replyToExternalId,
      status: 'delivered',
    });
    await this.messageRepo.save(message);

    // Actualizar conversación
    conversation.lastMessage = content || `[${messageType}]`;
    conversation.lastMessageAt = new Date();
    conversation.lastMessageSource = null;
    conversation.unreadCount = (conversation.unreadCount || 0) + 1;
    if (contactName && !conversation.contactName)
      conversation.contactName = contactName;

    // Vincular a registro de contacto
    if (!conversation.recordId) {
      const record = await this.findOrCreateRecordByPhone(
        contactPhone,
        inbox.tenantId,
        contactName,
        inbox.id,
      );
      conversation.recordId = record.id;
    } else {
      await this.clientRecordRepo.update(conversation.recordId, {
        lastContactAt: new Date(),
      });
    }

    await this.conversationRepo.save(conversation);

    // Automatizaciones por palabra clave
    if (conversation.recordId && content) {
      await this.runInboxAutomations(inbox, conversation, content).catch(
        (err) =>
          console.warn(
            '[Webhook] Automations (evolution) failed:',
            err?.message || err,
          ),
      );
    }

    // Emitir eventos en tiempo real (adjuntar inbox para mostrar la bandeja sin recargar)
    if (conversation && !conversation.inbox) conversation.inbox = inbox;
    this.chatsGateway.emitNewMessage(inbox.tenantId, conversation.id, message);
    this.chatsGateway.emitConversationUpdate(inbox.tenantId, conversation);

    this.notifyInboundMessage(inbox, conversation, contactPhone, content, messageType);

    // Dispatch webhooks
    const contactRecord = conversation.recordId
      ? await this.clientRecordRepo.findOne({
          where: { id: conversation.recordId },
        })
      : null;
    this.webhooksService
      .dispatch(inbox.tenantId, 'message_created', {
        message,
        conversation: {
          id: conversation.id,
          contactId: conversation.contactId,
          contactName: conversation.contactName,
          status: conversation.status,
          recordId: conversation.recordId,
          inboxId: conversation.inboxId,
          lastMessage: conversation.lastMessage,
          lastMessageAt: conversation.lastMessageAt,
        },
        contact: contactRecord,
        inbox: { id: inbox.id, name: inbox.name, channel: inbox.channel },
      })
      .catch(() => {});

    // Trigger bot auto-reply si hay bot asignado
    this.scheduleBotReply(inbox, conversation, content, {
      messageType,
      mediaUrl: storedMediaUrl,
      mediaMimeType,
    }).catch((err) => {
      console.error('[Evolution Bot Auto-Reply] Failed:', err?.message || err);
    });
  }

  /**
   * Actualiza el status de un mensaje por su externalId.
   */
  async updateMessageStatus(externalId: string, status: string): Promise<void> {
    const message = await this.messageRepo.findOne({ where: { externalId } });
    if (!message) return;
    message.status = status;
    await this.messageRepo.save(message);
  }
}
