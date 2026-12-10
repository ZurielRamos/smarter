
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import {
  ConversationFlow,
  FlowAction,
  FlowEdge,
  FlowNode,
  FlowNodeType,
  FlowButton,
  FlowButtonType,
  FlowHeaderType,
  FlowConditionBranch,
  FlowConditionOperator,
  FlowConditionRule,
  FlowConditionSource,
  FlowTrigger,
  FlowTriggers,
  FlowNodeData,
  FlowAiExtra,
  FlowAgentCollect,
  FlowAiGenerateConfig,
  FlowAiGenerateField,
  FlowTimeUnit,
  FlowTimeoutConfig,
  FlowTimeoutReminder,
  FlowNoMatch,
  FlowAgentConfig,
  FlowInputTransform,
  FlowInputValidation,
  FlowMediaKind,
  FlowHttpConfig,
} from './conversation-flow.entity';
import { MediaStorageService } from '../media/media-storage.service';
import { CustomField } from '../records/custom-field.entity';
import { Bot } from '../bots/bot.entity';
import {
  MAX_REMINDERS,
  MAX_TEMPLATE_PARAMS,
  TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS,
  TIME_UNITS,
  durationMs,
} from './flow-timeout.util';
import {
  MAX_BUTTON_KEYWORDS,
  MAX_KEYWORD_LENGTH,
  MAX_NO_MATCH_RETRIES,
} from './flow-reply-match.util';
import {
  AGENT_MAX_COLLECT,
  AGENT_MAX_OUTCOMES,
  AGENT_MAX_TURNS,
} from './flow-agent.util';
import {
  CONDITION_OPERATORS,
  CONDITION_SOURCES,
  REGEX_MAX_PATTERN,
  isValidRegex,
} from './flow-conditions.util';
import {
  AdReferralInfo,
  EMPTY_TRIGGERS,
  MAX_AUDIENCE_RULES,
  TemplateReplyInfo,
  inSchedule,
  matchAdClick,
  matchKeyword,
  matchTemplateReply,
  normalizeTriggers,
} from './flow-triggers.util';
import { FlowStartsService } from './flow-starts.service';
import { Campaign } from '../campaigns/campaign.entity';

/** Lo que pasó en la conversación y puede iniciar un flujo. */
export type FlowTriggerEvent =
  | { kind: 'keyword'; text: string; viaAudio?: boolean }
  | { kind: 'new_conversation' }
  | { kind: 'template_reply'; reply: TemplateReplyInfo }
  | { kind: 'ad_click'; ad: AdReferralInfo };

/** Un flujo cuyo disparador coincide, con las variables de entrada que aporta. */
export interface FlowTriggerCandidate {
  flow: ConversationFlow;
  triggers: FlowTriggers;
  trigger: FlowTrigger;
  variables: Record<string, string>;
}
import {
  CONTACT_SYSTEM_FIELDS,
  FLOW_SPECIAL_VARIABLES,
  VALIDATION_FLOW_VARIABLES,
  VARIABLE_KEY_RE,
  WRITABLE_CONTACT_KEYS,
  ACTION_ONLY_CONTACT_KEYS,
  type ContactFieldDef,
} from './contact-fields.util';
import {
  INPUT_TRANSFORMS,
  INPUT_VALIDATIONS,
  AI_MODES,
  MAX_AI_EXTRAS,
  MAX_AI_INSTRUCTION,
  MAX_CHOICES,
  MAX_CHOICE_LENGTH,
  MAX_INPUT_RETRIES_LIMIT,
  MAX_SKIP_KEYWORDS,
  MEDIA_KINDS,
} from './flow-input.util';
import { isValidButtonUrl, normalizePhone } from './flow-buttons.util';
import {
  GENERATE_FIELD_TYPES,
  GENERATE_MAX_FIELDS,
  GENERATE_MAX_INSTRUCTIONS,
  GENERATE_MAX_KEYS,
  GENERATE_MAX_MESSAGES,
  GENERATE_MAX_OPTIONS,
} from './flow-generate.util';
import {
  compressVideoForWhatsApp,
  WA_VIDEO_LIMIT,
} from '../media/whatsapp-transcode.util';
import {
  CreateConversationFlowDto,
  HttpTestDto,
  UpdateConversationFlowDto,
} from './dto/conversation-flow.dto';
import { executeFlowHttp } from './flow-http.util';
import { maskFlow, sanitizeHttpConfig } from './flow-http-sanitize.util';

/** Flujos que un nodo «Esperar evento» puede esperar a la vez. */
const MAX_AWAITED_FLOWS = 10;

const NODE_TYPES = new Set<FlowNodeType>([
  'start',
  'message',
  'user_input',
  'action',
  'condition',
  'start_flow',
  'ai_agent',
  'ai_generate',
  'http_request',
  'wait_event',
]);
const ACTION_TYPES = new Set<FlowAction['type']>([
  'set_variable',
  'add_label',
  'remove_label',
  'update_contact',
  'create_contact',
  'handoff',
  'resolve',
  'assign_agent',
  'send_template',
  'validation_result',
  'validation_answer',
]);
const VALIDATION_FLOW_RESULTS = new Set(['confirmada', 'negada', 'sin_respuesta', 'numero_invalido', 'por_llamar']);
const OPERATORS = new Set([
  'equals',
  'not_equals',
  'contains',
  'is_set',
  'is_not_set',
  'greater_than',
  'less_than',
]);
const HEADER_MEDIA_TYPES = new Set(['image', 'video', 'document']);
/** Documentos que WhatsApp acepta. */
const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
]);
const VARIABLE_RE = /^[a-zA-Z_][\w]{0,49}$/;

/** Máximo de botones por mensaje (límite de las listas de WhatsApp). */
export const MAX_FLOW_BUTTONS = 10;
/** Botones de enlace o llamada por mensaje (Messenger admite 3 en su plantilla). */
const MAX_ACTION_BUTTONS = 3;
const MAX_BUTTON_TITLE = 24;
/** Ramas por nodo Condición y reglas por rama. */
const MAX_BRANCHES = 12;
const MAX_RULES_PER_BRANCH = 12;
/** Título de botones de enlace/llamada: 20 en WhatsApp (cta_url) y Messenger. */
const MAX_ACTION_TITLE = 20;
const MAX_NODES = 300;
/** Tamaño máximo del cuerpo que devuelve la prueba de una petición API. */
const HTTP_TEST_MAX_BODY = 256 * 1024;

@Injectable()
export class ConversationFlowsService {
  private readonly logger = new Logger(ConversationFlowsService.name);

  constructor(
    @InjectRepository(ConversationFlow)
    private readonly flowRepo: Repository<ConversationFlow>,
    private readonly mediaStorage: MediaStorageService,
    @InjectRepository(CustomField)
    private readonly customFieldRepo: Repository<CustomField>,
    @InjectRepository(Bot)
    private readonly botRepo: Repository<Bot>,
    @InjectRepository(Campaign)
    private readonly campaignRepo: Repository<Campaign>,
    private readonly flowStarts: FlowStartsService,
  ) {}

