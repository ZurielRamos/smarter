export interface Inbox {
  id: string;
  name: string;
  channel: string;
  status: string;
  channelName: string | null;
}

export interface Conversation {
  id: string;
  inboxId: string;
  contactId: string;
  contactName: string | null;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageSource?: string | null;
  hasAdTracking?: boolean;
  adPlatform?: string | null;
  unreadCount: number;
  labelIds?: string[];
  botStatus?: string;
  status?: string;
  inbox?: {
    id: string;
    name: string;
    channel: string;
  } | null;
  record?: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone: string | null;
    assignedTo?: string | null;
    optInWhatsapp?: boolean;
    optInEmail?: boolean;
  } | null;
}

export interface MessageReaction {
  emoji: string;
  direction: "inbound" | "outbound";
  at: string;
}

export interface Message {
  id: string;
  conversationId: string;
  direction: string;
  messageType: string;
  content: string | null;
  mediaUrl?: string | null;
  mediaMimeType?: string | null;
  status: string;
  createdAt: string;
  externalId?: string | null;
  replyToExternalId?: string | null;
  /** Reacciones de emoji (una por lado: contacto = inbound, equipo = outbound) */
  reactions?: MessageReaction[] | null;
  /** Botones enviados por un flujo conversacional */
  interactive?: {
    buttons: { id: string; title: string }[];
    /** Botones de enlace / llamada enviados por un flujo */
    actions?: { type: "url" | "call"; title: string; url?: string; phone?: string }[];
    header?: string;
    footer?: string;
  } | null;
  sender?: {
    id: string;
    name: string;
    avatarPath: string | null;
  } | null;
}

export interface Label {
  id: string;
  slug: string;
  label: string;
  description: string | null;
  color: string;
  showInSidebar: boolean;
}

export interface TenantMember {
  userId: string;
  user: { id: string; name: string; email: string };
}

// Filtro de asignación para la lista de conversaciones.
export type AssignmentFilter = "all" | "unassigned" | "mine";
// Vista de la lista: todas, con mensajes sin leer, o sin responder (último mensaje del contacto).
export type ViewFilter = "all" | "unread" | "unanswered";

export const STATUS_OPTIONS = [
  { value: "lead", label: "Lead", color: "bg-blue-500" },
  { value: "contactado", label: "Contactado", color: "bg-sky-500" },
  { value: "interesado", label: "Interesado", color: "bg-indigo-500" },
  { value: "oportunidad", label: "Oportunidad", color: "bg-amber-500" },
  { value: "cliente", label: "Cliente", color: "bg-green-500" },
  { value: "premium", label: "Premium", color: "bg-purple-500" },
  { value: "fidelizado", label: "Fidelizado", color: "bg-emerald-500" },
  { value: "inactivo", label: "Inactivo", color: "bg-gray-400" },
  { value: "perdido", label: "Perdido", color: "bg-red-500" },
] as const;

// Estado propio de la conversación (open | resolved | archived)
export const CONVERSATION_STATUS_OPTIONS = [
  { value: "open", label: "Abierta", color: "bg-green-500" },
  { value: "resolved", label: "Resuelta", color: "bg-gray-400" },
  { value: "archived", label: "Archivada", color: "bg-amber-500" },
] as const;

// Normaliza el estado de la conversación tratando 'closed' (legado) como 'resolved'
export function normalizeConvStatus(status?: string): string {
  if (!status) return "open";
  if (status === "closed") return "resolved";
  return status;
}

export function getDisplayName(conv: Conversation): string {
  if (conv.record) {
    const parts = [conv.record.firstName, conv.record.lastName].filter(Boolean);
    if (parts.length > 0) return parts.join(" ");
  }
  return conv.contactName || conv.contactId;
}
