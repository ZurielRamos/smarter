import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Loader2, PhoneCall, Save } from "lucide-react";
import { toast } from "sonner";
import { api, getInboxes, type InboxSummary } from "@/services/api";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { getTemplateFields } from "@/lib/templateFields";
import {
  qualityApi,
  quotasApi,
  validationApi,
  type QualityConfig,
  type Quota,
  type ValidationConfig,
  type ValidationResult,
  type ValidationSelectionMode,
  type ValidationChannels,
  type WorklistFilter,
} from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { SUGGESTION, apiError } from "./qualityUi";
import { VALIDATION } from "./validationUi";
import { useTenantId } from "./useTenantId";

interface WaTemplate {
  name: string;
  language: string;
  status: string;
  category: string;
  components: any[];
}
interface FlowOption {
  id: string;
  name: string;
  status: string;
}

const CHANNELS: { value: ValidationChannels; label: string; hint: string }[] = [
  { value: "whatsapp_llamada", label: "WhatsApp y luego llamada", hint: "Primero la plantilla; sin respuesta, pasa a la lista de llamadas" },
  { value: "whatsapp", label: "Solo WhatsApp", hint: "Sin respuesta queda «Sin respuesta»" },
  { value: "llamada", label: "Solo llamada", hint: "Van directo a la lista de llamadas de los agentes" },
];
const MODES: { value: ValidationSelectionMode; label: string; hint: string }[] = [
  { value: "manual", label: "Manual", hint: "Solo las que envíes desde Encuestas (una, las seleccionadas o las del filtro)" },
  { value: "todas", label: "Todas", hint: "Cada encuesta nueva entra a validación" },
  { value: "muestra", label: "Muestra por encuestador", hint: "Un porcentaje de las encuestas nuevas de cada encuestador" },
  { value: "filtro", label: "Por filtro", hint: "Las encuestas nuevas que cumplan el filtro" },
];
const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const RESULTS: ValidationResult[] = ["confirmada", "negada", "sin_respuesta", "numero_invalido"];

