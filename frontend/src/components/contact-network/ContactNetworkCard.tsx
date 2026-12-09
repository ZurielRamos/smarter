import { useEffect, useState } from "react";
import { Network } from "lucide-react";
import { contactNetworkApi, MEMBER_STATUS_LABEL, STATUS_COLOR_CLASS, SURVEY_RATING_CLASS, type RecordNetwork } from "@/services/contactNetwork";

/** Tarjeta del detalle de contacto: base central de la organización y proyectos de la persona. */
export function ContactNetworkCard({ tenantId, recordId, refreshKey }: { tenantId: string; recordId: string; refreshKey?: unknown }) {
  const [data, setData] = useState<RecordNetwork | null>(null);

  useEffect(() => {
    let alive = true;
    contactNetworkApi
      .record(tenantId, recordId)
      .then((d) => alive && setData(d))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [tenantId, recordId, refreshKey]);

  // Solo aplica a organizaciones y a cuentas proyecto de una organización.
  if (!data || (data.role === "project" && !data.organizationLinked) || (data.role === "organization" && data.memberships.length === 0)) return null;

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
        <Network className="h-4 w-4 text-muted-foreground" />
        {data.role === "organization" ? "Proyectos de la persona" : "Base central"}
      </h3>
      {data.role === "project" && !data.master && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Este contacto aún no está en la base central. Se liga solo cuando tiene cédula o correo: escribe uno de los dos y en unos segundos aparecerá aquí.
        </p>
      )}
      {data.role === "project" && data.master?.status && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {data.master.status.label && <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_COLOR_CLASS[data.master.status.color] ?? STATUS_COLOR_CLASS.gray}`}>{data.master.status.label}</span>}
          {data.master.status.surveyRating && <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${SURVEY_RATING_CLASS[data.master.status.surveyRating] ?? ""}`}>Survey: {data.master.status.surveyRating}</span>}
          {data.master.status.blocks && <span className="text-[11px] font-medium text-red-700 dark:text-red-300">No se invita ni recibe campañas</span>}
        </div>
      )}
      {data.role === "project" && data.master && (
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          Es la misma persona de la base central de <b className="text-foreground">{data.master.organization?.name ?? "la organización"}</b> {data.master.documentNumber ? `(cédula ${data.master.documentNumber})` : ""}. Si cambias sus datos personales aquí, se actualizan también en la base central y en los demás proyectos donde participa.
        </p>
      )}
      {data.memberships.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {data.memberships.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm text-foreground">{m.projectName}</p>
                <p className="text-[11px] text-muted-foreground">Desde {new Date(m.joinedAt).toLocaleDateString()}</p>
              </div>
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">{MEMBER_STATUS_LABEL[m.status] ?? m.status}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
