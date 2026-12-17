import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { Tenant } from '../tenants/tenant.entity';
import { Inbox } from '../chats/inbox.entity';
import { withMessagingAccount } from '../chats/whatsapp-messaging-account.util';
import { MailService } from '../mail/mail.service';
import { EmailDomainService } from '../providers/email-domain.service';
import { MailgunService } from '../providers/mailgun.service';
import * as nodemailer from 'nodemailer';
import { CursosOtpService } from '../cursos/cursos-otp.service';
import { phoneKey } from '../contact-network/contact-network.service';
import { PortalAccountToken, PortalCredential, PortalTokenPurpose } from './entities/portal-account.entity';
import { emailFor, MessageVars, PORTAL_TEMPLATE_KIND, PortalTemplateKey, templateComponents } from './portal-messages';

const SETUP_TTL_MS = 48 * 3600_000;
const RESET_TTL_MS = 2 * 3600_000;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const BCRYPT_ROUNDS = 12;
/** Hash de relleno: con documentos inexistentes se compara igual, para no revelar cuáles existen por el tiempo de respuesta. */
const DUMMY_HASH = bcrypt.hashSync('relleno-no-es-una-contraseña', BCRYPT_ROUNDS);
const TEMPLATE_CACHE_MS = 10 * 60_000;

export interface CentralPerson {
  id: string;
  first_name: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  country_code: string | null;
}

