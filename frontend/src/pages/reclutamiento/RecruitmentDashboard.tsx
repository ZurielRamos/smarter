import { Fragment, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ChevronRight, ClipboardCheck, Gauge, Target, UserCheck } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import headerBg from "@/assets/header-background.jpg";
import { api } from "@/services/api";
import { Spinner } from "@/components/FormKit";
import type { Quota, QuotaList, QuotaState } from "@/services/reclutamiento";
import { LevelBadge } from "./scoreUi";

interface RecruitmentDashboardData {
  quotas: QuotaList;
  funnel: Record<string, number>;
  surveyors: { total: number; active7: number; byLevel: Record<string, number>; unlinked: number; perDay: number | null };
  process: {
    contracted: number;
    contractedIdle: number;
    producing: number;
    stalled7: number;
    byContractType: Record<number, number>;
    daysToFirstSurvey: number | null;
    weekly: { week: string; contracts: number; starters: number }[];
  };
  responses: {
    total: number;
    suggestion: { aprobada: number; revisar: number; anulada: number };
    review: { pendiente: number; aprobada: number; anulada: number };
    byDay: { day: string; total: number }[];
  };
}
type Totals = Record<QuotaState, number> & { goal: number };
interface Node {
  key: string;
  label: string;
  dim: string;
  totals: Totals;
  children: Node[];
  quota?: Quota;
}

const fmt = (n: number) => n.toLocaleString("es-CO");
const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((100 * a) / b)) : 0);
const emptyTotals = (): Totals => ({ goal: 0, cuenta: 0, sobrecuota: 0, revision: 0, no_valida: 0 });
const add = (t: Totals, q: Quota) => {
  t.goal += q.goal;
  t.cuenta += q.progress.cuenta;
  t.sobrecuota += q.progress.sobrecuota;
  t.revision += q.progress.revision;
  t.no_valida += q.progress.no_valida;
};

/**
 * Árbol de un grupo de segmentos por el orden de sus dimensiones (p. ej. Ciudad → Estrato → Género → Edad): cada
 * nivel suma la meta y el avance de sus segmentos. Las cuotas cruzadas usan fila → columna.
 */
