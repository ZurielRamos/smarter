import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { FileSpreadsheet, Grid3x3, Info, Loader2, Pencil, Plus, Tags, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { qualityApi, quotasApi, type QualityConfig, type QualityRule, type Quota, type QuotaCountMode, type QuotaGridDimension, type QuotaList } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { apiError } from "./qualityUi";
import { RuleConditions } from "./RuleConditions";
import { EMPTY_RULE, fieldName, ruleComplete, ruleText, useRuleFieldOptions } from "./ruleConditionsUtil";
import { SegmentosImport } from "./SegmentosImport";
import { useTenantId } from "./useTenantId";

const money = (n: number | null) => (n == null ? null : n.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }));
const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((100 * a) / b)) : 0);

/** Segmentos de la muestra (cuotas): cuántas encuestas válidas se necesitan que cumplan unas condiciones, con su avance. */
export function Segmentos() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const { user } = useAuth();
  const role = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.role;
  const canEdit = !!user?.isSuperAdmin || role === "owner" || role === "admin";
  const [data, setData] = useState<QuotaList | null>(null);
  const [cfg, setCfg] = useState<QualityConfig | null>(null);
  const [editing, setEditing] = useState<Quota | "new" | null>(null);
  const [grid, setGrid] = useState(false);
  const [importing, setImporting] = useState(false);
  const [toRemove, setToRemove] = useState<{ id: string; name: string; group: boolean } | null>(null);

  const load = () =>
    quotasApi
      .list(tenantId)
      .then(setData)
      .catch((e) => toast.error(apiError(e, "No se pudieron cargar los segmentos")));
  useEffect(() => {
    if (!tenantId) return;
    load();
    qualityApi
      .config(tenantId)
      .then(setCfg)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);
  // El avance se recalcula en segundo plano después de cada cambio: se refresca unos segundos después.
  const refreshSoon = (d: QuotaList) => {
    setData(d);
    setTimeout(load, 2500);
  };
  const run = async (fn: () => Promise<QuotaList>, ok: string) => {
    try {
      refreshSoon(await fn());
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar"));
      return false;
    }
  };

  if (!data || !cfg) return <Spinner />;
  const singles = data.quotas.filter((q) => !q.groupKey);
  const groups = [...new Map(data.quotas.filter((q) => q.groupKey).map((q) => [q.groupKey!, q.groupName ?? "Cuota cruzada"])).entries()].map(([key, name]) => ({
    key,
    name,
    cells: data.quotas.filter((q) => q.groupKey === key),
  }));
  const t = data.totals;
  const encuestas = (q: Quota, state?: string) => `/${slug}/reclutamiento/encuestas?quotaId=${q.id}${state ? `&quotaState=${state}` : ""}`;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader title="Segmentos" subtitle="Cuotas de la muestra: cuántas encuestas válidas se necesitan de cada tipo, y cómo va cada una.">
        {canEdit && (
          <>
            <button type="button" className={secondaryButton} onClick={() => setImporting(true)}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> Importar desde Excel
            </button>
            <button type="button" className={secondaryButton} onClick={() => setGrid(true)}>
              <Grid3x3 className="h-3.5 w-3.5" /> Cuota cruzada
            </button>
            <button type="button" className={primaryButton} onClick={() => setEditing("new")}>
              <Plus className="h-3.5 w-3.5" /> Nuevo segmento
            </button>
          </>
        )}
      </SectionHeader>
      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl space-y-4 p-4">
          <section className="flex flex-wrap items-start gap-3 rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <p>
                Cada segmento tiene condiciones (por ejemplo, municipio y estrato del DANE) y una meta. Las encuestas válidas cuentan por orden de fecha hasta la meta; las siguientes quedan como{" "}
                <b className="text-foreground">sobrecuota</b>.
              </p>
              <p>La tarifa es el valor de referencia por encuesta de cada segmento.</p>
            </div>
            <label className="block w-80">
              <span className="mb-1 block font-medium text-foreground">Cuentan como hechas</span>
              <DropdownSelect
                value={data.countMode}
                onChange={(v) => canEdit && v !== data.countMode && run(() => quotasApi.setCountMode(tenantId, v as QuotaCountMode), "Guardado; se recalcula el avance")}
                options={[
                  { value: "valida", label: "Válidas: aprobadas por el revisor o sugeridas aprobadas" },
                  { value: "revisor", label: "Solo las aprobadas por el revisor" },
                ]}
              />
            </label>
          </section>

          {data.quotas.length > 0 && (
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(
                [
                  ["Meta", t.goal, "text-foreground"],
                  ["Hechas", t.cuenta, "text-emerald-700 dark:text-emerald-300"],
                  ["Faltan", Math.max(0, t.goal - t.cuenta), "text-foreground"],
                  ["En revisión", t.revision, "text-amber-700 dark:text-amber-300"],
                  ["Sobrecuota", t.sobrecuota, "text-orange-700 dark:text-orange-300"],
                ] as const
              ).map(([label, n, cls]) => (
                <div key={label} className="rounded-xl border border-border bg-card px-4 py-3">
                  <p className="text-[11px] text-muted-foreground">{label}</p>
                  <p className={`text-lg font-semibold ${cls}`}>{n.toLocaleString("es-CO")}</p>
                </div>
              ))}
            </section>
          )}

          {data.quotas.length === 0 && (
            <section className="rounded-xl border border-border bg-card p-8 text-center">
              <Tags className="mx-auto mb-2 h-6 w-6 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">Este proyecto aún no tiene segmentos</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                Crea un segmento por cada tipo de encuesta que necesitas (por ejemplo «Bogotá · estrato 1-2», meta 120), una cuota cruzada (municipio × estrato) o impórtalos desde Excel.
              </p>
            </section>
          )}

          {singles.length > 0 && (
            <section className="divide-y divide-border rounded-xl border border-border bg-card">
              {singles.map((q) => (
                <div key={q.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground">{q.name}</p>
                      <p className="text-xs text-muted-foreground">{ruleText(cfg, q.rule)}</p>
                    </div>
                    {q.tariff != null && <span className="rounded bg-muted px-2 py-0.5 text-xs text-foreground">{money(q.tariff)} c/u</span>}
                    {canEdit && (
                      <div className="flex gap-1">
                        <button type="button" aria-label="Editar segmento" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={() => setEditing(q)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" aria-label="Quitar segmento" className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600" onClick={() => setToRemove({ id: q.id, name: q.name, group: false })}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                  <Progress q={q} link={encuestas} />
                </div>
              ))}
            </section>
          )}

          {groups.map((g) => {
            const rows = [...new Set(g.cells.map((c) => c.cell?.row ?? ""))];
            const cols = [...new Set(g.cells.map((c) => c.cell?.col ?? ""))];
            const goal = g.cells.reduce((a, c) => a + c.goal, 0);
            const done = g.cells.reduce((a, c) => a + c.progress.cuenta, 0);
            return (
              <section key={g.key} className="rounded-xl border border-border bg-card">
                <header className="flex items-center gap-3 border-b border-border px-4 py-3">
                  <Grid3x3 className="h-4 w-4 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">{g.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {done.toLocaleString("es-CO")} de {goal.toLocaleString("es-CO")} ({pct(done, goal)}%) · {g.cells.length} segmentos ·{" "}
                      {g.cells[0].dims
                        ? `${g.cells[0].dims.map((d) => d.name).join(" × ")} (${[...new Set(g.cells[0].rule.conditions.map((c) => fieldName(cfg, c.column)))].join(", ")})`
                        : ruleText(cfg, { match: "all", conditions: g.cells[0].rule.conditions.map((c) => ({ ...c, value: "…" })) })}
                    </p>
                  </div>
                  {canEdit && (
                    <button type="button" aria-label="Quitar la cuota cruzada" className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600" onClick={() => setToRemove({ id: g.key, name: g.name, group: true })}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </header>
                {g.cells[0].dims ? (
                  <DimsTable cells={g.cells} canEdit={canEdit} link={encuestas} onGoal={(q, n) => run(() => quotasApi.update(tenantId, q.id, { goal: n }), "Meta guardada")} />
                ) : (
                <div className="overflow-x-auto p-3">
                  <table className="text-xs">
                    <thead>
                      <tr>
                        <th />
                        {cols.map((c) => (
                          <th key={c} className="px-2 py-1 text-left font-medium text-foreground">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r}>
                          <th className="px-2 py-1 text-left font-medium text-foreground">{r}</th>
                          {cols.map((c) => {
                            const q = g.cells.find((x) => x.cell?.row === r && x.cell?.col === c);
                            if (!q) return <td key={c} />;
                            return (
                              <td key={c} className="min-w-[9rem] p-1 align-top">
                                <div className="space-y-1 rounded-lg border border-border p-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <Link to={encuestas(q)} className="font-semibold text-foreground hover:underline">
                                      {q.progress.cuenta}
                                    </Link>
                                    {canEdit ? (
                                      <span className="flex items-center gap-1 text-muted-foreground">
                                        de
                                        <span className="w-16">
                                          <NumberField
                                            value={q.goal}
                                            min={1}
                                            decimals={0}
                                            onChange={() => undefined}
                                            onCommit={(n) => {
                                              if (n == null || n === q.goal || n < 1) return;
                                              run(() => quotasApi.update(tenantId, q.id, { goal: n }), "Meta guardada");
                                            }}
                                          />
                                        </span>
                                      </span>
                                    ) : (
                                      <span className="text-muted-foreground">de {q.goal}</span>
                                    )}
                                  </div>
                                  <Bar q={q} />
                                  {(q.progress.revision > 0 || q.progress.sobrecuota > 0) && (
                                    <p className="text-[10px] text-muted-foreground">
                                      {q.progress.revision > 0 && <span className="text-amber-700 dark:text-amber-300">{q.progress.revision} en revisión </span>}
                                      {q.progress.sobrecuota > 0 && (
                                        <Link to={encuestas(q, "sobrecuota")} className="text-orange-700 hover:underline dark:text-orange-300">
                                          {q.progress.sobrecuota} sobrecuota
                                        </Link>
                                      )}
                                    </p>
                                  )}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {g.cells[0].tariff != null && <p className="mt-2 text-[11px] text-muted-foreground">Tarifa: {money(g.cells[0].tariff)} por encuesta</p>}
                </div>
                )}
              </section>
            );
          })}
        </div>
      </div>

      {editing && (
        <QuotaEditor
          cfg={cfg}
          initial={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={async (b) => {
            const ok = await run(() => (editing === "new" ? quotasApi.create(tenantId, b) : quotasApi.update(tenantId, editing.id, b)), editing === "new" ? "Segmento creado" : "Segmento guardado");
            if (ok) setEditing(null);
          }}
        />
      )}
      {importing && (
        <SegmentosImport
          tenantId={tenantId}
          cfg={cfg}
          groups={groups.map((g) => ({ key: g.key, name: g.name }))}
          onClose={() => setImporting(false)}
          onDone={(l) => {
            setImporting(false);
            refreshSoon(l);
          }}
        />
      )}
      {grid && (
        <GridEditor
          cfg={cfg}
          onClose={() => setGrid(false)}
          onSave={async (b) => {
            if (await run(() => quotasApi.grid(tenantId, b), "Cuota cruzada creada")) setGrid(false);
          }}
        />
      )}
      <ConfirmModal
        open={!!toRemove}
        onClose={() => setToRemove(null)}
        onConfirm={async () => {
          const r = toRemove!;
          setToRemove(null);
          await run(() => (r.group ? quotasApi.removeGroup(tenantId, r.id) : quotasApi.remove(tenantId, r.id)), r.group ? "Cuota cruzada quitada" : "Segmento quitado");
        }}
        title={`Quitar «${toRemove?.name ?? ""}»`}
        description={toRemove?.group ? "Se quitan todas sus celdas. Las encuestas no se tocan." : "Las encuestas no se tocan; solo dejan de contarse en este segmento."}
        confirmLabel="Quitar"
        variant="warning"
      />
    </div>
  );
}

/** Segmentos importados: una fila por segmento con sus dimensiones, la meta (editable) y el avance. */
function DimsTable({ cells, canEdit, link, onGoal }: { cells: Quota[]; canEdit: boolean; link: (q: Quota, state?: string) => string; onGoal: (q: Quota, n: number) => void }) {
  const names = cells[0].dims!.map((d) => d.name);
  return (
    <div className="max-h-[32rem] overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
          <tr>
            {names.map((n) => (
              <th key={n} className="px-3 py-2 font-medium">
                {n}
              </th>
            ))}
            <th className="px-3 py-2 text-right font-medium">Meta</th>
            <th className="px-3 py-2 font-medium">Avance</th>
            <th className="px-3 py-2 text-right font-medium">Revisión</th>
            <th className="px-3 py-2 text-right font-medium">Sobrecuota</th>
            <th className="px-3 py-2 text-right font-medium">Tarifa</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((q) => (
            <tr key={q.id} className="border-t border-border">
              {names.map((n) => (
                <td key={n} className="px-3 py-1.5 text-foreground">
                  {q.dims?.find((d) => d.name === n)?.value ?? "—"}
                </td>
              ))}
              <td className="px-3 py-1.5 text-right">
                {canEdit ? (
                  <span className="ml-auto block w-16">
                    <NumberField value={q.goal} min={1} decimals={0} onChange={() => undefined} onCommit={(n) => n != null && n >= 1 && n !== q.goal && onGoal(q, n)} />
                  </span>
                ) : (
                  q.goal
                )}
              </td>
              <td className="w-48 px-3 py-1.5">
                <Link to={link(q, "cuenta")} className="mb-0.5 block text-foreground hover:underline">
                  {q.progress.cuenta} ({pct(q.progress.cuenta, q.goal)}%)
                </Link>
                <Bar q={q} />
              </td>
              <td className="px-3 py-1.5 text-right">
                {q.progress.revision > 0 ? (
                  <Link to={link(q, "revision")} className="text-amber-700 hover:underline dark:text-amber-300">
                    {q.progress.revision}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">0</span>
                )}
              </td>
              <td className="px-3 py-1.5 text-right">
                {q.progress.sobrecuota > 0 ? (
                  <Link to={link(q, "sobrecuota")} className="text-orange-700 hover:underline dark:text-orange-300">
                    {q.progress.sobrecuota}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">0</span>
                )}
              </td>
              <td className="px-3 py-1.5 text-right text-muted-foreground">{money(q.tariff) ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bar({ q }: { q: Quota }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <span className={`block h-full ${q.progress.cuenta >= q.goal ? "bg-emerald-500" : "bg-brand-500"}`} style={{ width: `${pct(q.progress.cuenta, q.goal)}%` }} />
    </span>
  );
}

function Progress({ q, link }: { q: Quota; link: (q: Quota, state?: string) => string }) {
  const p = q.progress;
  return (
    <div className="space-y-1">
      <Bar q={q} />
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <Link to={link(q, "cuenta")} className="font-medium text-foreground hover:underline">
          {p.cuenta.toLocaleString("es-CO")} de {q.goal.toLocaleString("es-CO")} ({pct(p.cuenta, q.goal)}%)
        </Link>
        <span>Faltan {p.faltan.toLocaleString("es-CO")}</span>
        {p.revision > 0 && (
          <Link to={link(q, "revision")} className="text-amber-700 hover:underline dark:text-amber-300">
            {p.revision} en revisión
          </Link>
        )}
        {p.sobrecuota > 0 && (
          <Link to={link(q, "sobrecuota")} className="text-orange-700 hover:underline dark:text-orange-300">
            {p.sobrecuota} sobrecuota
          </Link>
        )}
        {p.no_valida > 0 && <span>{p.no_valida} no válidas</span>}
      </p>
    </div>
  );
}

function QuotaEditor({ cfg, initial, onClose, onSave }: { cfg: QualityConfig; initial?: Quota; onClose: () => void; onSave: (b: { name: string; goal: number; tariff: number | null; rule: QualityRule }) => Promise<void> }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [goal, setGoal] = useState<number | null>(initial?.goal ?? null);
  const [tariff, setTariff] = useState<number | null>(initial?.tariff ?? null);
  const [rule, setRule] = useState<QualityRule>(initial?.rule ?? EMPTY_RULE);
  const [busy, setBusy] = useState(false);
  const ok = !!name.trim() && !!goal && goal >= 1 && ruleComplete(cfg, rule);
  return (
    <ModalShell title={initial ? "Editar segmento" : "Nuevo segmento"} onClose={onClose} busy={busy} wide>
      <div className="space-y-4 p-5">
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem_10rem]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Nombre</span>
            <input className={inputClass} value={name} maxLength={160} placeholder="Ej.: Bogotá · estrato 1-2" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Meta</span>
            <NumberField value={goal} min={1} decimals={0} onChange={setGoal} placeholder="120" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Tarifa (opcional)</span>
            <NumberField value={tariff} min={0} decimals={0} onChange={setTariff} placeholder="$ por encuesta" />
          </label>
        </div>
        <RuleConditions cfg={cfg} rule={rule} onChange={setRule} intro="Cuentan las encuestas que cumplan" />
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className={primaryButton}
            disabled={busy || !ok}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave({ name: name.trim(), goal: goal!, tariff, rule });
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

/** Cuota cruzada: dos dimensiones (campo + valores) y la meta de cada celda. */
function GridEditor({
  cfg,
  onClose,
  onSave,
}: {
  cfg: QualityConfig;
  onClose: () => void;
  onSave: (b: { name: string; goal: number; tariff: number | null; rows: QuotaGridDimension; cols: QuotaGridDimension }) => Promise<void>;
}) {
  const fieldOptions = useRuleFieldOptions(cfg);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState<number | null>(null);
  const [tariff, setTariff] = useState<number | null>(null);
  const [rows, setRows] = useState<QuotaGridDimension>({ field: "dato:municipio", items: [{ label: "", values: "" }] });
  const [cols, setCols] = useState<QuotaGridDimension>({ field: "dane:estrato", items: [{ label: "Estrato 1-2", values: "1, 2" }, { label: "Estrato 3-4", values: "3, 4" }, { label: "Estrato 5-6", values: "5, 6" }] });
  const [busy, setBusy] = useState(false);
  const filled = (d: QuotaGridDimension) => !!d.field && d.items.some((x) => x.values.trim());
  const cells = rows.items.filter((x) => x.values.trim()).length * cols.items.filter((x) => x.values.trim()).length;
  const ok = !!name.trim() && !!goal && goal >= 1 && filled(rows) && filled(cols);
  const Dim = ({ title, d, set }: { title: string; d: QuotaGridDimension; set: (d: QuotaGridDimension) => void }) => (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <DropdownSelect value={d.field} onChange={(v) => set({ ...d, field: v })} options={[{ value: "", label: "Elige el campo o dato" }, ...fieldOptions]} />
      <ul className="space-y-1.5">
        {d.items.map((it, i) => (
          <li key={i} className="flex items-center gap-1.5">
            <input
              className={`${inputClass} w-32 text-xs`}
              placeholder="Nombre"
              value={it.label}
              onChange={(e) => set({ ...d, items: d.items.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })}
            />
            <input
              className={`${inputClass} flex-1 text-xs`}
              placeholder="Valores, separados por coma"
              value={it.values}
              onChange={(e) => set({ ...d, items: d.items.map((x, k) => (k === i ? { ...x, values: e.target.value } : x)) })}
            />
            {d.items.length > 1 && (
              <button type="button" aria-label="Quitar valor" className="rounded-md p-1 text-muted-foreground hover:bg-muted" onClick={() => set({ ...d, items: d.items.filter((_, k) => k !== i) })}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <button type="button" className={secondaryButton} onClick={() => set({ ...d, items: [...d.items, { label: "", values: "" }] })}>
        <Plus className="h-3.5 w-3.5" /> Valor
      </button>
    </div>
  );
  return (
    <ModalShell title="Cuota cruzada" onClose={onClose} busy={busy} wide>
      <div className="space-y-4 p-5">
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem_10rem]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Nombre</span>
            <input className={inputClass} value={name} maxLength={160} placeholder="Ej.: Ciudad × estrato" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Meta por celda</span>
            <NumberField value={goal} min={1} decimals={0} onChange={setGoal} placeholder="30" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-foreground">Tarifa (opcional)</span>
            <NumberField value={tariff} min={0} decimals={0} onChange={setTariff} placeholder="$ por encuesta" />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {Dim({ title: "Filas", d: rows, set: setRows })}
          {Dim({ title: "Columnas", d: cols, set: setCols })}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Se crea una celda por cada combinación ({cells} celdas), cada una con la meta indicada; luego ajustas la meta de cada celda. Para el estrato usa «DANE · Estrato predominante».
        </p>
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className={primaryButton}
            disabled={busy || !ok}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave({ name: name.trim(), goal: goal!, tariff, rows, cols });
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Crear {cells} celdas
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
