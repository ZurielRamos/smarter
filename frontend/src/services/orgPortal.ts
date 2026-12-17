import axios from "axios";
import { api } from "./api";

/** Cliente propio: el portal es público y un 401 debe volver a su pantalla de ingreso, no al login de Smarter. */
const portalHttp = axios.create({ baseURL: import.meta.env.VITE_API_URL || "/api" });

export type PortalChannel = "email" | "phone";
export interface OrgPortalInfo {
  name: string;
  iconPath: string | null;
  title: string;
  welcome: string;
  channels: PortalChannel[];
}
export interface OrgPortalDashboard {
  person: { name: string | null; documentNumber: string | null; email: string | null; phone: string | null; city: string | null; region: string | null };
  projects: { name: string; status: string; statusLabel: string; contractType: string | null; contractAcceptedAt: string | null; joinedAt: string }[];
}
export interface OrgPortalConfig {
  slug: string;
  title?: string;
  welcome?: string;
  verificationChannel?: "email" | "phone" | "both";
  emailTemplate?: { subject?: string; body?: string };
  whatsappInboxId?: string;
  whatsappTemplateName?: string;
  whatsappLanguage?: string;
  /** Registro de encuestadores: plantilla de WhatsApp con el código para quien ya trabajó con la organización. */
  registration?: { whatsappInboxId?: string; whatsappTemplateName?: string; whatsappLanguage?: string };
  /** Dominio de la plataforma de encuestadores (los enlaces de contraseña apuntan ahí). */
  platformUrl?: string;
  /** Canal de WhatsApp y plantilla de cada proceso de la plataforma. */
  whatsapp?: { inboxId?: string; templates?: Partial<Record<PortalTemplateKey, { name: string; language: string }>> };
  /** Canal de correo de la plataforma (inbox de email o email transaccional). Vacío: el correo de Smarter. */
  email?: { inboxId?: string };
}

export type PortalTemplateKey = "verificationCode" | "loginCode" | "accountConfirmation" | "passwordReset" | "accountActivated" | "profileUpdated";

export const portalError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

export const orgPortalApi = {
  info: async (slug: string) => (await portalHttp.get<OrgPortalInfo>(`/org-portal/${slug}`)).data,
  request: async (slug: string, channel: PortalChannel, destination: string) =>
    (await portalHttp.post<{ otpId: string; maskedDestination: string; expiresInSec: number }>(`/org-portal/${slug}/identify/request`, { channel, destination })).data,
  verify: async (slug: string, otpId: string, code: string) =>
    (await portalHttp.post<OrgPortalDashboard & { portalToken: string }>(`/org-portal/${slug}/identify/verify`, { otpId, code })).data,
  me: async (slug: string, token: string) => (await portalHttp.get<OrgPortalDashboard>(`/org-portal/${slug}/me`, { headers: { "x-portal-token": token } })).data,
  // Configuración (owner/admin de la organización, con sesión de Smarter)
  getConfig: async (tenantId: string) => (await api.get<OrgPortalConfig>(`/org-portal-config/${tenantId}`)).data,
  testMessage: async (tenantId: string, body: { process: PortalTemplateKey; email?: string; phone?: string }) =>
    (await api.post<{ email?: string; whatsapp?: string }>(`/org-portal-config/${tenantId}/messages/test`, body)).data,
  saveConfig: async (tenantId: string, cfg: Omit<OrgPortalConfig, "slug">) => (await api.put<OrgPortalConfig>(`/org-portal-config/${tenantId}`, cfg)).data,
};
