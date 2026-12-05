import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Loader2, Play, Radio, Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useSocket } from "@/hooks/useSocket";
import { flowsApi } from "./types";
import { FLOW_CHANNELS } from "./editorContext";

/** Estado que el editor dibuja sobre el canvas. */
export interface LiveState {
  /** Nodos recorridos de este flujo */
  visited: string[];
  /** Pares consecutivos (origen → destino) recorridos */
  hops: [string, string][];
  /** Nodo en el que el contacto está esperando; null si el flujo terminó o no está en este flujo */
  current: string | null;
}
export const EMPTY_LIVE: LiveState = { visited: [], hops: [], current: null };

interface ConversationHit {
  id: string;
  contactId: string;
  contactName: string | null;
  inbox?: { name: string; channel: string } | null;
  record?: { firstName: string | null; lastName: string | null; phone: string | null } | null;
}

interface TraceStep {
  flowId: string;
  nodeId: string;
  type: string;
  at: string;
  detail?: string;
}
interface TracePayload {
  conversationId: string;
  at: string;
  input: string | null;
  source: string | null;
  steps: TraceStep[];
  messages: { nodeId: string | null; text: string; buttons: string[] }[];
  variables: Record<string, string>;
  waiting: { flowId: string; nodeId: string; waitingFor: string } | null;
  ended: boolean;
  effects: { handoff: boolean; resolve: boolean; labelsAdded: number; labelsRemoved: number; templates: string[] };
}

type EntryKind = "input" | "step" | "message" | "wait" | "end" | "effect";
interface Entry {
  id: number;
  kind: EntryKind;
  text: string;
  detail?: string;
  at: string;
}

const KIND_STYLE: Record<EntryKind, string> = {
  input: "border-sky-300 bg-sky-50 dark:bg-sky-500/10 dark:border-sky-500/40",
  step: "border-border bg-background",
  message: "border-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 dark:border-emerald-500/40",
  wait: "border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/40",
  end: "border-border bg-muted",
  effect: "border-violet-300 bg-violet-50 dark:bg-violet-500/10 dark:border-violet-500/40",
};
const KIND_LABEL: Record<EntryKind, string> = {
  input: "Contacto",
  step: "Nodo",
  message: "Flujo envió",
  wait: "Esperando",
  end: "Fin",
  effect: "Efecto",
};
const SOURCE_LABEL: Record<string, string> = {
  keyword: "palabra clave",
  new_conversation: "conversación nueva",
  template_reply: "respuesta a plantilla",
  ad_click: "anuncio",
  webhook: "webhook",
  api: "API",
  manual: "desde el chat",
  automation: "automatización",
  campaign: "campaña",
  subflow: "otro flujo",
};
const WAIT_LABEL: Record<string, string> = { button: "un botón", input: "una respuesta", agent: "un mensaje (IA)", event: "un evento externo" };

const time = (iso: string) => new Date(iso).toLocaleTimeString("es-CO", { hour12: false });
const contactLabel = (c: ConversationHit) =>
  c.contactName || [c.record?.firstName, c.record?.lastName].filter(Boolean).join(" ") || c.record?.phone || c.contactId;

interface Props {
  tenantId: string;
  flowId: string;
  flowStatus: string;
  /** Nombre visible de un nodo del flujo (para la línea de tiempo) */
  nodeLabel: (nodeId: string) => string;
  onLive: (s: LiveState) => void;
  onClose: () => void;
}

/**
 * Seguimiento en vivo: se elige un contacto y el editor muestra, en el canvas y
 * en una línea de tiempo, por dónde va su conversación en este flujo.
 */
