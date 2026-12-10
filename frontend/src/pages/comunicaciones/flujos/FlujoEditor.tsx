
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router-dom";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type IsValidConnection,
  type OnConnectEnd,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toast } from "sonner";
import {
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Radio,
  Save,
  Trash2,
  Workflow,
  Zap,
} from "lucide-react";
import { ConfirmModal } from "@/components/ConfirmModal";
import { useAuth } from "@/context/AuthContext";
import { cn } from "@/lib/utils";
import { migrateLegacyConditions, newBranch } from "./conditions";
import { EMPTY_TRIGGERS, FlowEditorContext, FlowVariablesContext } from "./editorContext";
import { buildVariableOptions, type VariableCatalog, type VariableMeta } from "./variables";
import { nodeTypes } from "./nodeTypes";
import { defaultGenerateConfig, generatedVariables } from "./generate";
import { clearHttpSamples, defaultHttpConfig, httpVariables } from "./http";
import { AddNodeModal, type AddableNodeType } from "./AddNodeModal";
import { NodeInspector } from "./NodeInspector";
import { nodeDisplayName } from "./nodeNames";
import { PATH_SPECIALS, computeScopes } from "./flowScope";
import { TriggersModal } from "./TriggersModal";
import { EMPTY_LIVE, LiveFollowPanel, type LiveState } from "./LiveFollowPanel";
import { hasAutoTriggers, normalizeTriggers } from "./triggers";
import {
  flowsApi,
  shortId,
  statusColors,
  statusLabels,
  type ConversationFlow,
  type ConversationFlowSummary,
  type FlowNodeData,
  type FlowNodeModel,
  type FlowNodeType,
  type FlowStatus,
  type FlowTriggers,
  type InboxOption,
  type LabelOption,
  type MemberOption,
} from "./types";

type RFNode = Node<FlowNodeData>;

/** Contexto que expone la lista (Flujos.tsx) a la página de detalle. */
export interface FlujosOutletContext {
  flows: ConversationFlowSummary[];
  upsertFlow: (f: ConversationFlowSummary) => void;
  removeFlow: (id: string) => void;
}

function defaultData(type: FlowNodeType): FlowNodeData {
  switch (type) {
    case "message":
      return { text: "", buttons: [] };
    case "user_input":
      return { text: "", variable: "", validation: "any" };
    case "action":
      return { actions: [] };
    case "condition":
      return { branches: [newBranch(1)] };
    case "ai_agent":
      return {
        agent: {
          source: "custom",
          outcomes: [{ id: shortId("o"), name: "Objetivo cumplido", description: "Cuando se cumplió el objetivo del tramo" }],
        },
      };
    case "ai_generate":
      return { generate: defaultGenerateConfig() };
    case "http_request":
      return { http: defaultHttpConfig() };
    default:
      return {};
  }
}

/** Tipo con el que la condición trata la respuesta guardada por un nodo Entrada. */
function inputVariableMeta(data: FlowNodeData): VariableMeta {
  switch (data.validation) {
    case "number":
      return { type: "number" };
    case "date":
      return { type: "date" };
    case "yes_no":
      return { type: "select", options: ["sí", "no"] };
    case "choice": {
      const options = (data.choices || []).map((c) => c.trim()).filter(Boolean);
      return options.length ? { type: "select", options } : { type: "text" };
    }
    default:
      return { type: "text" };
  }
}

function toRFNodes(nodes: FlowNodeModel[]): RFNode[] {
  return nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: n.position,
    data: n.data || {},
    deletable: n.type !== "start",
  }));
}

function toRFEdges(edges: ConversationFlow["edges"]): Edge[] {
  return edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle || "next",
  }));
}

