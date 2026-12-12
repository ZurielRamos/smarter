import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { PortalApiService } from './portal-api.service';
import { PortalAccountService } from './portal-account.service';

/**
 * Fichas del portal de estudios para sistemas externos (token de API en `x-api-token`).
 *   GET /api/v1/reclutamiento/portal/studies?organization=research-central
 * Devuelve la ficha pública de cada cuenta de reclutamiento conectada a la organización con la ficha visible.
 */
@Controller('v1/reclutamiento/portal')
@UseGuards(ApiTokenGuard)
export class PortalApiController {
  constructor(
    private readonly portal: PortalApiService,
    private readonly account: PortalAccountService,
  ) {}

  @Get('studies')
  studies(@Query('organization') organization: string, @Req() req: any) {
    return this.portal.studies(organization, req.user);
  }

  /** Esquema del formulario de registro (mini encuesta). */
  @Get('application-form')
  form(@Query('organization') organization: string, @Req() req: any) {
    return this.portal.applicationForm(organization, req.user);
  }

  /** Registra a un postulante en la base central. Requiere un token de administrador de la organización. */
  @Post('applications')
  apply(@Query('organization') organization: string, @Query('record') record: string | undefined, @Body() body: unknown, @Req() req: any) {
    return this.portal.apply(organization, body, req.user, record || undefined);
  }

  /** Envía el código de WhatsApp a quien ya trabajó con la organización (por su documento). */
  @Post('registration/identify')
  identify(@Query('organization') organization: string, @Body() body: { documentNumber?: string }, @Req() req: any) {
    return this.portal.identify(organization, String(body?.documentNumber ?? ''), req.user);
  }

  /** Verifica el código y devuelve lo que ya se sabe de la persona. */
  @Post('registration/verify')
  verify(@Query('organization') organization: string, @Body() body: { documentNumber?: string; otpId?: string; code?: string }, @Req() req: any) {
    return this.portal.verifyIdentity(organization, String(body?.documentNumber ?? ''), String(body?.otpId ?? ''), String(body?.code ?? ''), req.user);
  }

  // ── Cuenta en la plataforma de encuestadores ──
  // Las llama el servidor de la plataforma con su token; el documento y la contraseña vienen de la persona.

  /** Inicio de sesión con documento y contraseña. */
  @Post('account/login')
  async login(@Query('organization') organization: string, @Body() body: { documentNumber?: string; password?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.login(org, String(body?.documentNumber ?? ''), String(body?.password ?? ''));
  }

  /** Código de inicio de sesión por WhatsApp. */
  @Post('account/code/request')
  async requestCode(@Query('organization') organization: string, @Body() body: { documentNumber?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.requestLoginCode(org, String(body?.documentNumber ?? ''));
  }

  @Post('account/code/verify')
  async verifyCode(@Query('organization') organization: string, @Body() body: { documentNumber?: string; otpId?: string; code?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.verifyLoginCode(org, String(body?.documentNumber ?? ''), String(body?.otpId ?? ''), String(body?.code ?? ''));
  }

  /** Envía el enlace para restablecer la contraseña. */
  @Post('account/password/forgot')
  async forgot(@Query('organization') organization: string, @Body() body: { documentNumber?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.forgotPassword(org, String(body?.documentNumber ?? ''));
  }

  /** Comprueba un enlace de contraseña sin usarlo. */
  @Post('account/password/check')
  async check(@Query('organization') organization: string, @Body() body: { token?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.checkToken(org, String(body?.token ?? ''));
  }

  /** Crea o cambia la contraseña con un enlace válido. */
  @Post('account/password/set')
  async set(@Query('organization') organization: string, @Body() body: { token?: string; password?: string }, @Req() req: any) {
    const org = await this.portal.accountOrganization(organization, req.user);
    return this.account.setPassword(org, String(body?.token ?? ''), String(body?.password ?? ''));
  }
}
