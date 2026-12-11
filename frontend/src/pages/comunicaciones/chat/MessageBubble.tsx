import { memo, useState } from "react";
import { AudioPlayer } from "./AudioPlayer";
import { createPortal } from "react-dom";
import { StickyNote, Image, ClipboardList, Loader2, ExternalLink, Phone } from "lucide-react";
import { formatWhatsAppText } from "@/utils/whatsapp-format";
import { getFlowSubmissionById, type FlowSubmissionRecord } from "@/services/api";
import { FlowSubmissionModal } from "@/components/flow-builder/FlowSubmissionModal";
import type { Message } from "./types";

interface MessageBubbleProps {
  msg: Message;
  replyMsg: Message | null;
  displayName: string;
  searchTerm?: string;
  isActiveMatch?: boolean;
  onContextMenu: (e: React.MouseEvent, msg: Message) => void;
  onReplyClick: (msgId: string) => void;
}

/**
 * Resalta las coincidencias de `term` dentro de `text`. La coincidencia activa
 * (bocadillo seleccionado en la búsqueda) usa un tono más fuerte.
 */
function highlightMatches(text: string, term: string, active: boolean): React.ReactNode {
  if (!term || term.length < 2) return text;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  const lower = term.toLowerCase();
  return parts.map((part, i) =>
    part.toLowerCase() === lower ? (
      <mark
        key={i}
        className={`rounded-sm px-0.5 ${active ? "bg-amber-400 text-gray-900" : "bg-yellow-200 text-gray-900 dark:bg-yellow-400 dark:text-gray-900"}`}
      >
        {part}
      </mark>
    ) : (
      part
    )
  );
}

