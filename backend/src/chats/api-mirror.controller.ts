import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { ClientRecord } from '../records/record.entity';
import { Tenant } from '../tenants/tenant.entity';
import { TenantRole, isAdminRole } from '../users/enums/tenant-role.enum';
import { UserTenant } from '../users/user-tenant.entity';
import { ChatsService } from './chats.service';
import { Conversation } from './conversation.entity';
import { Inbox } from './inbox.entity';
import { Message } from './message.entity';

/** Máximo de WhatsApp para un documento (100 MB). */
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Cursor de paginación estable: fecha + id, para que dos filas con la misma fecha no se pierdan ni se repitan. */
function decodeCursor(cursor?: string): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = new Date(iso ?? '');
  if (!id || Number.isNaN(at.getTime())) throw new BadRequestException('Cursor no válido');
  return { at, id };
}
const encodeCursor = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
const clampLimit = (raw: string | undefined, def: number, max: number) => Math.min(Math.max(Number.parseInt(raw ?? '', 10) || def, 1), max);

/**
 * API para espejar bandejas en otra plataforma (Research Platform): exportación completa del historial, envío de
 * texto, archivos y reacciones como el usuario del token, y lectura puntual para los eventos del socket.
 * Rutas: /api/v1/:slug/mirror/...  · Autenticación: token de API (x-api-token). Solo administradores del tenant.
 * Solo lee y reutiliza la lógica de envío de ChatsService: no cambia cómo Smarter guarda ni envía.
 */
@Controller('v1/:slug/mirror')
@UseGuards(ApiTokenGuard)
// Límites propios: la importación del historial pide los mensajes de cada conversación (cientos de peticiones
// seguidas desde un solo servidor). El límite general (100/min) es para usuarios; este es para un administrador
// con token, y aun así acota el abuso.
@Throttle({
  short: { limit: 30, ttl: 1000 },
  medium: { limit: 1500, ttl: 60_000 },
  long: { limit: 60_000, ttl: 3_600_000 },
})
export class ApiMirrorController {
  constructor(
    private readonly chatsService: ChatsService,
    @InjectRepository(Tenant) private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(Inbox) private readonly inboxRepo: Repository<Inbox>,
    @InjectRepository(Conversation) private readonly conversationRepo: Repository<Conversation>,
    @InjectRepository(Message) private readonly messageRepo: Repository<Message>,
    @InjectRepository(ClientRecord) private readonly recordRepo: Repository<ClientRecord>,
    @InjectRepository(UserTenant) private readonly userTenantRepo: Repository<UserTenant>,
  ) {}

  // ---------- acceso ----------

  private async adminTenant(user: any, slug: string): Promise<string> {
    let tenantId: string;
    let role: TenantRole;
    if (user.isSuperAdmin) {
      const tenant = await this.tenantRepo.findOne({ where: { slug } });
      if (!tenant) throw new NotFoundException('Cuenta no encontrada');
      tenantId = tenant.id;
      role = TenantRole.ADMIN;
    } else {
      const tr = user.tenantRoles?.find((r: any) => r.tenant.slug === slug);
      if (!tr) throw new ForbiddenException('No tienes acceso a esta cuenta');
      tenantId = tr.tenantId;
      role = tr.role;
    }
    if (!isAdminRole(role)) throw new ForbiddenException('El espejo requiere un usuario administrador');
    return tenantId;
  }

  private async inboxOf(tenantId: string, inboxId: string) {
    const inbox = await this.inboxRepo.findOne({ where: { id: inboxId } });
    if (!inbox || inbox.tenantId !== tenantId) throw new ForbiddenException('No tienes acceso a esta bandeja');
    return inbox;
  }

  private async conversationOf(tenantId: string, conversationId: string) {
    const conv = await this.conversationRepo.findOne({ where: { id: conversationId } });
    if (!conv) throw new NotFoundException('Conversación no encontrada');
    await this.inboxOf(tenantId, conv.inboxId);
    return conv;
  }

  // ---------- vistas ----------