/** Validación telefónica: configuración (campos, canales, plantilla y flujo, selección, tiempos y efecto del resultado). */
export function Validacion() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const [cfg, setCfg] = useState<ValidationConfig | null>(null);
  const [draft, setDraft] = useState<ValidationConfig | null>(null);
  const [quality, setQuality] = useState<QualityConfig | null>(null);
  const [quotas, setQuotas] = useState<Quota[]>([]);
  const [inboxes, setInboxes] = useState<InboxSummary[]>([]);
  const [flows, setFlows] = useState<FlowOption[]>([]);
  const [templates, setTemplates] = useState<WaTemplate[] | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    Promise.all([validationApi.config(tenantId), qualityApi.config(tenantId)])
      .then(([v, q]) => {
        setCfg(v);
        setDraft(v);
        setQuality(q);
      })
      .catch((e) => toast.error(apiError(e, "No se pudo cargar la configuración")));
    quotasApi.list(tenantId).then((l) => setQuotas(l.quotas)).catch(() => undefined);
    getInboxes(tenantId).then((l) => setInboxes(l.filter((i) => i.channel === "whatsapp"))).catch(() => undefined);
    api.get<FlowOption[]>("/conversation-flows", { params: { tenantId } }).then(({ data }) => setFlows(data)).catch(() => undefined);
  }, [tenantId]);
  useEffect(() => {
    if (!draft?.inboxId) {
      setTemplates(null);
      return;
    }
    setTemplates(null);
    api
      .get<WaTemplate[]>("/chats/whatsapp/templates", { params: { inboxId: draft.inboxId } })
      .then(({ data }) => setTemplates((Array.isArray(data) ? data : []).filter((t) => t.status === "APPROVED")))
      .catch(() => setTemplates([]));
  }, [draft?.inboxId]);

  const sources = useMemo(() => quality?.sources ?? [], [quality]);
  const fieldOptions = useMemo(() => {
    const out: Record<string, { value: string; label: string }[]> = {};
    for (const x of sources) out[x.source] = [{ value: "", label: "Sin campo" }, ...(quality?.fields ?? []).filter((f) => f.source === x.source).map((f) => ({ value: f.key, label: x.source === "hoja" ? `${f.key} · ${f.label}` : f.label }))];
    return out;
  }, [quality, sources]);
  const varOptions = useMemo(
    () => [
      ...(draft?.variables ?? []).filter((v) => v.key !== "validacion_id").map((v) => ({ value: `{{${v.key}}}`, label: v.label })),
      ...(quality?.fields ?? []).filter((f) => f.source === (sources[0]?.source ?? "hoja")).map((f) => ({ value: `{{campo:${f.key}}}`, label: `Campo: ${f.label}` })),
    ],
    [draft?.variables, quality, sources],
  );

  if (!draft || !cfg || !quality) return <Spinner />;
  const set = (patch: Partial<ValidationConfig>) => setDraft({ ...draft, ...patch });
  const dirty = JSON.stringify(draft) !== JSON.stringify(cfg);
  const usesWhatsapp = draft.channels !== "llamada";
  const currentTemplate = draft.template ? `${draft.template.name}::${draft.template.language}` : "";
  const tplFields = getTemplateFields(draft.template?.components);
  const save = async () => {
    setSaving(true);
    try {
      const { variables: _v, lastError: _e, projectId: _p, ...body } = draft;
      const next = await validationApi.saveConfig(tenantId, body);
      setCfg(next);
      setDraft(next);
      toast.success("Configuración guardada");
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar"));
    } finally {
      setSaving(false);
    }
  };
  const missing = [
    !Object.values(draft.phoneField).some(Boolean) && "el campo del teléfono",
    usesWhatsapp && !draft.inboxId && "el canal de WhatsApp",
    usesWhatsapp && !draft.template && "la plantilla",
  ].filter(Boolean) as string[];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader title="Validación telefónica" subtitle="Confirmar con el encuestado, por WhatsApp o por llamada, que fue encuestado. No falla ni bloquea: solo un resultado puede cambiar la sugerencia.">
        <Link to={`/${slug}/reclutamiento/encuestas?validation=por_llamar`} className={secondaryButton}>
          <PhoneCall className="h-3.5 w-3.5" /> Lista de llamadas
        </Link>
        <button type="button" className={primaryButton} disabled={!dirty || saving} onClick={save}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Guardar
        </button>
      </SectionHeader>
      <div className="flex-1 space-y-4 overflow-auto p-4 text-sm">
        <Card title="Estado">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="h-4 w-4 accent-brand-600" />
            <span className="font-medium text-foreground">Validación activa</span>
          </label>
          {draft.enabled && missing.length > 0 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">Falta {missing.join(", ")}.</p>}
          {cfg.lastError && <p className="mt-1 text-xs text-red-600">{cfg.lastError}</p>}
        </Card>

        <Card title="Datos del encuestado" hint="Campos de la encuesta con el teléfono (obligatorio) y el nombre del encuestado.">
          {sources.map((x) => (
            <div key={x.source} className="grid gap-3 md:grid-cols-2">
              <Labeled label={`Teléfono${sources.length > 1 ? ` (${x.label})` : ""}`}>
                <DropdownSelect value={draft.phoneField[x.source] ?? ""} onChange={(v) => set({ phoneField: { ...draft.phoneField, [x.source]: v } })} options={fieldOptions[x.source] ?? []} />
              </Labeled>
              <Labeled label={`Nombre${sources.length > 1 ? ` (${x.label})` : ""}`}>
                <DropdownSelect value={draft.nameField[x.source] ?? ""} onChange={(v) => set({ nameField: { ...draft.nameField, [x.source]: v } })} options={fieldOptions[x.source] ?? []} />
              </Labeled>
            </div>
          ))}
        </Card>

        <Card title="Canales" hint="La primera opción siempre es WhatsApp; la llamada la hace un agente y registra el resultado.">
          <div className="grid gap-2 md:grid-cols-3">
            {CHANNELS.map((c) => (
              <Choice key={c.value} active={draft.channels === c.value} onClick={() => set({ channels: c.value })} label={c.label} hint={c.hint} />
            ))}
          </div>
        </Card>

        {usesWhatsapp && (
          <Card title="WhatsApp" hint="La plantilla se envía al encuestado; cuando responde, empieza el flujo, que hace las preguntas y marca el resultado con las acciones de validación.">
            <div className="grid gap-3 md:grid-cols-2">
              <Labeled label="Enviar desde">
                <DropdownSelect
                  value={draft.inboxId ?? ""}
                  onChange={(v) => v !== draft.inboxId && set({ inboxId: v || null, template: null, templateVariables: {} })}
                  options={[{ value: "", label: inboxes.length ? "Elige un canal…" : "La cuenta no tiene canales de WhatsApp" }, ...inboxes.map((i) => ({ value: i.id, label: i.name }))]}
                />
              </Labeled>
              <Labeled label="Plantilla">
                {draft.inboxId && templates === null ? (
                  <p className="flex items-center gap-1.5 py-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" /> Cargando plantillas…
                  </p>
                ) : (
                  <DropdownSelect
                    value={currentTemplate}
                    onChange={(v) => {
                      const t = templates?.find((x) => `${x.name}::${x.language}` === v);
                      set({ template: t ? { name: t.name, language: t.language, category: t.category?.toLowerCase(), components: t.components } : null, templateVariables: {} });
                    }}
                    options={[
                      { value: "", label: draft.inboxId ? "Elige una plantilla aprobada…" : "Primero elige el canal" },
                      ...(currentTemplate && !templates?.some((t) => `${t.name}::${t.language}` === currentTemplate) ? [{ value: currentTemplate, label: `${draft.template!.name} (no disponible)` }] : []),
                      ...(templates ?? []).map((t) => ({ value: `${t.name}::${t.language}`, label: `${t.name} (${t.language})` })),
                    ]}
                  />
                )}
              </Labeled>
            </div>
            {tplFields.length > 0 && <TemplateVars key={currentTemplate} fields={tplFields} values={draft.templateVariables} options={varOptions} onChange={(templateVariables) => set({ templateVariables })} />}
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <Labeled label="Flujo al responder" hint="Recibe las variables de la validación ({{encuestado_nombre}}, {{encuesta_fecha}}…). En el nodo Acciones usa «Resultado de la validación».">
                <DropdownSelect
                  value={draft.flowId ?? ""}
                  onChange={(v) => set({ flowId: v || null })}
                  options={[{ value: "", label: "Sin flujo (un agente revisa la respuesta)" }, ...flows.map((f) => ({ value: f.id, label: `${f.name}${f.status !== "active" ? " (inactivo)" : ""}` }))]}
                />
              </Labeled>
            </div>
          </Card>
        )}

        <Card title="Qué encuestas se validan" hint={draft.selection.since ? `Lo automático aplica a las encuestas recibidas desde el ${new Date(draft.selection.since).toLocaleString("es-CO")}; las anteriores se envían a mano desde Encuestas.` : "Lo automático aplica a las encuestas que lleguen desde que se guarde; las anteriores se envían a mano desde Encuestas."}>
          <div className="grid gap-2 md:grid-cols-4">
            {MODES.map((m) => (
              <Choice key={m.value} active={draft.selection.mode === m.value} onClick={() => set({ selection: { ...draft.selection, mode: m.value } })} label={m.label} hint={m.hint} />
            ))}
          </div>
          {draft.selection.mode === "muestra" && (
            <Labeled label="Porcentaje por encuestador" className="mt-3 max-w-xs">
              <NumberField value={draft.selection.pct ?? 20} onChange={(n) => set({ selection: { ...draft.selection, pct: n ?? 20 } })} min={1} max={100} decimals={0} className={inputClass} />
            </Labeled>
          )}
          {draft.selection.mode === "filtro" && <FilterFields quality={quality} quotas={quotas} value={draft.selection.filter ?? {}} onChange={(filter) => set({ selection: { ...draft.selection, filter } })} />}
        </Card>

        <Card title="Tiempos y horario" hint="Hora de Colombia. Fuera del horario las encuestas esperan en cola.">
          <div className="grid gap-3 md:grid-cols-4">
            {usesWhatsapp && (
              <Labeled label="Horas de espera de respuesta">
                <NumberField value={draft.waitHours} onChange={(n) => set({ waitHours: n ?? 24 })} min={1} max={336} decimals={0} className={inputClass} />
              </Labeled>
            )}
            {usesWhatsapp && (
              <Labeled label="Envíos de la plantilla" hint="1 = sin reintentos">
                <NumberField value={draft.maxAttempts} onChange={(n) => set({ maxAttempts: n ?? 1 })} min={1} max={5} decimals={0} className={inputClass} />
              </Labeled>
            )}
            <Labeled label="Desde">
              <input type="time" className={inputClass} value={draft.schedule.from} onChange={(e) => set({ schedule: { ...draft.schedule, from: e.target.value } })} />
            </Labeled>
            <Labeled label="Hasta">
              <input type="time" className={inputClass} value={draft.schedule.to} onChange={(e) => set({ schedule: { ...draft.schedule, to: e.target.value } })} />
            </Labeled>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {DAYS.map((d, i) => {
              const on = draft.schedule.days.includes(i);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => set({ schedule: { ...draft.schedule, days: on ? draft.schedule.days.filter((x) => x !== i) : [...draft.schedule.days, i].sort() } })}
                  className={`rounded-md border px-2.5 py-1 text-xs ${on ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-200" : "border-border text-muted-foreground"}`}
                >
                  {d}
                </button>
              );
            })}
          </div>
        </Card>

        <Card title="Efecto del resultado" hint="Sin resultado la sugerencia no cambia. Con resultado, la sugerencia pasa a la indicada (la decisión del revisor sigue siendo la final).">
          <div className="grid gap-3 md:grid-cols-4">
            {RESULTS.map((r) => (
              <Labeled key={r} label={VALIDATION[r].label}>
                <DropdownSelect
                  value={draft.effects[r] ?? ""}
                  onChange={(v) => set({ effects: { ...draft.effects, [r]: (v || null) as any } })}
                  options={[{ value: "", label: "No cambia la sugerencia" }, ...(["aprobada", "revisar", "anulada"] as const).map((k) => ({ value: k, label: `Sugerir ${SUGGESTION[k].label.toLowerCase()}` }))]}
                />
              </Labeled>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

/** Valor de cada variable de la plantilla: un dato de la validación, un campo de la encuesta o un texto fijo. */
function TemplateVars({
  fields,
  values,
  options,
  onChange,
}: {
  fields: ReturnType<typeof getTemplateFields>;
  values: Record<string, string>;
  options: { value: string; label: string }[];
  onChange: (v: Record<string, string>) => void;
}) {
  const [text, setText] = useState<Set<string>>(() => new Set(fields.filter((f) => values[f.key] && !options.some((o) => o.value === values[f.key])).map((f) => f.key)));
  return (
    <div className="mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
      <p className="text-[11px] font-semibold uppercase text-muted-foreground">Variables de la plantilla</p>
      {fields.map((f) => {
        const value = values[f.key] ?? "";
        const isText = text.has(f.key) || f.kind === "media";
        return (
          <div key={f.key} className="grid items-center gap-2 md:grid-cols-[14rem_1fr_1fr]">
            <span className="text-xs text-foreground">{f.label}</span>
            {f.kind === "media" ? (
              <span className="text-[11px] text-muted-foreground">Enlace del archivo</span>
            ) : (
              <DropdownSelect
                value={isText ? "__texto" : value}
                onChange={(v) => {
                  const next = new Set(text);
                  if (v === "__texto") next.add(f.key);
                  else next.delete(f.key);
                  setText(next);
                  onChange({ ...values, [f.key]: v === "__texto" ? "" : v });
                }}
                options={[{ value: "", label: "Elige un dato…" }, ...options, { value: "__texto", label: "Texto fijo" }]}
              />
            )}
            {isText ? (
              <input className={`${inputClass} text-xs`} value={value} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} placeholder={f.example ? `Ej.: ${f.example}` : "Texto"} />
            ) : (
              <span className="text-[11px] text-muted-foreground">{f.example ? `Ejemplo: ${f.example}` : ""}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function FilterFields({ quality, quotas, value, onChange }: { quality: QualityConfig; quotas: Quota[]; value: WorklistFilter; onChange: (f: WorklistFilter) => void }) {
  const set = (k: keyof WorklistFilter, v: string) => onChange({ ...value, [k]: v || undefined });
  return (
    <div className="mt-3 grid gap-3 md:grid-cols-3">
      <Labeled label="Sugerido">
        <DropdownSelect value={value.suggestion ?? ""} onChange={(v) => set("suggestion", v)} options={[{ value: "", label: "Cualquiera" }, ...(["aprobada", "revisar", "anulada"] as const).map((k) => ({ value: k, label: SUGGESTION[k].label }))]} />
      </Labeled>
      <Labeled label="Falla o alerta en el criterio">
        <DropdownSelect
          value={value.criterionId ?? ""}
          onChange={(v) => onChange({ ...value, criterionId: v || undefined, outcome: v ? (value.outcome ?? "falla") : undefined })}
          options={[{ value: "", label: "Cualquier criterio" }, ...quality.criteria.filter((c) => c.enabled).map((c) => ({ value: c.id, label: c.label }))]}
        />
      </Labeled>
      <Labeled label="Segmento">
        <DropdownSelect value={value.quotaId ?? ""} onChange={(v) => set("quotaId", v)} options={[{ value: "", label: "Cualquier segmento" }, ...quotas.map((q) => ({ value: q.id, label: q.name }))]} />
      </Labeled>
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {hint && <p className="mb-3 text-xs text-muted-foreground">{hint}</p>}
      {!hint && <div className="mb-2" />}
      {children}
    </section>
  );
}
function Labeled({ label, hint, children, className = "" }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <p className="mb-1 text-xs font-medium text-foreground">{label}</p>
      {children}
      {hint && <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
function Choice({ active, onClick, label, hint }: { active: boolean; onClick: () => void; label: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg border p-3 text-left transition-colors ${active ? "border-brand-500 bg-brand-50 ring-1 ring-brand-200 dark:bg-brand-950/40" : "border-border hover:bg-muted/50"}`}
    >
      <span className={`block text-xs font-semibold ${active ? "text-brand-700 dark:text-brand-200" : "text-foreground"}`}>{label}</span>
      <span className="mt-0.5 block text-[11px] text-muted-foreground">{hint}</span>
    </button>
  );
}
