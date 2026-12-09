import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Loader2, Package, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { SOURCE_LABELS, qualityApi, type QualityConfig, type QualityCriterion, type QualityRule, type QualitySeverity, type ResponseField, type ResponseSource } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { SEVERITY_LABEL, apiError } from "./qualityUi";
import { RuleConditions } from "./RuleConditions";
import { EMPTY_RULE, ruleComplete, ruleText } from "./ruleConditionsUtil";
import { useTenantId } from "./useTenantId";

/** Calidad: solo configuración. Aquí se crean los criterios; las encuestas se marcan y filtran en la sección Encuestas. */
export function Calidad() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const { user } = useAuth();
  const role = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.role;
  const canEdit = !!user?.isSuperAdmin || role === "owner" || role === "admin";
  const [cfg, setCfg] = useState<QualityConfig | null>(null);

  useEffect(() => {
    if (!tenantId) return;
    qualityApi
      .config(tenantId)
      .then(setCfg)
      .catch((e) => toast.error(apiError(e, "No se pudo cargar la calidad")));
  }, [tenantId]);

  if (!cfg) return <Spinner />;
  if (!cfg.sources.length) {
    return (
      <div className="flex h-full flex-col">
        <SectionHeader title="Calidad" subtitle="Criterios de calidad de las encuestas del proyecto." />
        <p className="m-6 rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          El proyecto aún no tiene fuentes de encuestas. Conecta una hoja de Google en{" "}
          <Link to={`/${slug}/reclutamiento/proyecto`} className="font-medium text-brand-700 hover:underline">
            General → Hoja de Google Drive
          </Link>
          .
        </p>
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader title="Calidad" subtitle={`Criterios con los que se marcan las encuestas (${cfg.sources.map((x) => x.label).join(" y ")}). Cada cambio vuelve a evaluar todas las encuestas.`}>
        <Link to={`/${slug}/reclutamiento/encuestas`} className={secondaryButton}>
          Ver encuestas marcadas
        </Link>
      </SectionHeader>
      <div className="flex-1 overflow-auto">
        <Configuracion tenantId={tenantId} cfg={cfg} canEdit={canEdit} onChange={setCfg} />
      </div>
    </div>
  );
}

