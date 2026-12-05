import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { Tenant } from '../tenants/tenant.entity';
import { TenantRole, isAdminRole } from '../users/enums/tenant-role.enum';
import { ConversationFlowsService } from '../conversation-flows/conversation-flows.service';
import { normalizeTriggers } from '../conversation-flows/flow-triggers.util';
import { ChatsService, FlowStartTemplate } from './chats.service';

/**
 * API pública de flujos conversacionales.
 * Rutas: /api/v1/:slug/flows
 * Autenticación: API Token (header x-api-token)
 */
@Controller('v1/:slug/flows')
@UseGuards(ApiTokenGuard)
export class ApiFlowsController {
  constructor(
    private readonly chatsService: ChatsService,
    private readonly flowsService: ConversationFlowsService,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
  ) {}

  private async resolveTenant(
    user: any,
    slug: string,
  ): Promise<{ tenantId: string; role: TenantRole }> {
    if (user.isSuperAdmin) {
      const tenant = await this.tenantRepo.findOne({ where: { slug } });
      if (!tenant) throw new NotFoundException('Cuenta no encontrada');
      return { tenantId: tenant.id, role: TenantRole.ADMIN };
    }
    const tenantRole = user.tenantRoles?.find(
      (tr: any) => tr.tenant.slug === slug,
    );
    if (!tenantRole)
      throw new ForbiddenException('No tienes acceso a esta cuenta');
    return { tenantId: tenantRole.tenantId, role: tenantRole.role };
  }

  /**
   * GET /api/v1/:slug/flows
   * Flujos de la cuenta (id, nombre, estado).
   */
  @Get()
  async findAll(@Req() req: any, @Param('slug') slug: string) {
    const { tenantId } = await this.resolveTenant(req.user, slug);
    const flows = await this.flowsService.findAll(tenantId);
    return flows.map((f) => ({ id: f.id, name: f.name, status: f.status }));
  }

  /**
   * POST /api/v1/:slug/flows/:flowId/start
   * Inicia un flujo activo para un contacto. Solo administradores.
   *
   * Destinatario: `conversationId`, o `inboxId` con `recordId` o `phone`.
   * `variables` quedan disponibles como {{clave}} en el flujo.
   * Si la ventana de 24 h está cerrada (WhatsApp) se exige `template`: se
   * envía y el flujo empieza cuando el contacto responda.
   */
  @Post(':flowId/start')
  async start(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('flowId') flowId: string,
    @Body()
    body: {
      conversationId?: string;
      inboxId?: string;
      recordId?: string;
      phone?: string;
      variables?: Record<string, string>;
      template?: FlowStartTemplate | null;
    },
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    if (!isAdminRole(role))
      throw new ForbiddenException(
        'Necesitas permisos de administrador para iniciar flujos.',
      );
    if (!/^[0-9a-f-]{36}$/i.test(flowId))
      throw new BadRequestException('flowId no es válido');
    const conversationId =
      await this.chatsService.resolveConversationForFlowStart(tenantId, {
        conversationId: body?.conversationId,
        inboxId: body?.inboxId,
        recordId: body?.recordId,
        phone: body?.phone,
      });
    return this.chatsService.startFlowInConversation(conversationId, flowId, {
      source: 'api',
      variables: body?.variables,
      template: body?.template ?? null,
      performedBy: req.user?.id ?? null,
    });
  }

