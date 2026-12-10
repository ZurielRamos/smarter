import { createContext } from "react";
import type { ConversationFlowSummary, InboxOption, LabelOption, MemberOption } from "./types";
import type { VariableOption } from "./variables";

/**
 * Variables que ofrece el dropdown al escribir `{` o `{{` en cualquier campo de
 * texto del editor (del flujo, campos del CRM, personalizados y especiales).
 */
export const FlowVariablesContext = createContext<VariableOption[]>([]);

/** Datos compartidos que los nodos necesitan para mostrar nombres (flujos, etiquetas). */
export interface FlowEditorContextValue {
  flows: ConversationFlowSummary[];
  labels: LabelOption[];
  inboxes: InboxOption[];
  /** Agentes (miembros activos) de la cuenta, para «Asignar agente». */
  members: MemberOption[];
  currentFlowId: string;
}
export const FlowEditorContext = createContext<FlowEditorContextValue>({ flows: [], labels: [], inboxes: [], members: [], currentFlowId: "" });

/** Canales donde se ejecutan los flujos (mismo criterio que el backend). */
export const FLOW_CHANNELS = new Set(["whatsapp", "messenger", "instagram", "chat", "evolution"]);

export { EMPTY_TRIGGERS } from "./triggers";

/**
 * Inserción de variables con un clic desde el panel de entrada: el campo de texto
 * que se estaba editando se registra al enfocarse y `insert` escribe `{{clave}}` en él.
 */
export interface VariableInsertTarget {
  /** Escribe `{{key}}` en el campo; false si ya no se puede (p. ej. está desmontado) */
  insert: (key: string) => boolean;
}
export interface VariableInsertContextValue {
  register: (target: VariableInsertTarget) => void;
  unregister: (target: VariableInsertTarget) => void;
  /** Inserta en el último campo activo. false si no hay ninguno. */
  insert: (key: string) => boolean;
}
export const VariableInsertContext = createContext<VariableInsertContextValue | null>(null);
