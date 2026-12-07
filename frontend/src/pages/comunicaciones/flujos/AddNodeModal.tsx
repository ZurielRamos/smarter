import { useEffect } from "react";
import {
  Bot,
  GitFork,
  Globe,
  Hourglass,
  MessageSquare,
  TextCursorInput,
  Wand2,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { FlowNodeType } from "./types";

export type AddableNodeType = Exclude<FlowNodeType, "start">;

const OPTIONS: { type: AddableNodeType; label: string; description: string; icon: React.ReactNode; className: string }[] = [
  { type: "message", label: "Mensaje", description: "Envía un texto, con botones opcionales", icon: <MessageSquare className="h-4 w-4" />, className: "text-emerald-700 dark:text-emerald-300" },
  { type: "user_input", label: "Entrada", description: "Pide un dato y lo guarda en una variable", icon: <TextCursorInput className="h-4 w-4" />, className: "text-sky-700 dark:text-sky-300" },
  { type: "action", label: "Acción", description: "Etiquetas, variables, asignaciones y más", icon: <Zap className="h-4 w-4" />, className: "text-purple-700 dark:text-purple-300" },
  { type: "condition", label: "Condición", description: "Divide el camino según una regla", icon: <GitFork className="h-4 w-4" />, className: "text-amber-600 dark:text-amber-300" },
  { type: "ai_agent", label: "Conversación IA", description: "Un agente conversa hasta cumplir un objetivo", icon: <Bot className="h-4 w-4" />, className: "text-fuchsia-700 dark:text-fuchsia-300" },
  { type: "ai_generate", label: "Generación IA", description: "Genera valores con un prompt", icon: <Wand2 className="h-4 w-4" />, className: "text-violet-700 dark:text-violet-300" },
  { type: "http_request", label: "Petición API", description: "Llama a un servicio externo", icon: <Globe className="h-4 w-4" />, className: "text-sky-700 dark:text-sky-300" },
  { type: "wait_event", label: "Esperar evento", description: "Pausa hasta que un sistema externo avise", icon: <Hourglass className="h-4 w-4" />, className: "text-orange-700 dark:text-orange-300" },
  { type: "start_flow", label: "Iniciar flujo", description: "Pasa la conversación a otro flujo", icon: <Workflow className="h-4 w-4" />, className: "text-brand-700 dark:text-brand-200" },
];

interface AddNodeModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (type: AddableNodeType) => void;
}

/** Selector del tipo de nodo que se crea al soltar una conexión en un espacio vacío. */
export function AddNodeModal({ open, onClose, onSelect }: AddNodeModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Agregar nodo">
      <div className="absolute inset-0 bg-black/40 animate-in fade-in duration-150" onClick={onClose} />
      <div className="relative bg-card text-card-foreground rounded-2xl shadow-xl w-full max-w-md mx-4 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar"
          className="absolute top-3 right-3 p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="px-5 pt-5 pb-2">
          <h3 className="text-sm font-semibold text-foreground">Agregar nodo</h3>
          <p className="text-[12px] text-muted-foreground mt-1">Se creará conectado a la salida que arrastraste.</p>
        </div>
        <div className="px-3 pb-4 grid grid-cols-1 gap-0.5 max-h-[60vh] overflow-y-auto">
          {OPTIONS.map((o) => (
            <button
              key={o.type}
              type="button"
              onClick={() => onSelect(o.type)}
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted transition-colors"
            >
              <span className={cn("shrink-0", o.className)}>{o.icon}</span>
              <span className="min-w-0">
                <span className={cn("block text-xs font-medium", o.className)}>{o.label}</span>
                <span className="block text-[11px] text-muted-foreground">{o.description}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