  private async conversationViews(convs: Conversation[], tenantId: string) {
    const recordIds = [...new Set(convs.map((c) => c.recordId).filter((x): x is string => !!x))];
    const records = recordIds.length ? await this.recordRepo.find({ where: { id: In(recordIds) } }) : [];
    const byRecord = new Map(records.map((r) => [r.id, r]));
    const assigneeIds = [...new Set(records.map((r) => r.assignedTo).filter((x): x is string => !!x))];
    const members = assigneeIds.length
      ? await this.userTenantRepo.find({ where: { tenantId, userId: In(assigneeIds) }, relations: { user: true } })
      : [];
    const byUser = new Map(members.map((m) => [m.userId, m.user]));
    return convs.map((c) => {
      const r = c.recordId ? byRecord.get(c.recordId) : undefined;
      const assignee = r?.assignedTo ? byUser.get(r.assignedTo) : undefined;
      return {
        id: c.id,
        inboxId: c.inboxId,
        /** wa_id del contacto (teléfono con indicativo, solo dígitos). */
        contactId: c.contactId,
        contactName: c.contactName,
        status: c.status,
        labelIds: c.labelIds ?? [],
        lastMessageAt: c.lastMessageAt,
        /** Mensajes del contacto que nadie del equipo ha leído todavía. */
        unreadCount: c.unreadCount ?? 0,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        record: r
          ? {
              id: r.id,
              firstName: r.firstName,
              lastName: r.lastName,
              phone: r.phone,
              email: r.email,
              assignedTo: r.assignedTo ?? null,
              /** El asignado, con su correo: así la otra plataforma lo relaciona con su propio usuario. */
              assignee: assignee ? { id: assignee.id, name: assignee.name, email: assignee.email } : null,
            }
          : null,
      };
    });
  }

