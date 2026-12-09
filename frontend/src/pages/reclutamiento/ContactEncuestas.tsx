import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ClipboardCheck, ExternalLink } from "lucide-react";
import { Spinner } from "@/components/FormKit";
import { qualityApi, type ContactResponses, type QualitySuggestion, type QuotaState } from "@/services/reclutamiento";
import { OUTCOME, REVIEW, SUGGESTION } from "./qualityUi";

const QUOTA_STATE: Record<QuotaState, { label: string; cls: string }> = {
  cuenta: { label: "Cuenta", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" },
  sobrecuota: { label: "Sobrecuota", cls: "bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300" },
  revision: { label: "En revisión", cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" },
  no_valida: { label: "No válida", cls: "bg-muted text-muted-foreground line-through" },
};

/**
 * Detalle del contacto en cuentas de reclutamiento: las encuestas que hizo (por su cédula), con el estado sugerido
 * por Calidad, la revisión, los criterios que fallan y los segmentos donde entra.
 */
export function ContactEncuestas({ tenantId, slug, recordId, refreshKey }: { tenantId: string; slug: string; recordId: string; refreshKey?: unknown }) {
  const [data, setData] = useState<ContactResponses | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    setError(false);
    qualityApi
      .byContact(tenantId, recordId)
      .then((d) => alive && setData(d))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [tenantId, recordId, refreshKey]);
  if (error) return null;
  const f = data?.filtered;
  const names = new Map((data?.quotas ?? []).map((q) => [q.id, q.name]));
  // Avance de la persona por segmento: cuántas cuentan y cuántas son sobrecuota.
  const bySegment = new Map<string, Record<QuotaState, number>>();
  for (const r of data?.rows ?? []) {
    for (const [id, st] of Object.entries(r.quotas)) {
      const cur = bySegment.get(id) ?? { cuenta: 0, sobrecuota: 0, revision: 0, no_valida: 0 };
      cur[st] += 1;
      bySegment.set(id, cur);
    }
  }
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-5 py-3">
        <ClipboardCheck className="h-4 w-4 text-brand-600" />
        <h3 className="text-sm font-semibold text-foreground">Encuestas realizadas</h3>
        {data?.cedula && <span className="text-xs text-muted-foreground">C.C. {data.cedula}</span>}
        {data?.cedula && data.total > 0 && (
          <Link to={`/${slug}/reclutamiento/encuestas?cedula=${data.cedula}`} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
            Ver en Encuestas <ExternalLink className="h-3 w-3" />
          </Link>
        )}
      </div>
      {!data ? (
        <div className="p-6">
          <Spinner />
        </div>
      ) : !data.cedula ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">El contacto no tiene número de documento: las encuestas se reconocen por la cédula del encuestador.</p>
      ) : data.total === 0 ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">No hay encuestas con la cédula {data.cedula}.</p>
      ) : (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full border border-border px-2.5 py-1 font-medium text-foreground">{data.total.toLocaleString("es-CO")} encuestas</span>
            {f &&
              (["aprobada", "revisar", "anulada"] as QualitySuggestion[]).map((k) => (
                <span key={k} className={`rounded-full px-2.5 py-1 font-medium ${SUGGESTION[k].cls}`}>
                  {SUGGESTION[k].label}: {f.suggestion[k]}
                </span>
              ))}
            {f && (
              <span className="rounded-full border border-border px-2.5 py-1 text-muted-foreground">
                Revisión: {f.review.aprobada} aprobadas · {f.review.anulada} anuladas · {f.review.pendiente} pendientes
              </span>
            )}
          </div>
          {bySegment.size > 0 && (
            <div>
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Segmentos</p>
              <div className="flex flex-wrap gap-1.5">
                {[...bySegment.entries()].map(([id, c]) => (
                  <span key={id} className="rounded-md border border-border px-2 py-1 text-[11px] text-foreground">
                    {names.get(id) ?? "Segmento"}: <b>{c.cuenta}</b> cuentan
                    {c.sobrecuota ? <span className="text-orange-700 dark:text-orange-300"> · {c.sobrecuota} sobrecuota</span> : null}
                    {c.revision ? <span className="text-amber-700 dark:text-amber-300"> · {c.revision} en revisión</span> : null}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Encuesta</th>
                  <th className="px-3 py-2 font-medium">Fecha</th>
                  <th className="px-3 py-2 font-medium">Sugerido</th>
                  <th className="px-3 py-2 font-medium">Revisión</th>
                  <th className="px-3 py-2 font-medium">Criterios</th>
                  <th className="px-3 py-2 font-medium">Segmentos</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => {
                  const failing = data.criteria.filter((k) => ["falla", "alerta"].includes(r.outcomes[k.id]?.outcome ?? ""));
                  return (
                    <tr key={r.id} className="border-t border-border align-top">
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-muted-foreground">{r.source === "hoja" ? `Fila ${r.rowNumber}` : `#${r.sourceKey.slice(0, 8)}`}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-foreground">{r.fecha ?? "—"}</td>
                      <td className="px-3 py-2">{r.suggestion ? <span className={`rounded-full px-2 py-0.5 font-medium ${SUGGESTION[r.suggestion].cls}`}>{SUGGESTION[r.suggestion].label}</span> : "—"}</td>
                      <td className="px-3 py-2">{r.review ? <span className={`rounded-full px-2 py-0.5 font-medium ${REVIEW[r.review.estado].cls}`}>{REVIEW[r.review.estado].label}</span> : <span className="text-muted-foreground">Pendiente</span>}</td>
                      <td className="px-3 py-2">
                        {failing.length === 0 ? (
                          <span className="text-muted-foreground">Sin marcas</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {failing.map((k) => {
                              const o = r.outcomes[k.id];
                              return (
                                <li key={k.id} className="flex items-start gap-1.5" title={o.detail}>
                                  <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${OUTCOME[o.outcome].dot}`} />
                                  <span className="text-foreground">{k.label}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <span className="flex flex-wrap gap-1">
                          {Object.entries(r.quotas).map(([id, st]) => (
                            <span key={id} className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${QUOTA_STATE[st].cls}`} title={QUOTA_STATE[st].label}>
                              {names.get(id) ?? "Segmento"}
                              {st === "sobrecuota" ? " · sobrecuota" : ""}
                            </span>
                          ))}
                          {Object.keys(r.quotas).length === 0 && <span className="text-muted-foreground">—</span>}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.total > data.rows.length && <p className="text-[11px] text-muted-foreground">Se muestran {data.rows.length} de {data.total}. Ver todas en Encuestas.</p>}
        </div>
      )}
    </div>
  );
}
