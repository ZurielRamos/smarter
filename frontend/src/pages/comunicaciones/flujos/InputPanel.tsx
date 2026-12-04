import { useContext, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Calendar,
  ChevronRight,
  Copy,
  Hash,
  Info,
  List,
  Search,
  ToggleLeft,
  Type,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { VariableInsertContext } from "./editorContext";
import type { NodeScope, ScopeNode } from "./flowScope";
import { nodeDisplayName } from "./nodeNames";
import { CRM_SECTION_LABELS, VARIABLE_GROUP_LABELS, filterOptions, type VariableOption } from "./variables";

/** Icono y nombre del tipo de dato, para reconocerlo de un vistazo. */
const TYPE_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  text: { icon: Type, label: "Texto" },
  number: { icon: Hash, label: "Número" },
  date: { icon: Calendar, label: "Fecha" },
  boolean: { icon: ToggleLeft, label: "Sí / No" },
  select: { icon: List, label: "Opciones" },
  array: { icon: List, label: "Lista" },
};

/** Especiales agrupadas por tema. */
const specialSection = (key: string) => (key.startsWith("ai_") ? "Inteligencia artificial" : "Conversación");

interface InputPanelProps {
  scope: NodeScope | undefined;
  /** Opciones ya filtradas para este nodo (grupo `flow` solo con lo que le llega) */
  options: VariableOption[];
  nodes: ScopeNode[];
  /** Claves `{{x}}` y variables de condición que usa el nodo */
  used: string[];
  className?: string;
}

interface Branch {
  id: string;
  label: string;
  items: { option: VariableOption; partial: boolean }[];
}

/**
 * Toda la información disponible para el nodo, en forma de árbol. Un clic
 * inserta `{{clave}}` en el campo de texto que se estaba editando.
 */