export const MessageBubble = memo(function MessageBubble({
  msg,
  replyMsg,
  displayName,
  searchTerm = "",
  isActiveMatch = false,
  onContextMenu,
  onReplyClick,
}: MessageBubbleProps) {
  // Reacciones guardadas como mensaje antes de soportarlas: el webhook no
  // conservó a qué mensaje reaccionaban, así que no se pueden asociar.
  if (msg.direction === "inbound" && msg.messageType === "text" && msg.content === "[reaction]") return null;
  if (msg.messageType === "system") {
    return (
      <div id={`msg-${msg.id}`} className="flex justify-center">
        <span className="relative group/sys px-3 py-1 rounded-full bg-muted text-[11px] text-muted-foreground font-medium cursor-default">
          {msg.content}
          <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 rounded-md bg-gray-900 dark:bg-gray-700 text-white text-[10px] whitespace-nowrap opacity-0 group-hover/sys:opacity-100 pointer-events-none transition-opacity duration-150">
            {new Date(msg.createdAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div
      id={`msg-${msg.id}`}
      className={`flex items-end gap-2 w-full ${msg.direction === "outbound" ? "justify-end" : "justify-start"}`}
      onContextMenu={(e) => onContextMenu(e, msg)}
    >
      {msg.direction === "outbound" && msg.sender && (
        <div className="relative group h-6 w-6 shrink-0 order-1">
          <div className="h-6 w-6 rounded-full bg-brand-200 flex items-center justify-center text-[10px] font-bold text-brand-700">
            {msg.sender.name.charAt(0).toUpperCase()}
          </div>
          <div className="absolute bottom-full right-0 mb-1.5 px-2 py-1 rounded-md bg-gray-900 dark:bg-gray-700 text-white text-[10px] whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150">
            Enviado por: {msg.sender.name}
          </div>
        </div>
      )}
      <div className={`relative ${msg.reactions?.length ? "mb-3" : ""} ${msg.messageType === "template" ? "max-w-[320px]" : msg.direction === "outbound" ? "max-w-[min(70%,400px)]" : "max-w-[min(40%,300px)]"} px-4 py-2.5 rounded-2xl text-sm break-words transition-shadow ${isActiveMatch ? "ring-2 ring-amber-400 ring-offset-1" : ""} ${msg.messageType === "template" ? "bg-green-50/90 border border-green-200 text-gray-800 dark:bg-green-500/10 dark:border-green-500/25 dark:text-green-50 rounded-br-md backdrop-blur-sm" : msg.messageType === "note" ? "bg-yellow-100/90 border border-yellow-200 text-yellow-900 dark:bg-yellow-500/10 dark:border-yellow-500/25 dark:text-yellow-100 rounded-br-md backdrop-blur-sm" : msg.direction === "outbound" ? "bg-brand-600/90 text-white rounded-br-md backdrop-blur-sm" : "bg-white/90 border border-gray-200 text-gray-800 dark:bg-secondary dark:border-border dark:text-secondary-foreground rounded-bl-md backdrop-blur-sm"}`}>
        {msg.messageType === "template" && <TemplateBubble msg={msg} />}
        {msg.messageType === "flow" && <FlowCompletedChip msg={msg} />}
        {msg.messageType === "note" && (
          <p className="text-[10px] font-medium text-yellow-600 dark:text-yellow-300 mb-1 flex items-center gap-1"><StickyNote className="h-3 w-3" /> Nota privada</p>
        )}
        {replyMsg && (
          <div
            onClick={() => onReplyClick(replyMsg.id)}
            className={`mb-2 px-3 py-1.5 rounded-lg border-l-2 cursor-pointer transition-colors ${msg.direction === "outbound" ? "bg-white/10 border-white/40 hover:bg-white/15" : "bg-black/5 border-muted-foreground/40 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15"}`}
          >
            <p className={`text-[10px] font-medium ${msg.direction === "outbound" ? "text-white/70" : "text-muted-foreground"}`}>
              {replyMsg.direction === "outbound" ? "Tú" : displayName}
            </p>
            <div className="flex items-center gap-2">
              <p className={`text-[11px] truncate flex-1 ${msg.direction === "outbound" ? "text-white/60" : "text-muted-foreground"}`}>
                {replyMsg.content || (replyMsg.mediaUrl ? "" : `[${replyMsg.messageType}]`)}
              </p>
              {replyMsg.mediaUrl && (replyMsg.messageType === "image" || replyMsg.mediaMimeType?.startsWith("image/")) && (
                <img src={replyMsg.mediaUrl} alt="" className="h-8 w-8 rounded object-cover shrink-0" />
              )}
            </div>
          </div>
        )}
        {msg.messageType !== "flow" && <MediaContent msg={msg} />}
        {msg.interactive?.header && <p className="font-semibold mb-1">{msg.interactive.header}</p>}
        {msg.content && msg.messageType !== "template" && msg.messageType !== "flow" && (
          <p className="whitespace-pre-wrap">
            {searchTerm && searchTerm.length >= 2 && msg.content.toLowerCase().includes(searchTerm.toLowerCase())
              ? highlightMatches(msg.content, searchTerm, isActiveMatch)
              : formatWhatsAppText(msg.content)}
          </p>
        )}
        {!msg.content && !msg.mediaUrl && !msg.interactive?.buttons?.length && !msg.interactive?.actions?.length && msg.messageType !== "template" && msg.messageType !== "flow" && <p className="whitespace-pre-wrap text-muted-foreground italic">[{msg.messageType}]</p>}
        {msg.interactive?.footer && (
          <p className={`text-[11px] mt-1 ${msg.direction === "outbound" ? "text-white/60" : "text-muted-foreground"}`}>{msg.interactive.footer}</p>
        )}
        {((msg.interactive?.buttons?.length ?? 0) > 0 || (msg.interactive?.actions?.length ?? 0) > 0) && (
          // Botones enviados por un flujo (en WhatsApp se ven como botones o lista).
          <div className={`mt-2 pt-2 border-t space-y-1 ${msg.direction === "outbound" ? "border-white/20" : "border-border"}`} aria-label="Botones del mensaje">
            {msg.interactive?.buttons.map((btn) => (
              <div key={btn.id} className={`text-center text-xs font-medium py-1 rounded-md ${msg.direction === "outbound" ? "bg-white/10 text-white" : "bg-muted text-foreground"}`}>
                {btn.title}
              </div>
            ))}
            {msg.interactive?.actions?.map((a, i) => {
              const href = a.type === "url" ? a.url : a.phone ? `tel:${a.phone}` : undefined;
              return (
                <a
                  key={`${a.type}-${i}`}
                  href={href}
                  target={a.type === "url" ? "_blank" : undefined}
                  rel="noopener noreferrer"
                  className={`flex items-center justify-center gap-1.5 text-xs font-medium py-1 rounded-md ${msg.direction === "outbound" ? "bg-white/10 text-white hover:bg-white/20" : "bg-muted text-foreground hover:bg-muted/70"} transition-colors`}
                >
                  {a.type === "url" ? <ExternalLink className="h-3 w-3 shrink-0" /> : <Phone className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{a.title}</span>
                </a>
              );
            })}
          </div>
        )}
        <MessageTimestamp msg={msg} />
        {msg.reactions && msg.reactions.length > 0 && (
          <div
            className={`absolute -bottom-3 ${msg.direction === "outbound" ? "right-2" : "left-2"} flex items-center gap-0.5 rounded-full border border-border bg-background px-1.5 py-0.5 text-xs shadow-sm`}
            aria-label="Reacciones"
          >
            {msg.reactions.map((r) => (
              <span key={r.direction} title={r.direction === "inbound" ? displayName : "Tú"}>{r.emoji}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

function MediaContent({ msg }: { msg: Message }) {
  if (!msg.mediaUrl) return null;
  if (msg.messageType === "image" || msg.mediaMimeType?.startsWith("image/")) {
    return <ChatImage src={msg.mediaUrl} alt={msg.content || "Imagen"} />;
  }
  if (msg.messageType === "video" || msg.mediaMimeType?.startsWith("video/")) {
    return <video src={msg.mediaUrl} controls className="rounded-lg max-w-full max-h-60 mb-1" />;
  }
  if (msg.messageType === "audio" || msg.mediaMimeType?.startsWith("audio/")) {
    return <AudioPlayer id={msg.id} src={msg.mediaUrl} />;
  }
  if (msg.messageType === "document" || msg.mediaMimeType?.startsWith("application/")) {
    return (
      <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className={`flex items-center gap-2 px-3 py-2 rounded-lg mb-1 ${msg.direction === "outbound" ? "bg-white/10 hover:bg-white/20" : "bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15"} transition-colors`}>
        <span className="text-lg">📄</span>
        <span className={`text-xs underline ${msg.direction === "outbound" ? "text-white/80" : "text-brand-600 dark:text-brand-300"}`}>Abrir documento</span>
      </a>
    );
  }
  if (msg.messageType === "sticker") {
    return <img src={msg.mediaUrl} alt="Sticker" className="max-w-[150px] max-h-[150px] mb-1" />;
  }
  return null;
}

function formatMessageTime(value: string | Date) {
  const d = new Date(value);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return time;
  const date = d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" });
  return `${date} ${time}`;
}

function MessageTimestamp({ msg }: { msg: Message }) {
  return (
    <p className={`text-[10px] mt-1 flex items-center gap-1 ${msg.messageType === "template" ? "text-green-500" : msg.messageType === "note" ? "text-yellow-500" : msg.direction === "outbound" ? "text-white/60" : "text-muted-foreground"}`}>
      {formatMessageTime(msg.createdAt)}
      {msg.direction === "outbound" && msg.messageType !== "note" && (
        <span className="inline-flex">
          {msg.status === "sending" && <span className="animate-pulse">⏳</span>}
          {msg.status === "sent" && <span>✓</span>}
          {(msg.status === "delivered" || msg.status === "read") && (
            <svg className={`h-3.5 w-3.5 ${msg.status === "read" ? "text-blue-300" : "currentColor"}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M1.5 8.5l3 3 7-7" />
              <path d="M5.5 8.5l3 3 7-7" />
            </svg>
          )}
          {msg.status === "failed" && <span className="text-red-300">⚠</span>}
        </span>
      )}
    </p>
  );
}

function ChatImage({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="relative rounded-lg overflow-hidden mb-1 cursor-pointer max-w-full" onClick={() => window.open(src, "_blank")}>
      {!loaded && (
        <div className="w-48 h-36 bg-muted backdrop-blur-sm flex items-center justify-center animate-pulse rounded-lg">
          <Image className="h-6 w-6 text-muted-foreground" />
        </div>
      )}
      <img
        src={src}
        alt={alt}
        className={`rounded-lg max-w-full max-h-60 object-cover transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0 absolute inset-0"}`}
        onLoad={() => setLoaded(true)}
      />
    </div>
  );
}

function TemplateBubble({ msg }: { msg: Message }) {
  let templateData: { name?: string; components?: any[] } | null = null;
  try {
    if (msg.mediaUrl && msg.mediaUrl.startsWith("{")) {
      templateData = JSON.parse(msg.mediaUrl);
    }
  } catch {}

  if (!templateData?.components) {
    return (
      <>
        <p className="text-[10px] font-medium text-green-600 dark:text-green-300 mb-1 flex items-center gap-1">📋 Plantilla</p>
        <p className="whitespace-pre-wrap">{formatWhatsAppText(msg.content || "")}</p>
      </>
    );
  }

  const footer = templateData.components.find((c: any) => c.type === "FOOTER");
  const buttons = templateData.components.find((c: any) => c.type === "BUTTONS");
  const header = templateData.components.find((c: any) => c.type === "HEADER");

  const contentLines = (msg.content || "").split("\n");
  const hasHeader = header?.text;
  const renderedHeader = hasHeader ? contentLines[0] : "";
  const renderedBody = hasHeader ? contentLines.slice(1).join("\n") : msg.content || "";

  return (
    <>
      {renderedHeader && <p className="font-bold text-gray-900 dark:text-green-50 text-[13px] mb-1">{renderedHeader}</p>}
      <p className="whitespace-pre-wrap text-[13px] text-gray-700 dark:text-green-100/90 leading-relaxed">{formatWhatsAppText(renderedBody)}</p>
      {footer?.text && <p className="text-[11px] text-gray-400 dark:text-green-200/60 mt-2">{formatWhatsAppText(footer.text)}</p>}
      {buttons?.buttons && buttons.buttons.length > 0 && (
        <div className="mt-2 pt-2 border-t border-green-200 dark:border-green-500/25 space-y-1">
          {buttons.buttons.map((btn: any, i: number) => (
            <div key={i} className="text-center text-xs text-blue-500 dark:text-blue-300 font-medium py-0.5">{btn.text}</div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Renderiza el nodo dentro del panel del chat (#chat-panel-root) mediante un
 * portal, para que el modal se centre dentro del área del chat y no sobre toda
 * la ventana. Si no existe el contenedor, cae a renderizar en su lugar.
 */
function renderInChatPanel(node: React.ReactNode): React.ReactNode {
  const target = typeof document !== "undefined" ? document.getElementById("chat-panel-root") : null;
  return target ? createPortal(node, target) : node;
}

/**
 * Chip clickeable para un mensaje de "Flow completado". Muestra el nombre del
 * flow/encuesta (guardado en msg.content) e indica que se pueden ver las
 * respuestas. Al hacer clic, carga la submission por id (referencia guardada en
 * msg.mediaUrl como JSON) y abre el modal reutilizable con las respuestas.
 */
function FlowCompletedChip({ msg }: { msg: Message }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submission, setSubmission] = useState<FlowSubmissionRecord | null>(null);
  const [error, setError] = useState("");

  // Referencia a la submission guardada en mediaUrl (patrón de plantillas).
  let ref: { submissionId?: string | null; flowName?: string } = {};
  try {
    if (msg.mediaUrl && msg.mediaUrl.startsWith("{")) ref = JSON.parse(msg.mediaUrl);
  } catch {}

  const flowName = msg.content || ref.flowName || "Formulario";

  const handleOpen = async () => {
    if (!ref.submissionId) {
      setError("No se encontró la referencia de la respuesta.");
      setOpen(true);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const data = await getFlowSubmissionById(ref.submissionId);
      setSubmission(data);
      setOpen(true);
    } catch {
      setError("No se pudieron cargar las respuestas.");
      setOpen(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        onClick={handleOpen}
        disabled={loading}
        className="flex items-center gap-2 w-full text-left group"
        title="Ver respuestas del formulario"
      >
        <span className="h-7 w-7 rounded-lg bg-green-50 dark:bg-green-500/15 flex items-center justify-center shrink-0">
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 text-green-600 animate-spin" />
          ) : (
            <ClipboardList className="h-3.5 w-3.5 text-green-600" />
          )}
        </span>
        <span className="min-w-0">
          <span className="block text-[13px] font-medium text-foreground truncate group-hover:underline">
            {flowName}
          </span>
          <span className="block text-[11px] text-green-600 dark:text-green-300">
            Formulario completado · Ver respuestas
          </span>
        </span>
      </button>

      {open && submission && renderInChatPanel(
        <FlowSubmissionModal submission={submission} onClose={() => setOpen(false)} contained />,
      )}
      {open && !submission && error && renderInChatPanel(
        <div className="absolute inset-0 z-50 flex items-center justify-center" onClick={() => setOpen(false)}>
          <div className="absolute inset-0 bg-black/50" />
          <div className="relative bg-card text-card-foreground rounded-xl shadow-xl px-5 py-4 mx-4 max-w-sm">
            <p className="text-sm text-foreground">{error}</p>
          </div>
        </div>,
      )}
    </>
  );
}
