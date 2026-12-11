import { memo, useMemo, useState, useRef, useCallback, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Workflow, MoreVertical, Eye, Edit3, Zap, ArrowRightLeft, ChevronLeft, UserPlus, X, CheckCheck, Bot, Trash2, ShoppingCart, CalendarCheck, Presentation, Star, FileText, Inbox, UserPlus as UserPlusIcon, Search, ChevronUp, ChevronDown } from "lucide-react";
import { TemplateConfigModal } from "@/components/TemplateModal";
import { ConfirmModal } from "@/components/ConfirmModal";
import { EditContactModal } from "@/components/EditContactModal";
import { ContactInfoModal } from "@/components/ContactInfoModal";
import { ChatEmpty } from "../ChatEmpty";
import { MessageList } from "./MessageList";
import { ChatInput } from "./ChatInput";
import { SurveyorLevelBadge } from "./SurveyorLevelBadge";
import { StartFlowModal } from "./StartFlowModal";
import { chatApi } from "./api";
import { getDisplayName, STATUS_OPTIONS, CONVERSATION_STATUS_OPTIONS, normalizeConvStatus } from "./types";
import type { Conversation, Message, Label, TenantMember } from "./types";
import { createContactEvent, getClient, getCustomFields } from "@/services/api";
import type { ClientRecord } from "@/services/api";
import { toast } from "sonner";

interface ChatPanelProps {
  activeConversation: Conversation | null;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  loadingMessages: boolean;
  loadingMore: boolean;
  hasMoreMessages: boolean;
  loadOlderMessages: () => void;
  loadMessages: (convId: string) => void;
  ensureMessageLoaded: (targetCreatedAt: string) => Promise<boolean>;
  loadConversations: (reset?: boolean) => void;
  setConversations: React.Dispatch<React.SetStateAction<Conversation[]>>;
  labels: Label[];
  tenantMembers: TenantMember[];
  slug: string | undefined;
  user: any;
  tenantId: string;
}