function Configuracion({ tenantId, cfg, canEdit, onChange }: { tenantId: string; cfg: QualityConfig; canEdit: boolean; onChange: (c: QualityConfig) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<QualityCriterion | null>(null);
  /** Regla que se está creando ("new") o editando (id). */
  const [editing, setEditing] = useState<string | null>(null);
  const activeSources = cfg.sources.map((x) => x.source);
  const fieldText = (f: ResponseField) => (f.source === "hoja" ? `${f.key} · ${f.label}` : f.label);
  const optionsBySource = useMemo(() => {
    const out: Partial<Record<ResponseSource, { value: string; label: string }[]>> = {};
    for (const x of cfg.sources) out[x.source] = [{ value: "", label: "Sin campo" }, ...cfg.fields.filter((f) => f.source === x.source).map((f) => ({ value: f.key, label: fieldText(f) }))];
    return out;
  }, [cfg.fields, cfg.sources]);

  const usedTypes = new Set(cfg.criteria.map((c) => c.type));
  const available = cfg.catalog.filter((c) => c.type !== "regla" && !usedTypes.has(c.type));
  const run = async (key: string, fn: () => Promise<QualityConfig>, ok: string) => {
    setBusy(key);
    try {
      onChange(await fn());
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar"));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const fieldLabel = (k: string) => cfg.mappingFields.find((f) => f.key === k)?.label ?? k;
  /** En cada fuente, el campo de un dato es uno solo para todos los criterios que lo usan (p. ej. latitud y longitud). */
  const setColumn = (source: ResponseSource, field: string, key: string) =>
    run(
      `map-${source}-${field}`,
      () => qualityApi.saveMapping(tenantId, source, { ...Object.fromEntries(Object.entries(cfg.mapping[source] ?? {}).map(([k, v]) => [k, v || null])), [field]: key || null }),
      "Campo guardado; se vuelve a evaluar",
    );
  const sharedBy = (field: string) => cfg.criteria.filter((x) => x.def?.needs.includes(field)).length;
  const header = (k: string) => {
    if (k.startsWith("dane:")) return `DANE: ${cfg.daneFields.find((d) => d.key === k)?.label ?? k}`;
    const f = cfg.fields.find((x) => x.key === k);
    return f ? f.label : k;
  };
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <section className="rounded-xl border border-border bg-card">
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <ShieldCheck className="h-4 w-4 text-muted-foreground" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">Criterios</h3>
            <p className="text-xs text-muted-foreground">
              Bloqueante: si falla, se sugiere Anulada. Alerta: se sugiere Revisar. Informativo: solo se muestra. Sin criterios, ninguna encuesta se marca.
            </p>
          </div>
        </header>
        {cfg.criteria.length === 0 && editing !== "new" && <p className="px-4 py-6 text-center text-sm text-muted-foreground">Aún no hay criterios. Agrega una plantilla, un criterio del catálogo o una regla propia.</p>}
        <ul className="divide-y divide-border">
          {cfg.criteria.map((c) =>
            editing === c.id ? (
              <li key={c.id} className="px-4 py-3">
                <RuleEditor
                  cfg={cfg}
                  initial={c}
                  busy={busy !== null}
                  onCancel={() => setEditing(null)}
                  onSave={async (b) => {
                    if (await run(c.id, () => qualityApi.updateCriterion(tenantId, c.id, b), "Regla guardada")) setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li key={c.id} className={`space-y-2 px-4 py-3 ${c.enabled ? "" : "opacity-60"}`}>
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">
                      {c.label}
                      {c.type === "regla" && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">Regla propia</span>}
                    </p>
                    <p className="text-xs text-muted-foreground">{c.type === "regla" ? `Se marca cuando ${ruleText(cfg, c.rule)}.` : c.def?.description}</p>
                    {activeSources
                      .filter((x) => (c.missing[x] ?? []).length > 0)
                      .map((x) => (
                        <p key={x} className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                          No aplica en {SOURCE_LABELS[x]}: elige el campo de {(c.missing[x] ?? []).map(fieldLabel).join(", ")}.
                        </p>
                      ))}
                  </div>
                  {canEdit ? (
                    <div className="flex items-center gap-2">
                      <div className="w-36">
                        <DropdownSelect
                          value={c.severity}
                          onChange={(v) => run(c.id, () => qualityApi.updateCriterion(tenantId, c.id, { severity: v as QualitySeverity }), "Severidad guardada")}
                          options={(["bloqueante", "alerta", "informativo"] as QualitySeverity[]).map((s) => ({ value: s, label: SEVERITY_LABEL[s] }))}
                        />
                      </div>
                      <label className="flex items-center gap-1.5 text-xs text-foreground">
                        <input type="checkbox" checked={c.enabled} disabled={busy !== null} onChange={(e) => run(c.id, () => qualityApi.updateCriterion(tenantId, c.id, { enabled: e.target.checked }), e.target.checked ? "Criterio activado" : "Criterio desactivado")} />
                        Activo
                      </label>
                      {c.type === "regla" && (
                        <button type="button" aria-label="Editar regla" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={() => setEditing(c.id)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button type="button" aria-label="Quitar criterio" className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600" onClick={() => setToRemove(c)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">{SEVERITY_LABEL[c.severity]}</span>
                  )}
                </div>
                {c.type !== "regla" &&
                  (c.def?.needs ?? []).length > 0 &&
                  cfg.sources.map(({ source }) => (
                    <div key={source} className="space-y-1">
                      <p className="text-[11px] font-medium text-foreground">{SOURCE_LABELS[source]}</p>
                      <div className="flex flex-wrap gap-4">
                        {c.def!.needs.map((f) => {
                          const current = cfg.mapping[source]?.[f] ?? "";
                          return (
                            <label key={f} className="block w-56">
                              <span className="mb-1 block text-[11px] text-muted-foreground">
                                {fieldLabel(f)}
                                {sharedBy(f) > 1 && <span title="El mismo campo para todos los criterios que usan este dato"> · compartido</span>}
                              </span>
                              {canEdit ? (
                                <DropdownSelect value={current} onChange={(v) => v !== current && setColumn(source, f, v)} options={optionsBySource[source] ?? []} />
                              ) : (
                                <span className="text-xs text-foreground">{current ? header(current) : "Sin campo"}</span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                {(c.def?.params ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-4">
                    {c.def!.params.map((p) => (
                      <label key={p.key} className="block w-56">
                        <span className="mb-1 block text-[11px] text-muted-foreground">
                          {p.label}
                          {p.unit ? ` (${p.unit})` : ""}
                        </span>
                        <NumberField
                          value={c.params[p.key] ?? p.default}
                          min={p.min}
                          max={p.max}
                          decimals={0}
                          disabled={!canEdit || busy !== null}
                          onChange={(n) => {
                            if (n == null || n === c.params[p.key]) return;
                            run(c.id, () => qualityApi.updateCriterion(tenantId, c.id, { params: { [p.key]: n } }), "Parámetro guardado");
                          }}
                        />
                      </label>
                    ))}
                  </div>
                )}
              </li>
            ),
          )}
          {editing === "new" && (
            <li className="px-4 py-3">
              <RuleEditor
                cfg={cfg}
                busy={busy !== null}
                onCancel={() => setEditing(null)}
                onSave={async (b) => {
                  if (await run("new", () => qualityApi.addCriterion(tenantId, { type: "regla", ...b }), "Regla creada")) setEditing(null);
                }}
              />
            </li>
          )}
        </ul>
        {canEdit && (
          <div className="space-y-3 border-t border-border px-4 py-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primaryButton} disabled={busy !== null || editing !== null} onClick={() => setEditing("new")}>
                <Plus className="h-3.5 w-3.5" /> Nueva regla
              </button>
              {cfg.templates
                .filter((t) => t.added < t.types.length)
                .map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={secondaryButton}
                    title={t.description}
                    disabled={busy !== null}
                    onClick={() => run(`tpl-${t.key}`, () => qualityApi.applyTemplate(tenantId, t.key), `Plantilla «${t.label}» agregada`)}
                  >
                    {busy === `tpl-${t.key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Package className="h-3.5 w-3.5" />} Plantilla: {t.label}
                    {t.added > 0 && ` (faltan ${t.types.length - t.added})`}
                  </button>
                ))}
            </div>
            {(
              [
                ["geolocalizacion", "Catálogo · Geolocalización (DANE)"],
                ["encuestador", "Catálogo · Encuestador"],
                ["tiempo", "Catálogo · Tiempo"],
              ] as const
            ).map(([group, title]) => {
              const list = available.filter((d) => d.group === group);
              if (!list.length) return null;
              return (
                <div key={group}>
                  <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
                  <div className="flex flex-wrap gap-2">
                    {list.map((d) => (
                      <button key={d.type} type="button" title={d.description} className={secondaryButton} disabled={busy !== null} onClick={() => run(`add-${d.type}`, () => qualityApi.addCriterion(tenantId, { type: d.type }), "Criterio agregado")}>
                        <Plus className="h-3.5 w-3.5" /> {d.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmModal
        open={!!toRemove}
        onClose={() => setToRemove(null)}
        onConfirm={async () => {
          const c = toRemove!;
          setToRemove(null);
          await run(c.id, () => qualityApi.removeCriterion(tenantId, c.id), "Criterio quitado");
        }}
        title={`Quitar «${toRemove?.label ?? ""}»`}
        description={toRemove?.type === "regla" ? "La regla se borra y deja de marcar encuestas." : "Deja de evaluarse en las encuestas. Puedes volver a agregarlo del catálogo."}
        confirmLabel="Quitar"
        variant="warning"
      />
    </div>
  );
}

/** Constructor de reglas propias: nombre, severidad y condiciones sobre los campos de una fuente y los datos del DANE (todas o alguna). */
function RuleEditor({
  cfg,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  cfg: QualityConfig;
  initial?: QualityCriterion;
  busy: boolean;
  onSave: (b: { name: string; severity: QualitySeverity; rule: QualityRule }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [severity, setSeverity] = useState<QualitySeverity>(initial?.severity ?? "alerta");
  const [rule, setRule] = useState<QualityRule>(initial?.rule ?? EMPTY_RULE);
  return (
    <div className="space-y-3 rounded-lg border border-brand-200 bg-brand-50/40 p-3 dark:border-brand-900 dark:bg-brand-950/20">
      <div className="flex flex-wrap gap-3">
        <label className="block min-w-[14rem] flex-1">
          <span className="mb-1 block text-xs font-medium text-foreground">Nombre</span>
          <input className={inputClass} value={name} maxLength={120} placeholder="Ej.: Encuesta demasiado corta" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block w-40">
          <span className="mb-1 block text-xs font-medium text-foreground">Severidad</span>
          <DropdownSelect value={severity} onChange={(v) => setSeverity(v as QualitySeverity)} options={(["bloqueante", "alerta", "informativo"] as QualitySeverity[]).map((s) => ({ value: s, label: SEVERITY_LABEL[s] }))} />
        </label>
      </div>
      <RuleConditions cfg={cfg} rule={rule} onChange={setRule} intro="Marcar la encuesta cuando se cumplan" />
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" className={primaryButton} disabled={busy || !name.trim() || !ruleComplete(cfg, rule)} onClick={() => onSave({ name: name.trim(), severity, rule })}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar regla
        </button>
      </div>
    </div>
  );
}