  /**
   * Variables que el editor ofrece al escribir `{{`: las propias del flujo, los
   * campos del sistema del CRM y TODOS los campos personalizados del tenant.
   * Es la misma lista que el motor sabe resolver al enviar.
   */
  async getVariableCatalog(tenantId: string): Promise<{
    special: { key: string; label: string; description: string }[];
    crm: ContactFieldDef[];
    custom: {
      key: string;
      label: string;
      fieldType: string;
      options?: string[];
      writable: boolean;
    }[];
  }> {
    if (!tenantId) throw new BadRequestException('tenantId es requerido');
    const customFields = await this.customFieldRepo.find({
      where: { tenantId },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
    const systemKeys = new Set(CONTACT_SYSTEM_FIELDS.map((f) => f.key));
    const seen = new Set<string>();
    const custom = customFields
      // Los del sistema ya vienen de la lista fija; una clave que el motor no
      // pueda reconocer ({{clave}} solo admite letras, números y _) no serviría.
      .filter((f) => !f.isSystem && !systemKeys.has(f.fieldKey))
      .filter((f) => VARIABLE_KEY_RE.test(f.fieldKey))
      .filter((f) => (seen.has(f.fieldKey) ? false : !!seen.add(f.fieldKey)))
      .map((f) => ({
        key: f.fieldKey,
        label: f.fieldLabel,
        fieldType: f.fieldType,
        writable: true,
        ...(Array.isArray(f.options) && f.options.length
          ? { options: f.options }
          : {}),
      }));

    // Los campos de lista del sistema (estado, canal, idioma…) usan las opciones
    // que la cuenta configuró; la lista fija solo vale si no definió ninguna.
    const tenantOptions = new Map(
      customFields
        .filter(
          (f) => f.isSystem && Array.isArray(f.options) && f.options.length,
        )
        .map((f) => [f.fieldKey, f.options as string[]]),
    );
    const crm = CONTACT_SYSTEM_FIELDS.map((f) =>
      f.options && tenantOptions.has(f.key)
        ? { ...f, options: tenantOptions.get(f.key) }
        : f,
    );

    const [t] = await this.flowRepo.manager.query(`SELECT (features ->> 'reclutamiento') = 'true' AS rec FROM tenants WHERE id = $1`, [tenantId]);
    return {
      special: t?.rec ? [...FLOW_SPECIAL_VARIABLES, ...VALIDATION_FLOW_VARIABLES] : FLOW_SPECIAL_VARIABLES,
      crm,
      custom,
    };
  }

  // ─── CRUD ─────────────────────────────────────────────────────

  async findAll(tenantId: string): Promise<ConversationFlow[]> {
    if (!tenantId) throw new BadRequestException('tenantId es requerido');
    const flows = await this.flowRepo.find({
      where: { tenantId },
      order: { updatedAt: 'DESC' },
      // El listado no necesita el grafo completo.
      select: {
        id: true,
        tenantId: true,
        name: true,
        description: true,
        status: true,
        triggers: true,
        runCount: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    // Los flujos antiguos se entregan ya en el formato nuevo de disparadores.
    for (const f of flows) f.triggers = normalizeTriggers(f.triggers);
    return flows;
  }

  /** Flujo para la API: el valor de los encabezados sensibles va enmascarado. */
  async findOne(id: string, tenantId: string): Promise<ConversationFlow> {
    return maskFlow(await this.loadOwned(id, tenantId));
  }

  /** Flujo del tenant tal como está guardado (sin máscara). Solo para uso interno. */
  private async loadOwned(
    id: string,
    tenantId: string,
  ): Promise<ConversationFlow> {
    if (!tenantId) throw new BadRequestException('tenantId es requerido');
    const flow = await this.flowRepo.findOne({ where: { id, tenantId } });
    if (!flow) throw new NotFoundException('Flujo no encontrado');
    flow.triggers = normalizeTriggers(flow.triggers);
    return flow;
  }

  async create(dto: CreateConversationFlowDto): Promise<ConversationFlow> {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('El nombre es requerido');
    const flow = this.flowRepo.create({
      tenantId: dto.tenantId,
      name,
      description: dto.description?.trim() || null,
      status: 'draft',
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      ],
      edges: [],
      triggers: { ...EMPTY_TRIGGERS, items: [] },
    });
    return maskFlow(await this.flowRepo.save(flow));
  }

  /**
   * Copia un flujo del tenant: mismos nodos, conexiones y disparadores, siempre en borrador (no se activa) y
   * con el contador de inicios en cero. Copia lo guardado tal cual (no la versión enmascarada de la API), así
   * conserva los valores sensibles de las peticiones. Si el flujo se llamaba a sí mismo, la copia se llama a sí misma.
   */
  async duplicate(id: string, tenantId: string): Promise<ConversationFlow> {
    const src = await this.loadOwned(id, tenantId);
    const taken = new Set(
      (await this.flowRepo.find({ where: { tenantId }, select: { name: true } })).map((f) => f.name),
    );
    const base = src.name.replace(/ \(copia( \d+)?\)$/, '').slice(0, 235);
    let name = `${base} (copia)`;
    for (let n = 2; taken.has(name); n++) name = `${base} (copia ${n})`;
    const newId = randomUUID();
    const reroute = <T>(value: T): T =>
      JSON.parse(JSON.stringify(value).split(src.id).join(newId)) as T;
    const copy = this.flowRepo.create({
      id: newId,
      tenantId,
      name,
      description: src.description,
      status: 'draft',
      runCount: 0,
      nodes: reroute(src.nodes),
      edges: reroute(src.edges),
      triggers: reroute(src.triggers),
    });
    return maskFlow(await this.flowRepo.save(copy));
  }

  async update(
    id: string,
    dto: UpdateConversationFlowDto,
  ): Promise<ConversationFlow> {
    const flow = await this.loadOwned(id, dto.tenantId);

    if (dto.name !== undefined) {
      const name = String(dto.name).trim();
      if (!name) throw new BadRequestException('El nombre es requerido');
      flow.name = name;
    }
    if (dto.description !== undefined)
      flow.description = dto.description?.trim() || null;
    if (dto.nodes !== undefined)
      flow.nodes = await this.sanitizeNodes(dto.nodes, flow);
    // Las conexiones se revalidan siempre que cambian los nodos (pueden quedar huérfanas).
    if (dto.nodes !== undefined || dto.edges !== undefined) {
      flow.edges = this.sanitizeEdges(dto.edges ?? flow.edges, flow.nodes);
    }
    if (dto.triggers !== undefined)
      flow.triggers = this.sanitizeTriggers(dto.triggers);
    if (dto.status !== undefined) flow.status = dto.status;

    return maskFlow(await this.flowRepo.save(flow));
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const flow = await this.loadOwned(id, tenantId);
    await this.flowRepo.remove(flow);
  }

  /**
   * Sube el archivo del encabezado multimedia de un nodo Mensaje, ya en un
   * formato que WhatsApp acepta por link:
   *   - imagen → JPEG (WhatsApp no acepta WebP, que es lo que genera uploadBuffer)
   *   - video  → MP4 H.264/AAC < 16 MB (perfil compatible con Android)
   *   - documento → tal cual (PDF, Office, texto)
   */
  async uploadHeaderMedia(
    tenantId: string,
    file: Express.Multer.File | undefined,
  ): Promise<{
    url: string;
    type: 'image' | 'video' | 'document';
    filename: string;
    mimeType: string;
  }> {
    if (!tenantId) throw new BadRequestException('tenantId es requerido');
    if (!file?.buffer?.length)
      throw new BadRequestException('Archivo requerido');

    const mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
    const filename = (file.originalname || 'archivo').slice(0, 240);
    const base = {
      channel: 'flows',
      tenantId,
      conversationId: 'header-media',
      messageId: `hdr-${Date.now()}`,
    };

    if (mime.startsWith('image/') && !mime.includes('svg')) {
      const stored = await this.mediaStorage.uploadImageAsJpeg(
        file.buffer,
        base,
      );
      if (!stored?.url)
        throw new BadRequestException('No se pudo guardar la imagen');
      return {
        url: stored.url,
        type: 'image',
        filename,
        mimeType: 'image/jpeg',
      };
    }

    if (mime.startsWith('video/')) {
      let video: Buffer;
      try {
        video = await compressVideoForWhatsApp(file.buffer, WA_VIDEO_LIMIT);
      } catch (err: any) {
        throw new BadRequestException(
          `No se pudo procesar el video: ${err?.message || err}`,
        );
      }
      if (video.length > WA_VIDEO_LIMIT) {
        throw new BadRequestException(
          'El video no cabe en 16 MB ni comprimido. Usa un video más corto.',
        );
      }
      const stored = await this.mediaStorage.uploadBuffer(video, {
        ...base,
        mimeType: 'video/mp4',
        filename: filename.replace(/\.[^.]+$/, '') + '.mp4',
      });
      if (!stored?.url)
        throw new BadRequestException('No se pudo guardar el video');
      return {
        url: stored.url,
        type: 'video',
        filename,
        mimeType: 'video/mp4',
      };
    }

    if (DOCUMENT_MIMES.has(mime)) {
      const stored = await this.mediaStorage.uploadBuffer(file.buffer, {
        ...base,
        mimeType: mime,
        filename,
      });
      if (!stored?.url)
        throw new BadRequestException('No se pudo guardar el documento');
      return { url: stored.url, type: 'document', filename, mimeType: mime };
    }

    throw new BadRequestException(
      'Formato no soportado. Usa una imagen, un video o un documento PDF/Office/texto.',
    );
  }

  async incrementRunCount(flowIds: string[]): Promise<void> {
    for (const id of new Set(flowIds)) {
      await this.flowRepo.increment({ id }, 'runCount', 1).catch(() => {});
    }
  }

  // ─── Ejecución ────────────────────────────────────────────────

  /** Carga un flujo del tenant (cualquier estado) para el motor. */
  loadForTenant(
    tenantId: string,
    flowId: string,
  ): Promise<ConversationFlow | null> {
    if (!flowId || !/^[0-9a-f-]{36}$/i.test(flowId))
      return Promise.resolve(null);
    return this.flowRepo.findOne({ where: { id: flowId, tenantId } });
  }

  /**
   * Flujos activos cuyo disparador coincide con el evento, ordenados por
   * prioridad (mayor primero) y luego por el último editado. Aplica aquí las
   * reglas que no necesitan datos de la conversación: bandeja, «solo como
   * subflujo» y horario. Audiencia, frecuencia y «si está en otro flujo» las
   * revisa ChatsService, que tiene el contacto y la conversación.
   */
  async findTriggerCandidates(
    tenantId: string,
    inboxId: string,
    event: FlowTriggerEvent,
    now = new Date(),
  ): Promise<FlowTriggerCandidate[]> {
    const flows = await this.flowRepo.find({
      where: { tenantId, status: 'active' },
      order: { updatedAt: 'DESC' },
    });
    const out: FlowTriggerCandidate[] = [];
    for (const flow of flows) {
      const triggers = normalizeTriggers(flow.triggers);
      if (triggers.subflowOnly) continue;
      if (triggers.inboxIds.length && !triggers.inboxIds.includes(inboxId))
        continue;
      const hit = this.matchEvent(triggers, event, now);
      if (!hit) continue;
      if (!inSchedule(triggers.schedule, now)) continue;
      out.push({ flow, triggers, ...hit });
    }
    // sort es estable: a igual prioridad se conserva el orden por edición.
    return out.sort(
      (a, b) => (b.triggers.priority ?? 0) - (a.triggers.priority ?? 0),
    );
  }

  /**
   * Un flujo activo de la bandeja con una palabra clave que acepta notas de voz
   * (para saber si vale la pena transcribir). null si no hay ninguno.
   */
  async voiceKeywordFlowId(
    tenantId: string,
    inboxId: string,
  ): Promise<string | null> {
    const flows = await this.flowRepo.find({
      where: { tenantId, status: 'active' },
      select: { id: true, triggers: true },
    });
    for (const flow of flows) {
      const t = normalizeTriggers(flow.triggers);
      if (t.subflowOnly) continue;
      if (t.inboxIds.length && !t.inboxIds.includes(inboxId)) continue;
      if (
        t.items.some(
          (i) =>
            i.type === 'keyword' && i.transcribeAudio && i.keywords?.length,
        )
      )
        return flow.id;
    }
    return null;
  }

  private matchEvent(
    triggers: FlowTriggers,
    event: FlowTriggerEvent,
    now: Date,
  ): { trigger: FlowTrigger; variables: Record<string, string> } | null {
    for (const trigger of triggers.items) {
      if (trigger.type !== event.kind) continue;
      switch (event.kind) {
        case 'keyword': {
          // Una nota de voz transcrita solo cuenta para los disparadores que lo piden.
          if (event.viaAudio && !trigger.transcribeAudio) break;
          const keyword = matchKeyword(trigger, event.text);
          if (keyword !== null)
            return {
              trigger,
              variables: { trigger_type: 'keyword', trigger_keyword: keyword },
            };
          break;
        }
        case 'new_conversation':
          return { trigger, variables: { trigger_type: 'new_conversation' } };
        case 'template_reply':
          if (matchTemplateReply(trigger, event.reply, now))
            return {
              trigger,
              variables: {
                trigger_type: 'template_reply',
                template_name: event.reply.templateName ?? '',
                template_button: event.reply.button ?? '',
              },
            };
          break;
        case 'ad_click':
          if (matchAdClick(trigger, event.ad))
            return {
              trigger,
              variables: {
                trigger_type: 'ad_click',
                ad_id: event.ad.sourceId ?? '',
                ad_headline: event.ad.headline ?? '',
              },
            };
          break;
      }
    }
    return null;
  }

  /**
   * Resumen para el modal de disparadores: inicios por origen en 30 días, qué
   * flujos lo llaman con «Iniciar flujo» y qué campañas lo usan al responder.
   */
  async getTriggerOverview(id: string, tenantId: string) {
    await this.loadOwned(id, tenantId);
    const [starts, callers, campaigns] = await Promise.all([
      this.flowStarts.countsBySource(tenantId, id, 30),
      this.flowRepo
        .createQueryBuilder('f')
        .select(['f.id', 'f.name'])
        .where('f.tenant_id = :tenantId AND f.id <> :id', { tenantId, id })
        .andWhere('f.nodes @> :needle::jsonb', {
          needle: JSON.stringify([
            { type: 'start_flow', data: { targetFlowId: id } },
          ]),
        })
        .getMany(),
      this.campaignRepo.find({
        where: { tenantId, replyFlowId: id },
        select: { id: true, name: true },
      }),
    ]);
    return {
      starts30d: starts,
      callers: callers.map((f) => ({ id: f.id, name: f.name })),
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name })),
    };
  }

  // ─── Saneado del grafo ────────────────────────────────────────

  private async sanitizeNodes(
    nodes: FlowNode[],
    flow: ConversationFlow,
  ): Promise<FlowNode[]> {
    if (!Array.isArray(nodes))
      throw new BadRequestException('nodes debe ser un arreglo');
    if (nodes.length > MAX_NODES)
      throw new BadRequestException(
        `Un flujo admite máximo ${MAX_NODES} nodos`,
      );

    const seen = new Set<string>();
    const clean: FlowNode[] = [];
    // Claves de campos personalizados: se cargan solo si algún nodo Entrada las necesita.
    let customKeys: Promise<Set<string>> | undefined;
    for (const raw of nodes) {
      const id = String(raw?.id || '').trim();
      if (!id || id.length > 64 || id.includes(':') || seen.has(id)) continue;
      if (!NODE_TYPES.has(raw?.type)) continue;
      seen.add(id);

      const d = raw.data || {};
      const node: FlowNode = {
        id,
        type: raw.type,
        position: {
          x: Number.isFinite(raw.position?.x) ? raw.position.x : 0,
          y: Number.isFinite(raw.position?.y) ? raw.position.y : 0,
        },
        data: {},
      };

      switch (raw.type) {
        case 'message': {
          node.data.text = String(d.text || '').slice(0, 4096);
          this.sanitizeHeaderFooter(d, node.data);
          const buttons = this.sanitizeButtons(d.buttons);
          if (buttons.length) node.data.buttons = buttons;
          // Solo tiene sentido si hay archivo en el encabezado y más de 3 respuestas.
          if (d.overflow === 'list') node.data.overflow = 'list';
          if (buttons.some((b) => (b.type ?? 'reply') === 'reply')) {
            // Dónde guardar el título del botón elegido.
            const variable = this.cleanVariable(d.variable);
            if (variable) node.data.variable = variable;
            const saveToField = await this.cleanContactField(
              d.saveToField,
              () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
            );
            if (saveToField) {
              node.data.saveToField = saveToField;
              if (d.keepExisting === true) node.data.keepExisting = true;
            }
            const noMatch = this.sanitizeNoMatch(d.noMatch);
            if (noMatch) node.data.noMatch = noMatch;
            // Solo los mensajes con respuestas esperan al contacto.
            const timeout = this.sanitizeTimeout(d.timeout);
            if (timeout) node.data.timeout = timeout;
          }
          break;
        }
        case 'user_input': {
          node.data = await this.sanitizeInput(
            d,
            flow.tenantId,
            () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
          );
          this.sanitizeHeaderFooter(d, node.data);
          const timeout = this.sanitizeTimeout(d.timeout);
          if (timeout) node.data.timeout = timeout;
          break;
        }
        case 'action': {
          const actions: FlowAction[] = [];
          for (const a of Array.isArray(d.actions) ? d.actions : []) {
            if (!a || !ACTION_TYPES.has(a.type)) continue;
            if (a.type === 'update_contact') {
              const field = await this.cleanContactField(
                a.field,
                () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
                true,
              );
              actions.push({
                type: 'update_contact',
                field: field ?? '',
                value: String(a.value ?? '').slice(0, 1000),
                ...(a.keepExisting === true ? { keepExisting: true } : {}),
              });
              continue;
            }
            if (a.type === 'create_contact') {
              const seen = new Set<string>();
              const contactFields: { field: string; value: string }[] = [];
              for (const f of Array.isArray(a.contactFields) ? a.contactFields.slice(0, 40) : []) {
                const field = await this.cleanContactField(
                  f?.field,
                  () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
                  true,
                );
                if (!field || seen.has(field)) continue;
                seen.add(field);
                contactFields.push({ field, value: String(f?.value ?? '').slice(0, 1000) });
              }
              actions.push({ type: 'create_contact', contactFields });
              continue;
            }
            if (a.type === 'assign_agent') {
              const agentId = String(a.agentId ?? '');
              actions.push({ type: 'assign_agent', agentId: /^[0-9a-f-]{36}$/i.test(agentId) ? agentId : '' });
              continue;
            }
            if (a.type === 'send_template') {
              actions.push(await this.sanitizeSendTemplate(a, flow.tenantId));
              continue;
            }
            if (a.type === 'validation_result' || a.type === 'validation_answer') {
              actions.push({
                type: a.type,
                ...(a.type === 'validation_result'
                  ? { validationResult: VALIDATION_FLOW_RESULTS.has(String(a.validationResult)) ? String(a.validationResult) : 'confirmada' }
                  : { variable: this.cleanVariable(a.variable) }),
                value: String(a.value ?? '').slice(0, 1000),
              });
              continue;
            }
            actions.push({
              type: a.type,
              ...(a.type === 'set_variable'
                ? {
                    variable: this.cleanVariable(a.variable),
                    value: String(a.value ?? '').slice(0, 1000),
                  }
                : {}),
              ...(a.type === 'add_label' || a.type === 'remove_label'
                ? { labelId: String(a.labelId || '') }
                : {}),
            });
          }
          node.data.actions = actions;
          break;
        }
        case 'condition':
          if (Array.isArray(d.branches)) {
            node.data.branches = this.sanitizeBranches(d.branches);
          } else {
            // Formato antiguo de una sola regla (salidas true/false).
            node.data.conditionVariable = this.cleanVariable(
              d.conditionVariable,
            );
            node.data.conditionOperator = OPERATORS.has(
              d.conditionOperator as string,
            )
              ? d.conditionOperator
              : 'equals';
            node.data.conditionValue = String(d.conditionValue ?? '').slice(
              0,
              500,
            );
          }
          break;
        case 'ai_agent': {
          node.data.agent = await this.sanitizeAgent(
            d.agent,
            flow.tenantId,
            () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
          );
          const timeout = this.sanitizeTimeout(d.timeout);
          if (timeout) node.data.timeout = timeout;
          break;
        }
        case 'wait_event': {
          const awaited: string[] = [];
          for (const raw of (Array.isArray(d.awaitFlowIds)
            ? d.awaitFlowIds
            : []
          ).slice(0, MAX_AWAITED_FLOWS)) {
            const id = String(raw || '');
            if (!id || id === flow.id || awaited.includes(id)) continue;
            // Cada flujo a esperar debe pertenecer a la misma cuenta.
            if (await this.loadForTenant(flow.tenantId, id)) awaited.push(id);
          }
          if (awaited.length) node.data.awaitFlowIds = awaited;
          // Espera una llamada externa; «Sin respuesta» y los recordatorios usan el mismo plazo.
          const timeout = this.sanitizeTimeout(d.timeout);
          if (timeout) node.data.timeout = timeout;
          break;
        }
        case 'ai_generate':
          node.data.generate = await this.sanitizeGenerate(
            d.generate,
            () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
          );
          break;
        case 'http_request': {
          // El nodo anterior (guardado en BD, antes de este cambio) aporta los
          // secretos que el editor devuelve como «__saved__».
          const prev = (Array.isArray(flow.nodes) ? flow.nodes : []).find(
            (n) => n?.id === id && n.type === 'http_request',
          );
          node.data.http = await this.sanitizeHttp(
            d.http,
            prev?.data?.http,
            () => (customKeys ??= this.writableCustomKeys(flow.tenantId)),
          );
          break;
        }
        case 'start_flow': {
          const target = String(d.targetFlowId || '');
          if (target) {
            // El flujo destino debe pertenecer al mismo tenant.
            const exists = await this.loadForTenant(flow.tenantId, target);
            if (exists) node.data.targetFlowId = target;
          }
          break;
        }
      }
      clean.push(node);
    }

    const starts = clean.filter((n) => n.type === 'start');
    if (starts.length !== 1)
      throw new BadRequestException(
        'El flujo debe tener exactamente un nodo de inicio',
      );
    return clean;
  }

  private sanitizeEdges(edges: FlowEdge[], nodes: FlowNode[]): FlowEdge[] {
    if (!Array.isArray(edges))
      throw new BadRequestException('edges debe ser un arreglo');
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const usedHandles = new Set<string>();
    const clean: FlowEdge[] = [];

    for (const raw of edges) {
      const source = byId.get(String(raw?.source || ''));
      const target = byId.get(String(raw?.target || ''));
      if (
        !source ||
        !target ||
        target.type === 'start' ||
        source.id === target.id
      )
        continue;

      const handle = String(raw.sourceHandle || 'next');
      if (!this.isValidHandle(source, handle)) continue;

      // Cada salida conecta con un único destino.
      const key = `${source.id}|${handle}`;
      if (usedHandles.has(key)) continue;
      usedHandles.add(key);

      clean.push({
        id: String(raw.id || key).slice(0, 128),
        source: source.id,
        sourceHandle: handle,
        target: target.id,
      });
    }
    return clean;
  }

  /**
   * Valida y normaliza los botones de un nodo Mensaje.
   *  - reply: título ≤ 24, hasta 10, cada uno con su salida en el grafo.
   *  - url / call: título ≤ 20 (límite de WhatsApp y Messenger), hasta 3 en total.
   * Una URL o teléfono mal formado se rechaza con un mensaje claro; uno vacío se
   * conserva (el usuario aún lo está editando) y se omite al enviar.
   */
  private sanitizeButtons(raw: unknown): FlowButton[] {
    const out: FlowButton[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(raw) ? raw : []) {
      const b = item as Record<string, unknown>;
      const id = String(b?.id || '')
        .trim()
        .replace(/:/g, '');
      const type: FlowButtonType =
        b?.type === 'url' || b?.type === 'call' ? b.type : 'reply';
      const title = String(b?.title || '')
        .trim()
        .slice(0, type === 'reply' ? MAX_BUTTON_TITLE : MAX_ACTION_TITLE);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);

      if (type === 'reply') {
        const keywords = this.cleanList(
          b.keywords,
          MAX_BUTTON_KEYWORDS,
          MAX_KEYWORD_LENGTH,
        );
        out.push({ id, title, ...(keywords.length ? { keywords } : {}) });
      } else if (type === 'url') {
        const url = String(b.url || '').trim();
        if (url && !isValidButtonUrl(url)) {
          throw new BadRequestException(
            `El botón «${title}» tiene un enlace no válido. Debe empezar por http:// o https://`,
          );
        }
        out.push({
          id,
          title,
          type,
          ...(url ? { url } : {}),
          // Activo por defecto: solo se guarda cuando se desactiva.
          ...(b.track === false ? { track: false } : {}),
        });
      } else {
        const raw = String(b.phone || '').trim();
        const phone = normalizePhone(raw);
        if (raw && !phone) {
          throw new BadRequestException(
            `El botón «${title}» tiene un teléfono no válido. Debe empezar por + y el código de país, p. ej. +573001234567`,
          );
        }
        out.push({ id, title, type, ...(phone ? { phone } : {}) });
      }
    }

    const replies = out.filter((b) => (b.type ?? 'reply') === 'reply').length;
    if (replies > MAX_FLOW_BUTTONS) {
      throw new BadRequestException(
        `Un mensaje admite máximo ${MAX_FLOW_BUTTONS} botones de respuesta`,
      );
    }
    if (out.length - replies > MAX_ACTION_BUTTONS) {
      throw new BadRequestException(
        `Un mensaje admite máximo ${MAX_ACTION_BUTTONS} botones de enlace o llamada`,
      );
    }
    return out;
  }