export function LiveFollowPanel({ tenantId, flowId, flowStatus, nodeLabel, onLive, onClose }: Props) {
  const { socket, connected, reconnectCount, on } = useSocket(tenantId);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ConversationHit[] | null>(null);
  const [picked, setPicked] = useState<ConversationHit | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<LiveState>(EMPTY_LIVE);
  const seq = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef(nodeLabel);
  labelRef.current = nodeLabel;

  const publish = useCallback(
    (next: LiveState) => {
      live.current = next;
      onLive(next);
    },
    [onLive],
  );
  const push = useCallback((list: Omit<Entry, "id">[]) => {
    setEntries((prev) => [...prev, ...list.map((e) => ({ ...e, id: ++seq.current }))].slice(-300));
  }, []);

  // Búsqueda de contactos con conversaciones en canales con flujos.
  useEffect(() => {
    if (picked) return;
    const t = setTimeout(() => {
      flowsApi
        .get<{ data: (ConversationHit & { inbox?: { name: string; channel: string } | null })[] }>("/chats/conversations", {
          params: { tenantId, search: query.trim() || undefined, limit: 10 },
        })
        .then(({ data }) => setHits(data.data.filter((c) => !c.inbox || FLOW_CHANNELS.has(c.inbox.channel))))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [tenantId, query, picked]);

  // Suscripción al contacto elegido.
  useEffect(() => {
    if (!picked || !connected) return;
    const conversationId = picked.id;
    const s = socket.current;
    if (!s) return;
    setError(null);
    s.emit(
      "watch_flow",
      conversationId,
      (res: { ok: boolean; error?: string; snapshot?: { waiting: TracePayload["waiting"]; variables: Record<string, string> } | null }) => {
        if (!res?.ok) {
          setError(res?.error || "No se pudo seguir esta conversación");
          return;
        }
        const w = res.snapshot?.waiting;
        setVariables(res.snapshot?.variables ?? {});
        if (w && w.flowId === flowId) {
          publish({ ...live.current, current: w.nodeId, visited: live.current.visited.includes(w.nodeId) ? live.current.visited : [...live.current.visited, w.nodeId] });
          push([{ kind: "wait", text: `Ya estaba esperando en «${labelRef.current(w.nodeId)}»`, detail: `Espera ${WAIT_LABEL[w.waitingFor] ?? w.waitingFor}`, at: new Date().toISOString() }]);
        } else if (w) {
          push([{ kind: "wait", text: "Está en otro flujo", at: new Date().toISOString() }]);
        } else {
          push([{ kind: "end", text: "No tiene un flujo en curso", at: new Date().toISOString() }]);
        }
      },
    );
    const off = on("flow_trace", (p: TracePayload) => {
      if (p.conversationId !== conversationId) return;
      const list: Omit<Entry, "id">[] = [];
      if (p.source) list.push({ kind: "input", text: `Inicio por ${SOURCE_LABEL[p.source] ?? p.source}`, at: p.at });
      if (p.input) list.push({ kind: "input", text: p.input, at: p.at });
      const mine = p.steps.filter((st) => st.flowId === flowId);
      for (const st of p.steps) {
        const msgs = p.messages.filter((m) => m.nodeId === st.nodeId);
        list.push({
          kind: "step",
          text: st.flowId === flowId ? labelRef.current(st.nodeId) : `Otro flujo · ${st.type}`,
          detail: st.detail ? `Rama: ${st.detail}` : undefined,
          at: st.at,
        });
        for (const m of msgs)
          list.push({ kind: "message", text: m.text || "(mensaje sin texto)", detail: m.buttons.length ? `Botones: ${m.buttons.join(" · ")}` : undefined, at: st.at });
      }
      const e = p.effects;
      const fx = [
        e.handoff && "traspaso a humano",
        e.resolve && "conversación resuelta",
        e.labelsAdded > 0 && `${e.labelsAdded} etiqueta(s) agregada(s)`,
        e.labelsRemoved > 0 && `${e.labelsRemoved} etiqueta(s) quitada(s)`,
        e.templates.length > 0 && `plantilla: ${e.templates.join(", ")}`,
      ].filter(Boolean);
      if (fx.length) list.push({ kind: "effect", text: fx.join(" · "), at: p.at });
      if (p.waiting)
        list.push({
          kind: "wait",
          text: p.waiting.flowId === flowId ? `Esperando en «${labelRef.current(p.waiting.nodeId)}»` : "Esperando en otro flujo",
          detail: `Espera ${WAIT_LABEL[p.waiting.waitingFor] ?? p.waiting.waitingFor}`,
          at: p.at,
        });
      else if (p.ended) list.push({ kind: "end", text: "El flujo terminó", at: p.at });
      push(list);
      setVariables(p.variables);

      // Un inicio nuevo borra el recorrido anterior.
      const restarted = !!p.source;
      const base = restarted ? EMPTY_LIVE : live.current;
      const visited = new Set(base.visited);
      const hops = [...base.hops];
      let prev: string | null = null;
      for (const st of mine) {
        visited.add(st.nodeId);
        if (prev) hops.push([prev, st.nodeId]);
        prev = st.nodeId;
      }
      publish({
        visited: [...visited],
        hops,
        current: p.waiting && p.waiting.flowId === flowId ? p.waiting.nodeId : null,
      });
    });
    return () => {
      off();
      s.emit("unwatch_flow", conversationId);
    };
    // nodeLabel cambia con el grafo; se lee por ref en el snapshot y aquí basta la última.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, connected, reconnectCount, flowId, on, socket, publish, push]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries]);

  // Al cerrar el panel se limpia el canvas.
  useEffect(() => () => onLive(EMPTY_LIVE), [onLive]);

  const clear = () => {
    setEntries([]);
    publish(EMPTY_LIVE);
  };
  const choose = (c: ConversationHit | null) => {
    setPicked(c);
    setEntries([]);
    setVariables({});
    publish(EMPTY_LIVE);
  };

  const start = async () => {
    if (!picked) return;
    setStarting(true);
    try {
      const { data } = await flowsApi.post<{ status: "started" | "template_sent" }>(`/chats/conversations/${picked.id}/start-flow`, { flowId });
      if (data.status === "template_sent") toast.success("Plantilla enviada: el flujo empezará cuando el contacto responda");
    } catch (err: any) {
      const msg = err?.response?.data?.message;
      toast.error(Array.isArray(msg) ? msg[0] : msg || "No se pudo iniciar el flujo");
    } finally {
      setStarting(false);
    }
  };

  const varEntries = Object.entries(variables);

  return (
    <aside className="w-80 shrink-0 border-l border-border bg-card flex flex-col min-h-0" aria-label="Seguimiento en vivo">
      <div className="px-4 py-3 border-b border-border flex items-center gap-2">
        <Radio className={cn("h-4 w-4", connected && picked ? "text-emerald-500 animate-pulse" : "text-muted-foreground")} />
        <h3 className="text-sm font-semibold text-foreground flex-1">Seguimiento en vivo</h3>
        <button type="button" onClick={onClose} aria-label="Cerrar seguimiento" className="p-1 rounded-md hover:bg-muted text-muted-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>

      {!picked ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
          <p className="text-[11px] text-muted-foreground">Elige un contacto para ver en el canvas cómo avanza su conversación en este flujo.</p>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre o teléfono"
              aria-label="Buscar contacto"
              className="w-full pl-8 pr-2.5 py-2 rounded-lg border border-border bg-background text-xs focus:outline-none focus:border-brand-300 focus:ring-1 focus:ring-brand-200"
            />
          </div>
          {hits === null && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground mx-auto mt-4" />}
          {hits?.length === 0 && <p className="text-xs text-muted-foreground text-center py-4">Sin resultados</p>}
          {hits?.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => choose(c)}
              className="w-full flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-left hover:border-brand-300 hover:bg-brand-50 dark:hover:bg-brand-700/30 transition-colors"
            >
              <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-foreground">{contactLabel(c)}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{c.inbox?.name}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="px-3 py-2 border-b border-border flex items-center gap-2">
            <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="flex-1 min-w-0 truncate text-xs font-medium text-foreground">{contactLabel(picked)}</span>
            <button type="button" onClick={clear} aria-label="Limpiar recorrido" title="Limpiar recorrido" className="p-1 rounded-md hover:bg-muted text-muted-foreground">
              <Eraser className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => choose(null)} className="text-[11px] text-brand-600 dark:text-brand-200 hover:underline">
              Cambiar
            </button>
          </div>
          <div className="px-3 py-2 border-b border-border">
            <button
              type="button"
              onClick={start}
              disabled={starting || flowStatus !== "active"}
              title={flowStatus !== "active" ? "Activa el flujo para iniciarlo" : undefined}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-muted transition-colors disabled:opacity-50"
            >
              {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Iniciar este flujo para el contacto
            </button>
            <p className="mt-1 text-[10px] text-muted-foreground">
              Es un contacto real: los mensajes se envían por su canal. El flujo debe estar guardado y activo.
            </p>
          </div>
          {error && <p className="px-3 py-2 text-[11px] text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
            {entries.length === 0 && !error && (
              <p className="text-[11px] text-muted-foreground text-center py-4">Esperando actividad… lo que ocurra aparecerá aquí.</p>
            )}
            {entries.map((e) => (
              <div key={e.id} className={cn("rounded-lg border px-2.5 py-1.5", KIND_STYLE[e.kind])}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{KIND_LABEL[e.kind]}</span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">{time(e.at)}</span>
                </div>
                <p className="text-xs text-foreground whitespace-pre-wrap break-words">{e.text}</p>
                {e.detail && <p className="text-[11px] text-muted-foreground">{e.detail}</p>}
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {varEntries.length > 0 && (
            <details className="border-t border-border max-h-48 overflow-y-auto">
              <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-foreground">Variables ({varEntries.length})</summary>
              <dl className="px-3 pb-2 space-y-1">
                {varEntries.map(([k, v]) => (
                  <div key={k} className="text-[11px]">
                    <dt className="font-mono text-muted-foreground">{k}</dt>
                    <dd className="text-foreground break-words">{v === "" ? <span className="text-muted-foreground">(vacío)</span> : v}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </>
      )}
    </aside>
  );
}