export const documentLookupKey = (doc: unknown) => String(doc ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');

/** Persona de la base central con ese documento (la más antigua si hubiera varias). */
export async function findCentralPerson(ds: DataSource, orgId: string, documentNumber: string): Promise<CentralPerson | null> {
  const key = documentLookupKey(documentNumber);
  if (key.length < 4 || key.length > 20) throw new BadRequestException('Ingresa un número de documento válido');
  const [row] = await ds.query(
    `SELECT id, first_name, full_name, email, phone, country_code FROM clients
      WHERE tenant_id = $1 AND deleted_at IS NULL AND regexp_replace(upper(coalesce(document_number, '')), '[^0-9A-Z]', '', 'g') = $2
      ORDER BY created_at LIMIT 1`,
    [orgId, key],
  );
  return row ?? null;
}

const maskEmail = (e: string) => {
  const [u, d] = e.split('@');
  return `${u.slice(0, 2)}***@${d}`;
};
const maskPhone = (p: string) => `••••${p.slice(-4)}`;
const firstName = (p: CentralPerson) => (p.first_name || p.full_name || '').trim().split(/\s+/)[0] || '';

export interface PortalUser {
  recordId: string;
  name: string;
}

/** Límite simple en memoria por clave (documento): frena el abuso de envíos de WhatsApp y correos. */
class Throttle {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly gapMs: number) {}
  check(key: string) {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max || (recent.length && now - recent[recent.length - 1] < this.gapMs)) {
      throw new HttpException('Espera un momento antes de volver a intentarlo', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.hits.clear();
  }
}

/**
 * Cuenta de la persona en la plataforma de encuestadores: contraseña (solo en la central), enlaces de un solo uso
 * para crearla o restablecerla, inicio de sesión con contraseña o con código por WhatsApp, y los mensajes de cada
 * proceso (correo fijo y plantilla de WhatsApp elegida en «Portal de la organización»).
 */
@Injectable()
export class PortalAccountService {
  private readonly logger = new Logger(PortalAccountService.name);
  private readonly templateCache = new Map<string, { at: number; list: { name: string; language: string; components: any[] }[] }>();
  private readonly codeThrottle = new Throttle(5, 3600_000, 45_000);
  private readonly linkThrottle = new Throttle(3, 3600_000, 60_000);

  constructor(
    private readonly ds: DataSource,
    @InjectRepository(PortalCredential) private readonly credentials: Repository<PortalCredential>,
    @InjectRepository(PortalAccountToken) private readonly tokens: Repository<PortalAccountToken>,
    @InjectRepository(Inbox) private readonly inboxes: Repository<Inbox>,
    private readonly mail: MailService,
    private readonly otp: CursosOtpService,
    private readonly emailDomains: EmailDomainService,
    private readonly mailgun: MailgunService,
  ) {}

  // ── Registro ──

  /**
   * Después del formulario de registro: si la persona aún no tiene contraseña, recibe el enlace para crearla;
   * si ya la tiene, un agradecimiento por actualizar sus datos. Nunca hace fallar el registro.
   */
  async afterApplication(org: Tenant, recordId: string): Promise<{ hasPassword: boolean; passwordLink: boolean; sentTo: { email?: string; whatsapp?: string } }> {
    let hasPassword = false;
    try {
      const person = await this.person(org.id, recordId);
      if (!person) return { hasPassword, passwordLink: false, sentTo: {} };
      hasPassword = await this.credentials.exists({ where: { recordId } });
      if (hasPassword) {
        return { hasPassword, passwordLink: false, sentTo: await this.send(org, person, 'profileUpdated', { url: this.platformUrl(org) ?? undefined }) };
      }
      const link = await this.issueLink(org, person.id, 'setup');
      if (!link) return { hasPassword, passwordLink: false, sentTo: {} };
      const sentTo = await this.send(org, person, 'accountConfirmation', link);
      // El enlace solo cuenta como enviado si salió por algún canal.
      return { hasPassword, passwordLink: !!(sentTo.email || sentTo.whatsapp), sentTo };
    } catch (err) {
      this.logger.error(`Mensajes del registro (${recordId}): ${(err as Error)?.message || err}`);
      return { hasPassword, passwordLink: false, sentTo: {} };
    }
  }

  // ── Contraseña ──

  /** Comprueba un enlace sin usarlo (para mostrar el formulario). */
  async checkToken(org: Tenant, token: string) {
    const t = await this.validToken(org.id, token);
    const person = await this.person(org.id, t.recordId);
    if (!person) throw new BadRequestException('El enlace no es válido o ya venció');
    return { purpose: t.purpose, name: firstName(person) };
  }

  /** Crea o cambia la contraseña con un enlace válido (que queda usado) e inicia la sesión. */
  async setPassword(org: Tenant, token: string, password: string): Promise<PortalUser> {
    assertPasswordPolicy(password);
    const t = await this.validToken(org.id, token);
    // Uso único aunque lleguen dos envíos a la vez.
    const used = await this.tokens.update({ id: t.id, usedAt: IsNull() }, { usedAt: new Date() });
    if (!used.affected) throw new BadRequestException('El enlace no es válido o ya venció');
    const person = await this.person(org.id, t.recordId);
    if (!person) throw new BadRequestException('El enlace no es válido o ya venció');
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const existing = await this.credentials.findOne({ where: { recordId: person.id } });
    await this.credentials.save({
      ...(existing ?? { organizationTenantId: org.id, recordId: person.id }),
      passwordHash: hash,
      passwordSetAt: new Date(),
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
    });
    // Los demás enlaces de esa persona dejan de servir.
    await this.tokens.update({ recordId: person.id, usedAt: IsNull() }, { usedAt: new Date() });
    if (t.purpose === 'setup') await this.send(org, person, 'accountActivated', { url: this.platformUrl(org) ?? undefined }).catch(() => undefined);
    return { recordId: person.id, name: firstName(person) };
  }

  /** Envía el enlace para restablecer la contraseña. Responde igual exista o no el documento. */
  async forgotPassword(org: Tenant, documentNumber: string) {
    const person = await findCentralPerson(this.ds, org.id, documentNumber);
    this.linkThrottle.check(`${org.id}:${documentLookupKey(documentNumber)}`);
    if (!person) return { ok: true };
    // Sin contraseña aún, el enlace es el de crearla (p. ej. se le perdió el de confirmación).
    const purpose: PortalTokenPurpose = (await this.credentials.exists({ where: { recordId: person.id } })) ? 'reset' : 'setup';
    const link = await this.issueLink(org, person.id, purpose);
    if (link) await this.send(org, person, purpose === 'reset' ? 'passwordReset' : 'accountConfirmation', link).catch(() => undefined);
    return { ok: true };
  }

  // ── Inicio de sesión ──

  async login(org: Tenant, documentNumber: string, password: string): Promise<PortalUser> {
    const person = await findCentralPerson(this.ds, org.id, documentNumber);
    const cred = person ? await this.credentials.findOne({ where: { recordId: person.id } }) : null;
    if (cred?.lockedUntil && cred.lockedUntil > new Date()) {
      throw new HttpException('Demasiados intentos. Espera unos minutos o restablece tu contraseña.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const ok = await bcrypt.compare(String(password ?? '').slice(0, 20), cred?.passwordHash ?? DUMMY_HASH);
    if (!person || !cred || !ok) {
      if (cred) {
        const failed = cred.failedAttempts + 1;
        await this.credentials.update(cred.id, { failedAttempts: failed, lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MS) : null });
      }
      throw new UnauthorizedException('Documento o contraseña incorrectos');
    }
    await this.credentials.update(cred.id, { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() });
    return { recordId: person.id, name: firstName(person) };
  }

  /** Código de inicio de sesión por WhatsApp. Responde igual exista o no el documento. */
  async requestLoginCode(org: Tenant, documentNumber: string) {
    return this.requestCode(org, documentNumber, 'loginCode');
  }

  async verifyLoginCode(org: Tenant, documentNumber: string, otpId: string, code: string): Promise<PortalUser> {
    const person = await this.verifyCode(org, documentNumber, otpId, code);
    const cred = await this.credentials.findOne({ where: { recordId: person.id } });
    if (cred) await this.credentials.update(cred.id, { lastLoginAt: new Date() });
    return { recordId: person.id, name: firstName(person) };
  }

  /** Código por WhatsApp al celular registrado con ese documento (registro o inicio de sesión). */
  async requestCode(org: Tenant, documentNumber: string, key: 'verificationCode' | 'loginCode') {
    const person = await findCentralPerson(this.ds, org.id, documentNumber);
    const tpl = this.template(org, key);
    if (!tpl) throw new BadRequestException('El envío de códigos por WhatsApp no está configurado');
    this.codeThrottle.check(`${org.id}:${documentLookupKey(documentNumber)}`);
    const dest = person?.phone ? phoneKey(person.phone, person.country_code) : null;
    if (!person || !dest) return { otpId: randomUUID() };
    const sent = await this.otp.requestWithConfig(org, { verificationChannel: 'phone', whatsappInboxId: tpl.inboxId, whatsappTemplateName: tpl.name, whatsappLanguage: tpl.language }, 'phone', dest);
    return { otpId: sent.otpId };
  }

  /** Comprueba un código enviado con `requestCode` y devuelve la persona. */
  async verifyCode(org: Tenant, documentNumber: string, otpId: string, code: string): Promise<CentralPerson> {
    const person = await findCentralPerson(this.ds, org.id, documentNumber);
    const { destination } = await this.otp.verify(String(otpId ?? ''), String(code ?? ''), org.id);
    if (!person?.phone || phoneKey(person.phone, person.country_code) !== phoneKey(destination, null)) throw new BadRequestException('Código incorrecto');
    return person;
  }

  // ── Internos ──

  private platformUrl(org: Tenant): string | null {
    return org.orgPortalConfig?.platformUrl || null;
  }

  /** Plantilla de WhatsApp de un proceso. El código de registro usa la configuración anterior si no hay una nueva. */
  private template(org: Tenant, key: PortalTemplateKey): { inboxId: string; name: string; language: string } | null {
    const cfg = org.orgPortalConfig;
    const inboxId = cfg?.whatsapp?.inboxId;
    const t = cfg?.whatsapp?.templates?.[key];
    if (inboxId && t?.name) return { inboxId, name: t.name, language: t.language || 'es' };
    const legacy = cfg?.registration;
    if (key === 'verificationCode' && legacy?.whatsappInboxId && legacy.whatsappTemplateName) {
      return { inboxId: legacy.whatsappInboxId, name: legacy.whatsappTemplateName, language: legacy.whatsappLanguage || 'es' };
    }
    return null;
  }

  private async person(orgId: string, recordId: string): Promise<CentralPerson | null> {
    const [row] = await this.ds.query(
      `SELECT id, first_name, full_name, email, phone, country_code FROM clients WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      [recordId, orgId],
    );
    return row ?? null;
  }

  private async issueLink(org: Tenant, recordId: string, purpose: PortalTokenPurpose): Promise<{ url: string; token: string } | null> {
    const base = this.platformUrl(org);
    if (!base) {
      this.logger.warn(`${org.slug}: falta el dominio de la plataforma de encuestadores; no se envió el enlace de contraseña`);
      return null;
    }
    // Un enlace vigente por persona y propósito.
    await this.tokens.update({ recordId, purpose, usedAt: IsNull() }, { usedAt: new Date() });
    const token = randomBytes(32).toString('base64url');
    await this.tokens.save({
      organizationTenantId: org.id,
      recordId,
      purpose,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + (purpose === 'setup' ? SETUP_TTL_MS : RESET_TTL_MS)),
      usedAt: null,
    });
    return { token, url: `${base}/portal/contrasena?token=${encodeURIComponent(token)}` };
  }

  private async validToken(orgId: string, token: string): Promise<PortalAccountToken> {
    const t = token ? await this.tokens.findOne({ where: { tokenHash: hashToken(String(token)) } }) : null;
    if (!t || t.organizationTenantId !== orgId || t.usedAt || t.expiresAt < new Date()) throw new BadRequestException('El enlace no es válido o ya venció');
    return t;
  }

  /** Envía el correo (si tiene) y el WhatsApp (si hay plantilla). Devuelve a dónde se envió, enmascarado. */
  private async send(org: Tenant, person: CentralPerson, key: PortalTemplateKey, extra: Partial<MessageVars>) {
    const vars: MessageVars = { name: firstName(person), organization: org.name, ...extra };
    const sentTo: { email?: string; whatsapp?: string } = {};
    const mail = emailFor(key, vars);
    if (mail && person.email) {
      try {
        await this.sendEmail(org, person.email, mail);
        sentTo.email = maskEmail(person.email);
      } catch (err) {
        this.logger.warn(`Correo ${key} a ${person.id}: ${(err as Error)?.message || err}`);
      }
    }
    const tpl = this.template(org, key);
    const phone = person.phone ? phoneKey(person.phone, person.country_code) : null;
    if (tpl && phone) {
      try {
        await this.sendWhatsApp(org, tpl, phone, PORTAL_TEMPLATE_KIND[key], vars);
        sentTo.whatsapp = maskPhone(phone);
      } catch (err) {
        this.logger.warn(`WhatsApp ${key} a ${person.id}: ${(err as Error)?.message || err}`);
      }
    }
    return sentTo;
  }

  /**
   * Correo por el canal elegido en «Comunicación»: un inbox «email_transaccional» (Mailgun, dominio verificado) o
   * «email» (su SMTP). Sin canal elegido, el correo de Smarter.
   */
  private async sendEmail(org: Tenant, to: string, mail: { subject: string; html: string; text: string }) {
    const inboxId = org.orgPortalConfig?.email?.inboxId;
    if (!inboxId) return this.mail.sendRaw({ to, ...mail });
    const inbox = await this.inboxes.findOne({ where: { id: inboxId } });
    if (!inbox || inbox.tenantId !== org.id) throw new Error('El canal de correo de la plataforma no existe');
    if (inbox.channel === 'email_transaccional') {
      const cfg = await this.emailDomains.findByInbox(inbox.id);
      if (!cfg || cfg.domainStatus !== 'verified') throw new Error('El dominio del canal de correo no está verificado');
      await this.mailgun.sendEmail({ domain: cfg.domain, from: `"${cfg.fromName}" <${cfg.fromEmail}>`, to, subject: mail.subject, html: mail.html, text: mail.text, tags: ['portal'], tracking: false });
      return;
    }
    const smtp = (inbox.metadata as any)?.smtp;
    if (inbox.channel !== 'email' || !smtp?.host || !smtp?.user || !smtp?.pass) throw new Error('El canal de correo no tiene SMTP configurado');
    const transport = nodemailer.createTransport({ host: smtp.host, port: smtp.port || 465, secure: smtp.secure ?? true, auth: { user: smtp.user, pass: smtp.pass } });
    await transport.sendMail({ from: `"${smtp.fromName || org.name}" <${smtp.fromEmail || smtp.user}>`, to, subject: mail.subject, html: mail.html, text: mail.text });
  }

  /**
   * Envía el mensaje de un proceso con datos de ejemplo, para probar el canal y la plantilla. Devuelve el resultado
   * de cada canal (los procesos de código no tienen correo).
   */
  async sendTest(org: Tenant, key: PortalTemplateKey, to: { email?: string; phone?: string }) {
    const base = this.platformUrl(org) ?? 'https://ejemplo.com';
    const vars: MessageVars = { name: 'Prueba', organization: org.name, code: '482913', token: 'prueba', url: PORTAL_TEMPLATE_KIND[key] === 'link' ? `${base}/portal/contrasena?token=prueba` : base };
    const result: { email?: string; whatsapp?: string } = {};
    const mail = emailFor(key, vars);
    if (to.email) {
      if (!mail) result.email = 'Este proceso no envía correo';
      else {
        try {
          await this.sendEmail(org, to.email, { ...mail, subject: `[Prueba] ${mail.subject}` });
          result.email = 'ok';
        } catch (err) {
          result.email = (err as Error)?.message || String(err);
        }
      }
    }
    if (to.phone) {
      const tpl = this.template(org, key);
      const phone = phoneKey(to.phone, null);
      if (!tpl) result.whatsapp = 'Elige una plantilla para este proceso';
      else if (!phone) result.whatsapp = 'Número no válido';
      else {
        try {
          await this.sendWhatsApp(org, tpl, phone, PORTAL_TEMPLATE_KIND[key], vars);
          result.whatsapp = 'ok';
        } catch (err) {
          result.whatsapp = (err as Error)?.message || String(err);
        }
      }
    }
    return result;
  }

  private async sendWhatsApp(org: Tenant, tpl: { inboxId: string; name: string; language: string }, phone: string, kind: 'code' | 'link' | 'notice', vars: MessageVars) {
    const inbox = await this.inboxes.findOne({ where: { id: tpl.inboxId } });
    if (!inbox || inbox.tenantId !== org.id || !inbox.accessToken || !inbox.phoneNumberId) throw new Error('El canal de WhatsApp no está conectado');
    const def = (await this.templates(inbox)).find((t) => t.name === tpl.name && t.language === tpl.language);
    if (!def) throw new Error(`La plantilla ${tpl.name} (${tpl.language}) no existe o no está aprobada`);
    const body = {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'template',
      template: { name: tpl.name, language: { code: tpl.language }, components: templateComponents(kind, def.components, vars) },
    };
    const res = await fetch(`https://graph.facebook.com/v21.0/${inbox.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${inbox.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(withMessagingAccount(body, inbox.messagingAccountId)),
      signal: AbortSignal.timeout(15_000),
    });
    const result: any = await res.json().catch(() => null);
    if (!res.ok || !result?.messages?.[0]?.id) throw new Error(metaError(result?.error, res.status));
  }

  /** Plantillas aprobadas del canal (con su estructura), en caché unos minutos. */
  private async templates(inbox: Inbox) {
    const hit = this.templateCache.get(inbox.id);
    if (hit && Date.now() - hit.at < TEMPLATE_CACHE_MS) return hit.list;
    if (!inbox.wabaId) throw new Error('El canal de WhatsApp no tiene cuenta de WhatsApp Business');
    const res = await fetch(`https://graph.facebook.com/v21.0/${inbox.wabaId}/message_templates?fields=name,language,status,components&limit=200`, {
      headers: { Authorization: `Bearer ${inbox.accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`No se pudieron leer las plantillas (${res.status})`);
    const data: any = await res.json();
    const list = (data?.data ?? []).filter((t: any) => t.status === 'APPROVED').map((t: any) => ({ name: t.name, language: t.language, components: t.components ?? [] }));
    this.templateCache.set(inbox.id, { at: Date.now(), list });
    return list;
  }
}

/** Mensaje de error de Meta, con la causa en español para los casos de configuración más comunes. */
export function metaError(err: { message?: string; code?: number } | undefined, status: number) {
  const msg = err?.message || `Meta respondió ${status}`;
  const account = /Paid Message Account (\d+)/i.exec(msg)?.[1];
  if (err?.code === 10 && account) {
    return `El token del canal no tiene permiso para enviar con la cuenta de mensajes ${account}. En Meta Business, dale control total sobre esa cuenta al usuario de sistema del token. (${msg})`;
  }
  if (err?.code === 132001) return `La plantilla no existe en ese idioma o no está aprobada. (${msg})`;
  if (err?.code === 131030) return `El número de destino no está permitido (modo de prueba de Meta). (${msg})`;
  return msg;
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Contraseña de 6 dígitos. Se rechazan las obvias (todos iguales y secuencias). El bloqueo tras 5 intentos fallidos
 * (15 minutos) y los límites por IP de la plataforma frenan que se adivine.
 */
export function assertPasswordPolicy(password: unknown) {
  const p = String(password ?? '');
  if (!/^\d{6}$/.test(p)) throw new BadRequestException('La contraseña debe tener 6 dígitos');
  if (isTrivialPin(p)) throw new BadRequestException('Elige una contraseña menos obvia: no uses el mismo número ni una secuencia');
}

export function isTrivialPin(p: string) {
  if (/^(\d)\1{5}$/.test(p)) return true;
  const up = '0123456789012345', down = '9876543210987654';
  return up.includes(p) || down.includes(p);
}