  /**
   * Valida las ramas de un nodo Condición. Se rechaza lo que no se podría
   * evaluar bien (más ramas o reglas de las admitidas, una expresión regular
   * inválida); lo incompleto, como una regla sin valor, se conserva para no
   * perder lo que se está editando: el evaluador la trata como falsa.
   */
  private sanitizeBranches(raw: unknown[]): FlowConditionBranch[] {
    if (raw.length > MAX_BRANCHES) {
      throw new BadRequestException(
        `Un nodo Condición admite máximo ${MAX_BRANCHES} ramas`,
      );
    }
    const seen = new Set<string>();
    return raw.map((item, index) => {
      const b = (item ?? {}) as Record<string, unknown>;
      let id = String(b.id || '')
        .trim()
        .replace(/[^\w-]/g, '')
        .slice(0, 32);
      if (!id || seen.has(id))
        id = `r${index + 1}_${Math.random().toString(36).slice(2, 7)}`;
      seen.add(id);
      const name =
        String(b.name || '')
          .trim()
          .slice(0, 40) || `Rama ${index + 1}`;

      const rawRules = Array.isArray(b.rules) ? b.rules : [];
      if (rawRules.length > MAX_RULES_PER_BRANCH) {
        throw new BadRequestException(
          `La rama «${name}» admite máximo ${MAX_RULES_PER_BRANCH} reglas`,
        );
      }
      const rules = rawRules.map((r, i): FlowConditionRule => {
        const x = (r ?? {}) as Record<string, unknown>;
        const source = CONDITION_SOURCES.has(x.source as FlowConditionSource)
          ? (x.source as FlowConditionSource)
          : 'variable';
        const operator = CONDITION_OPERATORS.has(
          x.operator as FlowConditionOperator,
        )
          ? (x.operator as FlowConditionOperator)
          : 'equals';
        const value = String(x.value ?? '').slice(0, 500);
        if (operator === 'regex' && value && !isValidRegex(value)) {
          throw new BadRequestException(
            `La expresión regular de la rama «${name}» no es válida (máximo ${REGEX_MAX_PATTERN} caracteres)`,
          );
        }
        return {
          id:
            String(x.id || '')
              .replace(/[^\w-]/g, '')
              .slice(0, 32) || `${id}_${i + 1}`,
          source,
          ...(x.field
            ? {
                field: String(x.field)
                  .replace(/[^\w-]/g, '')
                  .slice(0, 64),
              }
            : {}),
          operator,
          ...(value ? { value } : {}),
          ...(x.value2 ? { value2: String(x.value2).slice(0, 500) } : {}),
        };
      });
      return { id, name, match: b.match === 'any' ? 'any' : 'all', rules };
    });
  }

