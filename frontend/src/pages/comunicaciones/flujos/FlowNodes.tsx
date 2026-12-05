import { useContext, type ReactNode } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  Play,
  MessageSquare,
  TextCursorInput,
  Zap,
  GitFork,
  Workflow,
  AlertCircle,
  FileText,
  Video,
  ExternalLink,
  Phone,
  Sparkles,
  Bot,
  Clock,
  Wand2,
  Globe,
  Image as ImageIcon,
  Hourglass,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ACTION_LABELS, VALIDATION_LABELS, type FlowNodeData } from "./types";
import { sendTemplateIssue } from "./sendTemplate";
import { FlowEditorContext, FlowVariablesContext } from "./editorContext";
import { conditionIssues, describeBranch } from "./conditions";
import { AI_MODE_OPTIONS, inputIssue } from "./inputs";
import { agentIssue } from "./agent";
import { describeGenerateContext, generateIssue, GENERATE_DEFAULT_VARIABLE } from "./generate";
import { httpIssue } from "./http";
import { shortDuration, timeoutIssue } from "./timeout";

type FlowNode = Node<FlowNodeData>;

const handleClass = "!w-3 !h-3 !border-2 !border-card !bg-brand-400";

// ─── Contenedor común ───

function NodeShell({
  selected,
  header,
  headerClass,
  icon,
  children,
  hasTarget = true,
  warning,
}: {
  selected: boolean;
  header: string;
  headerClass: string;
  icon: ReactNode;
  children: ReactNode;
  hasTarget?: boolean;
  warning?: string | null;
}) {
  return (
    <div
      className={cn(
        "w-64 rounded-xl border bg-card shadow-sm transition-shadow",
        selected ? "border-brand-400 ring-2 ring-brand-300/50 shadow-md" : "border-border",
      )}
    >
      {hasTarget && <Handle type="target" position={Position.Left} className={handleClass} />}
      <div className={cn("flex items-center justify-center gap-1.5 rounded-t-xl px-3 py-1.5 text-xs font-semibold", headerClass)}>
        {icon}
        {header}
      </div>
      <div className="px-3 py-2.5 text-xs text-foreground space-y-2">{children}</div>
      {warning && (
        <div className="flex items-center gap-1 border-t border-border px-3 py-1.5 text-[10px] text-amber-600 dark:text-amber-400">
          <AlertCircle className="h-3 w-3 shrink-0" />
          {warning}
        </div>
      )}
    </div>
  );
}