  private async messageViews(msgs: Message[]) {
    return msgs.map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      direction: m.direction,
      messageType: m.messageType,
      content: m.content,
      mediaUrl: m.mediaUrl,
      mediaMimeType: m.mediaMimeType,
      externalId: m.externalId,
      replyToExternalId: m.replyToExternalId,
      templateName: m.templateName,
      status: m.status,
      source: m.source,
      interactive: m.interactive,
      reactions: m.reactions,
      clientMessageId: m.clientMessageId,
      sender: m.sender ? { id: m.sender.id, name: m.sender.name, email: m.sender.email } : null,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));
  }

  // ---------- lectura ----------

  /** Bandejas de WhatsApp del tenant, con su phoneNumberId de Meta para relacionarlas con una línea. */
  @Get('inboxes')
  async inboxes(@Req() req: any, @Param('slug') slug: string) {
    const tenantId = await this.adminTenant(req.user, slug);
    const rows = await this.inboxRepo.find({ where: { tenantId }, order: { name: 'ASC' } });
    return rows.map((i) => ({
      id: i.id,
      /** Cuenta de Smarter: el socket (/ws) la pide en `tenantId` para unirse a sus eventos. */
      tenantId: i.tenantId,
      name: i.name,
      channel: i.channel,
      status: i.status,
      channelName: i.channelName,
      phoneNumberId: i.phoneNumberId,
      wabaId: i.wabaId,
    }));
  }

  /** Miembros activos del tenant, con su correo. */
  @Get('members')
  async members(@Req() req: any, @Param('slug') slug: string) {
    const tenantId = await this.adminTenant(req.user, slug);
    const rows = await this.userTenantRepo.find({ where: { tenantId, status: 'active' }, relations: { user: true } });
    return rows.filter((r) => r.user).map((r) => ({ id: r.user.id, name: r.user.name, email: r.user.email, role: r.role }));
  }

  /**
   * Conversaciones de una bandeja, de la más antigua a la más nueva (para importar todo). Con `updatedSince`,
   * solo las cambiadas desde esa fecha, en orden de cambio (para ponerse al día tras una desconexión).
   */
  @Get('inboxes/:inboxId/conversations')
  async conversations(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('inboxId', ParseUUIDPipe) inboxId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('updatedSince') updatedSince?: string,
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.inboxOf(tenantId, inboxId);
    const take = clampLimit(limit, 100, 200);
    const by = updatedSince ? 'updatedAt' : 'createdAt';
    const after = decodeCursor(cursor);
    const qb = this.conversationRepo.createQueryBuilder('c').where('c.inboxId = :inboxId', { inboxId });
    if (updatedSince) {
      const since = new Date(updatedSince);
      if (Number.isNaN(since.getTime())) throw new BadRequestException('updatedSince no válido');
      qb.andWhere('c.updatedAt > :since', { since });
    }
    if (after) {
      qb.andWhere(new Brackets((w) => w.where(`c.${by} > :at`, { at: after.at }).orWhere(`c.${by} = :at AND c.id > :id`, { at: after.at, id: after.id })));
    }
    const rows = await qb.orderBy(`c.${by}`, 'ASC').addOrderBy('c.id', 'ASC').take(take + 1).getMany();
    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    return {
      data: await this.conversationViews(page, tenantId),
      nextCursor: rows.length > take && last ? encodeCursor(last[by], last.id) : null,
    };
  }

  @Get('conversations/:id')
  async conversation(@Req() req: any, @Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    const tenantId = await this.adminTenant(req.user, slug);
    const conv = await this.conversationOf(tenantId, id);
    return (await this.conversationViews([conv], tenantId))[0];
  }

  /** Todos los mensajes de una conversación, del más antiguo al más nuevo, incluidas notas internas. */
  @Get('conversations/:id/messages')
  async messages(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.conversationOf(tenantId, id);
    const take = clampLimit(limit, 200, 500);
    const after = decodeCursor(cursor);
    const qb = this.messageRepo
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.sender', 'sender')
      .where('m.conversationId = :id', { id });
    if (after) {
      qb.andWhere(new Brackets((w) => w.where('m.createdAt > :at', { at: after.at }).orWhere('m.createdAt = :at AND m.id > :mid', { at: after.at, mid: after.id })));
    }
    const rows = await qb.orderBy('m.createdAt', 'ASC').addOrderBy('m.id', 'ASC').take(take + 1).getMany();
    const page = rows.slice(0, take);
    const last = page[page.length - 1];
    return { data: await this.messageViews(page), nextCursor: rows.length > take && last ? encodeCursor(last.createdAt, last.id) : null };
  }

  /** Un mensaje, para completar lo que llega por el socket. */
  @Get('messages/:id')
  async message(@Req() req: any, @Param('slug') slug: string, @Param('id', ParseUUIDPipe) id: string) {
    const tenantId = await this.adminTenant(req.user, slug);
    const m = await this.messageRepo.findOne({ where: { id }, relations: { sender: true } });
    if (!m) throw new NotFoundException('Mensaje no encontrado');
    await this.conversationOf(tenantId, m.conversationId);
    return (await this.messageViews([m]))[0];
  }

  // ---------- envío (como el usuario del token) ----------

  @Post('conversations/:id/send')
  async send(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { content?: string; replyToExternalId?: string; clientMessageId?: string },
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.conversationOf(tenantId, id);
    const content = typeof body?.content === 'string' ? body.content.trim() : '';
    if (!content) throw new BadRequestException('Escribe un mensaje');
    const message = await this.chatsService.sendMessage(id, content.slice(0, 4096), 'text', req.user.id, body.replyToExternalId || undefined, {
      clientMessageId: typeof body.clientMessageId === 'string' ? body.clientMessageId.slice(0, 64) : undefined,
    });
    return (await this.messageViews([await this.withSender(message)]))[0];
  }

  /** Archivo o nota de voz: la misma ruta que usa la interfaz de Smarter (convierte audio, valida tamaños). */
  @Post('conversations/:id/media')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  async media(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { caption?: string; clientMessageId?: string },
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.conversationOf(tenantId, id);
    if (!file) throw new BadRequestException('Adjunta el archivo en el campo "file"');
    const message = await this.chatsService.sendMediaMessage(
      id,
      file,
      req.user.id,
      typeof body?.caption === 'string' && body.caption.trim() ? body.caption.slice(0, 1024) : undefined,
      typeof body?.clientMessageId === 'string' ? body.clientMessageId.slice(0, 64) : undefined,
    );
    return (await this.messageViews([await this.withSender(message)]))[0];
  }

  @Post('conversations/:id/messages/:messageId/reaction')
  async react(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() body: { emoji?: string },
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.conversationOf(tenantId, id);
    return this.chatsService.reactToMessage(id, messageId, typeof body?.emoji === 'string' ? body.emoji : '');
  }

  /**
   * Abre (o encuentra) el chat de un número en la bandeja, para que el Research Platform le escriba por primera vez
   * (una plantilla). Devuelve la conversación con el mismo formato que `GET conversations/:id`.
   */
  @Post('inboxes/:inboxId/conversations')
  async openConversation(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('inboxId', ParseUUIDPipe) inboxId: string,
    @Body() body: { phone?: string; name?: string },
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.inboxOf(tenantId, inboxId);
    const phone = typeof body?.phone === 'string' ? body.phone.replace(/\D/g, '') : '';
    if (!/^\d{8,15}$/.test(phone)) throw new BadRequestException('Número no válido');
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 120) : undefined;
    const conv = await this.chatsService.openWhatsappConversationByPhone(inboxId, phone, name);
    return (await this.conversationViews([conv], tenantId))[0];
  }
  // ---------- plantillas ----------

  /**
   * Plantillas aprobadas de la bandeja (las de su WABA en Meta), con sus componentes. Mismo formato que la Graph
   * API, para que el Research Platform las normalice igual que las de sus líneas directas.
   */
  @Get('inboxes/:inboxId/templates')
  async templates(@Req() req: any, @Param('slug') slug: string, @Param('inboxId', ParseUUIDPipe) inboxId: string) {
    const tenantId = await this.adminTenant(req.user, slug);
    const inbox = await this.inboxOf(tenantId, inboxId);
    if (inbox.channel !== 'whatsapp' || !inbox.accessToken || !inbox.wabaId) {
      throw new BadRequestException('La bandeja no es de WhatsApp o no tiene cuenta de mensajería');
    }
    const url = `https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates?fields=name,language,status,category,components&limit=100`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${inbox.accessToken}` } }).catch(() => null);
    if (!res || !res.ok) throw new BadRequestException('No se pudieron leer las plantillas de Meta');
    const data = await res.json();
    return (data?.data ?? [])
      .filter((t: any) => t?.status === 'APPROVED')
      .map((t: any) => ({ id: t.id ?? t.name, name: t.name, language: t.language, status: t.status, category: t.category ?? null, components: t.components ?? [] }));
  }

  /**
   * Sube el archivo de la cabecera de una plantilla a la Media API de Meta de la bandeja y devuelve su `id`. El
   * Research Platform lo pone en el componente de cabecera al enviar la plantilla.
   */
  @Post('inboxes/:inboxId/template-media')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  async templateMedia(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('inboxId', ParseUUIDPipe) inboxId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    const inbox = await this.inboxOf(tenantId, inboxId);
    if (!file) throw new BadRequestException('Adjunta el archivo en el campo "file"');
    if (inbox.channel !== 'whatsapp' || !inbox.accessToken || !inbox.phoneNumberId) {
      throw new BadRequestException('La bandeja no es de WhatsApp o no está conectada');
    }
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname);
    const res = await fetch(`https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${inbox.accessToken}` },
      body: form,
    }).catch(() => null);
    const out = res ? await res.json().catch(() => null) : null;
    if (!res || !res.ok || !out?.id) throw new BadRequestException('No se pudo subir el archivo a Meta');
    // El Research Platform guarda esto como `id` del media en el componente de cabecera.
    return { id: out.id };
  }

  /**
   * Envía una plantilla por la bandeja. `components` ya viene armado por el Research Platform (cabecera con media
   * o variables, cuerpo con parámetros, botones). Reutiliza el envío de ChatsService, que persiste el mensaje.
   */
  @Post('conversations/:id/template')
  async sendTemplate(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { templateName?: string; language?: string; components?: any[]; clientMessageId?: string },
  ) {
    const tenantId = await this.adminTenant(req.user, slug);
    await this.conversationOf(tenantId, id);
    const name = typeof body?.templateName === 'string' ? body.templateName.trim() : '';
    const language = typeof body?.language === 'string' ? body.language.trim() : '';
    if (!name || !language) throw new BadRequestException('Falta el nombre o el idioma de la plantilla');
    const components = Array.isArray(body?.components) ? body.components : [];
    const message = await this.chatsService.sendTemplateMessage(id, name, language, components, req.user.id);
    return (await this.messageViews([await this.withSender(message)]))[0];
  }

  private async withSender(m: Message): Promise<Message> {
    if (m.sender || !m.senderId) return m;
    return (await this.messageRepo.findOne({ where: { id: m.id }, relations: { sender: true } })) ?? m;
  }
}