  private isValidHandle(node: FlowNode, handle: string): boolean {
    switch (node.type) {
      case 'message': {
        // Las respuestas tienen su salida `btn:`; los enlaces rastreados tienen
        // «Al hacer clic» (`click:`); las llamadas no ramifican.
        const buttons = node.data.buttons || [];
        if (handle.startsWith('click:')) {
          return buttons.some(
            (b) =>
              b.type === 'url' &&
              b.track !== false &&
              `click:${b.id}` === handle,
          );
        }
        const replies = buttons.filter((b) => (b.type ?? 'reply') === 'reply');
        if (replies.length) {
          // «Otra respuesta»: escribió algo que no es ninguna opción.
          if (handle === 'nomatch') return true;
          // «Sin respuesta»: no respondió a tiempo.
          if (handle === 'timeout') return !!node.data.timeout?.enabled;
          return (
            handle.startsWith('btn:') &&
            replies.some((b) => `btn:${b.id}` === handle)
          );
        }
        return handle === 'next';
      }
      case 'condition': {
        // Con ramas: una salida por rama y «Si no». Sin ramas es el nodo antiguo (Sí / No).
        const branches = node.data.branches;
        if (!Array.isArray(branches)) {
          return handle === 'true' || handle === 'false';
        }
        return (
          handle === 'else' ||
          (handle.startsWith('cond:') &&
            branches.some((b) => `cond:${b.id}` === handle))
        );
      }
      case 'ai_agent': {
        const agent = node.data.agent;
        if (handle === 'timeout') return !!node.data.timeout?.enabled;
        if (handle === 'limit' || handle === 'error') return true;
        if (handle === 'handoff') return agent?.allowHandoff !== false;
        return (
          handle.startsWith('out:') &&
          !!agent?.outcomes.some((o) => `out:${o.id}` === handle)
        );
      }
      case 'ai_generate':
      case 'http_request':
        return handle === 'next' || handle === 'error';
      case 'wait_event':
        // «Evento recibido» (API), una salida por flujo a esperar y «Sin respuesta».
        if (handle === 'timeout') return !!node.data.timeout?.enabled;
        if (handle.startsWith('flow:'))
          return !!node.data.awaitFlowIds?.includes(handle.slice(5));
        return handle === 'next';
      case 'user_input':
        // «Siguiente», «Sin respuesta válida' (se agotaron los intentos) y
        // «Sin respuesta» (no respondió a tiempo).
        if (handle === 'timeout') return !!node.data.timeout?.enabled;
        return handle === 'next' || handle === 'invalid';
      case 'start_flow':
        return false; // salta a otro flujo: no tiene salida
      default:
        return handle === 'next';
    }
  }

