import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Activity, Briefcase, ShieldOff, UserCheck, Users } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import headerBg from "@/assets/header-background.jpg";
import { api } from "@/services/api";
import { Spinner } from "@/components/FormKit";
import { useAuth } from "@/context/AuthContext";
import { LevelBadge } from "../reclutamiento/scoreUi";

interface CentralDashboardData {
  people: { total: number; with_doc: number; with_phone: number; with_email: number; in_survey: number; contracted: number; blocked: number; new30: number };
  statuses: { key: string; label: string; color: string; blocks: boolean; people: number }[];
  pendingStatus: number;
  ratings: Record<string, number>;
  levels: Record<string, number>;
  regions: { region: string; n: number; active: number }[];
  newByMonth: { month: string; n: number }[];
  projects: {
    id: string;
    tenantId: string;
    name: string;
    slug: string;
    closed: boolean;
    members: number;
    contracted: number;
    responses: number;
    valid: number;
    last7: number;
    surveyors7: number;
    goal: number;
    lastAt: string | null;
  }[];
  weekly: { week: string; surveys: number; surveyors: number }[];
}

interface SurveyProjectsSummary {
  active: number;
  inSmarter: number;
  projects: { id: number; nombre: string; cliente: string | null; smarter: string | null }[];
}

/** Anillo de progreso para el header (fondo oscuro). */
function Ring({ value, total, size = 64 }: { value: number; total: number; size?: number }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const p = total > 0 ? Math.min(1, value / total) : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth={7} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="#10b981"
        strokeWidth={7}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - p)}
        style={{ transition: "stroke-dashoffset 700ms ease-out" }}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" transform={`rotate(90 ${size / 2} ${size / 2})`} className="fill-white text-sm font-bold">
        {Math.round(p * 100)}%
      </text>
    </svg>
  );
}

interface AgentsReport {
  days: number;
  agents: {
    agentId: string | null;
    name: string | null;
    assigned: number;
    registered: number;
    contracted: number;
    contractedPeriod: number;
    answered: number;
    medianMinutes: number | null;
    within1h: number;
    pending: number;
    pendingOver24: number;
    oldestPending: string | null;
  }[];
  totals: { contractedPeriod: number; answered: number; within1h: number; pending: number; pendingOver24: number };
}

/** Minutos a texto corto: 12 min, 3 h 20 min, 2 d 4 h. */
const duration = (min: number) => {
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const h = Math.floor((min % 1440) / 60);
  return `${Math.floor(min / 1440)} d${h ? ` ${h} h` : ""}`;
};
const speedClass = (min: number | null) =>
  min == null ? "text-muted-foreground" : min <= 15 ? "text-emerald-600 dark:text-emerald-400" : min <= 60 ? "text-amber-600 dark:text-amber-400" : "text-red-600 dark:text-red-400";