  /**
   * POST /api/v1/:slug/flows/:flowId/webhook
   * Disparador «Webhook» del flujo. Autenticación: el token de API del usuario
   * (x-api-token), que debe ser administrador de la cuenta. El flujo debe estar
   * activo y tener un disparador Webhook.
   *
   * Destinatario: `conversationId`, o `inboxId` con `recordId` o `phone`
   * (`inboxId` es opcional si el disparador tiene una sola bandeja).
   *
   * Dos caminos según la ventana de 24 h:
   *  - abierta: el flujo empieza ya (`window_status` = open).
   *  - cerrada: se envía la plantilla del disparador (o `template` de la
   *    petición) y el flujo empieza cuando el contacto responde
   *    (`window_status` = closed).
   */
  @Post(':flowId/webhook')
  async webhook(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('flowId') flowId: string,
    @Body()
    body: {
      conversationId?: string;
      inboxId?: string;
      recordId?: string;
      phone?: string;
      variables?: Record<string, string>;
      template?: FlowStartTemplate | null;
    },
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    if (!isAdminRole(role))
      throw new ForbiddenException(
        'Necesitas permisos de administrador para iniciar flujos.',
      );
    const flow = await this.flowsService.loadForTenant(tenantId, flowId);
    const triggers = flow ? normalizeTriggers(flow.triggers) : null;
    const trigger = triggers?.items.find((i) => i.type === 'webhook');
    if (!flow || !triggers || triggers.subflowOnly || !trigger)
      throw new NotFoundException(
        'El flujo no existe o no tiene un disparador Webhook',
      );
    const allowed = triggers.inboxIds;
    let inboxId = body?.inboxId;
    if (!inboxId && allowed.length === 1) inboxId = allowed[0];
    const conversationId =
      await this.chatsService.resolveConversationForFlowStart(tenantId, {
        conversationId: body?.conversationId,
        inboxId,
        recordId: body?.recordId,
        phone: body?.phone,
      });
    // Plantilla del camino «ventana cerrada»: la de la petición o la del disparador.
    const values: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(body?.variables ?? {}).map(([k, v]) => [k, String(v)]),
      ),
      ...(body?.phone ? { phone: String(body.phone) } : {}),
    };
    const fromTrigger: FlowStartTemplate | null = trigger.closedTemplate
      ? {
          name: trigger.closedTemplate.name,
          language: trigger.closedTemplate.language,
          params: (trigger.closedTemplate.params ?? []).map((p) =>
            p.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => values[k] ?? ''),
          ),
        }
      : null;
    return this.chatsService.startFlowInConversation(conversationId, flowId, {
      source: 'webhook',
      variables: body?.variables,
      template: body?.template?.name ? body.template : fromTrigger,
      performedBy: req.user?.id ?? null,
      startRef: trigger.id,
      allowedInboxIds: allowed,
    });
  }

  /**
   * POST /api/v1/:slug/flows/:flowId/events
   * Avisa que llegó el evento que esperaba un nodo «Esperar evento»: la
   * conversación del contacto sigue por «Evento recibido». Solo administradores.
   *
   * Destinatario: igual que en `/webhook` (`conversationId`, o `inboxId` con
   * `recordId` o `phone`). `variables` se suman a las del flujo. Responde 409 si
   * la conversación no está esperando un evento en ese flujo.
   */
  @Post(':flowId/events')
  async event(
    @Req() req: any,
    @Param('slug') slug: string,
    @Param('flowId') flowId: string,
    @Body()
    body: {
      conversationId?: string;
      inboxId?: string;
      recordId?: string;
      phone?: string;
      variables?: Record<string, string>;
    },
  ) {
    const { tenantId, role } = await this.resolveTenant(req.user, slug);
    if (!isAdminRole(role))
      throw new ForbiddenException(
        'Necesitas permisos de administrador para continuar flujos.',
      );
    if (!/^[0-9a-f-]{36}$/i.test(flowId))
      throw new BadRequestException('flowId no es válido');
    const flow = await this.flowsService.loadForTenant(tenantId, flowId);
    if (!flow) throw new NotFoundException('Flujo no encontrado');
    const conversationId =
      await this.chatsService.resolveConversationForFlowStart(tenantId, {
        conversationId: body?.conversationId,
        inboxId: body?.inboxId,
        recordId: body?.recordId,
        phone: body?.phone,
      });
    return this.chatsService.resumeFlowEvent(conversationId, flowId, {
      variables: body?.variables,
    });
  }
}
