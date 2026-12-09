import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowDown, ArrowUp, Loader2, RefreshCw, Search, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { SCORE_LABELS, scoringApi, type ScoreDimension, type ScoreRanking, type ScoreWeights } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { apiError } from "./qualityUi";
import { LevelBadge } from "./scoreUi";
import { DIM_HINT } from "./scoreConstants";
import { useTenantId } from "./useTenantId";

const DIMS: ScoreDimension[] = ["calidad", "integridad", "productividad", "cuotas"];
const fmt = (v: number | null) => (v === null ? "—" : Math.round(v).toString());

/** Ranking de encuestadores del proyecto con su scorecard y los pesos de cada dimensión. */
export function Encuestadores() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const { user } = useAuth();
  const role = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.role;
  const canEdit = !!user?.isSuperAdmin || role === "owner" || role === "admin";
  const [data, setData] = useState<ScoreRanking | null>(null);
  const [level, setLevel] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: ScoreDimension | "general" | "total"; desc: boolean }>({ key: "general", desc: true });
  const [weights, setWeights] = useState<ScoreWeights | null>(null);
  const [showWeights, setShowWeights] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    scoringApi
      .ranking(tenantId)
      .then((d) => {
        setData(d);
        setWeights(d.weights);
      })
      .catch((e) => toast.error(apiError(e, "No se pudo cargar el ranking")));
  }, [tenantId]);
  const rows = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.rows
      .filter((r) => !level || r.level === level)
      .filter((r) => !term || (r.name ?? "").toLowerCase().includes(term) || r.cedula.includes(term))
      .sort((a, b) => {
        const x = (a[sort.key] as number | null) ?? -1;
        const y = (b[sort.key] as number | null) ?? -1;
        return sort.desc ? y - x : x - y;
      });
  }, [data, level, q, sort]);
  const act = async (fn: () => Promise<ScoreRanking>, ok: string) => {
    setBusy(true);
    try {
      const d = await fn();
      setData(d);
      setWeights(d.weights);
      toast.success(ok);
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar"));
    } finally {
      setBusy(false);
    }
  };

  if (!data || !weights) return <Spinner />;
  const sum = DIMS.reduce((a, d) => a + (weights[d] || 0), 0);
  const counts = Object.fromEntries(data.levels.map((l) => [l, data.rows.filter((r) => r.level === l).length]));
  const Th = ({ k, label, title }: { k: ScoreDimension | "general" | "total"; label: string; title?: string }) => (
    <th className="px-3 py-2 text-right font-medium" title={title}>
      <button type="button" className="inline-flex items-center gap-0.5 hover:text-foreground" onClick={() => setSort({ key: k, desc: sort.key === k ? !sort.desc : true })}>
        {label}
        {sort.key === k && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader title="Encuestadores" subtitle="Scorecard de cada encuestador con sus encuestas del proyecto: calidad, integridad, productividad y aporte a cuotas.">
        {canEdit && (
          <button type="button" className={secondaryButton} onClick={() => setShowWeights((v) => !v)}>
            <SlidersHorizontal className="h-3.5 w-3.5" /> Pesos
          </button>
        )}
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => act(() => scoringApi.recompute(tenantId), "Score recalculado")}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Recalcular
        </button>
      </SectionHeader>
      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl space-y-4 p-4">
          {showWeights && canEdit && (
            <section className="rounded-xl border border-border bg-card p-4">
              <p className="mb-3 text-xs text-muted-foreground">
                Peso de cada dimensión en el score general (deben sumar 100). Niveles: A ≥ 90 · B ≥ 80 · C ≥ 70 · D ≥ 60 · E menos de 60. Con integridad menor a 70 el nivel máximo es D, y con menor a 50 es E. Con menos de 10 encuestas: datos insuficientes.
              </p>
              <div className="flex flex-wrap items-end gap-3">
                {DIMS.map((d) => (
                  <label key={d} className="block w-36">
                    <span className="mb-1 block text-xs font-medium text-foreground">{SCORE_LABELS[d]} (%)</span>
                    <NumberField value={weights[d]} min={0} max={100} decimals={0} onChange={(n) => setWeights({ ...weights, [d]: n ?? 0 })} />
                  </label>
                ))}
                <span className={`pb-2 text-xs ${sum === 100 ? "text-muted-foreground" : "text-red-700"}`}>Suma: {sum}</span>
                <button type="button" className={primaryButton} disabled={busy || sum !== 100} onClick={() => act(() => scoringApi.setWeights(tenantId, weights), "Pesos guardados; score recalculado")}>
                  Guardar pesos
                </button>
              </div>
            </section>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {data.levels.map((l) => (
              <button key={l} type="button" onClick={() => setLevel(level === l ? "" : l)} className={`rounded-full ${level === l ? "ring-2 ring-brand-400" : ""}`}>
                <LevelBadge level={`${l}: ${counts[l] ?? 0}`} />
              </button>
            ))}
            <div className="relative ml-auto w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input className={`${inputClass} py-1.5 pl-8 text-xs`} placeholder="Buscar por nombre o cédula" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="w-48">
              <DropdownSelect value={level} onChange={setLevel} options={[{ value: "", label: "Todos los niveles" }, ...data.levels.map((l) => ({ value: l, label: l }))]} />
            </div>
          </div>
          {data.rows.length === 0 ? (
            <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">Aún no hay encuestas con cédula de encuestador evaluadas.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <table className="w-full text-xs">
                <thead className="bg-muted text-left text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Encuestador</th>
                    <th className="px-3 py-2 font-medium">Nivel</th>
                    <Th k="general" label="General" />
                    {DIMS.map((d) => (
                      <Th key={d} k={d} label={SCORE_LABELS[d]} title={DIM_HINT[d]} />
                    ))}
                    <Th k="total" label="Encuestas" />
                    <th className="px-3 py-2 text-right font-medium">Válidas</th>
                    <th className="px-3 py-2 text-right font-medium" title="Score general frente a hace una semana">Tendencia</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const delta = r.general !== null && r.weekAgo !== null ? r.general - r.weekAgo : null;
                    return (
                      <tr key={r.cedula} className="border-t border-border">
                        <td className="px-3 py-2">
                          {r.recordId ? (
                            <Link to={`/${slug}/clients/${r.recordId}`} className="font-medium text-foreground hover:underline">
                              {r.name ?? `C.C. ${r.cedula}`}
                            </Link>
                          ) : (
                            <span className="font-medium text-foreground">{r.name ?? "No registrado"}</span>
                          )}
                          <Link to={`/${slug}/reclutamiento/encuestas?cedula=${r.cedula}`} className="block text-[11px] text-muted-foreground hover:underline">
                            C.C. {r.cedula} · ver encuestas
                          </Link>
                        </td>
                        <td className="px-3 py-2">
                          <LevelBadge level={r.level} />
                        </td>
                        <td className="px-3 py-2 text-right text-sm font-semibold text-foreground">{fmt(r.general)}</td>
                        {DIMS.map((d) => (
                          <td key={d} className={`px-3 py-2 text-right ${d === "integridad" && r.integridad !== null && r.integridad < 70 ? "font-semibold text-red-700 dark:text-red-300" : "text-foreground"}`}>
                            {fmt(r[d])}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right text-foreground">{r.total}</td>
                        <td className="px-3 py-2 text-right text-foreground">{r.valid}</td>
                        <td className={`px-3 py-2 text-right ${delta === null ? "text-muted-foreground" : delta >= 0 ? "text-emerald-700" : "text-red-700"}`}>
                          {delta === null ? "—" : `${delta >= 0 ? "+" : ""}${Math.round(delta)}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