function Placeholder({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground italic">{children}</p>;
}

/** Fila con salida propia (botones, ramas de condición, "siguiente"). */
function OutputRow({ id, label, className }: { id: string; label: ReactNode; className?: string }) {
  return (
    <div className={cn("relative rounded-lg border border-border bg-background px-2.5 py-1.5 text-center text-[11px] font-medium", className)}>
      {label}
      <Handle type="source" position={Position.Right} id={id} className={cn(handleClass, "!-right-[19px]")} />
    </div>
  );
}

/** Salida «Sin respuesta» de los nodos que esperan, con el plazo configurado. */
function TimeoutRow({ data }: { data: FlowNodeData }) {
  const t = data.timeout;
  if (!t?.enabled) return null;
  const reminders = t.reminders?.length ?? 0;
  return (
    <OutputRow
      id="timeout"
      label={
        <span className="inline-flex items-center gap-1">
          <Clock className="h-2.5 w-2.5" aria-hidden />
          Sin respuesta · {shortDuration(t.after, t.unit)}
          {reminders > 0 && <span className="font-normal">({reminders} {reminders === 1 ? "recordatorio" : "recordatorios"})</span>}
        </span>
      }
      className="border-dashed text-muted-foreground"
    />
  );
}

function NextHandle() {
  return (
    <div className="relative flex justify-end pt-1">
      <span className="text-[10px] text-muted-foreground pr-2">Siguiente</span>
      <Handle type="source" position={Position.Right} id="next" className={cn(handleClass, "!-right-[19px]")} />
    </div>
  );
}

// ─── Nodos ───

export function StartNode({ selected }: NodeProps<FlowNode>) {
  return (
    <div
      className={cn(
        "relative flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm",
        selected && "ring-2 ring-emerald-300",
      )}
    >
      <Play className="h-3.5 w-3.5" />
      Inicio
      <Handle type="source" position={Position.Right} id="next" className={handleClass} />
    </div>
  );
}

/**
 * Fila de un botón de enlace o llamada. Un enlace con seguimiento activo tiene
 * salida «Al hacer clic» (`handleId`); una llamada o un enlace sin seguimiento no.
 */
function ActionRow({
  type,
  label,
  target,
  handleId,
}: {
  type: "url" | "call";
  label: string;
  target?: string;
  handleId?: string;
}) {
  const Icon = type === "url" ? ExternalLink : Phone;
  const incomplete = !target?.trim();
  return (
    <div
      className={cn(
        "relative flex items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-[11px] font-medium",
        incomplete ? "border-amber-400 text-amber-600 dark:text-amber-400" : "border-border text-brand-600 dark:text-brand-200",
      )}
      title={incomplete ? (type === "url" ? "Falta el enlace" : "Falta el teléfono") : target}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">{label || "(sin título)"}</span>
      {handleId && (
        <>
          <span className="shrink-0 text-[9px] font-normal text-muted-foreground">· al abrir</span>
          <Handle type="source" position={Position.Right} id={handleId} className={cn(handleClass, "!-right-[19px]")} />
        </>
      )}
    </div>
  );
}

export function MessageNode({ data, selected }: NodeProps<FlowNode>) {
  const options = useContext(FlowVariablesContext);
  const buttons = data.buttons || [];
  const replies = buttons.filter((b) => (b.type ?? "reply") === "reply");
  const actions = buttons.filter((b) => b.type === "url" || b.type === "call");
  const hasMedia = !!data.headerType && data.headerType !== "text" && !!data.headerMediaUrl;
  return (
    <NodeShell
      selected={selected}
      header="Mensaje"
      headerClass="bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
      icon={<MessageSquare className="h-3.5 w-3.5" />}
      warning={
        data.headerType && data.headerType !== "text" && !data.headerMediaUrl
          ? "Falta el archivo del encabezado"
          : !data.text?.trim() && buttons.length === 0 && !data.headerMediaUrl
            ? "Mensaje vacío"
            : timeoutIssue(data.timeout)
      }
    >
      {data.headerType && data.headerType !== "text" && data.headerMediaUrl && (
        <div className="overflow-hidden rounded-lg border border-border">
          {data.headerType === "image" ? (
            <img src={data.headerMediaUrl} alt="" className="h-24 w-full object-cover" />
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-2 text-[11px] text-muted-foreground">
              {data.headerType === "video" ? <Video className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">{data.headerMediaName || (data.headerType === "video" ? "Video" : "Documento")}</span>
            </div>
          )}
        </div>
      )}
      {data.text?.trim() || data.header || data.footer ? (
        <div className="rounded-lg bg-muted/60 px-2.5 py-2 space-y-1">
          {data.header && <p className="font-semibold break-words">{data.header}</p>}
          {data.text?.trim() && <p className="whitespace-pre-wrap break-words line-clamp-6">{data.text}</p>}
          {data.footer && <p className="text-[10px] text-muted-foreground break-words">{data.footer}</p>}
        </div>
      ) : (
        <Placeholder>Escribe el mensaje…</Placeholder>
      )}
      {replies.length > 0 && (data.variable || data.saveToField) && (
        <p className="truncate text-[10px] text-muted-foreground text-center">
          →{data.variable && <code className="ml-1 font-mono">{`{{${data.variable}}}`}</code>}
          {data.saveToField && (
            <span className="ml-1">
              CRM: {options.find((o) => o.key === data.saveToField)?.label ?? data.saveToField}
            </span>
          )}
        </p>
      )}
      {buttons.length > 0 && (
        <div className="space-y-1.5">
          {/* Solo las respuestas tienen salida; enlaces y llamadas no ramifican. */}
          {replies.map((b) => (
            <OutputRow key={b.id} id={`btn:${b.id}`} label={b.title || "(sin título)"} />
          ))}
          {replies.length > 0 && (
            <OutputRow
              id="nomatch"
              label={
                <span className="inline-flex items-center gap-1">
                  Otra respuesta
                  {data.noMatch?.ai && <Sparkles className="h-2.5 w-2.5 text-brand-600" aria-label="con IA" />}
                </span>
              }
              className="border-dashed text-muted-foreground"
            />
          )}
          {replies.length > 0 && <TimeoutRow data={data} />}
          {actions.map((b) => (
            <ActionRow
              key={b.id}
              type={b.type as "url" | "call"}
              label={b.title}
              target={b.type === "url" ? b.url : b.phone}
              handleId={b.type === "url" && b.track !== false ? `click:${b.id}` : undefined}
            />
          ))}
          {replies.length > 3 && (
            <p className="text-[10px] text-muted-foreground text-center">
              {hasMedia && data.overflow !== "list"
                ? "WhatsApp lo paginará con «Más opciones»"
                : hasMedia
                  ? "WhatsApp enviará el archivo y luego una lista"
                  : "WhatsApp lo mostrará como lista"}
            </p>
          )}
        </div>
      )}
      {replies.length === 0 && <NextHandle />}
    </NodeShell>
  );
}

export function UserInputNode({ data, selected }: NodeProps<FlowNode>) {
  const options = useContext(FlowVariablesContext);
  const type = data.validation || "any";
  const crmLabel = data.saveToField
    ? (options.find((o) => o.key === data.saveToField)?.label ?? data.saveToField)
    : null;
  const choices = type === "choice" ? (data.choices || []).filter((c) => c.trim()) : [];
  const aiOn = !!data.ai?.enabled && type !== "media" && type !== "location";
  return (
    <NodeShell
      selected={selected}
      header="Entrada de usuario"
      headerClass="bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300"
      icon={<TextCursorInput className="h-3.5 w-3.5" />}
      warning={inputIssue(data) ?? timeoutIssue(data.timeout)}
    >
      {data.headerType && data.headerType !== "text" && data.headerMediaUrl && (
        <div className="flex items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          {data.headerType === "image" ? <ImageIcon className="h-3.5 w-3.5 shrink-0" /> : data.headerType === "video" ? <Video className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
          <span className="truncate">{data.headerMediaName || (data.headerType === "image" ? "Imagen" : data.headerType === "video" ? "Video" : "Documento")}</span>
        </div>
      )}
      {data.text?.trim() || data.header || data.footer ? (
        <div className="space-y-1 rounded-lg bg-muted/60 px-2.5 py-2">
          {(!data.headerType || data.headerType === "text") && data.header && <p className="font-semibold break-words">{data.header}</p>}
          {data.text?.trim() && <p className="whitespace-pre-wrap break-words line-clamp-4">{data.text}</p>}
          {data.footer && <p className="text-[10px] text-muted-foreground break-words">{data.footer}</p>}
        </div>
      ) : (
        <Placeholder>Pregunta al contacto…</Placeholder>
      )}
      <div className="space-y-1 rounded-lg border border-dashed border-sky-300 px-2.5 py-1.5 text-[11px] dark:border-sky-500/40">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sky-700 dark:text-sky-300">{VALIDATION_LABELS[type]}</span>
          {aiOn && (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-brand-100 px-1 py-px text-[10px] font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-200">
              <Sparkles className="h-2.5 w-2.5" aria-hidden />
              IA{data.ai?.mode ? ` · ${AI_MODE_OPTIONS.find((m) => m.value === data.ai?.mode)?.label ?? ""}` : ""}
            </span>
          )}
        </div>
        {choices.length > 0 && (
          <p className="truncate text-muted-foreground">{choices.join(" · ")}</p>
        )}
        {(data.variable || crmLabel) && (
          <p className="truncate text-muted-foreground">
            →{data.variable && <code className="ml-1 font-mono">{`{{${data.variable}}}`}</code>}
            {crmLabel && <span className="ml-1">CRM: {crmLabel}</span>}
          </p>
        )}
        {aiOn && data.ai?.instruction && (
          <p className="line-clamp-2 text-muted-foreground">IA: {data.ai.instruction}</p>
        )}
      </div>
      <div className="space-y-1.5">
        <OutputRow id="next" label="Respuesta válida" className="text-sky-700 dark:text-sky-300" />
        <OutputRow id="invalid" label="Sin respuesta válida" className="text-muted-foreground" />
        <TimeoutRow data={data} />
      </div>
    </NodeShell>
  );
}

export function ActionNode({ data, selected }: NodeProps<FlowNode>) {
  const { labels, recruitment } = useContext(FlowEditorContext);
  const projectName = (id?: string) => recruitment?.projects.find((p) => p.id === id)?.name || (id ? "(proyecto)" : "?");
  const stateName = (key?: string) => recruitment?.states.find((s) => s.key === key)?.label || key || "";
  const actions = data.actions || [];
  const terminal = actions.some((a) => a.type === "handoff" || a.type === "resolve");
  const options = useContext(FlowVariablesContext);
  const labelName = (id?: string) => labels.find((l) => l.id === id)?.label || "(etiqueta)";
  const fieldName = (key?: string) => (key ? (options.find((o) => o.key === key)?.label ?? key) : "?");

  return (
    <NodeShell
      selected={selected}
      header="Acción"
      headerClass="bg-purple-600 text-white"
      icon={<Zap className="h-3.5 w-3.5" />}
      warning={
        actions.length === 0
          ? "Sin acciones"
          : actions.some(
                (a) =>
                  ((a.type === "add_to_project" || a.type === "set_project_status") && (!a.projectId || (a.type === "set_project_status" && !a.status))) ||
                  (a.type === "set_project_answers" && (!a.projectId || !(a.answers ?? []).some((x) => x.item && x.value.trim()))),
              )
            ? "Acción de proyecto incompleta"
            : actions.some((a) => a.type === "send_template" && sendTemplateIssue(a))
              ? "Plantilla incompleta"
              : null
      }
    >
      {actions.length === 0 ? (
        <Placeholder>Agrega una acción…</Placeholder>
      ) : (
        <ul className="space-y-1">
          {actions.map((a, i) => (
            <li key={i} className="text-center text-[11px]">
              {a.type === "set_variable" ? (
                <>
                  Asignar <span className="rounded bg-muted px-1 font-mono">{a.value || "∅"}</span> a{" "}
                  <span className="rounded bg-muted px-1 font-mono">{a.variable || "?"}</span>
                </>
              ) : a.type === "update_contact" ? (
                <>
                  Contacto: <span className="rounded bg-muted px-1">{fieldName(a.field)}</span> ={" "}
                  <span className="rounded bg-muted px-1 font-mono">{a.value || "∅"}</span>
                </>
              ) : a.type === "add_to_project" ? (
                <>
                  Agregar a <span className="rounded bg-muted px-1">{projectName(a.projectId)}</span>
                  {a.status ? <> en <span className="rounded bg-muted px-1">{stateName(a.status)}</span></> : null}
                </>
              ) : a.type === "set_project_answers" ? (
                <>
                  Respuestas en <span className="rounded bg-muted px-1">{projectName(a.projectId)}</span>
                  {(() => {
                    const n = (a.answers ?? []).filter((x) => x.item).length;
                    return n ? ` (${n} ${n === 1 ? "campo" : "campos"})` : "";
                  })()}
                </>
              ) : a.type === "set_project_status" ? (
                <>
                  <span className="rounded bg-muted px-1">{projectName(a.projectId)}</span> →{" "}
                  <span className="rounded bg-muted px-1">{a.status ? stateName(a.status) : "?"}</span>
                </>
              ) : a.type === "send_template" ? (
                <>
                  Plantilla <span className="rounded bg-muted px-1">{a.templateName || "?"}</span> →{" "}
                  {(a.recipients?.mode ?? "current") === "current"
                    ? "este contacto"
                    : a.recipients?.mode === "contacts"
                      ? `${a.recipients.recordIds?.length ?? 0} contactos`
                      : "una lista"}
                </>
              ) : a.type === "add_label" || a.type === "remove_label" ? (
                <>
                  {a.type === "add_label" ? "Agregar" : "Quitar"} etiqueta{" "}
                  <span className="rounded bg-muted px-1">{labelName(a.labelId)}</span>
                </>
              ) : (
                ACTION_LABELS[a.type]
              )}
            </li>
          ))}
        </ul>
      )}
      {terminal ? (
        <p className="text-[10px] text-muted-foreground text-center">El flujo termina aquí</p>
      ) : (
        <NextHandle />
      )}
    </NodeShell>
  );
}

export function ConditionNode({ data, selected }: NodeProps<FlowNode>) {
  const { labels, inboxes, recruitment } = useContext(FlowEditorContext);
  const options = useContext(FlowVariablesContext);
  const branches = data.branches ?? [];
  const issues = conditionIssues(data.branches);
  const lookups = { options, labels, inboxes, projects: recruitment?.projects, states: recruitment?.states };
  return (
    <NodeShell
      selected={selected}
      header="Condición"
      headerClass="bg-amber-500 text-white"
      icon={<GitFork className="h-3.5 w-3.5" />}
      warning={issues > 0 ? (issues === 1 ? "Hay 1 regla por completar" : `Hay ${issues} reglas por completar`) : null}
    >
      <div className="space-y-1.5">
        {branches.map((b) => (
          <OutputRow
            key={b.id}
            id={`cond:${b.id}`}
            className="!text-left"
            label={
              <>
                <span className="block truncate text-amber-700 dark:text-amber-300">{b.name || "Rama"}</span>
                <span className="block truncate text-[10px] font-normal text-muted-foreground">
                  {describeBranch(b, lookups)}
                </span>
              </>
            }
          />
        ))}
        <OutputRow id="else" label="Si no" className="text-muted-foreground" />
      </div>
    </NodeShell>
  );
}

export function AgentNode({ data, selected }: NodeProps<FlowNode>) {
  const agent = data.agent;
  const outcomes = agent?.outcomes ?? [];
  return (
    <NodeShell
      selected={selected}
      header="Conversación con IA"
      headerClass="bg-fuchsia-600 text-white"
      icon={<Bot className="h-3.5 w-3.5" />}
      warning={agentIssue(agent) ?? timeoutIssue(data.timeout)}
    >
      <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <Sparkles className="h-3 w-3 shrink-0 text-fuchsia-600" aria-hidden />
        {agent?.source === "bot" ? "Con un bot existente" : "Instrucciones propias"}
        {agent?.maxTurns ? ` · hasta ${agent.maxTurns} mensajes` : ""}
      </p>
      {agent?.instructions?.trim() ? (
        <p className="line-clamp-3 whitespace-pre-wrap break-words rounded-lg bg-muted/60 px-2.5 py-2">{agent.instructions}</p>
      ) : agent?.source !== "bot" ? (
        <Placeholder>Objetivo de la conversación…</Placeholder>
      ) : null}
      <div className="space-y-1.5">
        {outcomes.map((o) => (
          <OutputRow
            key={o.id}
            id={`out:${o.id}`}
            label={o.name || "Resultado"}
            className="text-fuchsia-700 dark:text-fuchsia-300"
          />
        ))}
        {agent?.allowHandoff !== false && (
          <OutputRow id="handoff" label="Transferir a agente" className="text-muted-foreground" />
        )}
        <OutputRow id="limit" label="Límite de mensajes" className="text-muted-foreground" />
        <OutputRow id="error" label="Si la IA falla" className="text-muted-foreground" />
        <TimeoutRow data={data} />
      </div>
    </NodeShell>
  );
}

export function GenerateNode({ data, selected }: NodeProps<FlowNode>) {
  const g = data.generate;
  const structured = g?.output === "structured";
  const fields = (g?.fields ?? []).filter((f) => f.variable);
  return (
    <NodeShell
      selected={selected}
      header="Generación IA"
      headerClass="bg-violet-600 text-white"
      icon={<Wand2 className="h-3.5 w-3.5" />}
      warning={generateIssue(g)}
    >
      {g?.instructions?.trim() ? (
        <p className="line-clamp-3 whitespace-pre-wrap break-words rounded-lg bg-muted/60 px-2.5 py-2">{g.instructions}</p>
      ) : (
        <Placeholder>Qué debe generar…</Placeholder>
      )}
      <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <Sparkles className="h-3 w-3 shrink-0 text-violet-600" aria-hidden />
        {describeGenerateContext(g)}
      </p>
      <div className="flex flex-wrap justify-center gap-1 text-[10px]">
        {structured ? (
          fields.length ? (
            fields.map((f) => (
              <span key={f.variable} className="rounded bg-muted px-1 font-mono">
                {f.variable}
                {f.required ? "*" : ""}
              </span>
            ))
          ) : null
        ) : (
          <>
            <span className="rounded bg-muted px-1 font-mono">{g?.variable || GENERATE_DEFAULT_VARIABLE}</span>
            {g?.send && <span className="rounded bg-violet-100 px-1 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">se envía</span>}
          </>
        )}
      </div>
      <div className="space-y-1.5">
        <OutputRow id="next" label="Siguiente" className="text-violet-700 dark:text-violet-300" />
        <OutputRow id="error" label="Si falla" className="text-muted-foreground" />
      </div>
    </NodeShell>
  );
}

/** `METHOD host/ruta` de la URL, sin esquema y con las variables tal cual. */
function describeHttpTarget(url: string): string {
  const u = url.trim().replace(/^https?:\/\//i, "");
  return u.length > 40 ? `${u.slice(0, 40)}…` : u;
}

export function HttpNode({ data, selected }: NodeProps<FlowNode>) {
  const h = data.http;
  const vars = (h?.mappings ?? []).filter((m) => m.variable);
  return (
    <NodeShell
      selected={selected}
      header="Petición API"
      headerClass="bg-sky-600 text-white"
      icon={<Globe className="h-3.5 w-3.5" />}
      warning={httpIssue(h)}
    >
      {h?.url?.trim() ? (
        <p className="break-all rounded-lg bg-muted/60 px-2.5 py-2 font-mono text-[11px]">
          <span className="font-semibold text-sky-700 dark:text-sky-300">{h.method}</span> {describeHttpTarget(h.url)}
        </p>
      ) : (
        <Placeholder>URL de la API…</Placeholder>
      )}
      {vars.length > 0 && (
        <div className="flex flex-wrap justify-center gap-1 text-[10px]">
          {vars.map((m) => (
            <span key={m.id} className="rounded bg-muted px-1 font-mono">
              {m.variable}
            </span>
          ))}
        </div>
      )}
      <div className="space-y-1.5">
        <OutputRow id="next" label="Éxito" className="text-sky-700 dark:text-sky-300" />
        <OutputRow id="error" label="Si falla" className="text-muted-foreground" />
      </div>
    </NodeShell>
  );
}

export function WaitEventNode({ data, selected }: NodeProps<FlowNode>) {
  const { flows } = useContext(FlowEditorContext);
  const awaited = (data.awaitFlowIds ?? []).map((id) => ({ id, name: flows.find((fl) => fl.id === id)?.name ?? "(flujo eliminado)" }));
  const t = data.timeout;
  return (
    <NodeShell
      selected={selected}
      header="Esperar evento"
      headerClass="bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300"
      icon={<Hourglass className="h-3.5 w-3.5" />}
      warning={timeoutIssue(t) ?? (t?.enabled ? null : "Sin plazo: esperará indefinidamente")}
    >
      <p className="rounded-lg bg-muted/60 px-2.5 py-2 text-center text-[11px] text-muted-foreground">
        {awaited.length ? (
          <>Espera que se ejecute {awaited.length === 1 ? "otro flujo" : "uno de estos flujos"} para este contacto</>
        ) : (
          <>Pausa el flujo hasta que un sistema externo avise por la API</>
        )}
        {t?.enabled && <> o pasen {shortDuration(t.after, t.unit)}</>}.
      </p>
      <div className="space-y-1.5">
        {awaited.map((a) => (
          <OutputRow key={a.id} id={`flow:${a.id}`} label={`Se ejecutó «${a.name}»`} className="text-orange-700 dark:text-orange-300" />
        ))}
        <OutputRow id="next" label="Evento recibido (API)" className="text-orange-700 dark:text-orange-300" />
        <TimeoutRow data={data} />
      </div>
    </NodeShell>
  );
}
export function StartFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const { flows, currentFlowId } = useContext(FlowEditorContext);
  const target = flows.find((f) => f.id === data.targetFlowId);
  return (
    <NodeShell
      selected={selected}
      header="Iniciar flujo"
      headerClass="bg-brand-700 text-white"
      icon={<Workflow className="h-3.5 w-3.5" />}
      warning={
        !data.targetFlowId
          ? "Elige el flujo a iniciar"
          : data.targetFlowId === currentFlowId
            ? "Reinicia este mismo flujo"
            : !target
              ? "El flujo ya no existe"
              : null
      }
    >
      {target ? (
        <p className="text-center font-medium">{target.name}</p>
      ) : (
        <Placeholder>Sin flujo seleccionado</Placeholder>
      )}
      <p className="text-[10px] text-muted-foreground text-center">Continúa en el flujo seleccionado</p>
    </NodeShell>
  );
}