/** Reporte de agentes: a quién reclutaron, qué tan rápido responden y qué tienen sin responder. */
function AgentsSection({ tenantId }: { tenantId: string }) {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<AgentsReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    api
      .get<AgentsReport>(`/contact-network/${tenantId}/dashboard/agents`, { params: { days } })
      .then(({ data: d }) => setReport(d))
      .catch(() => setFailed(true));
  }, [tenantId, days]);
  const t = report?.totals;
  return (
    <Section
      title="Agentes"
      hint="Reclutamiento, tiempo de respuesta y mensajes sin responder en la central y sus proyectos"
      className="lg:col-span-2"
      action={
        <span className="inline-flex rounded-lg border border-border p-0.5 text-xs">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" onClick={() => setDays(d)} className={`rounded-md px-2.5 py-1 ${days === d ? "bg-brand-600 text-white" : "text-muted-foreground hover:text-foreground"}`}>
              {d} días
            </button>
          ))}
        </span>
      }
    >
      {failed ? (
        <p className="py-4 text-center text-sm text-muted-foreground">No se pudo cargar el reporte de agentes.</p>
      ) : !report || !t ? (
        <Spinner />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: `Contratos en ${report.days} días`, value: fmt(t.contractedPeriod), warn: false },
              { label: "Respuestas manuales", value: fmt(t.answered), warn: false },
              { label: "Respondidas en menos de 1 h", value: `${pct(t.within1h, t.answered)}%`, warn: t.answered > 0 && pct(t.within1h, t.answered) < 70 },
              { label: "Sin responder", value: fmt(t.pending), hint: t.pendingOver24 ? `${fmt(t.pendingOver24)} de más de 24 h` : undefined, warn: t.pendingOver24 > 0 },
            ].map((k) => (
              <div key={k.label} className={`rounded-xl border p-3 ${k.warn ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30" : "border-border bg-muted/30"}`}>
                <p className="text-xs text-muted-foreground">{k.label}</p>
                <p className="mt-0.5 text-xl font-bold text-foreground">{k.value}</p>
                {"hint" in k && k.hint && <p className="text-[11px] text-red-600 dark:text-red-400">{k.hint}</p>}
              </div>
            ))}
          </div>
          {report.agents.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Sin actividad de agentes en el período.</p>
          ) : (
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2 pl-3 font-medium">Agente</th>
                    <th className="px-2 py-2 text-right font-medium" title="Personas de los proyectos asignadas al agente">Asignados</th>
                    <th className="px-2 py-2 text-right font-medium" title="Se registraron en Survey">Registrados</th>
                    <th className="px-2 py-2 text-right font-medium" title="Firmaron contrato (total)">Con contrato</th>
                    <th className="px-2 py-2 text-right font-medium" title="Firmaron contrato en el período">En {report.days} días</th>
                    <th className="px-2 py-2 text-right font-medium" title="Mediana desde que el contacto escribe hasta la respuesta manual del agente (horas corridas)">Respuesta</th>
                    <th className="px-2 py-2 text-right font-medium" title="Respuestas en menos de 1 hora">&lt; 1 h</th>
                    <th className="px-3 py-2 text-right font-medium" title="Conversaciones abiertas cuyo último mensaje es del contacto">Sin responder</th>
                  </tr>
                </thead>
                <tbody>
                  {report.agents.map((a) => (
                    <tr key={a.agentId ?? "none"} className="border-t border-border">
                      <td className="py-2 pl-3 font-medium text-foreground">{a.name ?? <span className="italic text-muted-foreground">Sin asignar</span>}</td>
                      <td className="px-2 py-2 text-right text-foreground">{a.assigned ? fmt(a.assigned) : "—"}</td>
                      <td className="px-2 py-2 text-right text-foreground">
                        {a.assigned ? (
                          <>
                            {fmt(a.registered)} <span className="text-xs text-muted-foreground">{pct(a.registered, a.assigned)}%</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-2 py-2 text-right text-foreground">
                        {a.assigned ? (
                          <>
                            {fmt(a.contracted)} <span className="text-xs text-muted-foreground">{pct(a.contracted, a.assigned)}%</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-semibold text-foreground">{a.contractedPeriod ? fmt(a.contractedPeriod) : "—"}</td>
                      <td className={`px-2 py-2 text-right font-semibold ${speedClass(a.medianMinutes)}`}>{a.medianMinutes == null ? "—" : duration(a.medianMinutes)}</td>
                      <td className="px-2 py-2 text-right text-foreground">{a.answered ? `${pct(a.within1h, a.answered)}%` : "—"}</td>
                      <td className="px-3 py-2 text-right">
                        {a.pending ? (
                          <span className="text-red-600 dark:text-red-400" title={a.oldestPending ? `El más antiguo espera desde ${new Date(a.oldestPending).toLocaleString("es-CO")}` : undefined}>
                            <b>{fmt(a.pending)}</b>
                            {a.oldestPending && <span className="ml-1 text-xs">· {duration(Math.max(0, Math.round((Date.now() - new Date(a.oldestPending).getTime()) / 60000)))}</span>}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">
            Respuesta: mediana desde el primer mensaje del contacto hasta la respuesta manual (sin bots ni campañas), en horas corridas. Sin responder: conversaciones abiertas de los últimos 30 días; la cifra pequeña es la espera más larga.
          </p>
        </>
      )}
    </Section>
  );
}

const fmt = (n: number) => n.toLocaleString("es-CO");
const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((100 * a) / b)) : 0);
const HEX: Record<string, string> = {
  gray: "#9ca3af",
  blue: "#3b82f6",
  indigo: "#6366f1",
  violet: "#8b5cf6",
  green: "#10b981",
  amber: "#f59e0b",
  orange: "#f97316",
  red: "#ef4444",
  black: "#111827",
};
const RATINGS: [string, string, string][] = [
  ["2", "Recomendado", "bg-emerald-500"],
  ["1", "Normal", "bg-blue-500"],
  ["0", "Malo", "bg-amber-500"],
  ["3", "No contactar", "bg-gray-900 dark:bg-gray-200"],
];
const LEVELS = ["A · Excelente", "B · Bueno", "C · Aceptable", "D · En mejora", "E · Crítico", "Datos insuficientes"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const shortDate = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;

function Section({ title, hint, action, children, className = "" }: { title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-border bg-card p-5 ${className}`}>
      <div className="mb-1 flex items-center gap-2">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {hint && <p className="mb-4 text-xs text-muted-foreground">{hint}</p>}
      {children}
    </section>
  );
}

function Bars({ rows, total }: { rows: { label: React.ReactNode; n: number; color?: string; key: string }[]; total: number }) {
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[9rem_1fr_4.5rem] items-center gap-3 text-sm">
          <span className="truncate text-foreground">{r.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-muted">
            <span className="block h-full rounded-full" style={{ width: `${pct(r.n, Math.max(1, total))}%`, background: r.color ?? "#6366f1" }} />
          </span>
          <span className="text-right">
            <b className="text-foreground">{fmt(r.n)}</b> <span className="text-muted-foreground">{pct(r.n, total)}%</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Panel de la cuenta central (organización Research): la red de personas y sus proyectos de reclutamiento. */
export function CentralDashboard({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const { slug } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<CentralDashboardData | null>(null);
  const [failed, setFailed] = useState(false);
  const [surveyProjects, setSurveyProjects] = useState<SurveyProjectsSummary | null>(null);
  useEffect(() => {
    // Solo responde si la organización sincroniza con Survey (y el usuario es admin); si no, la tarjeta usa los datos de Smarter.
    api
      .get<SurveyProjectsSummary>(`/survey-sync/${tenantId}/projects-summary`)
      .then(({ data: d }) => setSurveyProjects(d))
      .catch(() => setSurveyProjects(null));
  }, [tenantId]);
  useEffect(() => {
    api
      .get<CentralDashboardData>(`/contact-network/${tenantId}/dashboard`)
      .then(({ data: d }) => setData(d))
      .catch(() => setFailed(true));
  }, [tenantId]);
  const myTenants = new Set(user?.tenantRoles.map((tr) => tr.tenantId) ?? []);
  const p = data?.people;
  const active = data?.statuses.find((s) => s.key === "activo")?.people ?? 0;
  const activeProjects = data?.projects.filter((x) => x.last7 > 0).length ?? 0;
  const cards = [
    { label: "Personas en la red", value: p ? fmt(p.total) : "—", hint: p ? `${fmt(p.new30)} nuevas en 30 días` : "", icon: Users },
    { label: "Activas", value: data ? fmt(active) : "—", hint: p ? `${pct(active, p.total)}% de la red · encuestas en 60 días` : "", icon: Activity },
    { label: "Con contrato", value: p ? fmt(p.contracted) : "—", hint: p ? `${fmt(p.in_survey)} registradas en Survey` : "", icon: UserCheck },
  ];
  const missing = surveyProjects?.projects.filter((x) => !x.smarter) ?? [];
  const ratingTotal = data ? Object.values(data.ratings).reduce((a, n) => a + n, 0) : 0;
  const levelTotal = data ? Object.values(data.levels).reduce((a, n) => a + n, 0) : 0;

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
          {surveyProjects ? (
            <div
              className="relative flex items-center justify-between gap-3 overflow-hidden rounded-xl border border-white/15 p-5"
              style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.04) 100%)", backdropFilter: "blur(20px)" }}
              title={missing.length ? `Activos en Survey sin Smarter: ${missing.map((x) => x.nombre).join(", ")}` : undefined}
            >
              <div>
                <p className="text-sm text-brand-300">Proyectos activos en Smarter</p>
                <p className="mt-1 text-3xl font-bold text-white">
                  {fmt(surveyProjects.inSmarter)}
                  <span className="text-lg font-semibold text-white/60"> / {fmt(surveyProjects.active)}</span>
                </p>
                <p className="mt-1 text-sm text-white/75">{data ? `${fmt(activeProjects)} en campo esta semana` : "activos en Survey"}</p>
              </div>
              <Ring value={surveyProjects.inSmarter} total={surveyProjects.active} />
            </div>
          ) : (
            <div
              className="relative flex items-center justify-between overflow-hidden rounded-xl border border-white/15 p-5"
              style={{ background: "linear-gradient(135deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.04) 100%)", backdropFilter: "blur(20px)" }}
            >
              <div>
                <p className="text-sm text-brand-300">Proyectos en campo</p>
                <p className="mt-1 text-3xl font-bold text-white">{data ? fmt(activeProjects) : "—"}</p>
                <p className="mt-1 text-sm text-white/75">{data ? `${fmt(data.projects.length)} proyectos en total` : ""}</p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-700">
                <Briefcase className="h-5 w-5 text-brand-300" />
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-6">
        {failed ? (
          <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">No se pudo cargar el panel.</p>
        ) : !data || !p ? (
          <Spinner />
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="Estado de la red" hint="Personas por estado" action={<Link to={`/${slug}/red/estados`} className="text-xs text-brand-700 hover:underline">Configurar estados</Link>}>
              <Bars
                total={p.total}
                rows={[
                  ...data.statuses.map((s) => ({ key: s.key, label: <span className="inline-flex items-center gap-1">{s.label}{s.blocks && <ShieldOff className="h-3 w-3 text-red-500" />}</span>, n: s.people, color: HEX[s.color] ?? HEX.gray })),
                  ...(data.pendingStatus ? [{ key: "__pending", label: "Sin calcular", n: data.pendingStatus, color: "#d1d5db" }] : []),
                ]}
              />
              <p className="mt-3 text-xs text-muted-foreground">
                {fmt(p.blocked)} personas bloqueadas (no se invitan ni reciben campañas)
              </p>
            </Section>

            <Section title="Encuestas en la red" hint={`Encuestas y encuestadores por semana, últimas ${data.weekly.length} (todos los proyectos)`}>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={data.weekly} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="week" tickFormatter={shortDate} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="s" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis yAxisId="p" orientation="right" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip labelFormatter={(d: string) => `Semana del ${d}`} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar yAxisId="s" dataKey="surveys" name="Encuestas" fill="#10b981" radius={[4, 4, 0, 0]} />
                  <Bar yAxisId="p" dataKey="surveyors" name="Encuestadores" fill="#6366f1" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </Section>

            <Section
              title="Proyectos"
              hint="Avance y actividad de cada proyecto de la organización"
              className="lg:col-span-2"
            >
              {data.projects.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">La organización aún no tiene proyectos con cuenta en Smarter.</p>
              ) : (
                <div className="overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted text-left text-muted-foreground">
                      <tr>
                        <th className="py-2 pl-3 font-medium">Proyecto</th>
                        <th className="px-2 py-2 font-medium">Avance (válidas / meta)</th>
                        <th className="px-2 py-2 text-right font-medium">Encuestas</th>
                        <th className="px-2 py-2 text-right font-medium">Últimos 7 días</th>
                        <th className="px-2 py-2 text-right font-medium">Encuestadores 7 días</th>
                        <th className="px-2 py-2 text-right font-medium">Personas</th>
                        <th className="px-2 py-2 text-right font-medium">Con contrato</th>
                        <th className="px-3 py-2 text-right font-medium">Última encuesta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.projects.map((x) => (
                        <tr key={x.id} className="border-t border-border">
                          <td className="py-2 pl-3">
                            {myTenants.has(x.tenantId) ? (
                              <Link to={`/${x.slug}`} className="font-medium text-foreground hover:underline">
                                {x.name}
                              </Link>
                            ) : (
                              <span className="font-medium text-foreground">{x.name}</span>
                            )}
                            {x.closed && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">Campo cerrado</span>}
                          </td>
                          <td className="w-56 px-2 py-2">
                            {x.goal > 0 ? (
                              <span className="flex items-center gap-2">
                                <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                                  <span className={`block h-full ${x.valid >= x.goal ? "bg-emerald-500" : "bg-brand-500"}`} style={{ width: `${pct(x.valid, x.goal)}%` }} />
                                </span>
                                <span className="w-24 text-right text-foreground">
                                  {fmt(x.valid)} / {fmt(x.goal)}
                                </span>
                              </span>
                            ) : (
                              <span className="text-muted-foreground">{fmt(x.valid)} válidas · sin meta</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right text-foreground">{fmt(x.responses)}</td>
                          <td className="px-2 py-2 text-right text-foreground">{x.last7 ? fmt(x.last7) : "—"}</td>
                          <td className="px-2 py-2 text-right text-foreground">{x.surveyors7 ? fmt(x.surveyors7) : "—"}</td>
                          <td className="px-2 py-2 text-right text-foreground">{fmt(x.members)}</td>
                          <td className="px-2 py-2 text-right text-foreground">{fmt(x.contracted)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{x.lastAt ? new Date(x.lastAt).toLocaleDateString("es-CO") : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {missing.length > 0 && (
                <div className="mt-4 border-t border-border pt-3">
                  <p className="mb-2 text-xs font-medium text-foreground">
                    Activos en Survey que aún no están en Smarter ({fmt(missing.length)})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {missing.map((x) => (
                      <span key={x.id} className="rounded-full bg-muted px-2.5 py-1 text-xs text-foreground" title={x.cliente ?? undefined}>
                        {x.nombre}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </Section>

            <AgentsSection tenantId={tenantId} />

            <Section title="Nivel de red" hint={`${fmt(levelTotal)} encuestadores con score (todas sus encuestas en la red)`}>
              <Bars total={levelTotal} rows={LEVELS.map((l) => ({ key: l, label: <LevelBadge level={l} />, n: data.levels[l] ?? 0 }))} />
            </Section>

            <Section title="Calificación en Survey" hint={`${fmt(ratingTotal)} personas de Survey · sin calificación cuenta como Normal`}>
              {RATINGS.map(([k, l, c]) => {
                const n = data.ratings[k] ?? 0;
                return (
                  <div key={k} className="mb-2 grid grid-cols-[9rem_1fr_4.5rem] items-center gap-3 text-sm">
                    <span className="text-foreground">{l}</span>
                    <span className="h-2 overflow-hidden rounded-full bg-muted">
                      <span className={`block h-full rounded-full ${c}`} style={{ width: `${pct(n, Math.max(1, ratingTotal))}%` }} />
                    </span>
                    <span className="text-right">
                      <b className="text-foreground">{fmt(n)}</b> <span className="text-muted-foreground">{pct(n, ratingTotal)}%</span>
                    </span>
                  </div>
                );
              })}
            </Section>

            <Section title="Datos de contacto" hint="Qué tan completa está la red para contactar y vincular personas">
              <Bars
                total={p.total}
                rows={[
                  { key: "doc", label: "Con cédula", n: p.with_doc, color: "#6366f1" },
                  { key: "phone", label: "Con teléfono", n: p.with_phone, color: "#10b981" },
                  { key: "email", label: "Con email", n: p.with_email, color: "#0ea5e9" },
                  { key: "survey", label: "Registradas en Survey", n: p.in_survey, color: "#8b5cf6" },
                ]}
              />
            </Section>

            <Section title="Personas nuevas por mes" hint="Últimos 6 meses">
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={data.newByMonth} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="month" tickFormatter={(m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(2, 4)}`} tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip formatter={(v: number) => [fmt(v), "Personas"]} />
                  <Bar dataKey="n" fill="#6366f1" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </Section>

            <Section title="Personas por departamento" hint="Los 12 con más personas · en verde las activas" className="lg:col-span-2">
              {data.regions.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">Las personas no tienen departamento registrado.</p>
              ) : (
                <ul className="grid grid-cols-1 gap-x-8 gap-y-2 md:grid-cols-2">
                  {data.regions.map((r) => (
                    <li key={r.region} className="grid grid-cols-[10rem_1fr_6rem] items-center gap-3 text-sm">
                      <span className="truncate text-foreground">{r.region}</span>
                      <span className="relative h-2 overflow-hidden rounded-full bg-muted">
                        <span className="absolute inset-y-0 left-0 rounded-full bg-brand-300" style={{ width: `${pct(r.n, data.regions[0].n)}%` }} />
                        <span className="absolute inset-y-0 left-0 rounded-full bg-emerald-500" style={{ width: `${pct(r.active, data.regions[0].n)}%` }} />
                      </span>
                      <span className="text-right">
                        <b className="text-foreground">{fmt(r.n)}</b> <span className="text-emerald-700 dark:text-emerald-400">· {fmt(r.active)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}
