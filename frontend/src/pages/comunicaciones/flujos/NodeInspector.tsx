import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { FlowEditorContext, VariableInsertContext, type VariableInsertContextValue, type VariableInsertTarget } from "./editorContext";
import { ExternalLink, FileText, Loader2, Maximize2, Minimize2, Phone, Plus, Trash2, Upload, X } from "lucide-react";
import { useParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { VariableInput, VariableTextarea } from "./VariableField";
import { ConditionEditor } from "./ConditionEditor";
import { InputEditor } from "./InputEditor";
import { SendTemplateFields } from "./SendTemplateFields";
import { ReplaceToggle } from "./ReplaceToggle";
import { NoMatchEditor } from "./NoMatchEditor";
import { TimeoutEditor } from "./TimeoutEditor";
import { supportsTimeout } from "./timeout";
import { CommaListInput } from "./CommaListInput";
import { AgentEditor } from "./AgentEditor";

import { GenerateEditor } from "./GenerateEditor";
import { HttpEditor } from "./HttpEditor";
import { FlowSelect } from "./FlowSelect";
import { InputPanel } from "./InputPanel";
import { usedVariables, type NodeScope, type ScopeNode } from "./flowScope";
import { optionLabel } from "./conditions";
import {
  ACTION_LABELS,
  RECRUITMENT_ACTIONS,
  VALIDATION_RESULT_LABELS,
  HEADER_ACCEPT,
  HEADER_TYPE_LABELS,
  MAX_ACTION_BUTTONS,
  MAX_ACTION_TITLE,
  flowsApi,
  type FlowButton,
  type FlowButtonType,
  type FlowHeaderType,
  MAX_BUTTONS,
  MAX_BUTTON_TITLE,
  MAX_HEADER_FOOTER,
  NODE_LABELS,
  WA_REPLY_BUTTON_TITLE,
  shortId,
  type ConversationFlowSummary,
  type FlowAction,
  type FlowActionType,
  type FlowNodeData,
  type FlowNodeType,
  type InboxOption,
  type LabelOption,
} from "./types";
import { VARIABLE_GROUP_LABELS, type VariableOption } from "./variables";

const inputClass =
  "w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-brand-300 focus:ring-1 focus:ring-brand-200";
const labelClass = "block text-xs font-medium text-foreground mb-1";
const hintClass = "text-[11px] text-muted-foreground mt-1";

interface NodeInspectorProps {
  nodeId: string;
  type: FlowNodeType;
  data: FlowNodeData;
  flows: ConversationFlowSummary[];
  currentFlowId: string;
  labels: LabelOption[];
  inboxes: InboxOption[];
  variables: string[];
  /** Todo lo que ofrece el selector de campos de la condición (CRM, personalizados, flujo, especiales) */
  variableOptions: VariableOption[];
  /** Qué variables le llegan a este nodo según los caminos del lienzo */
  scope?: NodeScope;
  /** Todos los nodos del flujo (para nombrar de dónde llega cada variable) */
  nodes: ScopeNode[];
  /** Modo ampliado: el inspector se muestra como modal con el panel de entrada */
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  tenantId?: string;
  /** null = aún no se sabe; false = el servidor no puede generar enlaces públicos */
  linkTracking: boolean | null;
  onChange: (data: FlowNodeData) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function NodeInspector({
  nodeId,
  type,
  data,
  flows,
  currentFlowId,
  labels,
  inboxes,
  variables,
  variableOptions,
  scope,
  nodes,
  expanded,
  onExpandedChange,
  tenantId,
  linkTracking,
  onChange,
  onDelete,
  onClose,
}: NodeInspectorProps) {
  const set = (patch: Partial<FlowNodeData>) => onChange({ ...data, ...patch });
  const variableListId = `vars-${nodeId}`;

  // El último campo de texto que se enfocó recibe las variables que se pulsan en el panel de entrada.
  const lastTarget = useRef<VariableInsertTarget | null>(null);
  const insertValue = useMemo<VariableInsertContextValue>(
    () => ({
      register: (t) => {
        lastTarget.current = t;
      },
      unregister: (t) => {
        if (lastTarget.current === t) lastTarget.current = null;
      },
      insert: (key) => lastTarget.current?.insert(key) ?? false,
    }),
    [],
  );
  const used = useMemo(() => usedVariables({ id: nodeId, type, data }), [nodeId, type, data]);

  // Esc cierra el modo ampliado sin cerrar el nodo (si un desplegable ya lo usó, no).
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onExpandedChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, onExpandedChange]);

  const content = (
    <>
      <div className="px-4 py-3 border-b border-border flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">{NODE_LABELS[type]}</h3>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onExpandedChange(!expanded)}
            aria-label={expanded ? "Reducir panel" : "Expandir panel"}
            title={expanded ? "Reducir" : "Expandir con la información disponible"}
            className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
          >
            {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel"
            className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <datalist id={variableListId}>
        {variables.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <div className="flex-1 overflow-y-auto">
       <div className={cn("p-4 space-y-4", expanded && "mx-auto w-full max-w-3xl")}>
        {type === "start" && (
          <p className="text-xs text-muted-foreground">
            Punto de entrada del flujo. Conecta su salida con el primer paso. Los disparadores (palabras clave, conversación
            nueva) se configuran en el botón <strong>Disparadores</strong> de la barra superior.
          </p>
        )}

        {type === "message" && (
          <MessageFields
            data={data}
            set={set}
            tenantId={tenantId}
            linkTracking={linkTracking}
            variableListId={variableListId}
            options={variableOptions}
          />
        )}

        {type === "user_input" && (
          <InputEditor
            nodeId={nodeId}
            data={data}
            set={set}
            options={variableOptions}
            variableListId={variableListId}
            headerSlot={<HeaderFields data={data} set={set} tenantId={tenantId} buttonCount={0} />}
            footerSlot={
              <LimitedField
                id="msg-footer"
                label="Pie de mensaje"
                value={data.footer || ""}
                placeholder="Responde con un solo mensaje"
                onChange={(v) => set({ footer: v })}
              />
            }
          />
        )}

        {type === "action" && (
          <ActionFields
            data={data}
            set={set}
            tenantId={tenantId}
            labels={labels}
            variableListId={variableListId}
            options={variableOptions}
          />
        )}

        {type === "ai_agent" && (
          <AgentEditor nodeId={nodeId} data={data} set={set} options={variableOptions} tenantId={tenantId} />
        )}
        {type === "ai_generate" && <GenerateEditor nodeId={nodeId} data={data} set={set} options={variableOptions} />}
        {type === "http_request" && (
          <HttpEditor
            nodeId={nodeId}
            flowId={currentFlowId}
            tenantId={tenantId}
            data={data}
            set={set}
            options={variableOptions}
          />
        )}
        {type === "wait_event" && <WaitEventFields flowId={currentFlowId} flows={flows} data={data} set={set} />}
        {type === "condition" && <ConditionEditor data={data} set={set} options={variableOptions} labels={labels} inboxes={inboxes} />}
        {supportsTimeout(type, data) && <TimeoutEditor nodeType={type} data={data} set={set} />}
        {type === "start_flow" && (
          <div>
            <label className={labelClass} htmlFor={`${nodeId}-flow`}>
              Flujo a iniciar
            </label>
            <FlowSelect
              id={`${nodeId}-flow`}
              value={data.targetFlowId || ""}
              onChange={(v) => set({ targetFlowId: v || undefined })}
              placeholder="Selecciona un flujo…"
              searchable={flows.length > 8}
              options={flows.map((f) => ({ value: f.id, label: f.name + (f.id === currentFlowId ? " (este flujo)" : "") }))}
            />
            <p className={hintClass}>
              El contacto continúa en el inicio del flujo seleccionado. Las variables se conservan. El flujo destino no
              necesita estar activo.
            </p>
          </div>
        )}
       </div>
      </div>

      {type !== "start" && (
        <div className="px-4 py-3 border-t border-border">
          <button
            type="button"
            onClick={onDelete}
            className="flex w-full items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-500/30 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Eliminar nodo
          </button>
        </div>
      )}
    </>
  );
  return (
    <VariableInsertContext.Provider value={insertValue}>
      {expanded ? (
        // z-[60]: por debajo de la lista de variables (z-70) y de los desplegables (z-9999).
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Editar nodo"
            className="flex h-[85vh] w-full max-w-6xl overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-xl"
          >
            <InputPanel scope={scope} options={variableOptions} nodes={nodes} used={used} className="w-80 shrink-0 border-r border-border" />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{content}</div>
          </div>
        </div>
      ) : (
        <aside className="w-80 shrink-0 border-l border-border bg-card flex flex-col min-h-0" aria-label="Editar nodo">
          {content}
        </aside>
      )}
    </VariableInsertContext.Provider>
  );
}

function VariableHint() {
  return (
    <p className={hintClass}>
      Escribe <code className="font-mono">{"{"}</code> para insertar una variable: campos del CRM, campos personalizados o
      respuestas del flujo.
    </p>
  );
}

/** Input de una línea con contador y límite de WhatsApp (60). */
function LimitedField({
  id,
  label,
  value,
  placeholder,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className={labelClass.replace(" mb-1", "")} htmlFor={id}>
          {label} <span className="text-muted-foreground font-normal">(opcional)</span>
        </label>
        <span className="text-[10px] text-muted-foreground">
          {value.length}/{MAX_HEADER_FOOTER}
        </span>
      </div>
      <VariableInput
        id={id}
        value={value}
        maxLength={MAX_HEADER_FOOTER}
        onChange={onChange}
        placeholder={placeholder}
        className={inputClass}
      />
      {hint && <p className={hintClass}>{hint}</p>}
    </div>
  );
}

/** Encabezado del mensaje: texto o archivo (imagen, video, documento). */
function HeaderFields({
  data,
  set,
  tenantId,
  buttonCount,
}: {
  data: FlowNodeData;
  set: (p: Partial<FlowNodeData>) => void;
  tenantId?: string;
  buttonCount: number;
}) {
  const type: FlowHeaderType = data.headerType || "text";
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const changeType = (t: FlowHeaderType) => {
    // Cambiar de tipo descarta el valor anterior para no enviar un encabezado inesperado.
    if (t === type) return;
    set({ headerType: t, header: undefined, headerMediaUrl: undefined, headerMediaName: undefined });
  };

  const upload = async (file: File) => {
    if (!tenantId) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const { data: res } = await flowsApi.post<{ url: string; type: FlowHeaderType; filename: string }>(
        "/conversation-flows/upload-media",
        form,
        { params: { tenantId } },
      );
      set({ headerType: res.type, headerMediaUrl: res.url, headerMediaName: res.filename, header: undefined });
      toast.success("Archivo subido");
    } catch (err: any) {
      const msg = err?.response?.data?.message;
      toast.error(Array.isArray(msg) ? msg.join(", ") : msg || "No se pudo subir el archivo");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div>
      <span className={labelClass}>
        Encabezado <span className="text-muted-foreground font-normal">(opcional)</span>
      </span>
      <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted p-1 mb-2" role="radiogroup" aria-label="Tipo de encabezado">
        {(Object.keys(HEADER_TYPE_LABELS) as FlowHeaderType[]).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={type === t}
            onClick={() => changeType(t)}
            className={cn(
              "rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors",
              type === t ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {HEADER_TYPE_LABELS[t]}
          </button>
        ))}
      </div>

      {type === "text" ? (
        <LimitedField
          id="msg-header"
          label="Texto del encabezado"
          value={data.header || ""}
          placeholder="Soporte Inkttex"
          onChange={(v) => set({ header: v })}
        />
      ) : (
        <div className="space-y-2">
          {data.headerMediaUrl ? (
            <div className="rounded-lg border border-border overflow-hidden">
              {type === "image" && <img src={data.headerMediaUrl} alt="Encabezado" className="w-full max-h-40 object-cover" />}
              {type === "video" && <video src={data.headerMediaUrl} controls className="w-full max-h-40 bg-black" />}
              {type === "document" && (
                <a
                  href={data.headerMediaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-3 py-2 text-xs text-brand-600 dark:text-brand-200 hover:underline"
                >
                  <FileText className="h-4 w-4 shrink-0" />
                  <span className="truncate">{data.headerMediaName || "Documento"}</span>
                </a>
              )}
              <div className="flex border-t border-border">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  Reemplazar
                </button>
                <button
                  type="button"
                  onClick={() => set({ headerMediaUrl: undefined, headerMediaName: undefined })}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 border-l border-border"
                >
                  Quitar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading || !tenantId}
              className="flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border px-3 py-5 text-xs text-muted-foreground hover:border-brand-300 hover:bg-muted transition-colors disabled:opacity-50"
            >
              {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
              {uploading
                ? type === "video"
                  ? "Procesando video… puede tardar"
                  : "Subiendo…"
                : `Subir ${HEADER_TYPE_LABELS[type].toLowerCase()}`}
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept={HEADER_ACCEPT[type]}
            className="hidden"
            aria-label={`Archivo de ${HEADER_TYPE_LABELS[type].toLowerCase()}`}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
            }}
          />
          <p className={hintClass}>
            {type === "image" && "Se convierte a JPEG. "}
            {type === "video" && "Se recodifica a MP4 compatible con Android, máx. 16 MB. "}
            {buttonCount > 3
              ? "Con más de 3 respuestas, elige abajo cómo mostrarlas (WhatsApp no admite archivo junto a una lista). "
              : ""}
            En Messenger/Instagram se envía como adjunto antes del mensaje; en chat web como enlace.
          </p>
        </div>
      )}
    </div>
  );
}

const BUTTON_TYPE_LABELS: Record<FlowButtonType, string> = {
  reply: "Respuesta",
  url: "Enlace",
  call: "Llamar",
};

const isReplyButton = (b: FlowButton) => (b.type ?? "reply") === "reply";

/** Misma regla que el backend: http(s) literal; admite {{variables}} en el resto. */
function isValidUrl(value: string): boolean {
  const v = value.replace(/\{\{\s*[\w.]+\s*\}\}/g, "x");
  try {
    const u = new URL(v);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname && !/\s/.test(v);
  } catch {
    return false;
  }
}

function isValidPhone(value: string): boolean {
  // Debe llevar «+» y código de país (sin él, un número local marcaría otro país).
  if (!/^\+[\d\s\-().]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15;
}

function MessageFields({
  data,
  set,
  tenantId,
  linkTracking,
  variableListId,
  options,
}: {
  data: FlowNodeData;
  set: (p: Partial<FlowNodeData>) => void;
  tenantId?: string;
  linkTracking: boolean | null;
  variableListId: string;
  options: VariableOption[];
}) {
  const replyCount = (data.buttons || []).filter(isReplyButton).length;
  const crmOptions = options
    .filter((o) => o.writable && (o.group === "crm" || o.group === "custom"))
    .map((o) => ({ value: o.key, label: o.label, hint: o.key, group: VARIABLE_GROUP_LABELS[o.group] }));

  return (
    <>
      <HeaderFields data={data} set={set} tenantId={tenantId} buttonCount={replyCount} />
      <div>
        <label className={labelClass} htmlFor="msg-text">
          Texto
        </label>
        <VariableTextarea
          id="msg-text"
          formatting
          rows={5}
          value={data.text || ""}
          onChange={(v) => set({ text: v })}
          placeholder="¡Hola! ¿En qué podemos ayudarte?"
          className={cn(inputClass, "resize-y")}
        />
        <VariableHint />
      </div>

      <LimitedField
        id="msg-footer"
        label="Pie de mensaje"
        value={data.footer || ""}
        placeholder="Responde con una opción"
        onChange={(v) => set({ footer: v })}
        hint="En WhatsApp con botones se muestran nativos; en el resto se añaden al texto."
      />

      <ButtonsEditor data={data} set={set} linkTracking={linkTracking} />
      {replyCount > 0 && (
        <div className="space-y-2">
          <p className={labelClass}>Guardar la respuesta (opcional)</p>
          <div>
            <label className="text-[11px] text-muted-foreground" htmlFor="msg-var">
              En la variable
            </label>
            <input
              id="msg-var"
              list={variableListId}
              value={data.variable || ""}
              onChange={(e) => set({ variable: e.target.value.replace(/[^\w]/g, "").slice(0, 50) || undefined })}
              placeholder="horario"
              className={cn(inputClass, "font-mono")}
            />
          </div>
          <div>
            <label className="text-[11px] text-muted-foreground" htmlFor="msg-crm">
              También en el campo del CRM
            </label>
            <FlowSelect
              id="msg-crm"
              searchable
              value={data.saveToField || ""}
              onChange={(key) =>
                // Sin variable aún: se usa la clave del campo, así queda disponible como {{campo}}.
                set({ saveToField: key || undefined, ...(key && !data.variable ? { variable: key } : {}) })
              }
              placeholder="No guardar en el CRM"
              options={[
                { value: "", label: "No guardar en el CRM" },
                ...(data.saveToField && !crmOptions.some((o) => o.value === data.saveToField)
                  ? [{ value: data.saveToField, label: data.saveToField, group: "Otros" }]
                  : []),
                ...crmOptions,
              ]}
            />
            {data.saveToField && (
              <div className="mt-2">
                <ReplaceToggle keepExisting={data.keepExisting} onChange={(keepExisting) => set({ keepExisting })} />
              </div>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Se guarda el título del botón que elija el contacto (también si lo escribe y se reconoce). Úsala luego como{" "}
            {"{{variable}}"}.
          </p>
        </div>
      )}
      {replyCount > 0 && <NoMatchEditor data={data} set={set} />}
    </>
  );
}

/** Editor de botones: respuesta (ramifican el flujo), enlace y llamada. */
function ButtonsEditor({
  data,
  set,
  linkTracking,
}: {
  data: FlowNodeData;
  set: (p: Partial<FlowNodeData>) => void;
  linkTracking: boolean | null;
}) {
  const buttons = data.buttons || [];
  const replies = buttons.filter(isReplyButton);
  const actions = buttons.filter((b) => !isReplyButton(b));
  const hasMediaHeader = !!data.headerMediaUrl && !!data.headerType && data.headerType !== "text";
  const overflow = data.overflow ?? "paginate";

  const update = (id: string, patch: Partial<FlowButton>) =>
    set({ buttons: buttons.map((b) => (b.id === id ? { ...b, ...patch } : b)) });

  const add = (type: FlowButtonType) =>
    set({
      buttons: [
        ...buttons,
        { id: shortId("b"), title: "", type, ...(type === "url" ? { url: "" } : type === "call" ? { phone: "" } : {}) },
      ],
    });

  const changeType = (b: FlowButton, type: FlowButtonType) => {
    if (type === (b.type ?? "reply")) return;
    // Los campos del tipo anterior se descartan para no enviar datos inesperados.
    set({
      buttons: buttons.map((x) =>
        x.id === b.id
          ? { id: x.id, title: x.title.slice(0, type === "reply" ? MAX_BUTTON_TITLE : MAX_ACTION_TITLE), type, ...(type === "url" ? { url: "" } : type === "call" ? { phone: "" } : {}) }
          : x,
      ),
    });
  };

  const limitFor = (b: FlowButton) =>
    isReplyButton(b) ? (replies.length <= 3 ? WA_REPLY_BUTTON_TITLE : MAX_BUTTON_TITLE) : MAX_ACTION_TITLE;

  const hasUrl = actions.some((a) => a.type === "url");
  const hasCall = actions.some((a) => a.type === "call");

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className={labelClass}>
          Botones{" "}
          <span className="font-normal text-muted-foreground">
            ({replies.length}/{MAX_BUTTONS} respuestas · {actions.length}/{MAX_ACTION_BUTTONS} enlaces)
          </span>
        </span>
      </div>

      {buttons.length === 0 ? (
        <p className={hintClass}>Sin botones, el flujo continúa directamente al siguiente paso.</p>
      ) : (
        <div className="space-y-2.5">
          {buttons.map((b, i) => {
            const type = b.type ?? "reply";
            const limit = limitFor(b);
            const over = b.title.length > limit;
            const urlBad = type === "url" && !!b.url && !isValidUrl(b.url.trim());
            const phoneBad = type === "call" && !!b.phone && !isValidPhone(b.phone.trim());
            return (
              <div key={b.id} className="rounded-lg border border-border p-2 space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <FlowSelect
                    compact
                    aria-label={`Tipo del botón ${i + 1}`}
                    value={type}
                    onChange={(v) => changeType(b, v as FlowButtonType)}
                    className="w-[6.5rem] shrink-0"
                    options={(Object.keys(BUTTON_TYPE_LABELS) as FlowButtonType[]).map((t) => ({
                      value: t,
                      label: BUTTON_TYPE_LABELS[t],
                    }))}
                  />
                  <VariableInput
                    aria-label={`Título del botón ${i + 1}`}
                    value={b.title}
                    onChange={(v) => update(b.id, { title: v.slice(0, MAX_BUTTON_TITLE) })}
                    placeholder={type === "reply" ? `Opción ${replies.indexOf(b) + 1}` : type === "url" ? "Ver catálogo" : "Llamar"}
                    className={cn(inputClass, "py-1.5", over && "border-amber-400")}
                  />
                  <button
                    type="button"
                    aria-label={`Eliminar botón ${i + 1}`}
                    onClick={() => set({ buttons: buttons.filter((x) => x.id !== b.id) })}
                    className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-red-600 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {type === "reply" && (
                  <CommaListInput
                    aria-label={`Sinónimos del botón ${i + 1}`}
                    value={b.keywords || []}
                    onChange={(v) => update(b.id, { keywords: v.length ? v : undefined })}
                    max={10}
                    maxLength={40}
                    placeholder="También acepta: comprar, precio, cotizar"
                    className={cn(inputClass, "py-1 text-xs")}
                  />
                )}
                {type === "url" && (
                  <div>
                    <VariableInput
                      aria-label={`Enlace del botón ${i + 1}`}
                      type="url"
                      inputMode="url"
                      value={b.url || ""}
                      onChange={(v) => update(b.id, { url: v })}
                      placeholder="https://tuweb.com/catalogo"
                      aria-invalid={urlBad}
                      className={cn(inputClass, "py-1.5 font-mono text-xs", urlBad && "border-red-400")}
                    />
                    {urlBad && <p className="text-[10px] mt-0.5 text-red-600 dark:text-red-400">Debe empezar por http:// o https://</p>}
                    <label className="mt-1.5 flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={b.track !== false}
                        onChange={(e) => update(b.id, { track: e.target.checked ? undefined : false })}
                        className="mt-0.5 accent-brand-600"
                      />
                      <span className="text-[11px]">
                        <span className="font-medium text-foreground">Rastrear clics</span>{" "}
                        <span className="text-muted-foreground">
                          Registra cuándo lo abre el contacto y habilita la salida «al abrir» para continuar el flujo.
                        </span>
                      </span>
                    </label>
                    {b.track !== false && linkTracking === false && (
                      <p className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                        El servidor no tiene un origen público https (PUBLIC_BASE_URL): este enlace se enviará sin seguimiento.
                      </p>
                    )}
                  </div>
                )}
                {type === "call" && (
                  <div>
                    <input
                      aria-label={`Teléfono del botón ${i + 1}`}
                      type="tel"
                      inputMode="tel"
                      value={b.phone || ""}
                      onChange={(e) => update(b.id, { phone: e.target.value })}
                      placeholder="+57 300 123 4567"
                      aria-invalid={phoneBad}
                      className={cn(inputClass, "py-1.5 font-mono text-xs", phoneBad && "border-red-400")}
                    />
                    {phoneBad && <p className="text-[10px] mt-0.5 text-red-600 dark:text-red-400">Empieza por + y el código de país, p. ej. +573001234567</p>}
                  </div>
                )}

                <p className={cn("text-[10px] text-right", over ? "text-amber-600" : "text-muted-foreground")}>
                  {b.title.length}/{limit}
                  {over && " · se recortará"}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={replies.length >= MAX_BUTTONS}
          onClick={() => add("reply")}
          className="flex items-center gap-1 rounded-lg border border-dashed border-brand-300 px-2.5 py-1 text-xs font-medium text-brand-600 dark:text-brand-200 hover:bg-brand-50 dark:hover:bg-brand-700/30 transition-colors disabled:opacity-40"
        >
          <Plus className="h-3 w-3" /> Respuesta
        </button>
        <button
          type="button"
          disabled={actions.length >= MAX_ACTION_BUTTONS}
          onClick={() => add("url")}
          className="flex items-center gap-1 rounded-lg border border-dashed border-brand-300 px-2.5 py-1 text-xs font-medium text-brand-600 dark:text-brand-200 hover:bg-brand-50 dark:hover:bg-brand-700/30 transition-colors disabled:opacity-40"
        >
          <ExternalLink className="h-3 w-3" /> Enlace
        </button>
        <button
          type="button"
          disabled={actions.length >= MAX_ACTION_BUTTONS}
          onClick={() => add("call")}
          className="flex items-center gap-1 rounded-lg border border-dashed border-brand-300 px-2.5 py-1 text-xs font-medium text-brand-600 dark:text-brand-200 hover:bg-brand-50 dark:hover:bg-brand-700/30 transition-colors disabled:opacity-40"
        >
          <Phone className="h-3 w-3" /> Llamar
        </button>
      </div>

      {replies.length > 3 && hasMediaHeader && (
        <fieldset className="mt-3 rounded-lg border border-border p-2.5">
          <legend className="px-1 text-xs font-medium text-foreground">Más de 3 opciones con archivo</legend>
          <p className="text-[11px] text-muted-foreground mb-2">
            WhatsApp no permite mostrar un archivo en el encabezado junto a una lista. ¿Cómo prefieres mostrarlas?
          </p>
          {(
            [
              ["paginate", "Paginar con «Más opciones»", "Un solo mensaje con el archivo y 2 opciones. «Más opciones» muestra las siguientes. Recomendado."],
              ["list", "Archivo aparte y lista", "Envía el archivo y justo después una lista desplegable con todas las opciones."],
            ] as const
          ).map(([value, title, desc]) => (
            <label
              key={value}
              className={cn(
                "flex items-start gap-2 rounded-lg border px-2.5 py-2 mb-1.5 last:mb-0 cursor-pointer transition-colors",
                overflow === value ? "border-brand-300 bg-brand-50 dark:bg-brand-700/30 dark:border-brand-600" : "border-border hover:bg-muted",
              )}
            >
              <input
                type="radio"
                name="overflow"
                checked={overflow === value}
                onChange={() => set({ overflow: value })}
                className="mt-0.5 accent-brand-600"
              />
              <span>
                <span className="block text-xs font-medium text-foreground">{title}</span>
                <span className="block text-[11px] text-muted-foreground">{desc}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="mt-3 rounded-lg bg-muted/60 p-2.5 text-[11px] text-muted-foreground space-y-1">
        <p>
          <strong className="text-foreground">Respuesta:</strong> cada una tiene su propia salida en el flujo. Los botones de
          enlace y llamada no esperan respuesta: el flujo sigue por «Siguiente».
        </p>
        {hasUrl && (
          <p>
            <strong className="text-foreground">Enlace con seguimiento:</strong> su salida «al abrir» continúa el flujo la
            primera vez que el contacto lo abre. Solo se envía si la conversación está dentro de las 24 h de WhatsApp,
            Messenger o Instagram, y no si un agente la atiende. Las llamadas no se pueden rastrear.
          </p>
        )}
        <p>
          <strong className="text-foreground">WhatsApp:</strong> hasta 3 respuestas; de 4 a 10 se envían como lista.
          {replies.length > 0 && actions.length > 0 &&
            " No permite mezclar respuestas con botones de enlace: los enlaces y teléfonos se añaden al texto, donde son tocables."}
          {replies.length === 0 && hasUrl && " El primer enlace es un botón nativo; los demás van en el texto."}
          {hasCall && " No tiene botón de llamar en mensajes normales: el teléfono se muestra como texto tocable."}
        </p>
        <p>
          <strong className="text-foreground">Messenger:</strong> respuestas rápidas, y enlaces y llamadas como botones
          (hasta 3). <strong className="text-foreground">Instagram:</strong> enlaces y teléfonos en el texto.
        </p>
        <p>
          <strong className="text-foreground">Chat web y otros:</strong> opciones numeradas; el contacto responde con el
          número o el texto.
        </p>
      </div>
    </div>
  );
}

/** Valor de «Actualizar contacto»: lista de opciones si el campo es de lista; si no, texto con {{variables}}. */
function UpdateContactValue({
  field,
  value,
  onChange,
}: {
  field?: VariableOption;
  value: string;
  onChange: (v: string) => void;
}) {
  const choices = field?.options?.filter((o) => o.trim()) ?? [];
  if (field && choices.length) {
    return (
      <FlowSelect
        compact
        searchable={choices.length > 8}
        aria-label="Valor"
        value={value}
        onChange={onChange}
        placeholder="Selecciona un valor…"
        options={[
          ...(value && !choices.includes(value) ? [{ value, label: value }] : []),
          ...choices.map((o) => ({ value: o, label: optionLabel(field.key, o) })),
        ]}
      />
    );
  }
  return (
    <VariableInput
      aria-label="Valor"
      value={value}
      onChange={onChange}
      placeholder="valor o {{variable}}"
      className={cn(inputClass, "py-1.5")}
    />
  );
}

function ActionFields({
  data,
  set,
  tenantId,
  labels,
  variableListId,
  options,
}: {
  data: FlowNodeData;
  set: (p: Partial<FlowNodeData>) => void;
  tenantId?: string;
  labels: LabelOption[];
  variableListId: string;
  options: VariableOption[];
}) {
  const { members } = useContext(FlowEditorContext);
  const actions = data.actions || [];
  const crmFields = options.filter(
    (o) => (o.writable || o.actionWritable) && (o.group === "crm" || o.group === "custom"),
  );
  const crmOptions = crmFields
    .map((o) => ({ value: o.key, label: o.label, hint: o.key, group: VARIABLE_GROUP_LABELS[o.group] }));
  const update = (i: number, patch: Partial<FlowAction>) =>
    set({ actions: actions.map((a, idx) => (idx === i ? { ...a, ...patch } : a)) });
  // Las acciones de validación telefónica solo existen en las cuentas de reclutamiento.
  const { slug } = useParams();
  const { user } = useAuth();
  const recruitment = !!user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.features?.reclutamiento;
  const typeOptions = Object.entries(ACTION_LABELS)
    .filter(([v]) => recruitment || !RECRUITMENT_ACTIONS.has(v as FlowActionType) || actions.some((a) => a.type === v))
    .map(([v, l]) => ({ value: v, label: l }));

  return (
    <div className="space-y-3">
      {actions.map((a, i) => (
        <div key={i} className="rounded-lg border border-border p-2.5 space-y-2">
          <div className="flex items-center gap-1.5">
            <FlowSelect
              compact
              aria-label={`Tipo de acción ${i + 1}`}
              value={a.type}
              onChange={(v) =>
                update(i, {
                  type: v as FlowActionType,
                  ...(v === "create_contact" && !a.contactFields ? { contactFields: [{ field: "phone", value: "" }] } : {}),
                })
              }
              options={typeOptions}
            />
            <button
              type="button"
              aria-label={`Eliminar acción ${i + 1}`}
              onClick={() => set({ actions: actions.filter((_, idx) => idx !== i) })}
              className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-red-600 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {a.type === "set_variable" && (
            <div className="grid grid-cols-2 gap-1.5">
              <input
                aria-label="Variable"
                list={variableListId}
                value={a.variable || ""}
                onChange={(e) => update(i, { variable: e.target.value.replace(/[^\w]/g, "") })}
                placeholder="variable"
                className={cn(inputClass, "py-1.5 font-mono")}
              />
              <VariableInput
                aria-label="Valor"
                value={a.value || ""}
                onChange={(v) => update(i, { value: v })}
                placeholder="valor"
                className={cn(inputClass, "py-1.5")}
              />
            </div>
          )}

          {a.type === "update_contact" && (
            <div className="space-y-2">
              <FlowSelect
                compact
                searchable
                aria-label="Campo del contacto"
                value={a.field || ""}
                onChange={(v) => update(i, { field: v, ...(v !== a.field ? { value: "" } : {}) })}
                placeholder="Selecciona un campo del CRM…"
                options={[
                  ...(a.field && !crmOptions.some((o) => o.value === a.field)
                    ? [{ value: a.field, label: a.field, group: "Otros" }]
                    : []),
                  ...crmOptions,
                ]}
              />
              <UpdateContactValue
                field={crmFields.find((o) => o.key === a.field)}
                value={a.value || ""}
                onChange={(v) => update(i, { value: v })}
              />
              {a.field && <ReplaceToggle keepExisting={a.keepExisting} onChange={(keepExisting) => update(i, { keepExisting })} />}
            </div>
          )}
          {a.type === "create_contact" && (() => {
            const rows = a.contactFields ?? [];
            const setRows = (next: { field: string; value: string }[]) => update(i, { contactFields: next });
            const hasPhone = rows.some((f) => f.field === "phone" && f.value.trim());
            return (
              <div className="space-y-2">
                {rows.map((f, ri) => (
                  <div key={ri} className="space-y-1.5 rounded-md bg-muted/40 p-2">
                    <div className="flex items-center gap-1.5">
                      <FlowSelect
                        compact
                        searchable
                        aria-label={`Campo ${ri + 1}`}
                        value={f.field}
                        onChange={(v) => setRows(rows.map((r, idx) => (idx === ri ? { field: v, value: v !== f.field ? "" : r.value } : r)))}
                        placeholder="Selecciona un campo del CRM…"
                        options={[
                          ...(f.field && !crmOptions.some((o) => o.value === f.field) ? [{ value: f.field, label: f.field, group: "Otros" }] : []),
                          ...crmOptions.filter((o) => o.value === f.field || !rows.some((r) => r.field === o.value)),
                        ]}
                      />
                      <button
                        type="button"
                        aria-label={`Quitar campo ${ri + 1}`}
                        onClick={() => setRows(rows.filter((_, idx) => idx !== ri))}
                        className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-red-600 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <UpdateContactValue
                      field={crmFields.find((o) => o.key === f.field)}
                      value={f.value}
                      onChange={(v) => setRows(rows.map((r, idx) => (idx === ri ? { ...r, value: v } : r)))}
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setRows([...rows, { field: "", value: "" }])}
                  className="flex w-full items-center justify-center gap-1.5 px-3 py-1 rounded-lg border border-dashed border-border text-[11px] font-medium text-muted-foreground hover:bg-muted transition-colors"
                >
                  <Plus className="h-3 w-3" /> Agregar campo
                </button>
                {!hasPhone && <p className="text-[11px] text-amber-600 dark:text-amber-400">Agrega el campo Teléfono con un valor: sin él no se crea el contacto.</p>}
                <p className="text-[11px] text-muted-foreground">
                  Crea un contacto nuevo en el CRM con estos datos. Si ya existe uno con ese teléfono no se duplica: solo se completan sus campos vacíos. Un número de 10 dígitos se toma como +57.
                </p>
              </div>
            );
          })()}
          {a.type === "validation_result" && (
            <div className="space-y-2">
              <FlowSelect
                compact
                aria-label="Resultado"
                value={a.validationResult || "confirmada"}
                onChange={(v) => update(i, { validationResult: v })}
                options={Object.entries(VALIDATION_RESULT_LABELS).map(([value, label]) => ({ value, label }))}
              />
              <VariableInput aria-label="Nota" value={a.value || ""} onChange={(v) => update(i, { value: v })} placeholder="Nota (opcional), admite {{variables}}" className={cn(inputClass, "py-1.5")} />
              <p className="text-[11px] text-muted-foreground">Marca la validación de la encuesta que inició este flujo. Según la configuración de la validación, puede cambiar la sugerencia de la encuesta.</p>
            </div>
          )}
          {a.type === "validation_answer" && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  aria-label="Nombre de la respuesta"
                  value={a.variable || ""}
                  onChange={(e) => update(i, { variable: e.target.value.replace(/[^\w]/g, "") })}
                  placeholder="pregunta (p. ej. edad)"
                  className={cn(inputClass, "py-1.5 font-mono")}
                />
                <VariableInput aria-label="Valor" value={a.value || ""} onChange={(v) => update(i, { value: v })} placeholder="{{respuesta}}" className={cn(inputClass, "py-1.5")} />
              </div>
              <p className="text-[11px] text-muted-foreground">Guarda la respuesta en la validación de la encuesta (se ve en el detalle de la encuesta).</p>
            </div>
          )}
          {a.type === "send_template" && (
            <SendTemplateFields action={a} tenantId={tenantId} onChange={(patch) => update(i, patch)} />
          )}
          {(a.type === "add_label" || a.type === "remove_label") && (
            <FlowSelect
              compact
              aria-label="Etiqueta"
              value={a.labelId || ""}
              onChange={(v) => update(i, { labelId: v })}
              placeholder="Selecciona una etiqueta…"
              searchable={labels.length > 8}
              options={labels.map((l) => ({ value: l.id, label: l.label }))}
            />
          )}

          {a.type === "assign_agent" && (
            <>
              <FlowSelect
                compact
                aria-label="Agente"
                value={a.agentId || ""}
                onChange={(v) => update(i, { agentId: v })}
                placeholder={members.length ? "Selecciona un agente…" : "La cuenta no tiene agentes"}
                searchable={members.length > 8}
                options={members.map((m) => ({ value: m.id, label: m.name }))}
              />
              <p className="text-[11px] text-muted-foreground">
                Asigna el contacto de la conversación a este agente y le avisa. El flujo sigue después de esta acción.
              </p>
            </>
          )}
          {(a.type === "handoff" || a.type === "resolve") && (
            <p className="text-[11px] text-muted-foreground">
              {a.type === "handoff"
                ? "Pausa el bot para que la atienda un agente. Las palabras clave de los flujos siguen funcionando."
                : "Cierra la conversación."}{" "}
              El flujo termina después de esta acción.
            </p>
          )}
        </div>
      ))}

      <button
        type="button"
        onClick={() => set({ actions: [...actions, { type: "set_variable", variable: "", value: "" }] })}
        className="flex w-full items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-brand-300 text-xs font-medium text-brand-600 dark:text-brand-200 hover:bg-brand-50 dark:hover:bg-brand-700/30 transition-colors"
      >
        <Plus className="h-3 w-3" /> Agregar acción
      </button>
    </div>
  );
}


/** Cómo avisar que llegó el evento: endpoint de la API y ejemplo. */
function WaitEventFields({
  flowId,
  flows,
  data,
  set,
}: {
  flowId: string;
  flows: { id: string; name: string }[];
  data: FlowNodeData;
  set: (p: Partial<FlowNodeData>) => void;
}) {
  const { slug } = useParams();
  const base = (import.meta.env.VITE_API_URL as string | undefined) || "/api";
  const origin = base.startsWith("http") ? base : `${window.location.origin}${base}`;
  const url = `${origin}/v1/${slug}/flows/${flowId}/events`;
  const example = `curl -X POST '${url}' \\
  -H 'x-api-token: TU_TOKEN_DE_API' \\
  -H 'Content-Type: application/json' \\
  -d '{"phone":"573001234567","inboxId":"ID_BANDEJA","variables":{"estado":"firmado"}}'`;
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast.success("Copiado");
  };
  const awaited = data.awaitFlowIds ?? [];
  return (
    <>
    <div className="space-y-2 rounded-lg border border-border p-2.5">
      <p className="text-xs font-medium text-foreground">Esperar la ejecución de otros flujos</p>
      {awaited.map((id) => (
        <div key={id} className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate text-xs text-foreground">
            {flows.find((f) => f.id === id)?.name ?? "(flujo eliminado)"}
          </span>
          <button
            type="button"
            aria-label="Quitar flujo"
            onClick={() => set({ awaitFlowIds: awaited.filter((x) => x !== id).length ? awaited.filter((x) => x !== id) : undefined })}
            className="p-1 rounded-md text-muted-foreground hover:bg-muted hover:text-red-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {awaited.length < 10 && (
        <FlowSelect
          aria-label="Agregar flujo a esperar"
          searchable={flows.length > 8}
          value=""
          onChange={(v) => v && set({ awaitFlowIds: [...awaited, v] })}
          placeholder={awaited.length ? "Agregar otro flujo…" : "Agregar un flujo a esperar…"}
          options={flows.filter((f) => f.id !== flowId && !awaited.includes(f.id)).map((f) => ({ value: f.id, label: f.name }))}
        />
      )}
      <p className="text-[11px] text-muted-foreground">
        Cada flujo que agregues tiene su propia salida. Cuando uno se ejecute para este contacto (por webhook, palabra clave, campaña o como sea), este continúa por esa salida{" "}
        <strong>sin enviar mensajes</strong>: solo corre acciones, condiciones, peticiones API y
        generaciones con IA. Se detiene en el primer mensaje, entrada o conversación con IA, o si llega a «Iniciar flujo» o
        a otra espera. Si se ejecuta cualquier otro flujo, esta espera se cancela.
      </p>
    </div>
    <div className="space-y-2 rounded-lg border border-border p-2.5">
      <p className="text-xs font-medium text-foreground">Cómo continuar el flujo desde la API</p>
      <div className="flex items-center gap-1.5">
        <input
          readOnly
          value={`POST ${url}`}
          aria-label="Endpoint para avisar el evento"
          onFocus={(e) => e.currentTarget.select()}
          className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-background font-mono text-[10px] text-foreground"
        />
        <button type="button" onClick={() => copy(example)} className="shrink-0 text-[11px] font-medium text-brand-600 dark:text-brand-200 hover:underline">
          Copiar cURL
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        El flujo se queda aquí hasta que el sistema externo llame a ese endpoint con el contacto (
        <code className="font-mono">phone</code>, <code className="font-mono">recordId</code> o{" "}
        <code className="font-mono">conversationId</code>) y su token de API de administrador. Lo que mandes en{" "}
        <code className="font-mono">variables</code> queda disponible como {"{{clave}}"} después del nodo. Responde 409 si
        el contacto ya no está esperando aquí (por ejemplo, venció el plazo).
      </p>
      <p className="text-[11px] text-muted-foreground">
        Si no llega a tiempo, el flujo sigue por <strong>Sin respuesta</strong>: actívalo abajo y agrega recordatorios antes
        del plazo. Lo que escriba el contacto mientras espera no cancela la espera. Fuera de la ventana de 24 h de WhatsApp,
        los recordatorios usan su plantilla; para avisar después del evento usa una acción «Enviar plantilla».
      </p>
    </div>
    </>
  );
}
