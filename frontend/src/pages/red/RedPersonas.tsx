import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { GitMerge, Globe, Info, Loader2, Network, Search, Tags } from "lucide-react";
import { STATUS_COLOR_CLASS, SURVEY_RATING_CLASS } from "@/services/contactNetwork";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { contactNetworkApi, MEMBER_STATUS_LABEL, type MergeReport, type NetworkPeople } from "@/services/contactNetwork";

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

/** Reporte de la organización: personas de la base central, en qué proyectos están y su estado. */
export function RedPersonas() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.id;
  const research = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.features?.research === true;

  const [q, setQ] = useState("");
  const [project, setProject] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<NetworkPeople | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [merge, setMerge] = useState<MergeReport | null>(null);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = async () => {
    if (!tenantId) return;
    try {
      setData(await contactNetworkApi.people(tenantId, { q: q.trim() || undefined, projectTenantId: project || undefined, page }));
      setError(null);
    } catch (e) {
      setError(apiError(e, "No se pudo cargar la red de personas"));
    }
  };

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [tenantId, q, project, page]); // load usa solo estos valores

  useEffect(() => {
    if (!tenantId) return;
    contactNetworkApi.mergeStatus(tenantId).then(setMerge).catch(() => undefined);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [tenantId]);

  const poll = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      if (!tenantId) return;
      const r = await contactNetworkApi.mergeStatus(tenantId).catch(() => null);
      if (!r) return;
      setMerge(r);
      if (r.status !== "running") {
        clearInterval(pollRef.current!);
        pollRef.current = null;
        void load();
        if (r.status === "done") toast.success(`Fusión terminada: ${r.linked ?? 0} contacto(s) ligados`);
        if (r.status === "failed") toast.error(r.error || "La fusión falló");
      }
    }, 1500);
  };

  const startMerge = async () => {
    if (!tenantId) return;
    try {
      setMerge(await contactNetworkApi.startMerge(tenantId));
      poll();
    } catch (e) {
      toast.error(apiError(e, "No se pudo iniciar la fusión"));
    } finally {
      setConfirmMerge(false);
    }
  };

  const projectOptions = useMemo(
    () => [{ value: "", label: "Todos los proyectos" }, ...(data?.projects ?? []).map((p) => ({ value: p.projectTenantId, label: p.projectName }))],
    [data?.projects],
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Network className="h-4 w-4 text-muted-foreground" /> Red de personas
          </h1>
          <p className="text-xs text-muted-foreground">La base central de encuestadores y en qué proyectos participa cada uno</p>
        </div>
        {research && (
          <Link to={`/${slug}/red/estados`} className={`${secondaryButton} ml-auto`}>
            <Tags className="h-3.5 w-3.5" /> Estados
          </Link>
        )}
        <Link to={`/${slug}/red/portal`} className={`${secondaryButton} ${research ? "" : "ml-auto"}`}>
          <Globe className="h-3.5 w-3.5" /> Portal de la organización
        </Link>
        <button type="button" className={secondaryButton} onClick={() => setConfirmMerge(true)} disabled={merge?.status === "running"}>
          {merge?.status === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
          Fusionar por cédula
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-5 p-5">
          <div className="flex gap-3 rounded-xl border border-border bg-muted/40 p-4">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
            <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
              <p>
                Cada persona existe una sola vez aquí, identificada por su cédula. Cuando un contacto con cédula entra a un proyecto de esta organización, se liga a su persona de la base central (o se crea) y queda registrado en ese proyecto.
              </p>
              <p>
                Los datos personales se editan en cualquier cuenta y se copian a las demás. Lo del proyecto (estado, contrato, documentos) es propio de cada proyecto.
              </p>
            </div>
          </div>

          {merge && merge.status !== "idle" && <MergeSummary report={merge} />}

          {data && data.projects.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.projects.map((p) => (
                <button
                  key={p.projectTenantId}
                  type="button"
                  onClick={() => {
                    setProject(project === p.projectTenantId ? "" : p.projectTenantId);
                    setPage(1);
                  }}
                  className={`rounded-xl border p-4 text-left transition-colors ${project === p.projectTenantId ? "border-brand-600 bg-brand-50 dark:bg-brand-700/25" : "border-border bg-card hover:bg-muted"}`}
                >
                  <p className="truncate text-sm font-medium text-foreground">{p.projectName}</p>
                  <p className="mt-1 text-2xl font-semibold text-foreground">{p.people}</p>
                  <p className="text-[11px] text-muted-foreground">persona(s) · {p.signed} con contrato firmado</p>
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                className={`${inputClass} pl-8`}
                placeholder="Buscar por nombre, cédula o teléfono"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <div className="sm:w-64">
              <DropdownSelect
                value={project}
                onChange={(v) => {
                  setProject(v);
                  setPage(1);
                }}
                options={projectOptions}
              />
            </div>
          </div>

          {error ? (
            <p className="text-sm text-red-600">{error}</p>
          ) : !data ? (
            <Spinner />
          ) : data.people.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              {q || project ? "Nadie coincide con la búsqueda." : "Aún no hay personas en proyectos. Usa «Fusionar por cédula» para ligar los contactos que ya tienen los proyectos."}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Persona</th>
                    <th className="px-3 py-2">Cédula</th>
                    <th className="px-3 py-2">Contacto</th>
                    <th className="px-3 py-2">Proyectos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.people.map((p) => (
                    <tr key={p.id} className="align-top">
                      <td className="px-3 py-2">
                        <Link to={`/${slug}/clients/${p.id}`} className="font-medium text-foreground hover:underline">
                          {p.name || "Sin nombre"}
                        </Link>
                        {p.city && <p className="text-[11px] text-muted-foreground">{p.city}</p>}
                        {(p.networkStatus || p.surveyRating) && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {p.networkStatus && <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${p.networkBlocked ? STATUS_COLOR_CLASS.red : STATUS_COLOR_CLASS.gray}`}>{p.networkStatus}</span>}
                            {p.surveyRating && p.surveyRating !== "Normal" && <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${SURVEY_RATING_CLASS[p.surveyRating] ?? ""}`}>Survey: {p.surveyRating}</span>}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-foreground">{p.documentNumber}</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {p.phone && <p>{p.phone}</p>}
                        {p.email && <p className="truncate">{p.email}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {p.projects.map((m) => (
                            <span key={m.projectTenantId} className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-foreground" title={`Desde ${new Date(m.joinedAt).toLocaleDateString()}`}>
                              {m.projectName} · {MEMBER_STATUS_LABEL[m.status] ?? m.status}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center justify-between border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                <span>{data.total} persona(s)</span>
                <div className="flex gap-2">
                  <button type="button" className={secondaryButton} disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Anterior
                  </button>
                  <span className="self-center">
                    {page} / {pages}
                  </span>
                  <button type="button" className={secondaryButton} disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    Siguiente
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmMerge}
        onClose={() => setConfirmMerge(false)}
        onConfirm={startMerge}
        title="Fusionar contactos por cédula"
        description="Se revisan los contactos de todos los proyectos de esta organización. Los que tienen cédula se ligan a su persona de la base central (se crea si no existe) y quedan registrados en su proyecto. Los datos personales vacíos se completan entre cuentas; no se borra nada. Los contactos sin cédula quedan como están."
        confirmLabel="Fusionar"
        variant="warning"
      />
    </div>
  );
}

function MergeSummary({ report }: { report: MergeReport }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 text-xs">
      <p className="mb-2 flex items-center gap-2 font-medium text-foreground">
        {report.status === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {report.status === "running" ? "Fusionando contactos…" : report.status === "done" ? "Última fusión" : "La última fusión falló"}
        {report.finishedAt && <span className="font-normal text-muted-foreground">· {new Date(report.finishedAt).toLocaleString()}</span>}
      </p>
      {report.status === "failed" ? (
        <p className="text-red-600">{report.error}</p>
      ) : (
        <p className="text-muted-foreground">
          {report.projects ?? 0} proyecto(s) · {report.contacts ?? 0} contacto(s) con cédula revisados · <b className="text-foreground">{report.linked ?? 0}</b> ligados ·{" "}
          {report.mastersCreated ?? 0} personas nuevas en la base central · {report.withoutDocument ?? 0} sin cédula
        </p>
      )}
      {!!report.duplicates?.length && (
        <p className="mt-2 text-amber-700 dark:text-amber-300">
          {report.duplicates.length} cédula(s) repetidas dentro de un mismo proyecto: todos esos contactos quedaron ligados a la misma persona. Conviene fusionarlos en ese proyecto.
        </p>
      )}
    </div>
  );
}
