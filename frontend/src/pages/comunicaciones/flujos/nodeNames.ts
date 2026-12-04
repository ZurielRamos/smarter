import type { ScopeNode } from "./flowScope";
import { NODE_LABELS, type FlowNodeType } from "./types";

/** Nombre de un nodo para indicar de dónde llega una variable: su tipo y, si es corto, su texto. */
export function nodeDisplayName(node: ScopeNode | undefined): string {
  if (!node) return "otro nodo";
  const base = NODE_LABELS[node.type as FlowNodeType] ?? "Nodo";
  const raw = (typeof node.data.text === "string" && node.data.text) || (typeof node.data.header === "string" && node.data.header) || "";
  const text = raw.replace(/\s+/g, " ").trim();
  return text && text.length <= 28 ? `${base} «${text}»` : base;
}