/** Salidas válidas de un nodo según sus datos actuales. */
function validHandles(node: RFNode): Set<string> {
  switch (node.type) {
    case "message": {
      // Respuestas: `btn:`. Enlaces rastreados: «Al hacer clic» (`click:`). Las llamadas no ramifican.
      const buttons = node.data.buttons || [];
      const replies = buttons.filter((b) => (b.type ?? "reply") === "reply");
      const clicks = buttons.filter((b) => b.type === "url" && b.track !== false).map((b) => `click:${b.id}`);
      // Con respuestas, además «Otra respuesta» (escribió algo que no es ninguna opción).
      const timeout = replies.length && node.data.timeout?.enabled ? ["timeout"] : [];
      return new Set([
        ...(replies.length ? [...replies.map((b) => `btn:${b.id}`), "nomatch"] : ["next"]),
        ...clicks,
        ...timeout,
      ]);
    }
    case "wait_event":
      return new Set([
        "next",
        ...(node.data.awaitFlowIds || []).map((id) => `flow:${id}`),
        ...(node.data.timeout?.enabled ? ["timeout"] : []),
      ]);
    case "user_input":
      // «Sin respuesta válida» se usa al agotarse los intentos.
      return new Set(["next", "invalid", ...(node.data.timeout?.enabled ? ["timeout"] : [])]);
    case "ai_agent": {
      const agent = node.data.agent;
      return new Set([
        ...(agent?.outcomes || []).map((o) => `out:${o.id}`),
        ...(agent?.allowHandoff === false ? [] : ["handoff"]),
        "limit",
        "error",
        ...(node.data.timeout?.enabled ? ["timeout"] : []),
      ]);
    }
    case "condition": {
      const branches = node.data.branches;
      // Nodo antiguo sin ramas: conserva sus salidas Sí / No.
      if (!branches) return new Set(["true", "false"]);
      return new Set([...branches.map((b) => `cond:${b.id}`), "else"]);
    }
    case "ai_generate":
    case "http_request":
      return new Set(["next", "error"]);
    case "start_flow":
      return new Set();
    case "action":
      return (node.data.actions || []).some((a) => a.type === "handoff" || a.type === "resolve")
        ? new Set()
        : new Set(["next"]);
    default:
      return new Set(["next"]);
  }
}

function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

export function FlujoEditor() {
  return (
    <ReactFlowProvider>
      <FlujoEditorInner />
    </ReactFlowProvider>
  );
}