export function InputPanel({ scope, options, nodes, used, className }: InputPanelProps) {
  const insertCtx = useContext(VariableInsertContext);
  const [query, setQuery] = useState("");
  // Abiertos por defecto: las variables del flujo y sus nodos. El resto, cerrado.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const reachable = scope?.reachable ?? false;
  const searching = query.trim().length > 0;

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const filtered = useMemo(() => filterOptions(options, query, 1000), [options, query]);

  /** Variables del flujo bajo el nodo que las crea (en el orden de los nodos del lienzo). */
  const flowBranches = useMemo<Branch[]>(() => {
    const branches = new Map<string, Branch>();
    const order = new Map(nodes.map((n, i) => [n.id, i]));
    for (const o of filtered) {
      if (o.group !== "flow") continue;
      const info = scope?.vars.get(o.key);
      const partial = reachable && !info?.always;
      const sources = reachable && info?.sources.length ? [...new Set(info.sources)] : ["__all"];
      for (const src of sources) {
        const b =
          branches.get(src) ??
          ({ id: src, label: src === "__all" ? "Todo el flujo" : nodeDisplayName(nodeById.get(src)), items: [] } as Branch);
        b.items.push({ option: o, partial });
        branches.set(src, b);
      }
    }
    return [...branches.values()].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  }, [filtered, scope, reachable, nodes, nodeById]);

  const sectionsOf = (group: "crm" | "custom" | "special"): Branch[] => {
    const map = new Map<string, Branch>();
    for (const o of filtered) {
      if (o.group !== group) continue;
      const id = group === "crm" ? o.section || "general" : group === "special" ? specialSection(o.key) : "custom";
      const label = group === "crm" ? CRM_SECTION_LABELS[id] ?? id : id;
      const b = map.get(id) ?? { id, label, items: [] };
      // Especiales que dependen de un nodo anterior: punto ámbar si no llegan siempre.
      const info = group === "special" && reachable ? scope?.vars.get(o.key) : undefined;
      b.items.push({ option: o, partial: !!info && !info.always });
      map.set(id, b);
    }
    return [...map.values()];
  };

  // «Revisar en este nodo»
  const optionKeys = useMemo(() => new Set(options.map((o) => o.key)), [options]);
  const missing = reachable ? used.filter((k) => k !== "contact.name" && !optionKeys.has(k)) : [];
  const partialUsed = reachable ? used.filter((k) => scope?.vars.has(k) && !scope.vars.get(k)?.always) : [];

  const isOpen = (id: string, byDefault: boolean) => searching || (toggled[id] ?? byDefault);
  const toggle = (id: string, byDefault: boolean) => setToggled((s) => ({ ...s, [id]: !(s[id] ?? byDefault) }));

  const insert = (key: string) => {
    if (!insertCtx?.insert(key)) toast("Haz clic primero en un campo de texto del nodo");
  };
  const copy = (key: string) => {
    navigator.clipboard
      .writeText(`{{${key}}}`)
      .then(() => toast.success("Copiado"))
      .catch(() => toast.error("No se pudo copiar"));
  };

  const leaf = (o: VariableOption, partial: boolean, keyPrefix: string) => {
    const t = TYPE_ICONS[o.type ?? "text"] ?? TYPE_ICONS.text;
    const Icon = t.icon;
    const title = `Insertar {{${o.key}}}${partial ? " · Solo llega por algunos caminos" : ""}${o.hint && !partial ? ` · ${o.hint}` : ""}`;
    return (
      <li key={`${keyPrefix}:${o.key}`} className="group flex items-center">
        <button
          type="button"
          // Evita que el clic le quite el foco (y el cursor) al campo que se está editando.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insert(o.key)}
          title={title}
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left hover:bg-muted focus:outline-none focus-visible:ring-1 focus-visible:ring-brand-300"
        >
          <Icon className="h-3 w-3 shrink-0 text-muted-foreground" aria-label={t.label} />
          <span className="min-w-0 truncate text-xs text-foreground">{o.label}</span>
          {partial && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-label="Solo por algunos caminos" />}
          {o.label !== o.key && (
            <span className="ml-auto min-w-0 truncate pl-2 font-mono text-[10px] text-muted-foreground">{o.key}</span>
          )}
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => copy(o.key)}
          aria-label={`Copiar {{${o.key}}}`}
          title="Copiar"
          className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus:opacity-100 group-hover:opacity-100"
        >
          <Copy className="h-3 w-3" />
        </button>
      </li>
    );
  };

  /** Rama plegable del árbol. */
  const branch = (id: string, label: ReactNode, count: number, byDefault: boolean, children: ReactNode, level: 0 | 1) => {
    const open = isOpen(id, byDefault);
    return (
      <li key={id}>
        <button
          type="button"
          onClick={() => toggle(id, byDefault)}
          aria-expanded={open}
          className={cn(
            "flex h-7 w-full items-center gap-1 rounded-md px-1 text-left hover:bg-muted",
            level === 0 ? "text-[11px] font-semibold text-foreground" : "text-[11px] font-medium text-foreground/90",
          )}
        >
          <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <span className="min-w-0 truncate">{label}</span>
          <span className="ml-auto shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-normal text-muted-foreground">{count}</span>
        </button>
        {open && <ul className="ml-[11px] border-l border-border pl-1.5">{children}</ul>}
      </li>
    );
  };

  /** Grupo con sus secciones. Con una sola sección se muestran las hojas directamente. */
  const group = (id: string, label: string, branches: Branch[], byDefault: boolean, sectionDefault: boolean) => {
    const count = branches.reduce((n, b) => n + b.items.length, 0);
    if (count === 0) return null;
    const children =
      branches.length === 1
        ? branches[0].items.map((i) => leaf(i.option, i.partial, `${id}:${branches[0].id}`))
        : branches.map((b) =>
            branch(
              `${id}:${b.id}`,
              b.label,
              b.items.length,
              sectionDefault,
              b.items.map((i) => leaf(i.option, i.partial, `${id}:${b.id}`)),
              1,
            ),
          );
    return branch(id, label, count, byDefault, children, 0);
  };

  const empty = filtered.length === 0;
  const hasPartial = flowBranches.some((b) => b.items.some((i) => i.partial));

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="shrink-0 border-b border-border p-3">
        <h4 className="mb-2 text-xs font-semibold text-foreground">Información disponible</h4>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar variable…"
            aria-label="Buscar variable"
            className="w-full rounded-lg border border-border bg-background py-1.5 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand-300 focus:outline-none focus:ring-1 focus:ring-brand-200"
          />
        </div>
        <p className="mt-1.5 text-[10px] text-muted-foreground">Clic para insertar en el campo que estás editando.</p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {(!reachable || missing.length > 0 || partialUsed.length > 0) && (
          <section aria-label="Revisar en este nodo" className="mb-2 space-y-1 rounded-lg border border-border bg-muted/40 p-2">
            {!reachable && (
              <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                Este nodo no está conectado al inicio: se muestran todas las variables del flujo.
              </p>
            )}
            {missing.length > 0 && (
              <p className="flex flex-wrap items-center gap-1 text-[11px] text-red-600 dark:text-red-400">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                No llegan:
                {missing.map((k) => (
                  <code key={k} className="rounded bg-red-50 px-1 font-mono text-[10px] dark:bg-red-500/10">{k}</code>
                ))}
              </p>
            )}
            {partialUsed.length > 0 && (
              <p className="flex flex-wrap items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                Solo a veces:
                {partialUsed.map((k) => (
                  <code key={k} className="rounded bg-amber-50 px-1 font-mono text-[10px] dark:bg-amber-500/10">{k}</code>
                ))}
              </p>
            )}
          </section>
        )}

        <ul aria-label="Variables disponibles" className="space-y-0.5">
          {group("flow", VARIABLE_GROUP_LABELS.flow, flowBranches, true, true)}
          {group("crm", VARIABLE_GROUP_LABELS.crm, sectionsOf("crm"), false, false)}
          {group("custom", VARIABLE_GROUP_LABELS.custom, sectionsOf("custom"), false, false)}
          {group("special", VARIABLE_GROUP_LABELS.special, sectionsOf("special"), false, true)}
        </ul>

        {empty && <p className="px-1 py-2 text-xs text-muted-foreground">{searching ? "Sin coincidencias." : "No hay variables disponibles."}</p>}
      </div>

      <div className="shrink-0 space-y-1 border-t border-border px-3 py-2 text-[10px] text-muted-foreground">
        {hasPartial && (
          <p className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden /> Solo llega por algunos caminos
          </p>
        )}
        <p>Las variables que traiga otro flujo con «Iniciar flujo» no se muestran aquí.</p>
      </div>
    </div>
  );
}