export const ChatPanel = memo(function ChatPanel({
  activeConversation,
  messages,
  setMessages,
  loadingMessages,
  loadingMore,
  hasMoreMessages,
  loadOlderMessages,
  loadMessages,
  ensureMessageLoaded,
  loadConversations,
  setConversations,
  labels,
  tenantMembers,
  slug,
  user,
  tenantId,
}: ChatPanelProps) {
  const navigate = useNavigate();
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<any>(null);
  const [msgContextMenu, setMsgContextMenu] = useState<{ x: number; y: number; message: Message } | null>(null);
  const [msgToDelete, setMsgToDelete] = useState<Message | null>(null);
  const msgContextMenuRef = useRef<HTMLDivElement>(null);

  // Chat header menu state
  const [chatHeaderMenuOpen, setChatHeaderMenuOpen] = useState(false);
  const [showStatusSubmenu, setShowStatusSubmenu] = useState(false);
  const [showConvStatusSubmenu, setShowConvStatusSubmenu] = useState(false);
  const [showAssignSubmenu, setShowAssignSubmenu] = useState(false);
  const [showClearChatConfirm, setShowClearChatConfirm] = useState(false);
  const [showStartFlow, setShowStartFlow] = useState(false);
  const [showContactInfo, setShowContactInfo] = useState(false);
  const [showEventForm, setShowEventForm] = useState(false);
  const [eventForm, setEventForm] = useState({ type: "purchase", name: "", value: "", currency: "COP" });
  const [editingClient, setEditingClient] = useState<ClientRecord | null>(null);
  const [loadingEditContact, setLoadingEditContact] = useState(false);
  // Estados de contacto reales configurados para la cuenta (campo de sistema
  // "status"). Se derivan label/color; STATUS_OPTIONS actúa como fallback y
  // como fuente de colores para los estados conocidos.
  const [statusOptions, setStatusOptions] = useState<Array<{ value: string; label: string; color: string }>>(
    STATUS_OPTIONS.map((s) => ({ value: s.value, label: s.label, color: s.color })),
  );
  const chatHeaderMenuRef = useRef<HTMLDivElement>(null);

  // --- In-chat search ---
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Message[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const displayName = activeConversation ? getDisplayName(activeConversation) : "";

  // Carga los estados de contacto configurados para la cuenta. Reutiliza los
  // colores/labels de STATUS_OPTIONS para los estados conocidos y asigna una
  // paleta rotatoria + label capitalizado a los estados personalizados nuevos.
  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    getCustomFields(tenantId)
      .then((fields) => {
        if (cancelled) return;
        const options = fields.find((f) => f.fieldKey === "status")?.options;
        if (!options || options.length === 0) return;
        const FALLBACK_COLORS = ["bg-blue-500", "bg-sky-500", "bg-indigo-500", "bg-amber-500", "bg-green-500", "bg-purple-500", "bg-emerald-500", "bg-teal-500", "bg-pink-500", "bg-orange-500", "bg-cyan-500", "bg-gray-400"];
        setStatusOptions(options.map((value, i) => {
          const known = STATUS_OPTIONS.find((s) => s.value === value);
          return {
            value,
            label: known?.label || value.charAt(0).toUpperCase() + value.slice(1),
            color: known?.color || FALLBACK_COLORS[i % FALLBACK_COLORS.length],
          };
        }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [tenantId]);

  // Reset búsqueda al cambiar de conversación.
  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setActiveMatchIndex(0);
  }, [activeConversation?.id]);

  // Debounced fetch de coincidencias contra el histórico completo.
  useEffect(() => {
    if (!searchOpen || !activeConversation) return;
    const term = searchQuery.trim();
    if (term.length < 2) {
      setSearchResults([]);
      setActiveMatchIndex(0);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const timer = setTimeout(() => {
      chatApi
        .get<Message[]>(`/chats/conversations/${activeConversation.id}/messages/search`, { params: { q: term } })
        .then(({ data }) => {
          if (cancelled) return;
          setSearchResults(data);
          // Empieza por la coincidencia más reciente (última en orden ascendente).
          setActiveMatchIndex(data.length > 0 ? data.length - 1 : 0);
        })
        .catch(() => { if (!cancelled) setSearchResults([]); })
        .finally(() => { if (!cancelled) setSearchLoading(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchQuery, searchOpen, activeConversation]);

  // Enfoca el input al abrir.
  useEffect(() => {
    if (searchOpen) requestAnimationFrame(() => searchInputRef.current?.focus());
  }, [searchOpen]);

  const activeMatch = searchResults[activeMatchIndex] || null;
  const activeMatchId = activeMatch?.id ?? null;

  // Navega hasta una coincidencia: fija el índice activo y asegura que el
  // mensaje esté cargado. El scroll real hasta la burbuja lo hace MessageList
  // de forma reactiva (por índice de Virtuoso) cuando el mensaje entra en el
  // rango cargado; así funciona aunque esté fuera del viewport virtualizado.
  const goToMatch = useCallback(async (index: number) => {
    const match = searchResults[index];
    if (!match) return;
    setActiveMatchIndex(index);
    await ensureMessageLoaded(match.createdAt);
  }, [searchResults, ensureMessageLoaded]);

  const goPrevMatch = useCallback(() => {
    if (searchResults.length === 0) return;
    const next = activeMatchIndex <= 0 ? searchResults.length - 1 : activeMatchIndex - 1;
    goToMatch(next);
  }, [activeMatchIndex, searchResults.length, goToMatch]);

  const goNextMatch = useCallback(() => {
    if (searchResults.length === 0) return;
    const next = activeMatchIndex >= searchResults.length - 1 ? 0 : activeMatchIndex + 1;
    goToMatch(next);
  }, [activeMatchIndex, searchResults.length, goToMatch]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setActiveMatchIndex(0);
  }, []);

  // Al obtener resultados, salta automáticamente a la coincidencia activa.
  useEffect(() => {
    if (searchResults.length > 0 && activeMatch) {
      goToMatch(activeMatchIndex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchResults]);

  // Compute isWindowClosed with useMemo.
  //
  // IMPORTANTE: debe coincidir con la regla del backend (chats.service.ts).
  // Solo un mensaje ENTRANTE del contacto abre/mantiene la ventana de 24h. Una
  // plantilla saliente NO abre la ventana: sirve para iniciar el contacto, pero
  // hasta que el cliente responda no se puede enviar texto libre. Contar la
  // plantilla como "apertura" hacía que la UI dejara escribir y el backend
  // rechazara el envío con 400.
  const isWindowClosed = useMemo(() => {
    if (!activeConversation) return false;
    const channel = activeConversation.inbox?.channel;
    if (!channel || !["whatsapp", "messenger", "instagram"].includes(channel)) return false;
    let lastInboundTime = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.direction === "inbound") {
        lastInboundTime = new Date(m.createdAt).getTime();
        break;
      }
    }
    // Sin ningún mensaje entrante, la ventana está cerrada (solo plantillas).
    if (lastInboundTime === 0) return true;
    return (Date.now() - lastInboundTime) / (1000 * 60 * 60) > 24;
  }, [activeConversation, messages]);

  // true si el contacto nunca ha enviado un mensaje entrante en esta
  // conversación (p. ej. solo se le envió una plantilla). Sirve para mostrar el
  // aviso correcto: "esperando respuesta" vs "ventana expirada".
  const neverReplied = useMemo(
    () => !messages.some((m) => m.direction === "inbound"),
    [messages]
  );

  const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const MORE_REACTION_EMOJIS = ["😀", "😊", "😍", "🥰", "😘", "😎", "🤔", "😅", "😭", "😡", "🤯", "😴", "👏", "🙌", "💪", "🤝", "👌", "✌️", "👋", "🤞", "🔥", "🎉", "💯", "✅", "❌", "⭐", "💚", "💙", "💔", "🚀", "👀", "🙈", "🤗", "😉", "🥳", "😇", "😬", "🤩", "😜", "👎"];
  const [showMoreReactions, setShowMoreReactions] = useState(false);
  const handleReact = useCallback(async (msg: Message, emoji: string) => {
    if (!activeConversation) return;
    // Mismo emoji que ya puso el equipo: se quita la reacción.
    const mine = msg.reactions?.find((r) => r.direction === "outbound")?.emoji;
    const next = mine === emoji ? "" : emoji;
    const prevReactions = msg.reactions ?? null;
    const others = (prevReactions ?? []).filter((r) => r.direction !== "outbound");
    const optimistic = next ? [...others, { emoji: next, direction: "outbound" as const, at: new Date().toISOString() }] : others;
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, reactions: optimistic } : m)));
    try {
      await chatApi.post(`/chats/conversations/${activeConversation.id}/messages/${msg.id}/reaction`, { emoji: next });
    } catch (err: any) {
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, reactions: prevReactions } : m)));
      toast.error(err?.response?.data?.message || "No se pudo enviar la reacción");
    }
  }, [activeConversation, setMessages]);

  const handleDeleteMessage = useCallback(async (msg: Message) => {
    if (!activeConversation) return;
    let removedAt = -1;
    setMessages((prev) => {
      removedAt = prev.findIndex((m) => m.id === msg.id);
      return prev.filter((m) => m.id !== msg.id);
    });
    try {
      await chatApi.delete(`/chats/conversations/${activeConversation.id}/messages/${msg.id}`);
      toast.success("Mensaje eliminado");
    } catch (err: any) {
      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        const next = prev.slice();
        next.splice(removedAt < 0 ? next.length : Math.min(removedAt, next.length), 0, msg);
        return next;
      });
      toast.error(err?.response?.data?.message || "No se pudo eliminar el mensaje");
    }
  }, [activeConversation, setMessages]);
  const handleMsgContextMenu = useCallback((e: React.MouseEvent, msg: Message) => {
    e.preventDefault();
    setShowMoreReactions(false);
    setMsgContextMenu({ x: e.clientX, y: e.clientY, message: msg });
  }, []);

  // Close the chat header menu on outside click or Escape
  useEffect(() => {
    if (!chatHeaderMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (chatHeaderMenuRef.current && !chatHeaderMenuRef.current.contains(e.target as Node)) {
        setChatHeaderMenuOpen(false);
        setShowStatusSubmenu(false);
        setShowConvStatusSubmenu(false);
        setShowAssignSubmenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setChatHeaderMenuOpen(false);
        setShowStatusSubmenu(false);
        setShowConvStatusSubmenu(false);
        setShowAssignSubmenu(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [chatHeaderMenuOpen]);

  // Close the message context menu on outside click or Escape
  useEffect(() => {
    if (!msgContextMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (msgContextMenuRef.current && !msgContextMenuRef.current.contains(e.target as Node)) {
        setMsgContextMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMsgContextMenu(null);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [msgContextMenu]);

  const handleSend = useCallback(async (content: string, mode: "reply" | "note", replyToExternalId?: string | null) => {
    if (!activeConversation) return;
    const tempId = `temp-${Date.now()}`;
    const optimisticMsg: Message = {
      id: tempId,
      conversationId: activeConversation.id,
      direction: "outbound",
      messageType: mode === "note" ? "note" : "text",
      content,
      status: "sending",
      createdAt: new Date().toISOString(),
      externalId: null,
      replyToExternalId: replyToExternalId || null,
      sender: user ? { id: user.id, name: user.name, avatarPath: null } : null,
    };
    setMessages((prev) => [...prev, optimisticMsg]);
    try {
      if (mode === "note") {
        await chatApi.post(`/chats/conversations/${activeConversation.id}/note`, { content, senderId: user?.id });
      } else {
        await chatApi.post(`/chats/conversations/${activeConversation.id}/send`, { content, senderId: user?.id, replyToExternalId: replyToExternalId || undefined });
      }
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "sent" } : m));
    } catch (err: any) {
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "failed" } : m));
      // Muestra el motivo real del backend (p. ej. ventana de 24h cerrada).
      const reason = err?.response?.data?.message;
      if (reason) toast.error(typeof reason === "string" ? reason : "No se pudo enviar el mensaje");
    }
  }, [activeConversation, user, setMessages]);

  const handleSendFile = useCallback(async (file: File, caption?: string) => {
    if (!activeConversation) return;
    const tempId = `temp-${Date.now()}`;
    const isImage = file.type.startsWith("image/");
    const isVideo = file.type.startsWith("video/");
    const preview = (isImage || isVideo) ? URL.createObjectURL(file) : undefined;

    const optimisticMsg: Message = {
      id: tempId,
      conversationId: activeConversation.id,
      direction: "outbound",
      messageType: isImage ? "image" : isVideo ? "video" : "document",
      content: caption || null,
      mediaUrl: preview,
      mediaMimeType: file.type,
      status: "sending",
      createdAt: new Date().toISOString(),
      sender: user ? { id: user.id, name: user.name, avatarPath: null } : null,
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("conversationId", activeConversation.id);
      formData.append("senderId", user?.id || "");
      if (caption) formData.append("caption", caption);
      await chatApi.post("/chats/conversations/upload", formData, { headers: { "Content-Type": "multipart/form-data" } });
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "sent" } : m));
    } catch {
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "failed" } : m));
    } finally {
      if (preview) URL.revokeObjectURL(preview);
    }
  }, [activeConversation, user, setMessages]);

  const handleSendAudio = useCallback(async (blob: Blob, mimeType: string) => {
    if (!activeConversation) return;
    const ext = mimeType.includes("ogg") ? "ogg" : "webm";
    const file = new File([blob], `audio-${Date.now()}.${ext}`, { type: mimeType });
    const previewUrl = URL.createObjectURL(blob);
    const tempId = `temp-${Date.now()}`;
    const optimisticMsg: Message = {
      id: tempId,
      conversationId: activeConversation.id,
      direction: "outbound",
      messageType: "audio",
      content: null,
      mediaUrl: previewUrl,
      mediaMimeType: mimeType,
      status: "sending",
      createdAt: new Date().toISOString(),
      sender: user ? { id: user.id, name: user.name, avatarPath: null } : null,
    };
    setMessages((prev) => [...prev, optimisticMsg]);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("conversationId", activeConversation.id);
      formData.append("senderId", user?.id || "");
      await chatApi.post("/chats/conversations/upload", formData, { headers: { "Content-Type": "multipart/form-data" } });
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "sent" } : m));
    } catch {
      setMessages((prev) => prev.map((m) => m.id === tempId ? { ...m, status: "failed" } : m));
    } finally {
      URL.revokeObjectURL(previewUrl);
    }
  }, [activeConversation, user, setMessages]);

  const handleToggleBot = async () => {
    if (!activeConversation) return;
    const isActive = activeConversation.botStatus === "active";
    try {
      if (isActive) {
        await chatApi.post(`/chats/conversations/${activeConversation.id}/bot-pause`);
        setConversations((prev) => prev.map((c) => c.id === activeConversation.id ? { ...c, botStatus: "handed_off" } : c));
        toast.success("Bot pausado");
      } else {
        await chatApi.post(`/chats/conversations/${activeConversation.id}/bot-reactivate`);
        setConversations((prev) => prev.map((c) => c.id === activeConversation.id ? { ...c, botStatus: "active" } : c));
        toast.success("Bot activado");
      }
      setChatHeaderMenuOpen(false);
    } catch {
      toast.error("Error al cambiar estado del bot");
    }
  };

  const handleClearChat = async () => {
    if (!activeConversation) return;
    try {
      await chatApi.delete(`/chats/conversations/${activeConversation.id}/messages`);
      setMessages([]);
      toast.success("Chat vaciado");
      setShowClearChatConfirm(false);
    } catch {
      toast.error("Error al vaciar el chat");
    }
  };

  const handleChangeStatus = async (newStatus: string) => {
    const recordId = activeConversation?.record?.id;
    if (!recordId) return;
    try {
      await chatApi.put(`/records/${recordId}`, { status: newStatus });
      toast.success(`Estado cambiado a "${statusOptions.find((s) => s.value === newStatus)?.label || newStatus}"`);
      setChatHeaderMenuOpen(false);
      setShowStatusSubmenu(false);
    } catch {
      toast.error("Error al cambiar estado");
    }
  };

  const handleChangeConvStatus = async (newStatus: string) => {
    if (!activeConversation) return;
    try {
      await chatApi.put(`/chats/conversations/${activeConversation.id}/status`, { status: newStatus });
      setConversations((prev) => prev.map((c) => c.id === activeConversation.id ? { ...c, status: newStatus } : c));
      const label = CONVERSATION_STATUS_OPTIONS.find((s) => s.value === newStatus)?.label || newStatus;
      toast.success(`Conversación marcada como "${label}"`);
      setChatHeaderMenuOpen(false);
      setShowConvStatusSubmenu(false);
    } catch {
      toast.error("Error al cambiar el estado de la conversación");
    }
  };

  const handleAssignTo = async (userId: string | null) => {
    const recordId = activeConversation?.record?.id;
    if (!recordId) return;
    try {
      await chatApi.put(`/records/${recordId}`, { assignedTo: userId });
      setConversations((prev) => prev.map((c) => {
        if (c.id !== activeConversation?.id) return c;
        return { ...c, record: c.record ? { ...c.record, assignedTo: userId } : c.record };
      }));
      const member = userId ? tenantMembers.find((m) => m.userId === userId) : null;
      toast.success(userId ? `Asignado a ${member?.user.name || "agente"}` : "Asignación removida");
      setChatHeaderMenuOpen(false);
      setShowAssignSubmenu(false);
    } catch {
      toast.error("Error al asignar");
    }
  };

  const handleEditContact = async () => {
    const recordId = activeConversation?.record?.id;
    if (!recordId) { toast.error("Esta conversación no tiene contacto vinculado"); return; }
    setChatHeaderMenuOpen(false);
    setLoadingEditContact(true);
    try {
      const client = await getClient(recordId);
      setEditingClient(client);
    } catch {
      toast.error("No se pudo cargar el contacto");
    } finally {
      setLoadingEditContact(false);
    }
  };

  const handleCreateEvent = async () => {
    const recordId = activeConversation?.record?.id;
    if (!recordId || !tenantId || !eventForm.name) return;
    try {
      await createContactEvent({
        tenantId,
        recordId,
        type: eventForm.type,
        name: eventForm.name,
        value: eventForm.value ? parseFloat(eventForm.value) : undefined,
        currency: eventForm.currency,
        actorId: user?.id,
        actorName: user?.name,
      });
      toast.success("Evento registrado");
      setShowEventForm(false);
      setEventForm({ type: "purchase", name: "", value: "", currency: "COP" });
    } catch {
      toast.error("Error al registrar evento");
    }
  };

  if (!activeConversation) {
    return (
      <div className="flex-1 flex flex-col bg-background min-w-0 overflow-hidden">
        <ChatEmpty />
      </div>
    );
  }

  return (
    <div id="chat-panel-root" className="relative flex-1 flex flex-col bg-background min-w-0 overflow-hidden">
      {/* Header */}
      <div className="h-14 px-6 flex items-center justify-between border-b border-border bg-card shrink-0">
        {searchOpen ? (
          <div className="flex items-center gap-2 w-full">
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); e.shiftKey ? goPrevMatch() : goNextMatch(); }
                if (e.key === "Escape") closeSearch();
              }}
              placeholder="Buscar en la conversación..."
              className="flex-1 min-w-0 text-sm bg-transparent outline-none placeholder:text-muted-foreground"
            />
            <span className="text-xs text-muted-foreground tabular-nums shrink-0 whitespace-nowrap">
              {searchLoading
                ? "Buscando..."
                : searchQuery.trim().length < 2
                  ? ""
                  : searchResults.length === 0
                    ? "Sin resultados"
                    : `${activeMatchIndex + 1}/${searchResults.length}`}
            </span>
            <button
              onClick={goPrevMatch}
              disabled={searchResults.length === 0}
              className="h-7 w-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent transition-colors shrink-0"
              title="Anterior (Shift+Enter)"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              onClick={goNextMatch}
              disabled={searchResults.length === 0}
              className="h-7 w-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent transition-colors shrink-0"
              title="Siguiente (Enter)"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
            <button
              onClick={closeSearch}
              className="h-7 w-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
              title="Cerrar (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : (
        <>
        <button
          type="button"
          onClick={() => setShowContactInfo(true)}
          className="flex items-center gap-3 text-left rounded-lg -mx-1 px-1 py-0.5 hover:bg-muted/60 transition-colors"
          title="Ver información del contacto"
        >
          <div className={`relative h-8 w-8 rounded-full flex items-center justify-center text-xs font-bold text-muted-foreground ${activeConversation.hasAdTracking ? "ring-2 ring-blue-500 ring-offset-1 bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-500/20 dark:to-indigo-500/20" : "bg-muted"}`}>
            {displayName.charAt(0).toUpperCase()}
            <SurveyorLevelBadge record={activeConversation.record} size="xs" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">{displayName}</p>
            <p className="text-[10px] text-muted-foreground">{activeConversation.contactId}</p>
          </div>
        </button>
        <div className="flex items-center gap-1">
        {/* Search toggle */}
        <button
          onClick={() => setSearchOpen(true)}
          className="h-8 w-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title="Buscar en la conversación"
        >
          <Search className="h-4 w-4" />
        </button>
        {/* Dropdown menu */}
        <div className="relative" ref={chatHeaderMenuRef}>
          <button onClick={() => setChatHeaderMenuOpen(!chatHeaderMenuOpen)} className="h-8 w-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors">
            <MoreVertical className="h-4 w-4" />
          </button>
          {chatHeaderMenuOpen && (
            <div className="absolute right-0 top-full mt-1 w-48 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg z-50 py-1">
              <button onClick={() => { setChatHeaderMenuOpen(false); const recordId = activeConversation.record?.id; if (recordId) navigate(`/${slug}/clients/${recordId}`); }} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                <Eye className="h-4 w-4 shrink-0 text-muted-foreground" /> <span className="flex-1">Ver Contacto</span>
              </button>
              <button onClick={handleEditContact} disabled={loadingEditContact} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors disabled:opacity-50">
                <Edit3 className="h-4 w-4 shrink-0 text-muted-foreground" /> <span className="flex-1">Editar contacto</span>
              </button>
              <button onClick={() => { setChatHeaderMenuOpen(false); setShowEventForm(true); }} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                <Zap className="h-4 w-4 shrink-0 text-amber-500" /> <span className="flex-1">Agregar evento de conversión</span>
              </button>
              {/* Conversation status submenu */}
              <div className="relative" onMouseEnter={() => setShowConvStatusSubmenu(true)} onMouseLeave={() => setShowConvStatusSubmenu(false)}>
                <button className="flex items-center justify-between w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                  <span className="flex items-center gap-2"><Inbox className="h-4 w-4 shrink-0 text-muted-foreground" /> Estado de conversación</span>
                  <ChevronLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
                {showConvStatusSubmenu && (
                  <div className="absolute right-full top-0 mr-1 w-44 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg py-1">
                    {CONVERSATION_STATUS_OPTIONS.map((status) => {
                      const isCurrent = normalizeConvStatus(activeConversation.status) === status.value;
                      return (
                        <button key={status.value} onClick={() => handleChangeConvStatus(status.value)} className={`flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left transition-colors ${isCurrent ? "bg-brand-50 text-brand-700 dark:bg-brand-700 dark:text-brand-100" : "text-foreground hover:bg-muted"}`}>
                          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${status.color}`} /> <span className="flex-1">{status.label}</span>
                          {isCurrent && <CheckCheck className="h-3.5 w-3.5 shrink-0 text-brand-600" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {/* Contact CRM status submenu */}
              <div className="relative" onMouseEnter={() => setShowStatusSubmenu(true)} onMouseLeave={() => setShowStatusSubmenu(false)}>
                <button className="flex items-center justify-between w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                  <span className="flex items-center gap-2"><ArrowRightLeft className="h-4 w-4 shrink-0 text-muted-foreground" /> Estado del contacto</span>
                  <ChevronLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
                {showStatusSubmenu && (
                  <div className="absolute right-full top-0 mr-1 w-44 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg py-1 max-h-72 overflow-y-auto">
                    {statusOptions.map((status) => (
                      <button key={status.value} onClick={() => handleChangeStatus(status.value)} className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${status.color}`} /> <span className="flex-1">{status.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {/* Assign submenu */}
              <div className="relative" onMouseEnter={() => setShowAssignSubmenu(true)} onMouseLeave={() => setShowAssignSubmenu(false)}>
                <button className="flex items-center justify-between w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                  <span className="flex items-center gap-2"><UserPlus className="h-4 w-4 shrink-0 text-muted-foreground" /> Asignar a</span>
                  <ChevronLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
                {showAssignSubmenu && (
                  <div className="absolute right-full top-0 mr-1 w-48 bg-popover text-popover-foreground border border-border rounded-lg shadow-lg py-1 max-h-60 overflow-y-auto">
                    {activeConversation.record?.assignedTo && (
                      <button onClick={() => handleAssignTo(null)} className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors border-b border-border">
                        <X className="h-3.5 w-3.5" /> Quitar asignación
                      </button>
                    )}
                    {tenantMembers.map((member) => (
                      <button key={member.userId} onClick={() => handleAssignTo(member.userId)} className={`flex items-center gap-2.5 w-full px-3 py-2 text-sm transition-colors ${activeConversation.record?.assignedTo === member.userId ? "bg-brand-50 text-brand-700 dark:bg-brand-700 dark:text-brand-100" : "text-foreground hover:bg-muted"}`}>
                        <span className="h-5 w-5 rounded-full bg-brand-100 text-brand-700 dark:bg-brand-700 dark:text-brand-100 text-[9px] font-bold flex items-center justify-center shrink-0">
                          {member.user.name.split(" ").map((n) => n[0]).join("").substring(0, 2).toUpperCase()}
                        </span>
                        <span className="truncate">{member.user.name}</span>
                        {activeConversation.record?.assignedTo === member.userId && <CheckCheck className="h-3.5 w-3.5 ml-auto shrink-0 text-brand-600" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="border-t border-border my-1" />
              <button
                onClick={() => { setChatHeaderMenuOpen(false); setShowStartFlow(true); }}
                className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors"
              >
                <Workflow className="h-4 w-4 shrink-0 text-muted-foreground" /> <span className="flex-1">Iniciar flujo…</span>
              </button>
              <button onClick={handleToggleBot} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-foreground hover:bg-muted transition-colors">
                <Bot className={`h-4 w-4 shrink-0 ${activeConversation.botStatus === "active" ? "text-green-500" : "text-muted-foreground"}`} />
                <span className="flex-1">{activeConversation.botStatus === "active" ? "Pausar bot" : "Activar bot"}</span>
              </button>
              <button onClick={() => { setChatHeaderMenuOpen(false); setShowClearChatConfirm(true); }} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors">
                <Trash2 className="h-4 w-4 shrink-0 text-red-400" /> <span className="flex-1">Vaciar chat</span>
              </button>
            </div>
          )}
        </div>
        </div>
        </>
        )}
      </div>

      {/* Messages */}
      <MessageList
        messages={messages}
        loadingMessages={loadingMessages}
        loadingMore={loadingMore}
        hasMoreMessages={hasMoreMessages}
        displayName={displayName}
        searchTerm={searchOpen ? searchQuery.trim() : ""}
        activeMatchId={searchOpen ? activeMatchId : null}
        onLoadOlder={loadOlderMessages}
        onMsgContextMenu={handleMsgContextMenu}
      />

      {/* Input */}
      <ChatInput
        activeConversation={activeConversation}
        isWindowClosed={isWindowClosed}
        neverReplied={neverReplied}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        onSend={handleSend}
        onSendFile={handleSendFile}
        onSendAudio={handleSendAudio}
        onSelectTemplate={setSelectedTemplate}
      />

      {/* Message context menu */}
      {msgContextMenu && (
        <div ref={msgContextMenuRef} className="fixed z-[100] w-52 bg-popover text-popover-foreground rounded-lg shadow-lg border border-border py-1 animate-in fade-in zoom-in-95 duration-100" style={{ top: msgContextMenu.y, left: msgContextMenu.x }}>
          {activeConversation.inbox?.channel === "whatsapp" && msgContextMenu.message.externalId && msgContextMenu.message.messageType !== "note" && !msgContextMenu.message.id.startsWith("temp-") && msgContextMenu.message.status !== "failed" && (
            <div className="flex items-center justify-between px-2 py-1.5 border-b border-border mb-1">
              {REACTION_EMOJIS.map((emoji) => {
                const active = msgContextMenu.message.reactions?.some((r) => r.direction === "outbound" && r.emoji === emoji);
                return (
                  <button
                    key={emoji}
                    onClick={() => { handleReact(msgContextMenu.message, emoji); setMsgContextMenu(null); }}
                    className={`h-8 w-8 rounded-full text-lg hover:bg-muted transition-colors ${active ? "bg-muted" : ""}`}
                    aria-label={`Reaccionar con ${emoji}`}
                  >
                    {emoji}
                  </button>
                );
              })}
              <button
                onClick={() => setShowMoreReactions((v) => !v)}
                className="h-8 w-8 rounded-full text-lg text-muted-foreground hover:bg-muted transition-colors"
                aria-label="Más emojis"
              >
                +
              </button>
            </div>
          )}
          {showMoreReactions && (
            <div className="grid grid-cols-6 gap-0.5 px-2 pb-1.5 border-b border-border mb-1 max-h-40 overflow-y-auto">
              {MORE_REACTION_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  onClick={() => { handleReact(msgContextMenu.message, emoji); setMsgContextMenu(null); }}
                  className="h-8 w-8 rounded-full text-lg hover:bg-muted transition-colors"
                  aria-label={`Reaccionar con ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => { setReplyTo(msgContextMenu.message); setMsgContextMenu(null); }} className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors">
            <svg className="h-4 w-4 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" /></svg>
            Responder
          </button>
          <button onClick={() => { if (msgContextMenu.message.content) navigator.clipboard.writeText(msgContextMenu.message.content); setMsgContextMenu(null); }} className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors">
            <svg className="h-4 w-4 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
            Copiar texto
          </button>
          {!msgContextMenu.message.id.startsWith("temp-") && (
            <button onClick={() => { setMsgToDelete(msgContextMenu.message); setMsgContextMenu(null); }} className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors">
              <Trash2 className="h-4 w-4" />
              Eliminar mensaje
            </button>
          )}
        </div>
      )}
      <ConfirmModal
        open={!!msgToDelete}
        onClose={() => setMsgToDelete(null)}
        onConfirm={async () => {
          const m = msgToDelete!;
          setMsgToDelete(null);
          await handleDeleteMessage(m);
        }}
        title="Eliminar mensaje"
        description="El mensaje se eliminará de la conversación. Esta acción no se puede deshacer."
        confirmLabel="Eliminar"
        variant="danger"
      />

      {/* Template modal */}
      {selectedTemplate && (
        <TemplateConfigModal
          template={selectedTemplate}
          conversationId={activeConversation.id}
          senderId={user?.id}
          contact={activeConversation.record}
          onClose={() => setSelectedTemplate(null)}
          onSent={() => { loadMessages(activeConversation.id); loadConversations(); }}
        />
      )}

      <StartFlowModal
        open={showStartFlow}
        tenantId={tenantId}
        conversationId={activeConversation.id}
        inboxId={activeConversation.inboxId}
        channel={activeConversation.inbox?.channel}
        isWindowClosed={isWindowClosed}
        onClose={() => setShowStartFlow(false)}
        onStarted={() => { loadMessages(activeConversation.id); loadConversations(); }}
      />
      {/* Clear chat confirm */}
      <ConfirmModal
        open={showClearChatConfirm}
        onClose={() => setShowClearChatConfirm(false)}
        onConfirm={handleClearChat}
        title="Vaciar chat"
        description="Se eliminarán todos los mensajes de esta conversación. Esta acción no se puede deshacer."
        confirmLabel="Vaciar"
        variant="danger"
      />

      {/* Modal de información del contacto (click en el avatar del header) */}
      <ContactInfoModal
        open={showContactInfo}
        onClose={() => setShowContactInfo(false)}
        recordId={activeConversation.record?.id ?? null}
        conversationId={activeConversation.id}
        slug={slug}
        fallbackName={displayName}
        contactId={activeConversation.contactId}
      />

      {/* Edit contact modal (mismo modal que la vista de Contactos) */}
      {editingClient && (
        <EditContactModal
          client={editingClient}
          onClose={() => setEditingClient(null)}
          onSaved={() => {
            setEditingClient(null);
            toast.success("Contacto actualizado");
            // Refresca la lista para reflejar cambios de nombre/estado.
            loadConversations();
          }}
        />
      )}

      {/* Event form modal */}
      {showEventForm && (
        <EventFormModal
          eventForm={eventForm}
          setEventForm={setEventForm}
          onClose={() => setShowEventForm(false)}
          onSubmit={handleCreateEvent}
        />
      )}
    </div>
  );
});

// --- Event Form Modal (extracted to reduce ChatPanel render cost) ---
function EventFormModal({
  eventForm,
  setEventForm,
  onClose,
  onSubmit,
}: {
  eventForm: { type: string; name: string; value: string; currency: string };
  setEventForm: (v: any) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const EVENT_TYPES = [
    { value: "purchase", label: "Compra", desc: "Venta cerrada", icon: ShoppingCart, color: "text-green-600" },
    { value: "appointment", label: "Cita", desc: "Reunión agendada", icon: CalendarCheck, color: "text-blue-600" },
    { value: "demo", label: "Demo", desc: "Demostración realizada", icon: Presentation, color: "text-purple-600" },
    { value: "qualified", label: "Calificado", desc: "Lead cualificado", icon: Star, color: "text-amber-600" },
    { value: "proposal", label: "Propuesta", desc: "Cotización enviada", icon: FileText, color: "text-indigo-600" },
    { value: "registration", label: "Registro", desc: "Se registró", icon: UserPlusIcon, color: "text-cyan-600" },
    { value: "subscription", label: "Suscripción", desc: "Plan activado", icon: ArrowRightLeft, color: "text-emerald-600" },
    { value: "custom", label: "Otro", desc: "Evento personalizado", icon: Zap, color: "text-gray-600" },
  ] as const;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm" onClick={onClose}>
      <div className="w-full max-w-md bg-card rounded-2xl shadow-2xl border border-border overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-5 border-b border-border bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-500/10 dark:to-orange-500/10">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-amber-100 dark:bg-amber-500/10 flex items-center justify-center">
              <Zap className="h-5 w-5 text-amber-600" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-foreground">Registrar evento de conversión</h2>
              <p className="text-xs text-muted-foreground mt-0.5">Este evento queda en el historial del contacto y puede notificarse a plataformas de ads</p>
            </div>
          </div>
        </div>
        <div className="px-6 py-5 space-y-5">
          <div>
            <label className="block text-xs font-medium text-foreground mb-2">¿Qué ocurrió?</label>
            <div className="grid grid-cols-2 gap-2">
              {EVENT_TYPES.map((opt) => {
                const Icon = opt.icon;
                const isSelected = eventForm.type === opt.value;
                return (
                  <button key={opt.value} onClick={() => setEventForm({ ...eventForm, type: opt.value, name: eventForm.name || opt.label })} className={`flex items-center gap-2.5 p-3 rounded-xl border text-left transition-all ${isSelected ? "border-brand-500 bg-brand-50/50 dark:bg-brand-700/20 ring-1 ring-brand-500/20" : "border-border hover:border-border hover:bg-muted"}`}>
                    <Icon className={`h-4 w-4 shrink-0 ${isSelected ? opt.color : "text-muted-foreground"}`} />
                    <div>
                      <p className={`text-sm font-medium ${isSelected ? "text-foreground" : "text-foreground"}`}>{opt.label}</p>
                      <p className="text-[10px] text-muted-foreground">{opt.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Nombre del evento</label>
            <input type="text" value={eventForm.name} onChange={(e) => setEventForm({ ...eventForm, name: e.target.value })} placeholder="Ej: Compra Plan Premium..." className="w-full px-3.5 py-2.5 text-sm bg-background text-foreground border border-border rounded-xl placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400" />
          </div>
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">Valor monetario <span className="text-muted-foreground font-normal">(opcional)</span></label>
            <div className="flex gap-2">
              <input type="number" value={eventForm.value} onChange={(e) => setEventForm({ ...eventForm, value: e.target.value })} placeholder="0" className="flex-1 px-3.5 py-2.5 text-sm bg-background text-foreground border border-border rounded-xl placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400" />
              <select value={eventForm.currency} onChange={(e) => setEventForm({ ...eventForm, currency: e.target.value })} className="w-24 px-3 py-2.5 text-sm bg-background text-foreground border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400">
                <option value="COP">COP</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="MXN">MXN</option>
              </select>
            </div>
          </div>
        </div>
        <div className="px-6 py-4 border-t border-border bg-muted flex items-center justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground font-medium transition-colors">Cancelar</button>
          <button onClick={onSubmit} disabled={!eventForm.name} className="px-5 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors disabled:opacity-50 shadow-sm">Registrar evento</button>
        </div>
      </div>
    </div>
  );
}
