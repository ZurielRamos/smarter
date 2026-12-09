import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, Bookmark, Check, ChevronLeft, Crosshair, ChevronRight, Loader2, RefreshCw, Search, Send, Settings2, Sheet, ShieldCheck, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { SOURCE_LABELS, qualityApi, quotasApi, validationApi, type ValidationStatus, type Quota, type QuotaState, type QualitySuggestion, type ResponseSource, type ReviewEstado, type Worklist, type WorklistFilter, type WorklistRow } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { OUTCOME, REVIEW, SEVERITY_LABEL, SUGGESTION, apiError } from "./qualityUi";
import { EncuestaContextMenu } from "./EncuestaContextMenu";
import { ReubicarEncuestaModal } from "./ReubicarEncuestaModal";
import { ValidationChip, ValidationResultModal, ValidationSection } from "./ValidationPanel";
import { VALIDATION, VALIDATION_ORDER } from "./validationUi";
import { useTenantId } from "./useTenantId";

const ago = (d: string | null) => {
  if (!d) return "nunca";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  return min < 1 ? "hace menos de un minuto" : min < 60 ? `hace ${min} min` : new Date(d).toLocaleString("es-CO");
};
const FILTER_KEYS = ["source", "suggestion", "criterionId", "outcome", "review", "quotaId", "quotaState", "cedula", "q", "validation"] as const;
const QUOTA_STATE: Record<QuotaState, { label: string; cls: string }> = {
  cuenta: { label: "Cuenta", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" },
  sobrecuota: { label: "Sobrecuota", cls: "bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300" },
  revision: { label: "En revisión", cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" },
  no_valida: { label: "No válida", cls: "bg-muted text-muted-foreground line-through" },
};
/** Identificación corta de una encuesta en su fuente. */
const ref = (r: WorklistRow) => (r.source === "hoja" ? `Fila ${r.rowNumber}` : `#${r.sourceKey.slice(0, 8)}`);
interface SavedView {
  name: string;
  query: string;
}

/**
 * Encuestas del proyecto, vengan de la fuente que vengan (hoja de Google, cuestionario de Smarter): cada una marcada
 * con los criterios de Calidad (estado sugerido y criterios que fallan), con filtros, vistas guardadas y el estado
 * final que pone el revisor.
 */
export function EncuestasProyecto() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const filter: WorklistFilter = useMemo(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || undefined]).filter(([, v]) => v)), [params]);
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [data, setData] = useState<Worklist | null>(null);
  const [quotas, setQuotas] = useState<Quota[]>([]);
  const navigate = useNavigate();
  /** Menú del clic derecho: posición, encuesta y celda. */
  const [menu, setMenu] = useState<{ x: number; y: number; row: WorklistRow; cell: { label: string; value: string } | null } | null>(null);
  const [q, setQ] = useState(filter.q ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<WorklistRow | null>(null);
  const [relocating, setRelocating] = useState<WorklistRow | null>(null);
  /** Validación: registrar resultado de una encuesta y envío (con confirmación: cada plantilla cuesta). */
  const [registering, setRegistering] = useState<WorklistRow | null>(null);
  const [sending, setSending] = useState<{ rowIds?: string[]; filter?: WorklistFilter; retry?: boolean; count: number } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [bulk, setBulk] = useState<{ estado: ReviewEstado | null; scope: "selected" | "filter" } | null>(null);
  const viewsKey = `smarter:encuestas-views:${tenantId}`;
  const [views, setViews] = useState<SavedView[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(viewsKey) || "[]");
    } catch {
      return [];
    }
  });
  const [naming, setNaming] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const filterKey = JSON.stringify(filter);

  const setFilter = (patch: Partial<Record<(typeof FILTER_KEYS)[number] | "page", string | undefined>>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
    setSelected(new Set());
  };
  const load = async () => {
    try {
      const w = await qualityApi.rows(tenantId, { ...filter, page, pageSize: 50 });
      setData(w);
      setOpen((o) => (o ? (w.rows.find((r) => r.id === o.id) ?? o) : o));
    } catch (e) {
      toast.error(apiError(e, "No se pudieron cargar las encuestas"));
    }
  };
  useEffect(() => {
    if (tenantId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, filterKey, page]);
  useEffect(() => {
    if (!tenantId) return;
    quotasApi
      .list(tenantId)
      .then((l) => setQuotas(l.quotas))
      .catch(() => undefined);
  }, [tenantId]);
  useEffect(() => {
    const t = setTimeout(() => {
      if ((filter.q ?? "") !== q.trim()) setFilter({ q: q.trim() || undefined });
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  // Mientras sincroniza o evalúa, se refresca cada 3 s.
  const busyServer = !!data?.sources.some((x) => x.status === "running") || !!data?.running;
  useEffect(() => {
    if (!busyServer) return;
    poll.current = setInterval(() => load(), 3000);
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busyServer, filterKey, page]);

  const syncNow = async () => {
    setSyncing(true);
    try {
      await qualityApi.syncSources(tenantId);
      setTimeout(load, 1500);
    } catch (e) {
      toast.error(apiError(e, "No se pudieron sincronizar las fuentes"));
    } finally {
      setSyncing(false);
    }
  };
  const evaluate = async () => {
    setEvaluating(true);
    try {
      const r = await qualityApi.evaluate(tenantId);
      toast.success(`${r.evaluated.toLocaleString("es-CO")} encuestas evaluadas`);
      await load();
    } catch (e) {
      toast.error(apiError(e, "No se pudo evaluar"));
    } finally {
      setEvaluating(false);
    }
  };
  const review = async (body: { rowIds?: string[]; filter?: WorklistFilter; estado: ReviewEstado | null; note?: string }) => {
    try {
      const r = await qualityApi.review(tenantId, body);
      toast.success(`${r.updated.toLocaleString("es-CO")} encuesta${r.updated === 1 ? "" : "s"} ${body.estado ? `marcada${r.updated === 1 ? "" : "s"} como ${REVIEW[body.estado].label.toLowerCase()}` : "sin revisión"}`);
      setSelected(new Set());
      await load();
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar la revisión"));
    }
  };
  const sendValidation = async (body: { rowIds?: string[]; filter?: WorklistFilter; retry?: boolean }) => {
    try {
      const r = await validationApi.enqueue(tenantId, body);
      toast.success(`${r.queued.toLocaleString("es-CO")} en cola de validación${r.skipped ? ` · ${r.skipped.toLocaleString("es-CO")} ya tenían validación` : ""}`);
      setSelected(new Set());
      await load();
    } catch (e) {
      toast.error(apiError(e, "No se pudo enviar a validación"));
    }
  };
  const saveViews = (v: SavedView[]) => {
    setViews(v);
    localStorage.setItem(viewsKey, JSON.stringify(v));
  };

  if (!data) return <Spinner />;
  const hasSources = data.sources.length > 0;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  /** Con una sola fuente (o una elegida) se ven todos sus campos; con varias, solo los datos comunes. */
  const single = data.sources.length === 1;
  const shownSource = filter.source ?? (single ? data.sources[0].source : undefined);
  const fieldCols = shownSource ? data.fields.filter((f) => f.source === shownSource) : [];
  const syncingSource = data.sources.some((x) => x.status === "running");
  const hasFilter = FILTER_KEYS.some((k) => filter[k]);
  const query = new URLSearchParams(Object.entries(filter) as [string, string][]).toString();
  const allOnPage = data.rows.length > 0 && data.rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const c = data.counts;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader
        title="Encuestas"
        subtitle={hasSources ? "Todas las encuestas del proyecto, de cada fuente, marcadas con los criterios de Calidad. Los datos se corrigen en su fuente." : "Las encuestas del proyecto."}
      >
        {hasSources && (
          <>
            <Link to={`/${slug}/reclutamiento/calidad`} className={secondaryButton}>
              <Settings2 className="h-3.5 w-3.5" /> Criterios
            </Link>
            <button type="button" className={secondaryButton} disabled={evaluating || !!data.running} onClick={evaluate}>
              {evaluating || data.running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Evaluar ahora
            </button>
            <button type="button" className={secondaryButton} disabled={syncing || syncingSource} onClick={syncNow}>
              {syncing || syncingSource ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {syncingSource ? "Sincronizando…" : "Sincronizar ahora"}
            </button>
          </>
        )}
      </SectionHeader>
      {!hasSources ? (
        <div className="m-6 rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          <Sheet className="mx-auto mb-2 h-6 w-6" />
          El proyecto aún no tiene fuentes de encuestas. Conecta una hoja de Google en{" "}
          <Link to={`/${slug}/reclutamiento/proyecto`} className="font-medium text-brand-700 hover:underline">
            General → Hoja de Google Drive
          </Link>
          .
        </div>
      ) : (
        <>
          {/* Fuentes: cada una filtra la lista (con una sola, solo su estado). */}
          <div className={`flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs ${single && !data.sources.some((x) => x.status === "error") ? "hidden" : ""}`}>
            <span className="text-muted-foreground">Fuente:</span>
            {data.sources.map((x) => (
              <button
                key={x.source}
                type="button"
                title={`${x.detail} · actualizada ${ago(x.syncedAt)}`}
                onClick={() => setFilter({ source: filter.source === x.source ? undefined : x.source })}
                className={`inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 font-medium text-foreground hover:bg-muted ${filter.source === x.source ? "ring-2 ring-brand-400" : ""}`}
              >
                {x.status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
                {x.label}: {(c.source[x.source as ResponseSource] ?? 0).toLocaleString("es-CO")}
              </button>
            ))}
            {data.sources
              .filter((x) => x.status === "error")
              .map((x) => (
                <span key={x.source} className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" /> {x.label}: {x.error}
                </span>
              ))}
            <span className="ml-auto text-muted-foreground">
              {data.sources.map((x) => `${x.label} actualizada ${ago(x.syncedAt)}`).join(" · ")} · {data.evaluatedAt ? `evaluadas ${ago(data.evaluatedAt)}` : "sin evaluar"}
            </span>
          </div>
          {/* Resumen: cada cifra filtra la lista. */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
            {single && (
              <span className="text-muted-foreground">
                {data.sources[0].detail} · actualizada {ago(data.sources[0].syncedAt)} · {data.evaluatedAt ? `evaluadas ${ago(data.evaluatedAt)}` : "sin evaluar"} ·
              </span>
            )}
            <span className="text-muted-foreground">Sugerido:</span>
            {(["anulada", "revisar", "aprobada"] as QualitySuggestion[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter({ suggestion: filter.suggestion === k ? undefined : k })}
                className={`rounded-full px-2.5 py-1 font-medium ${SUGGESTION[k].cls} ${filter.suggestion === k ? "ring-2 ring-current" : ""}`}
              >
                {SUGGESTION[k].label}: {c.suggestion[k].toLocaleString("es-CO")}
              </button>
            ))}
            <span className="ml-3 text-muted-foreground">Revisión:</span>
            {(
              [
                ["pendiente", "Pendientes", c.review.pendiente],
                ["aprobada", "Aprobadas", c.review.aprobada],
                ["anulada", "Anuladas", c.review.anulada],
              ] as const
            ).map(([k, label, n]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter({ review: filter.review === k ? undefined : k })}
                className={`rounded-full border border-border px-2.5 py-1 font-medium text-foreground hover:bg-muted ${filter.review === k ? "ring-2 ring-brand-400" : ""}`}
              >
                {label}: {n.toLocaleString("es-CO")}
              </button>
            ))}
            {Object.keys(c.validation ?? {}).length > 0 && <span className="ml-3 text-muted-foreground">Validación:</span>}
            {VALIDATION_ORDER.filter((k) => c.validation?.[k]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter({ validation: filter.validation === k ? undefined : k })}
                className={`rounded-full px-2.5 py-1 font-medium ${VALIDATION[k].cls} ${filter.validation === k ? "ring-2 ring-current" : ""}`}
              >
                {VALIDATION[k].label}: {c.validation![k].toLocaleString("es-CO")}
              </button>
            ))}
          </div>
          {data.criteria.length === 0 && (
            <p className="border-b border-border bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              No hay criterios de calidad: ninguna encuesta se marca.{" "}
              <Link to={`/${slug}/reclutamiento/calidad`} className="font-medium underline">
                Crear criterios
              </Link>
            </p>
          )}
          {/* Filtros y vistas guardadas */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
            <div className="w-64">
              <DropdownSelect
                value={filter.criterionId ?? ""}
                onChange={(v) => setFilter({ criterionId: v || undefined, outcome: v ? (filter.outcome ?? "falla") : undefined })}
                options={[{ value: "", label: "Cualquier criterio" }, ...data.criteria.map((k) => ({ value: k.id, label: k.label }))]}
              />
            </div>
            {filter.criterionId && (
              <div className="w-32">
                <DropdownSelect
                  value={filter.outcome ?? "falla"}
                  onChange={(v) => setFilter({ outcome: v })}
                  options={(["falla", "alerta", "pasa", "no_aplica"] as const).map((o) => ({ value: o, label: OUTCOME[o].label }))}
                />
              </div>
            )}
            {quotas.length > 0 && (
              <div className="w-56">
                <DropdownSelect
                  value={filter.quotaId ? `q:${filter.quotaId}` : filter.quotaState ? `s:${filter.quotaState}` : ""}
                  onChange={(v) =>
                    setFilter(v.startsWith("q:") ? { quotaId: v.slice(2), quotaState: undefined } : v.startsWith("s:") ? { quotaId: undefined, quotaState: v.slice(2) } : { quotaId: undefined, quotaState: undefined })
                  }
                  options={[
                    { value: "", label: "Cualquier segmento" },
                    { value: "s:sobrecuota", label: "Sobrecuota (en algún segmento)" },
                    { value: "s:sin_segmento", label: "Sin segmento" },
                    ...quotas.map((k) => ({ value: `q:${k.id}`, label: k.name })),
                  ]}
                />
              </div>
            )}
            {filter.quotaId && (
              <div className="w-36">
                <DropdownSelect
                  value={filter.quotaState ?? ""}
                  onChange={(v) => setFilter({ quotaState: v || undefined })}
                  options={[{ value: "", label: "Cualquier estado" }, ...(Object.keys(QUOTA_STATE) as QuotaState[]).map((k) => ({ value: k, label: QUOTA_STATE[k].label }))]}
                />
              </div>
            )}
            <div className="w-48">
              <DropdownSelect
                value={filter.validation ?? ""}
                onChange={(v) => setFilter({ validation: v || undefined })}
                options={[{ value: "", label: "Cualquier validación" }, { value: "ninguna", label: "Sin validación" }, ...VALIDATION_ORDER.map((k) => ({ value: k, label: VALIDATION[k].label }))]}
              />
            </div>
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input className={`${inputClass} py-1.5 pl-8 text-xs`} placeholder="Buscar en todas las columnas" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {filter.cedula && (
              <span className="inline-flex items-center gap-1 rounded-full border border-brand-300 bg-brand-50 px-2.5 py-1 text-xs text-brand-800 dark:bg-brand-950/30 dark:text-brand-200">
                Encuestador C.C. {filter.cedula}
                <button type="button" aria-label="Quitar el filtro de encuestador" onClick={() => setFilter({ cedula: undefined })}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {hasFilter && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setQ("");
                  setParams(new URLSearchParams(), { replace: true });
                }}
              >
                <X className="h-3.5 w-3.5" /> Quitar filtros
              </button>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {views.map((v) => (
                <span key={v.name} className={`inline-flex items-center rounded-full border text-xs ${v.query === query ? "border-brand-400 bg-brand-50 dark:bg-brand-950/30" : "border-border"}`}>
                  <button
                    type="button"
                    className="py-1 pl-2.5 pr-1 text-foreground"
                    onClick={() => {
                      const p = new URLSearchParams(v.query);
                      setQ(p.get("q") ?? "");
                      setParams(p, { replace: true });
                    }}
                  >
                    {v.name}
                  </button>
                  <button type="button" aria-label={`Borrar la vista ${v.name}`} className="py-1 pr-2 text-muted-foreground hover:text-red-600" onClick={() => saveViews(views.filter((x) => x.name !== v.name))}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {hasFilter &&
                (naming === null ? (
                  <button type="button" className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline" onClick={() => setNaming("")}>
                    <Bookmark className="h-3.5 w-3.5" /> Guardar vista
                  </button>
                ) : (
                  <form
                    className="flex items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const name = naming.trim().slice(0, 40);
                      if (!name) return;
                      saveViews([...views.filter((x) => x.name !== name), { name, query }]);
                      setNaming(null);
                    }}
                  >
                    <input autoFocus className={`${inputClass} w-40 py-1 text-xs`} placeholder="Nombre de la vista" value={naming} onChange={(e) => setNaming(e.target.value)} />
                    <button type="submit" className={secondaryButton} aria-label="Guardar">
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={secondaryButton} aria-label="Cancelar" onClick={() => setNaming(null)}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ))}
            </div>
          </div>
          {/* Acciones en lote */}
          {(selected.size > 0 || hasFilter) && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs">
              {selected.size > 0 ? (
                <>
                  <b className="text-foreground">{selected.size} seleccionada{selected.size === 1 ? "" : "s"}</b>
                  <BulkButtons onPick={(estado) => setBulk({ estado, scope: "selected" })} />
                  <button type="button" className={secondaryButton} onClick={() => setSending({ rowIds: [...selected], count: selected.size })}>
                    <Send className="h-3.5 w-3.5" /> Enviar a validación
                  </button>
                  <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setSelected(new Set())}>
                    Deseleccionar
                  </button>
                </>
              ) : (
                <>
                  <span className="text-foreground">Aplicar a las {data.total.toLocaleString("es-CO")} encuestas filtradas:</span>
                  <BulkButtons onPick={(estado) => setBulk({ estado, scope: "filter" })} />
                  <button type="button" className={secondaryButton} onClick={() => setSending({ filter, count: data.total })}>
                    <Send className="h-3.5 w-3.5" /> Enviar a validación
                  </button>
                </>
              )}
            </div>
          )}
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1 overflow-auto">
              {data.rows.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">{syncingSource ? "Trayendo las encuestas…" : hasFilter ? "Ninguna encuesta coincide con los filtros." : "Aún no hay encuestas."}</p>
              ) : (
                <table className="min-w-max border-separate border-spacing-0 text-xs">
                  <thead className="sticky top-0 z-10 bg-muted">
                    <tr>
                      <th className="sticky left-0 z-20 w-8 border-b border-r border-border bg-muted px-2">
                        <input
                          type="checkbox"
                          aria-label="Seleccionar la página"
                          checked={allOnPage}
                          onChange={() => {
                            const next = new Set(selected);
                            data.rows.forEach((r) => (allOnPage ? next.delete(r.id) : next.add(r.id)));
                            setSelected(next);
                          }}
                        />
                      </th>
                      {["Encuesta", "Sugerido", "Revisión", "Validación", "Criterios", ...(quotas.length ? ["Segmentos"] : []), "Fecha", "Encuestador", "Municipio", "Estrato"].map((h) => (
                        <th key={h} className="border-b border-r border-border px-2 py-1.5 text-left font-medium text-foreground">
                          {h}
                        </th>
                      ))}
                      {fieldCols.map((f) => (
                        <th key={f.key} className="max-w-[16rem] border-b border-r border-border px-2 py-1.5 text-left align-bottom font-medium text-foreground" title={f.label}>
                          <span className="line-clamp-2">{f.label}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => {
                      const active = open?.id === r.id;
                      const cell = `border-b border-r border-border px-2 py-1 ${active ? "bg-brand-50 dark:bg-brand-950/30" : ""}`;
                      return (
                        <tr
                          key={r.id}
                          className={`cursor-pointer hover:bg-muted/50 ${menu?.row.id === r.id ? "bg-muted/60" : ""}`}
                          onClick={() => setOpen(active ? null : r)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            // La celda: su título de columna (por la posición) y su valor.
                            const td = (e.target as HTMLElement).closest("td");
                            const tr = td?.parentElement;
                            const idx = td && tr ? Array.from(tr.children).indexOf(td) : -1;
                            const th = idx >= 0 ? (e.currentTarget.closest("table")?.querySelectorAll("thead th")[idx] as HTMLElement | undefined) : undefined;
                            const value = (td?.getAttribute("title") || td?.textContent || "").trim();
                            setMenu({ x: e.clientX, y: e.clientY, row: r, cell: value && value !== "—" ? { label: (th?.textContent || "").trim(), value } : null });
                          }}
                        >
                          <td className={`sticky left-0 bg-card ${cell}`} onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" aria-label={`Seleccionar ${ref(r)}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                          </td>
                          <td className={`whitespace-nowrap ${cell}`}>
                            {!single && <span className="block text-[10px] text-muted-foreground">{SOURCE_LABELS[r.source]}</span>}
                            <span className="font-mono text-muted-foreground">{ref(r)}</span>
                          </td>
                          <td className={cell}>
                            {r.suggestion ? <span className={`rounded-full px-2 py-0.5 font-medium ${SUGGESTION[r.suggestion].cls}`}>{SUGGESTION[r.suggestion].label}</span> : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className={cell}>
                            {r.review ? <span className={`rounded-full px-2 py-0.5 font-medium ${REVIEW[r.review.estado].cls}`}>{REVIEW[r.review.estado].label}</span> : <span className="text-muted-foreground">Pendiente</span>}
                          </td>
                          <td className={cell} title={r.validation?.note ?? undefined}>
                            {r.validation ? <ValidationChip status={r.validation.status as ValidationStatus} /> : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className={cell}>
                            <span className="flex gap-1">
                              {data.criteria.map((k) => {
                                const o = r.outcomes[k.id];
                                return <span key={k.id} title={`${k.label}: ${o ? `${OUTCOME[o.outcome].label} — ${o.detail}` : "sin evaluar"}`} className={`h-2.5 w-2.5 rounded-full ${o ? OUTCOME[o.outcome].dot : "bg-gray-200 dark:bg-gray-700"}`} />;
                              })}
                            </span>
                          </td>
                          {quotas.length > 0 && (
                            <td className={`max-w-[18rem] ${cell}`}>
                              <span className="flex flex-wrap gap-1">
                                {quotas
                                  .filter((k) => r.quotas[k.id])
                                  .map((k) => (
                                    <span key={k.id} title={`${k.name}: ${QUOTA_STATE[r.quotas[k.id]].label}`} className={`truncate rounded px-1.5 py-0.5 text-[10px] font-medium ${QUOTA_STATE[r.quotas[k.id]].cls}`}>
                                      {k.name}
                                      {r.quotas[k.id] === "sobrecuota" ? " · sobrecuota" : ""}
                                    </span>
                                  ))}
                              </span>
                            </td>
                          )}
                          <td className={`max-w-[12rem] truncate text-foreground ${cell}`} title={r.fecha ?? ""}>
                            {r.fecha ?? <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className={`max-w-[14rem] ${cell}`}>
                            <Surveyor r={r} />
                          </td>
                          {[r.municipio, r.estrato].map((v, i) => (
                            <td key={i} className={`max-w-[12rem] truncate text-foreground ${cell}`} title={v ?? ""}>
                              {v ?? <span className="text-muted-foreground">—</span>}
                            </td>
                          ))}
                          {fieldCols.map((f) => (
                            <td key={f.key} className={`max-w-[16rem] truncate text-foreground ${cell}`} title={r.values[f.key] ?? ""}>
                              {r.values[f.key] ?? ""}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            {menu && (
              <EncuestaContextMenu
                x={menu.x}
                y={menu.y}
                row={menu.row}
                cell={menu.cell}
                data={data}
                quotas={quotas}
                selected={selected}
                hasFilter={hasFilter}
                onClose={() => setMenu(null)}
                actions={{
                  filter: (patch) => {
                    if (patch.q !== undefined) setQ(patch.q ?? "");
                    setFilter(patch);
                  },
                  clearFilters: () => {
                    setQ("");
                    setParams(new URLSearchParams(), { replace: true });
                  },
                  open: (r) => setOpen(r),
                  // Varias seleccionadas: con confirmación, como las acciones en lote.
                  review: (rowIds, estado) => (rowIds.length > 1 ? setBulk({ estado, scope: "selected" }) : review({ rowIds, estado })),
                  toggleSelect: (id) => toggle(id),
                  openContact: (contactId) => navigate(`/${slug}/clients/${contactId}`),
                  relocate: (r) => setRelocating(r),
                  sendValidation: (rowIds) => setSending({ rowIds, count: rowIds.length }),
                  registerValidation: (r) => setRegistering(r),
                }}
              />
            )}
            {open && (
              <DetailPanel row={open} data={data} quotas={quotas} onClose={() => setOpen(null)} onReview={(estado, note) => review({ rowIds: [open.id], estado, note })} onRelocate={() => setRelocating(open)} validation={<ValidationSection tenantId={tenantId} row={open} onChanged={load} onRegister={() => setRegistering(open)} onSend={(retry) => setSending({ rowIds: [open.id], retry, count: 1 })} />} />
            )}
            {registering && (
              <ValidationResultModal
                tenantId={tenantId}
                row={registering}
                title={ref(registering)}
                onClose={() => setRegistering(null)}
                onSaved={() => {
                  setRegistering(null);
                  load();
                }}
              />
            )}
            {relocating && (
              <ReubicarEncuestaModal
                tenantId={tenantId}
                row={relocating}
                fields={data.fields}
                title={ref(relocating)}
                onClose={() => setRelocating(null)}
                onSaved={() => {
                  setRelocating(null);
                  load();
                }}
              />
            )}
          </div>
          <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
            <span>
              {data.total.toLocaleString("es-CO")} {hasFilter ? "coincidencias" : "encuestas"} · página {data.page} de {pages}
            </span>
            <div className="flex gap-1">
              <button type="button" className={secondaryButton} disabled={page <= 1} onClick={() => setFilter({ page: String(page - 1) })} aria-label="Página anterior">
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button type="button" className={secondaryButton} disabled={page >= pages} onClick={() => setFilter({ page: String(page + 1) })} aria-label="Página siguiente">
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}
      <ConfirmModal
        open={!!sending}
        onClose={() => setSending(null)}
        onConfirm={async () => {
          const b = sending!;
          setSending(null);
          await sendValidation({ rowIds: b.rowIds, filter: b.filter, retry: b.retry });
        }}
        title={sending?.retry ? "Reintentar la validación" : "Enviar a validación telefónica"}
        description={`${sending?.count === 1 ? "La encuesta entra" : `${(sending?.count ?? 0).toLocaleString("es-CO")} encuestas entran`} a la cola de validación: se envía la plantilla de WhatsApp en el horario configurado (cada envío tiene costo) o pasan a la lista de llamadas. Las que ya tienen validación no se tocan.`}
        confirmLabel="Enviar a validación"
        variant="warning"
      />
      <ConfirmModal
        open={!!bulk}
        onClose={() => setBulk(null)}
        onConfirm={async () => {
          const b = bulk!;
          setBulk(null);
          await review(b.scope === "selected" ? { rowIds: [...selected], estado: b.estado } : { filter, estado: b.estado });
        }}
        title={bulk?.estado ? `Marcar como ${REVIEW[bulk.estado].label.toLowerCase()}` : "Quitar la revisión"}
        description={`${bulk?.scope === "selected" ? `${selected.size} encuesta${selected.size === 1 ? "" : "s"} seleccionada${selected.size === 1 ? "" : "s"}` : `Las ${data.total.toLocaleString("es-CO")} encuestas que cumplen los filtros`}${bulk?.estado ? ` quedarán ${bulk.estado === "aprobada" ? "aprobadas" : "anuladas"} por el revisor.` : " vuelven a quedar pendientes de revisión."}`}
        confirmLabel={bulk?.estado ? REVIEW[bulk.estado].label : "Quitar revisión"}
        variant={bulk?.estado === "anulada" ? "danger" : bulk?.estado ? "default" : "warning"}
      />
    </div>
  );
}

/** Encuestador: el nombre del contacto (por la cédula) y su estado; si no está registrado, la cédula de la hoja. */
function Surveyor({ r }: { r: WorklistRow }) {
  const s = r.surveyor;
  if (!r.encuestador) return <span className="text-muted-foreground">—</span>;
  if (!s || s.where === "no_registrado") {
    return (
      <span title="La cédula no es de ningún contacto">
        <span className="block truncate text-foreground">{r.encuestador}</span>
        <span className="text-[10px] font-medium text-red-700 dark:text-red-300">No registrado</span>
      </span>
    );
  }
  const signed = /contrato firmado|activo/i.test(s.estado ?? "");
  return (
    <span title={`${s.nombre ?? ""} · C.C. ${s.cedula}`}>
      <span className="block truncate text-foreground">{s.nombre ?? s.cedula}</span>
      <span className={`block truncate text-[10px] ${s.where === "central" ? "text-amber-700 dark:text-amber-300" : signed ? "text-muted-foreground" : "text-amber-700 dark:text-amber-300"}`}>
        {s.cedula} · {s.where === "central" ? "Solo en la base central" : (s.estado ?? "Sin estado")}
      </span>
    </span>
  );
}

function BulkButtons({ onPick }: { onPick: (estado: ReviewEstado | null) => void }) {
  return (
    <>
      <button type="button" className={secondaryButton} onClick={() => onPick("aprobada")}>
        <Check className="h-3.5 w-3.5 text-emerald-600" /> Aprobar
      </button>
      <button type="button" className={secondaryButton} onClick={() => onPick("anulada")}>
        <X className="h-3.5 w-3.5 text-red-600" /> Anular
      </button>
      <button type="button" className={secondaryButton} onClick={() => onPick(null)}>
        <Undo2 className="h-3.5 w-3.5" /> Quitar revisión
      </button>
    </>
  );
}

/** Detalle de una encuesta: criterios, cruce con el DANE, mapa, revisión y todas las respuestas. */
function DetailPanel({
  row,
  data,
  quotas,
  onClose,
  onReview,
  onRelocate,
  validation,
}: {
  row: WorklistRow;
  data: Worklist;
  quotas: Quota[];
  onClose: () => void;
  onReview: (estado: ReviewEstado | null, note?: string) => Promise<void>;
  onRelocate: () => void;
  validation: ReactNode;
}) {
  const [note, setNote] = useState(row.review?.note ?? "");
  const [saving, setSaving] = useState(false);
  useEffect(() => setNote(row.review?.note ?? ""), [row.id, row.review?.note]);
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  const hasPoint = Number.isFinite(lat) && Number.isFinite(lng) && row.lat !== null && row.lng !== null && !(lat === 0 && lng === 0);
  const d = 0.002;
  const save = async (estado: ReviewEstado | null) => {
    setSaving(true);
    try {
      await onReview(estado, note.trim() || undefined);
    } finally {
      setSaving(false);
    }
  };
  return (
    <aside className="flex w-[26rem] shrink-0 flex-col overflow-hidden border-l border-border bg-card">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <h3 className="text-sm font-semibold text-foreground">
          <span className="block text-[11px] font-normal text-muted-foreground">{SOURCE_LABELS[row.source]}</span>
          {ref(row)}
        </h3>
        {row.suggestion && <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${SUGGESTION[row.suggestion].cls}`}>Sugerido: {SUGGESTION[row.suggestion].label}</span>}
        <button type="button" aria-label="Cerrar" className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-muted" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="flex-1 space-y-4 overflow-auto p-4 text-xs">
        <section className="space-y-2 rounded-lg border border-border p-3">
          <p className="font-medium text-foreground">
            Revisión:{" "}
            {row.review ? (
              <>
                <span className={`rounded-full px-2 py-0.5 ${REVIEW[row.review.estado].cls}`}>{REVIEW[row.review.estado].label}</span>
                <span className="ml-1 font-normal text-muted-foreground">
                  {row.review.by ? `por ${row.review.by} · ` : ""}
                  {new Date(row.review.at).toLocaleString("es-CO")}
                </span>
              </>
            ) : (
              <span className="font-normal text-muted-foreground">pendiente</span>
            )}
          </p>
          <textarea className={`${inputClass} min-h-[3.5rem] text-xs`} placeholder="Nota del revisor (opcional)" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <button type="button" className={primaryButton} disabled={saving} onClick={() => save("aprobada")}>
              <Check className="h-3.5 w-3.5" /> Aprobar
            </button>
            <button type="button" className={`${secondaryButton} text-red-700`} disabled={saving} onClick={() => save("anulada")}>
              <X className="h-3.5 w-3.5" /> Anular
            </button>
            {row.review && (
              <button type="button" className={secondaryButton} disabled={saving} onClick={() => save(null)}>
                <Undo2 className="h-3.5 w-3.5" /> Quitar
              </button>
            )}
          </div>
        </section>
        {quotas.some((k) => row.quotas[k.id]) && (
          <section>
            <h4 className="mb-1.5 font-semibold text-foreground">Segmentos</h4>
            <ul className="space-y-1">
              {quotas
                .filter((k) => row.quotas[k.id])
                .map((k) => (
                  <li key={k.id} className="flex items-center justify-between gap-2">
                    <span className="text-foreground">{k.name}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${QUOTA_STATE[row.quotas[k.id]].cls}`}>{QUOTA_STATE[row.quotas[k.id]].label}</span>
                  </li>
                ))}
            </ul>
          </section>
        )}
        {validation}
        <section>
          <h4 className="mb-1.5 font-semibold text-foreground">Encuestador</h4>
          {!row.surveyor ? (
            <p className="text-muted-foreground">{row.encuestador ? `Cédula ${row.encuestador}` : "Sin cédula del encuestador"}</p>
          ) : (
            <div className="space-y-0.5">
              <p className="text-foreground">
                <b>{row.surveyor.nombre ?? "Sin nombre"}</b> · C.C. {row.surveyor.cedula}
              </p>
              <p className="text-muted-foreground">
                {row.surveyor.where === "proyecto"
                  ? [row.surveyor.estado ?? "Sin estado en el proyecto", row.surveyor.tipoContrato].filter(Boolean).join(" · ")
                  : row.surveyor.where === "central"
                    ? "Está en la base central, pero no en el proyecto"
                    : "No es un contacto registrado"}
              </p>
            </div>
          )}
        </section>
        <section>
          <h4 className="mb-1.5 font-semibold text-foreground">Criterios</h4>
          {data.criteria.length === 0 ? (
            <p className="text-muted-foreground">No hay criterios configurados.</p>
          ) : (
            <ul className="space-y-1.5">
              {data.criteria.map((k) => {
                const o = row.outcomes[k.id];
                return (
                  <li key={k.id} className="flex items-start gap-2">
                    <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${o ? OUTCOME[o.outcome].dot : "bg-gray-200"}`} />
                    <span className="min-w-0">
                      <span className="font-medium text-foreground">{k.label}</span> <span className="text-[10px] text-muted-foreground">({SEVERITY_LABEL[k.severity]})</span>
                      <span className="block text-muted-foreground">{o ? `${OUTCOME[o.outcome].label}: ${o.detail}` : "Sin evaluar"}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {!hasPoint && (
          <section className="space-y-1.5">
            <h4 className="font-semibold text-foreground">Ubicación</h4>
            <p className="text-muted-foreground">La encuesta no trae coordenadas válidas.</p>
            <button type="button" className={secondaryButton} onClick={onRelocate}>
              <Crosshair className="h-3.5 w-3.5" /> Reasignar ubicación
            </button>
          </section>
        )}
        {hasPoint && (
          <section className="space-y-1.5">
            <div className="flex items-center gap-2">
              <h4 className="font-semibold text-foreground">Ubicación</h4>
              {row.relocated && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-200">Reasignada</span>}
              <button type="button" className="ml-auto inline-flex items-center gap-1 font-medium text-brand-700 hover:underline" onClick={onRelocate}>
                <Crosshair className="h-3.5 w-3.5" /> Reasignar
              </button>
            </div>
            {row.relocated && (
              <p className="text-muted-foreground">
                {row.relocated.by ? `Por ${row.relocated.by} · ` : ""}
                {new Date(row.relocated.at).toLocaleString("es-CO")}
                {row.relocated.reference ? ` · ${row.relocated.reference}` : ""}
                {row.relocated.originalLat ? ` · fuente: ${row.relocated.originalLat}, ${row.relocated.originalLng}` : ""}
              </p>
            )}
            {row.geo?.manzana ? (
              <p className="text-muted-foreground">
                {row.geo.municipio}
                {row.geo.comuna ? ` · ${row.geo.comuna}` : ""} · {row.geo.estrato ? `estrato ${row.geo.estrato} (${row.geo.estratoPct}%)` : "sin estrato"}
                {row.geo.hogares != null ? ` · ${row.geo.hogares} hogares` : ""} · manzana {row.geo.manzana}
                {row.geo.match !== "exacto" && row.geo.distanciaM != null ? ` · a ${Math.round(row.geo.distanciaM)} m` : ""}
              </p>
            ) : (
              <p className="text-muted-foreground">{row.geo ? "Sin manzana del DANE cerca." : "Aún sin cruzar con el DANE."}</p>
            )}
            <iframe
              title={`Mapa de ${ref(row)}`}
              className="h-48 w-full rounded-lg border border-border"
              loading="lazy"
              src={`https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d}%2C${lng + d}%2C${lat + d}&layer=mapnik&marker=${lat}%2C${lng}`}
            />
            <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer" className="inline-block font-medium text-brand-700 hover:underline">
              Abrir en Google Maps
            </a>
          </section>
        )}
        <section>
          <h4 className="mb-1.5 font-semibold text-foreground">Respuestas</h4>
          <dl className="divide-y divide-border rounded-lg border border-border">
            {data.fields
              .filter((f) => f.source === row.source)
              .map((f) => (
                <div key={f.key} className="px-2 py-1.5">
                  <dt className="text-[11px] text-muted-foreground">{f.label}</dt>
                  <dd className="break-words text-foreground">{row.values[f.key] || "—"}</dd>
                </div>
              ))}
          </dl>
        </section>
      </div>
    </aside>
  );
}