function FlujoEditorInner() {
  const { slug, flowId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenantId;
  const { flows, upsertFlow, removeFlow } = useOutletContext<FlujosOutletContext>();
  const { screenToFlowPosition, fitView } = useReactFlow();
  const isDark = useIsDark();
  const canvasRef = useRef<HTMLDivElement>(null);

  // Los valores de ejemplo de «Petición API» solo viven mientras el editor está abierto.
  useEffect(() => clearHttpSamples, []);

  const [flow, setFlow] = useState<ConversationFlow | null>(null);
  const [loading, setLoading] = useState(true);
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [name, setName] = useState("");
  const [triggers, setTriggers] = useState<FlowTriggers>(EMPTY_TRIGGERS);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [labels, setLabels] = useState<LabelOption[]>([]);
  const [inboxes, setInboxes] = useState<InboxOption[]>([]);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [linkTracking, setLinkTracking] = useState<boolean | null>(null);
  const [showTriggers, setShowTriggers] = useState(false);
  // Seguimiento en vivo de un contacto: el panel publica el recorrido y el canvas lo dibuja.
  const [showLive, setShowLive] = useState(false);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const liveNodes = useMemo(() => {
    if (!showLive || (!live.visited.length && !live.current)) return nodes;
    const visited = new Set(live.visited);
    return nodes.map((n) => {
      const cls =
        n.id === live.current
          ? "[&>div]:!border-amber-400 [&>div]:ring-4 [&>div]:ring-amber-300/60"
          : visited.has(n.id)
            ? "[&>div]:!border-emerald-400 [&>div]:ring-2 [&>div]:ring-emerald-300/50"
            : "";
      return cls ? { ...n, className: cls } : n;
    });
  }, [nodes, live, showLive]);
  const liveEdges = useMemo(() => {
    if (!showLive || !live.hops.length) return edges;
    return edges.map((e) =>
      live.hops.some(([a, b]) => a === e.source && b === e.target)
        ? { ...e, animated: true, style: { ...e.style, stroke: "#10b981", strokeWidth: 3 } }
        : e,
    );
  }, [edges, live, showLive]);
  const [showDelete, setShowDelete] = useState(false);
  // Pantalla completa: el editor cubre toda la ventana (sin menú ni lista de flujos).
  const [fullscreen, setFullscreen] = useState(false);
  // Vive aquí (no en el inspector) para mantenerse al cambiar de nodo, porque el inspector se remonta por `key`.
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const [showActivateWarning, setShowActivateWarning] = useState(false);

  // ─── Carga ───
  useEffect(() => {
    if (!tenantId || !flowId) return;
    let cancelled = false;
    setLoading(true);
    setSelectedId(null);
    flowsApi
      .get<ConversationFlow>(`/conversation-flows/${flowId}`, { params: { tenantId } })
      .then(({ data }) => {
        if (cancelled) return;
        setFlow(data);
        setName(data.name);
        setTriggers(normalizeTriggers(data.triggers));
        // Los nodos Condición antiguos (Sí / No) se convierten al formato de ramas.
        const migrated = migrateLegacyConditions(data.nodes, data.edges);
        setNodes(toRFNodes(migrated.nodes));
        setEdges(toRFEdges(migrated.edges));
        setDirty(false);
        requestAnimationFrame(() => fitView({ padding: 0.3, maxZoom: 1 }));
      })
      .catch(() => {
        if (!cancelled) toast.error("No se pudo cargar el flujo");
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [tenantId, flowId, setNodes, setEdges, fitView]);

  useEffect(() => {
    if (!tenantId) return;
    flowsApi
      .get<LabelOption[]>("/chats/labels", { params: { tenantId } })
      .then(({ data }) => setLabels(data))
      .catch(() => {});
    flowsApi
      .get<InboxOption[]>("/chats/inboxes", { params: { tenantId } })
      .then(({ data }) => setInboxes(data))
      .catch(() => {});
    flowsApi
      .get<{ userId: string; status: string; user: { name: string } }[]>(`/tenants/${tenantId}/members`)
      .then(({ data }) => setMembers(data.filter((m) => m.status === "active").map((m) => ({ id: m.userId, name: m.user?.name || "Agente" }))))
      .catch(() => {});
  }, [tenantId]);

  // ¿El servidor puede generar enlaces cortos públicos para rastrear clics?
  useEffect(() => {
    flowsApi
      .get<{ linkTracking: boolean }>("/conversation-flows/capabilities")
      .then(({ data }) => setLinkTracking(data.linkTracking))
      .catch(() => {});
  }, []);

  // Avisar antes de cerrar la pestaña con cambios sin guardar.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // ─── Edición del grafo ───
  const markDirty = useCallback(() => setDirty(true), []);

  const handleNodesChange: typeof onNodesChange = useCallback(
    (changes) => {
      onNodesChange(changes);
      if (changes.some((c) => c.type !== "select" && c.type !== "dimensions")) markDirty();
      const removed = changes.filter((c) => c.type === "remove").map((c) => c.id);
      if (removed.length) setSelectedId((cur) => (cur && removed.includes(cur) ? null : cur));
    },
    [onNodesChange, markDirty],
  );

  const handleEdgesChange: typeof onEdgesChange = useCallback(
    (changes) => {
      onEdgesChange(changes);
      if (changes.some((c) => c.type !== "select")) markDirty();
    },
    [onEdgesChange, markDirty],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      const handle = conn.sourceHandle || "next";
      setEdges((eds) =>
        addEdge(
          { ...conn, sourceHandle: handle, id: `e_${conn.source}_${handle}_${conn.target}` },
          // Cada salida conecta con un único destino: reemplaza la conexión anterior.
          eds.filter((e) => !(e.source === conn.source && (e.sourceHandle || "next") === handle)),
        ),
      );
      markDirty();
    },
    [setEdges, markDirty],
  );

  const isValidConnection: IsValidConnection = useCallback(
    (conn) => {
      if (conn.source === conn.target) return false;
      const target = nodes.find((n) => n.id === conn.target);
      return !!target && target.type !== "start";
    },
    [nodes],
  );

  // Al soltar una conexión en un espacio vacío se pide el tipo de nodo a crear, ya conectado.
  const [pendingAdd, setPendingAdd] = useState<{ source: string; handle: string; position: { x: number; y: number } } | null>(null);

  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      if (state.isValid || !state.fromNode || state.fromHandle?.type !== "source") return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      setPendingAdd({
        source: state.fromNode.id,
        handle: state.fromHandle.id || "next",
        position: screenToFlowPosition({ x: point.clientX, y: point.clientY }),
      });
    },
    [screenToFlowPosition],
  );

  const addConnectedNode = (type: AddableNodeType) => {
    if (!pendingAdd) return;
    const { source, handle, position } = pendingAdd;
    const id = shortId("n");
    setNodes((nds) => [
      ...nds.map((n) => ({ ...n, selected: false })),
      { id, type, position: { x: position.x, y: position.y - 24 }, data: defaultData(type), selected: true },
    ]);
    setEdges((eds) => [
      // Cada salida conecta con un único destino: reemplaza la conexión anterior.
      ...eds.filter((e) => !(e.source === source && (e.sourceHandle || "next") === handle)),
      { id: `e_${source}_${handle}_${id}`, source, sourceHandle: handle, target: id },
    ]);
    setSelectedId(id);
    setPendingAdd(null);
    markDirty();
  };

  const selectedNode = nodes.find((n) => n.id === selectedId) || null;

  const updateNodeData = (id: string, data: FlowNodeData) => {
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data } : n)));
    // Quitar conexiones de salidas que ya no existen (botón borrado, acción terminal…).
    const node = nodes.find((n) => n.id === id);
    if (node) {
      const valid = validHandles({ ...node, data });
      setEdges((eds) => eds.filter((e) => e.source !== id || valid.has(e.sourceHandle || "next")));
    }
    markDirty();
  };

  const deleteNode = (id: string) => {
    setNodes((nds) => nds.filter((n) => n.id !== id));
    setEdges((eds) => eds.filter((e) => e.source !== id && e.target !== id));
    setSelectedId(null);
    setInspectorExpanded(false);
    markDirty();
  };

  /** Variables conocidas del flujo, para autocompletar. */
  const variables = useMemo(() => {
    const set = new Set<string>(["last_button"]);
    for (const n of nodes) {
      if (n.data.variable) set.add(n.data.variable);
      for (const e of n.data.ai?.extras || []) if (e.variable) set.add(e.variable);
      for (const c of n.data.agent?.collect || []) if (c.variable) set.add(c.variable);
      if (n.type === "ai_generate") for (const k of Object.keys(generatedVariables(n.data.generate))) set.add(k);
      if (n.type === "http_request") for (const k of Object.keys(httpVariables(n.data.http))) set.add(k);
      for (const a of n.data.actions || []) if (a.type === "set_variable" && a.variable) set.add(a.variable);
    }
    return [...set].sort();
  }, [nodes]);

  // Catálogo para el dropdown de `{`: campos del CRM, personalizados del tenant y especiales.
  const [variableCatalog, setVariableCatalog] = useState<VariableCatalog | null>(null);
  useEffect(() => {
    if (!tenantId) return;
    flowsApi
      .get<VariableCatalog>("/conversation-flows/variables", { params: { tenantId } })
      .then(({ data }) => setVariableCatalog(data))
      .catch(() => {
        // Sin catálogo el dropdown sigue ofreciendo las variables del flujo y las especiales.
      });
  }, [tenantId]);
  // Tipo y valores de las variables propias del flujo, para que la condición ofrezca
  // los operadores y valores adecuados (p. ej. «Último botón» → los botones del flujo).
  const variableMeta = useMemo(() => {
    const meta: Record<string, VariableMeta> = { contact_name: { type: "text" } };
    const replies = new Set<string>();
    const links = new Set<string>();
    for (const n of nodes) {
      for (const b of n.data.buttons || []) {
        const title = b.title?.trim();
        if (!title) continue;
        if ((b.type ?? "reply") === "reply") replies.add(title);
        else if (b.type === "url" && b.track !== false) links.add(title);
      }
      if (n.type === "message" && n.data.variable && !meta[n.data.variable]) {
        const titles = (n.data.buttons || [])
          .filter((b) => (b.type ?? "reply") === "reply" && b.title?.trim())
          .map((b) => b.title.trim());
        meta[n.data.variable] = titles.length ? { type: "select", options: titles } : { type: "text" };
      }
      if (n.type === "user_input") {
        if (n.data.variable) meta[n.data.variable] = inputVariableMeta(n.data);
        for (const e of n.data.ai?.extras || []) if (e.variable && !meta[e.variable]) meta[e.variable] = { type: "text" };
      }
    }
    for (const n of nodes) {
      for (const a of n.data.actions || []) {
        if (a.type === "set_variable" && a.variable && !meta[a.variable]) meta[a.variable] = { type: "text" };
      }
    }
    // Resultados posibles de las conversaciones con IA, para comparar en una Condición.
    const outcomes = new Set<string>();
    for (const n of nodes) {
      if (n.type !== "ai_agent") continue;
      for (const o of n.data.agent?.outcomes || []) if (o.name.trim()) outcomes.add(o.name.trim());
      if (n.data.agent?.allowHandoff !== false) outcomes.add("Transferir a un agente");
      outcomes.add("Límite de mensajes");
      for (const c of n.data.agent?.collect || []) if (c.variable && !meta[c.variable]) meta[c.variable] = { type: "text" };
    }
    for (const n of nodes) {
      if (n.type !== "ai_generate") continue;
      for (const [k, m] of Object.entries(generatedVariables(n.data.generate))) if (!meta[k]) meta[k] = m;
    }
    for (const n of nodes) {
      if (n.type !== "http_request") continue;
      for (const [k, m] of Object.entries(httpVariables(n.data.http))) if (!meta[k]) meta[k] = m;
    }
    if (outcomes.size) meta.ai_outcome = { type: "select", options: [...outcomes] };
    meta.ai_summary = { type: "text" };
    meta.last_button = replies.size ? { type: "select", options: [...replies] } : { type: "text" };
    meta.last_link = links.size ? { type: "select", options: [...links] } : { type: "text" };
    return meta;
  }, [nodes]);
  const variableOptions = useMemo(
    () => buildVariableOptions(variables, variableCatalog, variableMeta),
    [variables, variableCatalog, variableMeta],
  );

  // Qué le llega a cada nodo según los caminos del lienzo.
  const scopes = useMemo(() => computeScopes(nodes, edges), [nodes, edges]);
  // Opciones del nodo seleccionado: del flujo solo lo que le llega (primero lo que siempre llega).
  const scopedOptions = useMemo(() => {
    const scope = selectedId ? scopes.get(selectedId) : undefined;
    if (!scope) return variableOptions;
    if (!scope.reachable) {
      const hints = Object.fromEntries(variables.map((k) => [k, "Este nodo aún no está conectado al inicio"]));
      return buildVariableOptions(variables, variableCatalog, variableMeta, hints);
    }
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const keys = [...scope.vars.keys()].sort();
    const always = keys.filter((k) => scope.vars.get(k)?.always);
    const partial = keys.filter((k) => !scope.vars.get(k)?.always);
    const hints: Record<string, string> = {};
    for (const k of partial) {
      const from = [...new Set((scope.vars.get(k)?.sources ?? []).map((id) => nodeDisplayName(byId.get(id))))].join(", ");
      hints[k] = `Solo llega por algunos caminos · desde: ${from}`;
    }
    // Las especiales que dependen de un nodo anterior (botón, IA, tiempo agotado…) solo si le llegan.
    return buildVariableOptions([...always, ...partial], variableCatalog, variableMeta, hints)
      .filter((o) => o.group !== "special" || !PATH_SPECIALS.has(o.key) || scope.vars.has(o.key))
      .map((o) => (o.group === "special" && hints[o.key] ? { ...o, hint: hints[o.key] } : o));
  }, [selectedId, scopes, nodes, variables, variableCatalog, variableMeta, variableOptions]);
  const scopedVariables = useMemo(() => scopedOptions.filter((o) => o.group === "flow").map((o) => o.key), [scopedOptions]);

  // ─── Guardado ───
  const save = useCallback(
    async (extra?: { status?: FlowStatus; triggers?: FlowTriggers }): Promise<boolean> => {
      if (!tenantId || !flowId) return false;
      const trimmed = name.trim();
      if (!trimmed) {
        toast.error("El flujo necesita un nombre");
        return false;
      }
      setSaving(true);
      try {
        const { data } = await flowsApi.put<ConversationFlow>(`/conversation-flows/${flowId}`, {
          tenantId,
          name: trimmed,
          nodes: nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data })),
          edges: edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle || "next", target: e.target })),
          triggers: extra?.triggers ?? triggers,
          ...(extra?.status ? { status: extra.status } : {}),
        });
        setFlow(data);
        setTriggers(normalizeTriggers(data.triggers));
        // El backend sanea las conexiones: reflejar el resultado.
        setEdges(toRFEdges(data.edges));
        setDirty(false);
        upsertFlow(data);
        return true;
      } catch (err: any) {
        const msg = err?.response?.data?.message;
        toast.error(Array.isArray(msg) ? msg.join(", ") : msg || "Error al guardar el flujo");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [tenantId, flowId, name, nodes, edges, triggers, setEdges, upsertFlow],
  );

  const handleSave = async () => {
    if (await save()) toast.success("Flujo guardado");
  };

  // Ctrl/Cmd + S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!saving) handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Al entrar o salir de pantalla completa el lienzo cambia de tamaño: se reencuadra.
  useEffect(() => {
    const id = requestAnimationFrame(() => fitView({ padding: 0.3, maxZoom: 1 }));
    return () => cancelAnimationFrame(id);
  }, [fullscreen, fitView]);
  // Esc sale de pantalla completa (salvo con un diálogo abierto o escribiendo en un campo).
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (showTriggers || showDelete || showActivateWarning || inspectorExpanded || pendingAdd) return;
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen, showTriggers, showDelete, showActivateWarning, inspectorExpanded, pendingAdd]);
  const hasTriggers = hasAutoTriggers(triggers);

  const activate = async () => {
    setShowActivateWarning(false);
    if (await save({ status: "active" })) toast.success("Flujo activado");
  };

  const toggleStatus = async () => {
    if (flow?.status === "active") {
      if (await save({ status: "inactive" })) toast.success("Flujo desactivado");
      return;
    }
    const startNode = nodes.find((n) => n.type === "start");
    if (!edges.some((e) => e.source === startNode?.id)) {
      toast.error("Conecta el nodo Inicio con el primer paso antes de activar");
      return;
    }
    if (!hasTriggers) {
      setShowActivateWarning(true);
      return;
    }
    await activate();
  };

  const applyTriggers = async (t: FlowTriggers) => {
    setShowTriggers(false);
    setTriggers(t);
    if (await save({ triggers: t })) toast.success("Disparadores guardados");
  };

  const handleDelete = async () => {
    if (!tenantId || !flowId) return;
    try {
      await flowsApi.delete(`/conversation-flows/${flowId}`, { params: { tenantId } });
      removeFlow(flowId);
      setShowDelete(false);
      setDirty(false);
      toast.success("Flujo eliminado");
      navigate(`/${slug}/comunicaciones/flujos`);
    } catch {
      toast.error("Error al eliminar el flujo");
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Cargando flujo" />
      </div>
    );
  }

  if (!flow) {
    return (
      <div className="flex-1 flex items-center justify-center bg-background">
        <p className="text-sm text-muted-foreground">Flujo no encontrado</p>
      </div>
    );
  }

  const status = flow.status;

  return (
    <FlowEditorContext.Provider value={{ flows, labels, inboxes, members, currentFlowId: flow.id }}>
     <FlowVariablesContext.Provider value={variableOptions}>
      <div className={cn("flex flex-col bg-background", fullscreen ? "fixed inset-0 z-40" : "flex-1 min-w-0")}>
        {/* Header */}
        <div className="bg-card border-b border-border px-4 py-2.5 flex items-center gap-3 flex-wrap">
          <div className="h-8 w-8 rounded-lg bg-brand-50 dark:bg-brand-700/40 flex items-center justify-center shrink-0">
            <Workflow className="h-4 w-4 text-brand-600 dark:text-brand-200" />
          </div>
          <input
            aria-label="Nombre del flujo"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              markDirty();
            }}
            className="min-w-0 flex-1 max-w-sm bg-transparent text-base font-semibold text-foreground rounded-md px-1.5 py-0.5 hover:bg-muted focus:bg-background focus:outline-none focus:ring-1 focus:ring-brand-200"
          />
          <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full font-medium", statusColors[status])}>
            {statusLabels[status]}
          </span>
          {dirty && <span className="text-[11px] text-amber-600 dark:text-amber-400">Cambios sin guardar</span>}

          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              aria-label={fullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
              aria-pressed={fullscreen}
              title={fullscreen ? "Salir de pantalla completa (Esc)" : "Pantalla completa"}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setShowLive((v) => !v)}
              aria-pressed={showLive}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors",
                showLive ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300" : "border-border text-foreground hover:bg-muted",
              )}
            >
              <Radio className="h-3.5 w-3.5" />
              Seguir contacto
            </button>
            <button
              type="button"
              onClick={() => setShowTriggers(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              <Zap className="h-3.5 w-3.5" />
              Disparadores
              {hasTriggers && <span className="h-1.5 w-1.5 rounded-full bg-accent-500" aria-label="configurados" />}
            </button>
            <button
              type="button"
              onClick={toggleStatus}
              disabled={saving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium text-foreground hover:bg-muted transition-colors disabled:opacity-50"
            >
              {status === "active" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {status === "active" ? "Desactivar" : "Activar"}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !dirty}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium transition-colors disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Guardar
            </button>
            <button
              type="button"
              onClick={() => setShowDelete(true)}
              aria-label="Eliminar flujo"
              title="Eliminar flujo"
              className="p-1.5 rounded-lg text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Canvas + inspector */}
        <div className="flex-1 min-h-0 flex">
          <div ref={canvasRef} className="relative flex-1 min-w-0">
            <ReactFlow
              nodes={liveNodes}
              edges={liveEdges}
              nodeTypes={nodeTypes}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnect={onConnect}
              onConnectEnd={onConnectEnd}
              isValidConnection={isValidConnection}
              onNodeClick={(_, n) => setSelectedId(n.id)}
              onPaneClick={() => setSelectedId(null)}
              colorMode={isDark ? "dark" : "light"}
              defaultEdgeOptions={{ type: "smoothstep", style: { strokeWidth: 2 } }}
              deleteKeyCode={["Backspace", "Delete"]}
              minZoom={0.2}
              maxZoom={1.5}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} size={1} />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable className="!bg-card !border !border-border rounded-lg" />
            </ReactFlow>
          </div>

          {showLive && tenantId && (
            <LiveFollowPanel
              tenantId={tenantId}
              flowId={flow.id}
              flowStatus={status}
              nodeLabel={(id) => nodeDisplayName(nodes.find((n) => n.id === id) as never)}
              onLive={setLive}
              onClose={() => setShowLive(false)}
            />
          )}
          {selectedNode && (
           <FlowVariablesContext.Provider value={scopedOptions}>
            <NodeInspector
              key={selectedNode.id}
              nodeId={selectedNode.id}
              type={selectedNode.type as FlowNodeType}
              data={selectedNode.data}
              flows={flows}
              currentFlowId={flow.id}
              labels={labels}
              inboxes={inboxes}
              variables={scopedVariables}
              variableOptions={scopedOptions}
              scope={scopes.get(selectedNode.id)}
              nodes={nodes}
              expanded={inspectorExpanded}
              onExpandedChange={setInspectorExpanded}
              tenantId={tenantId}
              linkTracking={linkTracking}
              onChange={(d) => updateNodeData(selectedNode.id, d)}
              onDelete={() => deleteNode(selectedNode.id)}
              onClose={() => {
                setSelectedId(null);
                setInspectorExpanded(false);
              }}
            />
           </FlowVariablesContext.Provider>
          )}
        </div>
      </div>

      <AddNodeModal open={!!pendingAdd} onClose={() => setPendingAdd(null)} onSelect={addConnectedNode} />

      <TriggersModal
        open={showTriggers}
        flowId={flowId ?? ""}
        tenantId={tenantId}
        triggers={triggers}
        inboxes={inboxes}
        labels={labels}
        variableOptions={variableOptions}
        onClose={() => setShowTriggers(false)}
        onSave={applyTriggers}
      />

      <ConfirmModal
        open={showActivateWarning}
        onClose={() => setShowActivateWarning(false)}
        onConfirm={activate}
        title="Activar sin disparadores"
        description="Este flujo no tiene disparadores. Solo se ejecutará cuando otro flujo o una campaña lo inicie. ¿Activarlo igualmente?"
        confirmLabel="Activar"
        variant="warning"
      />

      <ConfirmModal
        open={showDelete}
        onClose={() => setShowDelete(false)}
        onConfirm={handleDelete}
        title="Eliminar flujo"
        description={`Se eliminará "${flow.name}" permanentemente. Las conversaciones que estén dentro de este flujo saldrán de él y los nodos "Iniciar flujo" que apunten a él dejarán de funcionar. Esta acción no se puede deshacer.`}
        confirmLabel="Eliminar"
        variant="danger"
      />
     </FlowVariablesContext.Provider>
    </FlowEditorContext.Provider>
  );
}