function buildTree(cells: Quota[]): { dims: string[]; nodes: Node[] } {
  const path = (q: Quota): { dim: string; value: string }[] =>
    q.dims?.length ? q.dims.map((d) => ({ dim: d.name, value: d.value })) : q.cell ? [{ dim: "Fila", value: q.cell.row }, { dim: "Columna", value: q.cell.col }] : [{ dim: "Segmento", value: q.name }];
  const dims = path(cells[0]).map((p) => p.dim);
  const root: Node = { key: "", label: "", dim: "", totals: emptyTotals(), children: [] };
  for (const q of cells) {
    let node = root;
    const steps = path(q);
    steps.forEach((s, i) => {
      let child = node.children.find((c) => c.label === s.value);
      if (!child) {
        child = { key: `${node.key}/${s.value}`, label: s.value, dim: s.dim, totals: emptyTotals(), children: [] };
        node.children.push(child);
      }
      add(child.totals, q);
      if (i === steps.length - 1) child.quota = q;
      node = child;
    });
  }
  const sort = (ns: Node[]) => {
    ns.sort((a, b) => b.totals.goal - a.totals.goal || a.label.localeCompare(b.label));
    ns.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return { dims, nodes: root.children };
}

function Progress({ t }: { t: Totals }) {
  const done = pct(t.cuenta, t.goal);
  const review = Math.min(100 - done, pct(t.revision, t.goal));
  return (
    <span className="flex h-2 w-full overflow-hidden rounded-full bg-muted" title={`${fmt(t.cuenta)} hechas · ${fmt(t.revision)} en revisión · meta ${fmt(t.goal)}`}>
      <span className={done >= 100 ? "bg-emerald-500" : "bg-brand-500"} style={{ width: `${done}%` }} />
      <span className="bg-amber-300" style={{ width: `${review}%` }} />
    </span>
  );
}

function TreeRows({ nodes, depth, open, toggle, link }: { nodes: Node[]; depth: number; open: Set<string>; toggle: (k: string) => void; link: (q: Quota, state?: string) => string }) {
  return (
    <>
      {nodes.map((n) => {
        const hasChildren = n.children.length > 0;
        const isOpen = open.has(n.key);
        const t = n.totals;
        return (
          <Fragment key={n.key}>
            <tr className={`border-t border-border ${depth === 0 ? "bg-card" : "bg-muted/20"}`}>
              <td className="py-2 pr-2" style={{ paddingLeft: 12 + depth * 20 }}>
                {hasChildren ? (
                  <button type="button" onClick={() => toggle(n.key)} className="inline-flex items-center gap-1 text-left font-medium text-foreground hover:text-brand-700">
                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`} />
                    {n.label}
                    <span className="text-[11px] font-normal text-muted-foreground">({n.children.length})</span>
                  </button>
                ) : n.quota ? (
                  <Link to={link(n.quota)} className="pl-4.5 text-foreground hover:underline">
                    {n.label}
                  </Link>
                ) : (
                  <span className="pl-4.5 text-foreground">{n.label}</span>
                )}
              </td>
              <td className="w-40 px-2 py-2">
                <Progress t={t} />
              </td>
              <td className="px-2 py-2 text-right font-semibold text-foreground">{pct(t.cuenta, t.goal)}%</td>
              <td className="px-2 py-2 text-right text-foreground">{fmt(t.cuenta)}</td>
              <td className="px-2 py-2 text-right text-muted-foreground">{fmt(t.goal)}</td>
              <td className="px-2 py-2 text-right text-foreground">{fmt(Math.max(0, t.goal - t.cuenta))}</td>
              <td className="px-2 py-2 text-right text-amber-700 dark:text-amber-300">{t.revision ? fmt(t.revision) : "—"}</td>
              <td className="px-3 py-2 text-right text-orange-700 dark:text-orange-300">{t.sobrecuota ? fmt(t.sobrecuota) : "—"}</td>
            </tr>
            {hasChildren && isOpen && <TreeRows nodes={n.children} depth={depth + 1} open={open} toggle={toggle} link={link} />}
          </Fragment>
        );
      })}
    </>
  );
}

/** Panel de la cuenta reclutadora: segmentos primero (agrupados por sus dimensiones) y luego el reclutamiento. */
export function RecruitmentDashboard({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const { slug } = useParams();
  const [data, setData] = useState<RecruitmentDashboardData | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    api
      .get<RecruitmentDashboardData>(`/reclutamiento/${tenantId}/dashboard`)
      .then(({ data: d }) => setData(d))
      .catch(() => setFailed(true));
  }, [tenantId]);
  const groups = useMemo(() => {
    if (!data) return [];
    const qs = data.quotas.quotas;
    const keyed = new Map<string, Quota[]>();
    for (const q of qs) keyed.set(q.groupKey ?? "__single__", [...(keyed.get(q.groupKey ?? "__single__") ?? []), q]);
    return [...keyed.entries()].map(([key, cells]) => {
      const totals = emptyTotals();
      cells.forEach((q) => add(totals, q));
      return { key, name: key === "__single__" ? "Segmentos" : (cells[0].groupName ?? "Cuota"), totals, ...buildTree(cells) };
    });
  }, [data]);
  const toggle = (k: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    return next;
  });
  const link = (q: Quota, state?: string) => `/${slug}/reclutamiento/encuestas?quotaId=${q.id}${state ? `&quotaState=${state}` : ""}`;

  const t = data?.quotas.totals;
  const f = data?.funnel ?? {};
  const signed = (f.contract_signed ?? 0) + (f.active ?? 0);
  const cards = [
    { label: "Avance de la muestra", value: t ? `${pct(t.cuenta, t.goal)}%` : "—", hint: t ? `${fmt(t.cuenta)} de ${fmt(t.goal)}` : "", icon: Target },
    { label: "Encuestas recibidas", value: data ? fmt(data.responses.total) : "—", hint: data ? `${fmt(data.responses.suggestion.aprobada)} sugeridas aprobadas` : "", icon: ClipboardCheck },
    { label: "Encuestadores con contrato", value: data ? fmt(signed) : "—", hint: data ? `${fmt(data.surveyors.active7)} con encuestas en 7 días` : "", icon: UserCheck },
    { label: "En revisión", value: t ? fmt(t.revision) : "—", hint: t ? `${fmt(t.sobrecuota)} en sobrecuota` : "", icon: Gauge },
  ];
  const funnelSteps = [
    { key: "invited", label: "Invitados" },
    { key: "registered", label: "Registrados" },
    { key: "contract_sent", label: "Contrato enviado" },
    { key: "contract_signed", label: "Contrato firmado" },
    { key: "active", label: "Activos" },
  ];
  // Embudo acumulado: quien llegó a un paso pasó por los anteriores.
  const order = funnelSteps.map((s) => s.key);
  const reached = (i: number) => order.slice(i).reduce((a, k) => a + (f[k] ?? 0), 0);
  const funnelMax = Math.max(1, reached(0));
  const pr = data?.process;
  const metrics = data && pr
    ? [
        { label: "Conversión a contrato", value: `${pct(reached(3), reached(0))}%`, hint: `${fmt(reached(3))} de ${fmt(reached(0))} personas firmaron` },
        { label: "Contratados sin encuestas", value: fmt(pr.contractedIdle), hint: `${pct(pr.contractedIdle, pr.contracted)}% de ${fmt(pr.contracted)} con contrato`, warn: pr.contractedIdle > 0, to: `/${slug}/clients?filtro=contratados-sin-encuestas` },
        { label: "Firma → 1.ª encuesta", value: pr.daysToFirstSurvey == null ? "—" : `${fmt(pr.daysToFirstSurvey)} días`, hint: "Mediana desde la firma del contrato" },
        { label: "Encuestas por encuestador al día", value: data.surveyors.perDay == null ? "—" : fmt(data.surveyors.perDay), hint: "Promedio en los días que encuestó" },
        { label: "Dejaron de encuestar", value: fmt(pr.stalled7), hint: `De ${fmt(pr.producing)} que han encuestado, ninguna en 7 días`, warn: pr.stalled7 > 0 },
        { label: "Encuestan sin estar en el proyecto", value: fmt(data.surveyors.unlinked), hint: "Cédulas de las encuestas sin contacto en la cuenta", warn: data.surveyors.unlinked > 0 },
      ]
    : [];
  const contractTypes: [number, string][] = [[1, "Coordinador"], [2, "Encuestador coordinado"], [3, "Encuestador independiente"]];
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 rounded-b-2xl px-5 pb-3 pt-3" style={{ backgroundImage: `url(${headerBg})`, backgroundSize: "cover", backgroundPosition: "center" }}>
        <h1 className="mb-6 text-2xl font-bold text-white">Panel {tenantName}</h1>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          {cards.map((c) => (
            <div
              key={c.label}
              className="relative flex items-center justify-between overflow-hidden rounded-xl border border-white/15 p-5"
              style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.04) 100%)", backdropFilter: "blur(20px)" }}
            >
              <div>
                <p className="text-sm text-brand-300">{c.label}</p>
                <p className="mt-1 text-3xl font-bold text-white">{c.value}</p>
                <p className="mt-1 text-sm text-white/75">{c.hint}</p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-700">
                <c.icon className="h-5 w-5 text-brand-300" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-6">
        {failed ? (
          <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">No se pudo cargar el panel.</p>
        ) : !data ? (
          <Spinner />
        ) : (
          <div className="space-y-6">
            {/* 1. Segmentos */}
            <section className="overflow-hidden rounded-2xl border border-border bg-card">
              <header className="flex items-center gap-2 border-b border-border px-5 py-3">
                <Target className="h-4 w-4 text-brand-600" />
                <h2 className="text-sm font-semibold text-foreground">Avance de la muestra</h2>
                <Link to={`/${slug}/reclutamiento/segmentos`} className="ml-auto text-xs text-brand-700 hover:underline">
                  Ver segmentos
                </Link>
              </header>
              {groups.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">
                  El proyecto aún no tiene segmentos.{" "}
                  <Link to={`/${slug}/reclutamiento/segmentos`} className="font-medium text-brand-700 hover:underline">
                    Crear o importar segmentos
                  </Link>
                </p>
              ) : (
                groups.map((g) => (
                  <div key={g.key} className="border-b border-border last:border-0">
                    <div className="flex flex-wrap items-center gap-3 px-5 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-foreground">{g.name}</p>
                        <p className="text-xs text-muted-foreground">Agrupado por {g.dims.join(" → ")}</p>
                      </div>
                      <div className="ml-auto flex items-center gap-3 text-sm">
                        <span className="w-48">
                          <Progress t={g.totals} />
                        </span>
                        <span className="font-semibold text-foreground">
                          {fmt(g.totals.cuenta)} / {fmt(g.totals.goal)} ({pct(g.totals.cuenta, g.totals.goal)}%)
                        </span>
                      </div>
                    </div>
                    <div className="max-h-[32rem] overflow-auto">
                      <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                          <tr>
                            <th className="py-2 pl-3 font-medium">{g.dims[0]}</th>
                            <th className="px-2 py-2 font-medium">Avance</th>
                            <th className="px-2 py-2 text-right font-medium">%</th>
                            <th className="px-2 py-2 text-right font-medium">Hechas</th>
                            <th className="px-2 py-2 text-right font-medium">Meta</th>
                            <th className="px-2 py-2 text-right font-medium">Faltan</th>
                            <th className="px-2 py-2 text-right font-medium">En revisión</th>
                            <th className="px-3 py-2 text-right font-medium">Sobrecuota</th>
                          </tr>
                        </thead>
                        <tbody>
                          <TreeRows nodes={g.nodes} depth={0} open={open} toggle={toggle} link={link} />
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* 2. Métricas del proceso de reclutamiento */}
            {pr && (
              <section className="rounded-2xl border border-border bg-card p-5">
                <h2 className="mb-1 text-sm font-semibold text-foreground">Métricas del reclutamiento</h2>
                <p className="mb-4 text-xs text-muted-foreground">Conversión, arranque y continuidad de los encuestadores</p>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                  {metrics.map((m) => {
                    const box = `rounded-xl border p-3 ${m.warn ? "border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30" : "border-border bg-muted/30"}`;
                    const body = (
                      <>
                        <p className="flex items-center justify-between gap-1 text-xs text-muted-foreground">
                          {m.label}
                          {m.to && <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                        </p>
                        <p className="mt-1 text-xl font-bold text-foreground">{m.value}</p>
                        <p className="text-[11px] text-muted-foreground">{m.hint}</p>
                      </>
                    );
                    return m.to ? (
                      <Link key={m.label} to={m.to} title="Ver los contactos" className={`${box} block transition-shadow hover:shadow-md hover:ring-1 hover:ring-amber-400`}>
                        {body}
                      </Link>
                    ) : (
                      <div key={m.label} className={box}>
                        {body}
                      </div>
                    );
                  })}
                </div>
                <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_16rem]">
                  <div>
                    <p className="mb-2 text-xs font-medium text-foreground">Por semana (últimas 8)</p>
                    <ResponsiveContainer width="100%" height={200}>
                      <BarChart data={pr.weekly} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                        <XAxis dataKey="week" tickFormatter={(d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} allowDecimals={false} />
                        <Tooltip labelFormatter={(d: string) => `Semana del ${d}`} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Bar dataKey="contracts" name="Contratos firmados" fill="#6366f1" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="starters" name="Encuestadores que arrancaron" fill="#10b981" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div>
                    <p className="mb-2 text-xs font-medium text-foreground">Contratados por tipo</p>
                    <ul className="space-y-2">
                      {contractTypes.map(([k, l]) => {
                        const n = pr.byContractType[k] ?? 0;
                        return (
                          <li key={k} className="text-sm">
                            <span className="flex justify-between text-foreground">
                              {l} <b>{fmt(n)}</b>
                            </span>
                            <span className="mt-1 block h-2 overflow-hidden rounded-full bg-muted">
                              <span className="block h-full bg-brand-500" style={{ width: `${pct(n, Math.max(1, pr.contracted))}%` }} />
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </section>
            )}

            {/* 3. Reclutamiento */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section className="rounded-2xl border border-border bg-card p-5">
                <h2 className="mb-1 text-sm font-semibold text-foreground">Proceso de reclutamiento</h2>
                <p className="mb-4 text-xs text-muted-foreground">Personas del proyecto según el paso al que llegaron</p>
                <ul className="space-y-2">
                  {funnelSteps.map((s, i) => {
                    const n = reached(i);
                    const prev = i > 0 ? reached(i - 1) : null;
                    return (
                      <li key={s.key} className="grid grid-cols-[8rem_1fr_6rem] items-center gap-3 text-sm">
                        <span className="text-foreground">{s.label}</span>
                        <span className="h-5 overflow-hidden rounded bg-muted">
                          <span className="block h-full rounded bg-brand-500" style={{ width: `${Math.max(1, (100 * n) / funnelMax)}%` }} />
                        </span>
                        <span className="text-right">
                          <b className="text-foreground">{fmt(n)}</b>
                          {prev ? <span className="text-muted-foreground"> · {pct(n, prev)}%</span> : null}
                        </span>
                      </li>
                    );
                  })}
                  {(f.withdrawn ?? 0) > 0 && <li className="text-xs text-muted-foreground">Retirados: {fmt(f.withdrawn)}</li>}
                </ul>
              </section>
              <section className="rounded-2xl border border-border bg-card p-5">
                <div className="mb-1 flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">Encuestadores por nivel</h2>
                  <Link to={`/${slug}/reclutamiento/encuestadores`} className="ml-auto text-xs text-brand-700 hover:underline">
                    Ver ranking
                  </Link>
                </div>
                <p className="mb-4 text-xs text-muted-foreground">
                  {fmt(data.surveyors.total)} con encuestas · {fmt(data.surveyors.active7)} activos en los últimos 7 días
                </p>
                <ul className="space-y-2">
                  {["A · Excelente", "B · Bueno", "C · Aceptable", "D · En mejora", "E · Crítico", "Datos insuficientes"].map((l) => {
                    const n = data.surveyors.byLevel[l] ?? 0;
                    return (
                      <li key={l} className="grid grid-cols-[9rem_1fr_3rem] items-center gap-3 text-sm">
                        <LevelBadge level={l} />
                        <span className="h-2 overflow-hidden rounded-full bg-muted">
                          <span className="block h-full bg-brand-500" style={{ width: `${pct(n, Math.max(1, data.surveyors.total))}%` }} />
                        </span>
                        <b className="text-right text-foreground">{fmt(n)}</b>
                      </li>
                    );
                  })}
                </ul>
              </section>
              <section className="rounded-2xl border border-border bg-card p-5">
                <h2 className="mb-1 text-sm font-semibold text-foreground">Encuestas por día</h2>
                <p className="mb-3 text-xs text-muted-foreground">Últimos 14 días (fecha de la encuesta)</p>
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={data.responses.byDay} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                    <XAxis dataKey="day" tickFormatter={(d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip formatter={(v: number) => [fmt(v), "Encuestas"]} labelFormatter={(d: string) => d} />
                    <Bar dataKey="total" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </section>
              <section className="rounded-2xl border border-border bg-card p-5">
                <div className="mb-1 flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">Calidad y revisión</h2>
                  <Link to={`/${slug}/reclutamiento/encuestas`} className="ml-auto text-xs text-brand-700 hover:underline">
                    Ver encuestas
                  </Link>
                </div>
                <p className="mb-4 text-xs text-muted-foreground">{fmt(data.responses.total)} encuestas</p>
                {(
                  [
                    ["Sugerido", [["Aprobada", data.responses.suggestion.aprobada, "bg-emerald-500"], ["Revisar", data.responses.suggestion.revisar, "bg-amber-400"], ["Anulada", data.responses.suggestion.anulada, "bg-red-500"]]],
                    ["Revisión", [["Aprobadas", data.responses.review.aprobada, "bg-emerald-600"], ["Anuladas", data.responses.review.anulada, "bg-red-600"], ["Pendientes", data.responses.review.pendiente, "bg-gray-300"]]],
                  ] as [string, [string, number, string][]][]
                ).map(([title, parts]) => {
                  const total = Math.max(1, parts.reduce((a, p) => a + p[1], 0));
                  return (
                    <div key={title} className="mb-3">
                      <p className="mb-1 text-xs font-medium text-foreground">{title}</p>
                      <span className="flex h-3 overflow-hidden rounded-full bg-muted">
                        {parts.map(([l, n, c]) => (
                          <span key={l} className={c} style={{ width: `${(100 * n) / total}%` }} title={`${l}: ${fmt(n)}`} />
                        ))}
                      </span>
                      <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                        {parts.map(([l, n]) => (
                          <span key={l}>
                            {l}: <b className="text-foreground">{fmt(n)}</b> ({pct(n, total)}%)
                          </span>
                        ))}
                      </p>
                    </div>
                  );
                })}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
