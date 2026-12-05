import type { FlowConditionRule, FlowNodeData } from "./types";
import { generatedVariables } from "./generate";
import { HTTP_ERROR_VARIABLE, HTTP_STATUS_VARIABLE } from "./http";

/**
 * Qué variables del flujo le llegan a cada nodo según los caminos del lienzo.
 * Lógica pura (sin React). Espeja lo que hace backend/src/conversation-flows/conversation-flow.engine.ts.
 */

export interface ScopeNode {
  id: string;
  type?: string;
  data: FlowNodeData;
}
export interface ScopeEdge {
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export interface NodeWrite {
  variable: string;
  /** "all" o la lista de salidas. Una entrada que termina en `*` es un prefijo (`btn:*`). */
  handles: "all" | string[];
  /** false = el nodo puede salir por esa salida sin haber guardado la variable */
  certain: boolean;
}

export interface ScopeVar {
  /** Llega por todos los caminos desde el inicio */
  always: boolean;
  /** Ids de los nodos que la escriben en algún camino que llega */
  sources: string[];
}
export interface NodeScope {
  /** false = no hay camino desde un nodo Inicio */
  reachable: boolean;
  vars: Map<string, ScopeVar>;
}

const DEFAULT_HANDLE = "next";

/**
 * Variables especiales que solo existen después de cierto nodo. Las demás
 * especiales (cómo inició el flujo, campaña, anuncio…) están desde el inicio.
 */
export const PATH_SPECIALS = new Set([
  "last_button",
  "last_link",
  "last_reply",
  "timeout_count",
  "ai_outcome",
  "ai_summary",
  "ai_error",
]);

/**
 * Variables que escribe un nodo y por qué salida. `hasEdge` indica si la salida
 * tiene algo conectado: sin «Si falla» conectada, la Generación IA que falla sigue por «Siguiente».
 */
export function nodeWrites(node: ScopeNode, hasEdge: (handle: string) => boolean = () => true): NodeWrite[] {
  const d = node.data;
  const out: NodeWrite[] = [];
  const add = (variable: string | undefined, handles: NodeWrite["handles"], certain: boolean) => {
    if (variable) out.push({ variable, handles, certain });
  };
  // «Si no responde»: cuántas veces venció el tiempo en este flujo.
  if (node.type === "message" || node.type === "user_input" || node.type === "ai_agent" || node.type === "wait_event")
    add("timeout_count", ["timeout"], true);
  switch (node.type) {
    case "message":
      // El título del botón de respuesta elegido. Enlaces y llamadas no escriben nada.
      add(d.variable, ["btn:*"], true);
      add("last_button", ["btn:*"], true);
      add("last_link", ["click:*"], true);
      add("last_reply", ["nomatch"], true);
      break;
    case "user_input":
      // Con palabras para saltar la pregunta, «Siguiente» también se sigue sin guardar nada.
      add(d.variable, ["next"], !d.skipKeywords?.length);
      // Los datos extra solo se guardan si la IA los encontró en la respuesta.
      for (const e of d.ai?.extras || []) add(e.variable, ["next"], false);
      break;
    case "action":
      for (const a of d.actions || []) if (a.type === "set_variable") add(a.variable, ["next"], true);
      break;
    case "ai_agent":
      // Se guardan durante la conversación, y la IA puede no haberlos obtenido al terminar.
      for (const c of d.agent?.collect || []) add(c.variable, ["out:*", "handoff", "limit", "error", "timeout"], false);
      // Resultado y resumen al terminar el tramo (el resumen puede no venir).
      add("ai_outcome", ["out:*", "handoff", "limit"], true);
      add("ai_summary", ["out:*", "handoff"], false);
      break;
    case "ai_generate": {
      const fields = Object.keys(generatedVariables(d.generate));
      // Sin «Si falla» conectada, un fallo sigue por «Siguiente» con los datos incompletos.
      const certainNext = hasEdge("error");
      for (const f of fields) {
        add(f, ["next"], certainNext);
        // Si falla a mitad, los datos que sí llegaron ya quedaron guardados.
        add(f, ["error"], false);
      }
      add("ai_error", ["error"], true);
      if (!certainNext) add("ai_error", ["next"], false);
      break;
    }
    case "wait_event":
      add("event_received", ["next"], true);
      break;
    case "http_request": {
      for (const m of d.http?.mappings || []) add(m.variable, ["next"], true);
      add(HTTP_STATUS_VARIABLE, ["next", "error"], true);
      add(HTTP_ERROR_VARIABLE, ["error"], true);
      break;
    }
    default:
      break;
  }
  return out;
}

const handleMatches = (handles: NodeWrite["handles"], handle: string) =>
  handles === "all" ||
  handles.some((h) => (h.endsWith("*") ? handle.startsWith(h.slice(0, -1)) : h === handle));

interface MutableVar {
  always: boolean;
  sources: Set<string>;
}
type VarMap = Map<string, MutableVar>;

/** Lo que sale de un nodo por una salida: lo que entró más lo que escribe ahí. */
function applyWrites(input: VarMap, nodeId: string, writes: NodeWrite[], handle: string): VarMap {
  const out: VarMap = new Map();
  for (const [k, v] of input) out.set(k, { always: v.always, sources: new Set(v.sources) });
  for (const w of writes) {
    if (!handleMatches(w.handles, handle)) continue;
    const prev = out.get(w.variable);
    const sources = new Set(prev?.sources);
    sources.add(nodeId);
    // Una escritura incierta no quita ni da el «siempre»: si ya había un valor, sigue ahí.
    out.set(w.variable, { always: w.certain ? true : (prev?.always ?? false), sources });
  }
  return out;
}

/** Une varias entradas: disponible si llega por alguna; «siempre» solo si llega por todas. */
function meet(inputs: VarMap[]): VarMap {
  const result: VarMap = new Map();
  for (const m of inputs) {
    for (const [k, v] of m) {
      const cur = result.get(k);
      if (cur) v.sources.forEach((s) => cur.sources.add(s));
      else result.set(k, { always: true, sources: new Set(v.sources) });
    }
  }
  for (const [k, v] of result) if (!inputs.every((m) => m.get(k)?.always)) v.always = false;
  return result;
}

const signature = (m: VarMap) =>
  [...m.entries()]
    .map(([k, v]) => `${k}:${v.always ? 1 : 0}:${[...v.sources].sort().join(",")}`)
    .sort()
    .join("|");

/**
 * Análisis hacia adelante desde los nodos Inicio. Itera hasta que nada cambia
 * (los ciclos convergen porque las variables solo se añaden y «siempre» solo se pierde),
 * con un tope por seguridad.
 */
export function computeScopes(nodes: ScopeNode[], edges: ScopeEdge[]): Map<string, NodeScope> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, ScopeEdge[]>();
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    const list = outgoing.get(e.source) ?? [];
    list.push(e);
    outgoing.set(e.source, list);
  }
  const writes = new Map<string, NodeWrite[]>();
  for (const n of nodes) {
    const list = outgoing.get(n.id) ?? [];
    writes.set(
      n.id,
      nodeWrites(n, (h) => list.some((e) => (e.sourceHandle || DEFAULT_HANDLE) === h)),
    );
  }

  const inputs = new Map<string, VarMap>();
  for (const n of nodes) if (n.type === "start") inputs.set(n.id, new Map());

  const limit = 20 + 4 * (nodes.length + edges.length);
  for (let iter = 0; iter < limit; iter++) {
    const incoming = new Map<string, VarMap[]>();
    for (const [id, input] of inputs) {
      for (const e of outgoing.get(id) ?? []) {
        const out = applyWrites(input, id, writes.get(id) ?? [], e.sourceHandle || DEFAULT_HANDLE);
        const list = incoming.get(e.target) ?? [];
        list.push(out);
        incoming.set(e.target, list);
      }
    }
    let changed = false;
    for (const [id, list] of incoming) {
      if (byId.get(id)?.type === "start") continue;
      const next = meet(list);
      const prev = inputs.get(id);
      if (!prev || signature(prev) !== signature(next)) {
        inputs.set(id, next);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const scopes = new Map<string, NodeScope>();
  for (const n of nodes) {
    const input = inputs.get(n.id);
    scopes.set(n.id, {
      reachable: !!input,
      vars: new Map(
        [...(input ?? [])].map(([k, v]) => [k, { always: v.always, sources: [...v.sources] }] as [string, ScopeVar]),
      ),
    });
  }
  return scopes;
}

// ─── Variables que usa un nodo ────────────────────────────────

/** `{{x}}` con el mismo patrón que el motor y `detectTrigger`. */
const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

function collectStrings(value: unknown, into: Set<string>, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return;
  if (typeof value === "string") {
    for (const m of value.matchAll(PLACEHOLDER)) into.add(m[1]);
  } else if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, into, depth + 1);
  } else if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) collectStrings(v, into, depth + 1);
  }
}

/**
 * Claves de variable que lee el nodo: los `{{x}}` de cualquier texto de su
 * configuración, más el campo de las reglas de condición cuya fuente es
 * «Campo del CRM o variable» (las demás fuentes usan `field` para etiquetas o
 * proyectos) y la variable del formato antiguo.
 */
export function usedVariables(node: ScopeNode): string[] {
  const found = new Set<string>();
  collectStrings(node.data, found);
  const rules: FlowConditionRule[] = (node.data.branches || []).flatMap((b) => b.rules || []);
  for (const r of rules) if (r.source === "variable" && r.field?.trim()) found.add(r.field.trim());
  const legacy = node.data.conditionVariable?.trim();
  if (legacy) found.add(legacy);
  return [...found];
}
