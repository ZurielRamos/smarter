import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Gauge } from "lucide-react";
import { SCORE_LABELS, scoringApi, type ContactScore as ContactScoreData, type NetworkScore, type ScoreDimension } from "@/services/reclutamiento";
import { LevelBadge, ScoreBar, Sparkline } from "./scoreUi";
import { DIM_HINT } from "./scoreConstants";

const DIMS: ScoreDimension[] = ["calidad", "integridad", "productividad", "cuotas"];

/** Scorecard del encuestador en el proyecto (detalle del contacto en la cuenta reclutadora). */
export function ContactScore({ tenantId, slug, recordId, refreshKey }: { tenantId: string; slug: string; recordId: string; refreshKey?: unknown }) {
  const [data, setData] = useState<ContactScoreData | null>(null);
  useEffect(() => {
    let alive = true;
    scoringApi
      .contact(tenantId, recordId)
      .then((d) => alive && setData(d))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [tenantId, recordId, refreshKey]);
  if (!data?.score) return null;
  const s = data.score;
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center gap-2">
        <Gauge className="h-4 w-4 text-brand-600" />
        <h3 className="text-sm font-semibold text-foreground">Desempeño</h3>
        <LevelBadge level={s.level} />
        <Link to={`/${slug}/reclutamiento/encuestadores`} className="ml-auto text-xs text-brand-700 hover:underline">
          Ver ranking
        </Link>
      </div>
      <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
        <div>
          <p className="text-3xl font-bold text-foreground">{s.general === null ? "—" : Math.round(s.general)}</p>
          <p className="text-[11px] text-muted-foreground">Score general · {s.total} encuestas, {s.valid} válidas en {s.days} días</p>
          <Sparkline values={data.history.map((h) => h.general)} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {DIMS.map((d) => (
            <ScoreBar key={d} label={SCORE_LABELS[d]} value={s[d]} weight={data.weights[d]} hint={DIM_HINT[d]} />
          ))}
        </div>
      </div>
      {s.level === "Datos insuficientes" && <p className="text-[11px] text-muted-foreground">Con menos de 10 encuestas el score se ajusta hacia el promedio del proyecto y no se asigna nivel.</p>}
    </div>
  );
}

/** Score de la red (todos los proyectos de la organización) en el detalle de la persona central. */
export function NetworkScoreCard({ tenantId, recordId }: { tenantId: string; recordId: string }) {
  const [data, setData] = useState<NetworkScore | null>(null);
  useEffect(() => {
    scoringApi
      .network(tenantId, recordId)
      .then(setData)
      .catch(() => setData(null));
  }, [tenantId, recordId]);
  if (!data?.score) return null;
  const s = data.score;
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center gap-2">
        <Gauge className="h-4 w-4 text-brand-600" />
        <h3 className="text-sm font-semibold text-foreground">Score en la red</h3>
        <LevelBadge level={s.level} />
      </div>
      <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
        <div>
          <p className="text-3xl font-bold text-foreground">{s.general === null ? "—" : Math.round(s.general)}</p>
          <p className="text-[11px] text-muted-foreground">
            {s.total} encuestas en {s.projects} {s.projects === 1 ? "proyecto" : "proyectos"}
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {DIMS.map((d) => (
            <ScoreBar key={d} label={SCORE_LABELS[d]} value={s[d]} hint={DIM_HINT[d]} />
          ))}
        </div>
      </div>
      {data.projects.length > 0 && (
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-1 font-medium">Proyecto</th>
              <th className="py-1 font-medium">Nivel</th>
              <th className="py-1 text-right font-medium">General</th>
              <th className="py-1 text-right font-medium">Encuestas</th>
            </tr>
          </thead>
          <tbody>
            {data.projects.map((p) => (
              <tr key={p.projectSlug} className="border-t border-border">
                <td className="py-1.5 text-foreground">{p.projectName}</td>
                <td className="py-1.5">
                  <LevelBadge level={p.level} />
                </td>
                <td className="py-1.5 text-right font-semibold text-foreground">{p.general === null ? "—" : Math.round(p.general)}</td>
                <td className="py-1.5 text-right text-foreground">{p.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