  /**
   * Disparadores en formato 2. Rechaza con un mensaje claro lo que no se
   * podría evaluar (expresión regular inválida, demasiadas reglas); lo
   * incompleto se conserva para no perder lo que se está editando.
   */
  private sanitizeTriggers(raw: unknown): FlowTriggers {
    const t = normalizeTriggers(raw);
    for (const item of t.items) {
      if (item.type !== 'keyword' || item.matchType !== 'regex') continue;
      const bad = (item.keywords ?? []).find((k) => !isValidRegex(k));
      if (bad)
        throw new BadRequestException(
          `La expresión regular «${bad}» no es válida (máximo ${REGEX_MAX_PATTERN} caracteres)`,
        );
    }
    if (t.audience) {
      if (t.audience.rules.length > MAX_AUDIENCE_RULES)
        throw new BadRequestException(
          `La audiencia admite máximo ${MAX_AUDIENCE_RULES} reglas`,
        );
      const [branch] = this.sanitizeBranches([
        { id: 'audience', name: 'Audiencia', ...t.audience },
      ]);
      t.audience = branch.rules.length
        ? { match: branch.match, rules: branch.rules }
        : null;
      if (!t.audience) delete t.audience;
    }
    return t;
  }

  /** Claves de los campos personalizados del tenant (todos admiten escritura). */
  /**
   * «Enviar plantilla»: el canal debe ser un WhatsApp de la cuenta, y los
   * contactos o la lista elegidos, de la misma cuenta. Lo que no cumple queda
   * vacío (la acción no envía nada y el editor lo marca como incompleta).
   */
  private async sanitizeSendTemplate(a: any, tenantId: string): Promise<FlowAction> {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const q = <T>(sql: string, params: unknown[]): Promise<T[]> => this.flowRepo.manager.query(sql, params);
    const inboxId = UUID.test(String(a.inboxId ?? ''))
      ? ((await q<{ id: string }>(`SELECT id FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel = 'whatsapp'`, [a.inboxId, tenantId]))[0]?.id ?? '')
      : '';
    const out: FlowAction = {
      type: 'send_template',
      inboxId,
      templateName: String(a.templateName ?? '').trim().slice(0, 512),
      templateLanguage: String(a.templateLanguage ?? '').trim().slice(0, 20),
    };
    const category = String(a.templateCategory ?? '').trim().toLowerCase();
    if (['utility', 'marketing', 'authentication'].includes(category)) out.templateCategory = category;
    // Definición de la plantilla (de Meta): solo se guarda si es una lista de objetos de tamaño razonable.
    if (Array.isArray(a.templateComponents) && a.templateComponents.every((c: unknown) => c && typeof c === 'object') && JSON.stringify(a.templateComponents).length <= 30000) {
      out.templateComponents = a.templateComponents;
    }
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(a.templateVariables && typeof a.templateVariables === 'object' ? a.templateVariables : {})) {
      if (/^(body_\d{1,2}|header_\d{1,2}|button_\d{1,2}|header_media)$/.test(k) && typeof v === 'string' && v) vars[k] = v.slice(0, 2000);
    }
    out.templateVariables = vars;
    const mode = a.recipients?.mode;
    if (mode === 'contacts') {
      const ids = [...new Set((Array.isArray(a.recipients.recordIds) ? a.recipients.recordIds : []).map(String).filter((id: string) => UUID.test(id)))].slice(0, 25) as string[];
      const rows = ids.length
        ? await q<{ id: string }>(`SELECT id FROM clients WHERE id = ANY($1::uuid[]) AND tenant_id = $2 AND deleted_at IS NULL`, [ids, tenantId])
        : [];
      out.recipients = { mode, recordIds: rows.map((r) => r.id) };
    } else if (mode === 'list') {
      const listId = UUID.test(String(a.recipients.listId ?? ''))
        ? ((await q<{ id: string }>(`SELECT id FROM record_lists WHERE id = $1 AND tenant_id = $2`, [a.recipients.listId, tenantId]))[0]?.id ?? '')
        : '';
      out.recipients = { mode, listId };
    } else {
      out.recipients = { mode: 'current' };
    }
    return out;
  }

  private async writableCustomKeys(tenantId: string): Promise<Set<string>> {
    const fields = await this.customFieldRepo.find({ where: { tenantId } });
    return new Set(
      fields
        .filter((f) => !f.isSystem && VARIABLE_KEY_RE.test(f.fieldKey))
        .map((f) => f.fieldKey),
    );
  }

  /** Campo del CRM donde se puede guardar una respuesta; undefined si no existe o no admite escritura. */
  private async cleanContactField(
    v: unknown,
    customKeys: () => Promise<Set<string>>,
    /** La acción «Actualizar contacto» también puede escribir campos de lista como el estado. */
    forAction = false,
  ): Promise<string | undefined> {
    const key = String(v || '').trim();
    if (!key) return undefined;
    if (WRITABLE_CONTACT_KEYS.has(key)) return key;
    if (forAction && ACTION_ONLY_CONTACT_KEYS.has(key)) return key;
    return (await customKeys()).has(key) ? key : undefined;
  }

  /** Encabezado (texto o archivo) y pie del mensaje; los usan los nodos Mensaje y Entrada. */
  private sanitizeHeaderFooter(d: FlowNodeData, out: FlowNodeData): void {
    // Límite de WhatsApp para header/footer de mensajes interactivos.
    const footer = String(d.footer || '')
      .trim()
      .slice(0, 60);
    if (footer) out.footer = footer;
    const headerType = HEADER_MEDIA_TYPES.has(String(d.headerType))
      ? (d.headerType as FlowHeaderType)
      : 'text';
    if (headerType === 'text') {
      const header = String(d.header || '')
        .trim()
        .slice(0, 60);
      if (header) out.header = header;
    } else {
      // Solo URLs https (las sube el endpoint upload-media a nuestro storage).
      const url = String(d.headerMediaUrl || '').trim();
      if (/^https:\/\/\S+$/i.test(url) && url.length <= 2048) {
        out.headerType = headerType;
        out.headerMediaUrl = url;
        const name = String(d.headerMediaName || '')
          .trim()
          .slice(0, 240);
        if (name) out.headerMediaName = name;
      }
    }
  }

  /**
   * Datos de un nodo Entrada. Lista blanca: lo que no aparece aquí se descarta.
   * Los límites incoherentes (mínimo > máximo) o una expresión regular inválida
   * se rechazan con un mensaje claro en lugar de guardarse a medias.
   */
  private async sanitizeInput(
    d: FlowNodeData,
    tenantId: string,
    customKeys: () => Promise<Set<string>>,
  ): Promise<FlowNodeData> {
    void tenantId;
    const out: FlowNodeData = {};
    out.text = String(d.text || '').slice(0, 4096);
    out.variable = this.cleanVariable(d.variable);
    const validation: FlowInputValidation = INPUT_VALIDATIONS.has(
      d.validation as FlowInputValidation,
    )
      ? (d.validation as FlowInputValidation)
      : 'any';
    out.validation = validation;
    const errorMessage = String(d.errorMessage || '').trim();
    if (errorMessage) out.errorMessage = errorMessage.slice(0, 1000);

    const saveToField = await this.cleanContactField(d.saveToField, customKeys);
    if (saveToField) {
      out.saveToField = saveToField;
      if (d.keepExisting === true) out.keepExisting = true;
    }
    if (d.skipIfFilled === true) out.skipIfFilled = true;
    if (
      INPUT_TRANSFORMS.has(d.transform as FlowInputTransform) &&
      d.transform !== 'none' &&
      (validation === 'any' || validation === 'regex')
    )
      out.transform = d.transform;
    const retries = Number(d.maxRetries);
    if (
      d.maxRetries !== undefined &&
      d.maxRetries !== null &&
      Number.isFinite(retries)
    )
      out.maxRetries = Math.min(
        Math.max(Math.floor(retries), 0),
        MAX_INPUT_RETRIES_LIMIT,
      );
    const skip = this.cleanList(d.skipKeywords, MAX_SKIP_KEYWORDS, 40);
    if (skip.length) out.skipKeywords = skip;

    const int = (v: unknown, max: number): number | undefined => {
      const n = Number(v);
      return v === '' || v === null || v === undefined || !Number.isFinite(n)
        ? undefined
        : Math.min(Math.max(Math.floor(n), 0), max);
    };
    const num = (v: unknown): number | undefined => {
      const n = Number(v);
      return v === '' || v === null || v === undefined || !Number.isFinite(n)
        ? undefined
        : n;
    };

    switch (validation) {
      case 'any': {
        const min = int(d.minLength, 4096);
        const max = int(d.maxLength, 4096);
        if (min !== undefined && max !== undefined && max > 0 && min > max)
          throw new BadRequestException(
            'Entrada: la longitud mínima no puede ser mayor que la máxima',
          );
        if (min) out.minLength = min;
        if (max) out.maxLength = max;
        break;
      }
      case 'number': {
        const min = num(d.minValue);
        const max = num(d.maxValue);
        if (min !== undefined && max !== undefined && min > max)
          throw new BadRequestException(
            'Entrada: el valor mínimo no puede ser mayor que el máximo',
          );
        if (min !== undefined) out.minValue = min;
        if (max !== undefined) out.maxValue = max;
        if (d.integerOnly === true) out.integerOnly = true;
        break;
      }
      case 'date':
        if (d.dateRange === 'past' || d.dateRange === 'future')
          out.dateRange = d.dateRange;
        break;
      case 'choice': {
        const choices = this.cleanList(
          d.choices,
          MAX_CHOICES,
          MAX_CHOICE_LENGTH,
        );
        out.choices = choices;
        if (d.showChoices === true) out.showChoices = true;
        break;
      }
      case 'regex': {
        const pattern = String(d.pattern || '').trim();
        if (pattern && !isValidRegex(pattern))
          throw new BadRequestException(
            `Entrada: la expresión regular no es válida (máximo ${REGEX_MAX_PATTERN} caracteres)`,
          );
        out.pattern = pattern;
        break;
      }
      case 'media': {
        const kinds = (Array.isArray(d.mediaKinds) ? d.mediaKinds : []).filter(
          (k, i, all): k is FlowMediaKind =>
            MEDIA_KINDS.has(k) && all.indexOf(k) === i,
        );
        if (kinds.length) out.mediaKinds = kinds;
        break;
      }
    }

    // La IA solo procesa respuestas de texto (o notas de voz transcritas).
    const ai = d.ai;
    if (ai && validation !== 'media' && validation !== 'location') {
      const extras: FlowAiExtra[] = [];
      const seenVars = new Set<string>(out.variable ? [out.variable] : []);
      for (const raw of (Array.isArray(ai.extras) ? ai.extras : []).slice(
        0,
        MAX_AI_EXTRAS,
      )) {
        const variable = this.cleanVariable(raw?.variable);
        const description = String(raw?.description || '')
          .trim()
          .slice(0, 200);
        if (!variable || seenVars.has(variable)) continue;
        seenVars.add(variable);
        const field = await this.cleanContactField(
          raw?.saveToField,
          customKeys,
        );
        extras.push({
          variable,
          description,
          ...(field ? { saveToField: field } : {}),
          ...(field && raw?.keepExisting === true ? { keepExisting: true } : {}),
        });
      }
      const instruction = String(ai.instruction || '')
        .trim()
        .slice(0, MAX_AI_INSTRUCTION);
      if (ai.enabled === true || instruction || extras.length) {
        out.ai = {
          enabled: ai.enabled === true,
          ...(instruction ? { instruction } : {}),
          ...(extras.length ? { extras } : {}),
          ...(ai.transcribeAudio === true ? { transcribeAudio: true } : {}),
          ...(AI_MODES.has(ai.mode as string) ? { mode: ai.mode } : {}),
        };
      }
    }
    return out;
  }

  /**
   * Nodo «Conversación con IA». El bot debe ser del tenant y no secuencial (un
   * bot secuencial sigue sus propios pasos y no sabe volver al flujo). Siempre
   * queda al menos un resultado para que el tramo pueda terminar.
   */
  private async sanitizeAgent(
    raw: FlowAgentConfig | undefined,
    tenantId: string,
    customKeys: () => Promise<Set<string>>,
  ): Promise<FlowAgentConfig> {
    const a = (
      raw && typeof raw === 'object' ? raw : {}
    ) as Partial<FlowAgentConfig>;
    const out: FlowAgentConfig = {
      source: a.source === 'bot' ? 'bot' : 'custom',
      outcomes: [],
    };
    if (out.source === 'bot' && a.botId) {
      const bot = await this.botRepo.findOne({
        where: { id: String(a.botId), tenantId },
        select: { id: true, type: true },
      });
      if (bot && bot.type !== 'sequential') out.botId = bot.id;
    }
    const instructions = String(a.instructions || '').trim();
    if (instructions) out.instructions = instructions.slice(0, 4000);
    const first = String(a.firstMessage || '').trim();
    if (first) {
      out.firstMessage = first.slice(0, 2000);
      const header = String(a.firstHeader || '').trim().slice(0, 60);
      const footer = String(a.firstFooter || '').trim().slice(0, 60);
      if (header) out.firstHeader = header;
      if (footer) out.firstFooter = footer;
    }
    if (a.closing === 'fixed' || a.closing === 'none') {
      out.closing = a.closing;
      const closingMessage = String(a.closingMessage || '').trim();
      if (a.closing === 'fixed' && closingMessage)
        out.closingMessage = closingMessage.slice(0, 2000);
    }

    const ids = new Set<string>();
    for (const o of (Array.isArray(a.outcomes) ? a.outcomes : []).slice(
      0,
      AGENT_MAX_OUTCOMES,
    )) {
      const id = String(o?.id || '').trim();
      const name = String(o?.name || '')
        .trim()
        .slice(0, 40);
      if (!/^[\w-]{1,40}$/.test(id) || ids.has(id) || !name) continue;
      ids.add(id);
      const description = String(o?.description || '')
        .trim()
        .slice(0, 300);
      out.outcomes.push({ id, name, ...(description ? { description } : {}) });
    }
    if (!out.outcomes.length)
      out.outcomes.push({ id: 'done', name: 'Objetivo cumplido' });

    const seen = new Set<string>();
    const collect: FlowAgentCollect[] = [];
    for (const c of (Array.isArray(a.collect) ? a.collect : []).slice(
      0,
      AGENT_MAX_COLLECT,
    )) {
      const variable = this.cleanVariable(c?.variable);
      if (!variable || seen.has(variable)) continue;
      seen.add(variable);
      const field = await this.cleanContactField(c?.saveToField, customKeys);
      collect.push({
        variable,
        description: String(c?.description || '')
          .trim()
          .slice(0, 200),
        ...(field ? { saveToField: field } : {}),
        ...(field && c?.keepExisting === true ? { keepExisting: true } : {}),
      });
    }
    if (collect.length) out.collect = collect;

    const turns = Number(a.maxTurns);
    if (a.maxTurns != null && Number.isFinite(turns))
      out.maxTurns = Math.min(Math.max(Math.floor(turns), 1), AGENT_MAX_TURNS);
    if (a.allowHandoff === false) out.allowHandoff = false;
    if (AI_MODES.has(a.mode as string)) out.mode = a.mode;
    if (a.useProjectFaq === true) out.useProjectFaq = true;
    return out;
  }

  /**
   * Nodo «Generación IA». Lo incompleto (instrucciones vacías, datos sin
   * variable) se conserva o se descarta sin error para no perder lo que se está
   * editando; el motor sale por «Si falla» si el nodo no puede ejecutarse.
   */
  private async sanitizeGenerate(
    raw: FlowAiGenerateConfig | undefined,
    customKeys: () => Promise<Set<string>>,
  ): Promise<FlowAiGenerateConfig> {
    const g = (
      raw && typeof raw === 'object' ? raw : {}
    ) as Partial<FlowAiGenerateConfig>;
    const out: FlowAiGenerateConfig = {
      instructions: String(g.instructions || '')
        .trim()
        .slice(0, GENERATE_MAX_INSTRUCTIONS),
      output: g.output === 'structured' ? 'structured' : 'text',
    };

    if (out.output === 'text') {
      const variable = this.cleanVariable(g.variable);
      if (variable) out.variable = variable;
      const field = await this.cleanContactField(g.saveToField, customKeys);
      if (field) {
        out.saveToField = field;
        if (g.keepExisting === true) out.keepExisting = true;
      }
      if (g.send === true) out.send = true;
      if (g.length === 'short' || g.length === 'long') out.length = g.length;
    } else {
      const seen = new Set<string>();
      const fields: FlowAiGenerateField[] = [];
      for (const f of (Array.isArray(g.fields) ? g.fields : []).slice(
        0,
        GENERATE_MAX_FIELDS,
      )) {
        const variable = this.cleanVariable(f?.variable);
        if (!variable || seen.has(variable)) continue;
        seen.add(variable);
        const type = GENERATE_FIELD_TYPES.has(f.type) ? f.type : 'text';
        const field: FlowAiGenerateField = {
          variable,
          description: String(f.description || '')
            .trim()
            .slice(0, 300),
          type,
        };
        if (type === 'choice') {
          const options = this.cleanList(f.options, GENERATE_MAX_OPTIONS, 100);
          if (options.length) field.options = options;
          else field.type = 'text';
        }
        if (f.required === true) field.required = true;
        const saveTo = await this.cleanContactField(f.saveToField, customKeys);
        if (saveTo) {
          field.saveToField = saveTo;
          if (f.keepExisting === true) field.keepExisting = true;
        }
        fields.push(field);
      }
      out.fields = fields;
    }

    const c = (
      g.context && typeof g.context === 'object' ? g.context : {}
    ) as NonNullable<FlowAiGenerateConfig['context']>;
    const messages = Number(c.messages);
    const keys = [
      ...new Set(
        (Array.isArray(c.keys) ? c.keys : [])
          .map((k) => String(k ?? '').trim())
          .filter((k) => VARIABLE_KEY_RE.test(k) && k.length <= 64),
      ),
    ].slice(0, GENERATE_MAX_KEYS);
    out.context = {
      messages: Number.isFinite(messages)
        ? Math.min(Math.max(Math.floor(messages), 0), GENERATE_MAX_MESSAGES)
        : 0,
      ...(keys.length ? { keys } : {}),
      ...(c.allContact === true ? { allContact: true } : {}),
      ...(c.allVariables === true ? { allVariables: true } : {}),

    };
    if (g.creativity === 'precise' || g.creativity === 'creative')
      out.creativity = g.creativity;
    if (AI_MODES.has(g.mode as string)) out.mode = g.mode;
    return out;
  }

  /**
   * Nodo «Petición API». Lo incompleto (sin URL, mapeos a medias) se conserva
   * o se descarta sin error para no perder lo que se está editando; el motor
   * sale por «Si falla» si el nodo no puede ejecutarse.
   */
  private async sanitizeHttp(
    raw: unknown,
    previous: FlowHttpConfig | undefined,
    customKeys: () => Promise<Set<string>>,
  ): Promise<FlowHttpConfig> {
    const out = sanitizeHttpConfig(raw, previous);
    for (const m of out.mappings ?? []) {
      if (!m.saveToField) continue;
      const field = await this.cleanContactField(m.saveToField, customKeys);
      if (field) {
        m.saveToField = field;
      } else {
        delete m.saveToField;
        delete m.keepExisting;
      }
    }
    return out;
  }

  /**
   * Prueba una petición con la configuración del editor (aunque tenga cambios
   * sin guardar) y valores de ejemplo. No guarda nada ni toca el flujo, la
   * conversación o el contacto. Un fallo de la API vuelve como `ok: false`.
   */
  async testHttp(dto: HttpTestDto) {
    if (!dto?.tenantId) throw new BadRequestException('tenantId es requerido');
    let previous: FlowHttpConfig | undefined;
    if (dto.flowId && dto.nodeId) {
      const flow = await this.loadOwned(dto.flowId, dto.tenantId);
      previous = flow.nodes?.find(
        (n) => n.id === dto.nodeId && n.type === 'http_request',
      )?.data?.http;
    }
    const cfg = await this.sanitizeHttp(
      dto.config,
      previous,
      () => this.writableCustomKeys(dto.tenantId),
    );

    const values = dto.values && typeof dto.values === 'object' ? dto.values : {};
    const resolve = (text: string) =>
      text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_m, key: string) => {
        const v = values[key];
        return v === undefined || v === null ? '' : String(v);
      });

    const outcome = await executeFlowHttp(cfg, resolve);

    let host = '';
    try {
      host = new URL(cfg.url).host;
    } catch {
      /* URL vacía o inválida */
    }
    this.logger.log(
      `http-test tenant=${dto.tenantId} host=${host || '-'} status=${outcome.status} ms=${outcome.durationMs}`,
    );

    let contentType: 'json' | 'text' = 'text';
    let body: unknown = undefined;
    let truncated = false;
    if (outcome.body !== undefined && outcome.body !== null) {
      if (typeof outcome.body === 'string') {
        body = outcome.body;
      } else {
        const json = JSON.stringify(outcome.body);
        if (json.length > HTTP_TEST_MAX_BODY) {
          body = json;
        } else {
          body = outcome.body;
          contentType = 'json';
        }
      }
      if (typeof body === 'string' && body.length > HTTP_TEST_MAX_BODY) {
        body = body.slice(0, HTTP_TEST_MAX_BODY);
        truncated = true;
      }
    }

    return {
      ok: outcome.ok,
      status: outcome.status,
      durationMs: outcome.durationMs,
      contentType,
      body,
      truncated,
      error: outcome.error,
    };
  }

  /**
   * «Si no responde». Rechaza plazos fuera de rango para que el usuario sepa
   * por qué no se guardó; los recordatorios que no caben antes del plazo se
   * descartan con un mensaje claro.
   */
  private sanitizeTimeout(raw: unknown): FlowTimeoutConfig | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const unit = (v: unknown): FlowTimeUnit =>
      TIME_UNITS.has(v as FlowTimeUnit) ? (v as FlowTimeUnit) : 'minutes';
    const amount = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
    };
    const out: FlowTimeoutConfig = {
      enabled: r.enabled === true,
      after: amount(r.after) || 30,
      unit: unit(r.unit),
    };
    const total = durationMs(out.after, out.unit);
    if (out.enabled && (total < TIMEOUT_MIN_MS || total > TIMEOUT_MAX_MS))
      throw new BadRequestException(
        '«Si no responde»: el plazo debe estar entre 1 minuto y 30 días',
      );

    const reminders: FlowTimeoutReminder[] = [];
    for (const item of (Array.isArray(r.reminders) ? r.reminders : []).slice(
      0,
      MAX_REMINDERS,
    )) {
      const x = (item ?? {}) as Record<string, unknown>;
      const rem: FlowTimeoutReminder = {
        after: amount(x.after) || 10,
        unit: unit(x.unit),
        message: String(x.message || '').slice(0, 1000),
      };
      if (x.repeatOptions === true) rem.repeatOptions = true;
      const t = (x.template ?? null) as Record<string, unknown> | null;
      const name = String(t?.name || '').trim();
      if (name) {
        if (!/^[a-z0-9_]{1,512}$/.test(name))
          throw new BadRequestException(
            `«Si no responde»: el nombre de plantilla «${name}» no es válido (minúsculas, números y _)`,
          );
        const language = String(t?.language || 'es')
          .trim()
          .slice(0, 15);
        rem.template = {
          name,
          language,
          params: (Array.isArray(t?.params) ? t!.params : [])
            .slice(0, MAX_TEMPLATE_PARAMS)
            .map((p) => String(p ?? '').slice(0, 500)),
        };
      }
      const ms = durationMs(rem.after, rem.unit);
      if (out.enabled && (ms < TIMEOUT_MIN_MS || ms >= total))
        throw new BadRequestException(
          '«Si no responde»: cada recordatorio debe ser de al menos 1 minuto y antes del plazo final',
        );
      reminders.push(rem);
    }
    if (reminders.length) out.reminders = reminders;
    return out.enabled || reminders.length ? out : undefined;
  }

  /** Qué hacer si escribe otra cosa en un mensaje con botones. Sin ajustes = undefined. */
  private sanitizeNoMatch(raw: unknown): FlowNoMatch | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const out: FlowNoMatch = {};
    if (r.mode === 'branch') out.mode = 'branch';
    const message = String(r.message || '').trim();
    if (message) out.message = message.slice(0, 1000);
    if (r.repeatOptions === false) out.repeatOptions = false;
    const n = Number(r.maxRetries);
    if (r.maxRetries != null && r.maxRetries !== '' && Number.isFinite(n))
      out.maxRetries = Math.min(
        Math.max(Math.floor(n), 0),
        MAX_NO_MATCH_RETRIES,
      );
    if (r.ai === true) out.ai = true;
    if (r.transcribeAudio === true) out.transcribeAudio = true;
    if (AI_MODES.has(r.aiMode as string))
      out.aiMode = r.aiMode as FlowNoMatch['aiMode'];
    return Object.keys(out).length ? out : undefined;
  }

  /** Lista de textos sin vacíos ni repetidos (sin distinguir mayúsculas). */
  private cleanList(raw: unknown, max: number, maxLength: number): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(raw) ? raw : []) {
      const v = String(item ?? '')
        .trim()
        .slice(0, maxLength);
      const key = normalize(v);
      if (!v || seen.has(key)) continue;
      seen.add(key);
      out.push(v);
      if (out.length >= max) break;
    }
    return out;
  }

  private cleanVariable(v: unknown): string | undefined {
    const s = String(v || '').trim();
    return VARIABLE_RE.test(s) ? s : undefined;
  }
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
