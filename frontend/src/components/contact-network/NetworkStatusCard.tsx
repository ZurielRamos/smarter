import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Loader2, ShieldAlert, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmModal } from "@/components/ConfirmModal";
import { inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { contactNetworkApi, STATUS_COLOR_CLASS, SURVEY_RATING_CLASS, type PersonNetworkStatus } from "@/services/contactNetwork";

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

export function StatusBadge({ label, color, className = "" }: { label: string | null; color?: string | null; className?: string }) {
  if (!label) return null;
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOR_CLASS[color ?? "gray"] ?? STATUS_COLOR_CLASS.gray} ${className}`}>{label}</span>;
}

/**
 * Detalle de una persona de la base central (organización Research): su estado en la red, cómo se calculó, la
 * calificación en Survey, sus encuestas y el historial; y el estado manual (No contactar, Bloqueado…) con su motivo.
 */
export function NetworkStatusCard({ tenantId, slug, recordId, canEdit }: { tenantId: string; slug: string; recordId: string; canEdit: boolean }) {
  const [data, setData] = useState<PersonNetworkStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"set" | "clear" | null>(null);
  useEffect(() => {
    contactNetworkApi
      .personStatus(tenantId, recordId)
      .then(setData)
      .catch(() => setFailed(true));
  }, [tenantId, recordId]);
  if (failed) return null;
  if (!data) {
    return (
      <div className="flex items-center justify-center rounded-xl border-2 border-brand-300 bg-brand-50/40 p-6 dark:border-brand-800 dark:bg-brand-950/20">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const label = (k: string | null) => data.statuses.find((s) => s.key === k)?.label ?? (k ? [data.status, data.auto].find((s) => s?.key === k)?.label : null) ?? k ?? "—";
  const save = async (statusKey: string | null) => {
    setBusy(true);
    try {
      setData(await contactNetworkApi.setPersonStatus(tenantId, recordId, { statusKey, reason: reason.trim() || undefined }));
      setKey("");
      setReason("");
      toast.success(statusKey ? "Estado guardado" : "Volvió a su estado automático");
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar el estado"));
    } finally {
      setBusy(false);
    }
  };
  const chosen = data.statuses.find((s) => s.key === key);
  return (
    <div className="space-y-4 rounded-xl border-2 border-brand-300 bg-brand-50/40 p-5 dark:border-brand-800 dark:bg-brand-950/20">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-foreground">Estado en la red</h3>
        <StatusBadge label={data.status?.label ?? null} color={data.status?.color} />
        {data.surveyRating && <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${SURVEY_RATING_CLASS[data.surveyRating] ?? ""}`}>Survey: {data.surveyRating}</span>}
        <Link to={`/${slug}/red/estados`} className="ml-auto text-xs text-brand-700 hover:underline">
          Configurar estados
        </Link>
      </div>
      {data.blocks && (
        <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-950/30 dark:text-red-200">
          <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0" /> No se invita a proyectos ni recibe campañas
          {data.surveyRating === "No contactar" && !data.override?.status?.blocks ? " (en Survey está como «No contactar»)" : ""}.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Automático</dt>
          <dd className="font-medium text-foreground">{data.auto?.label ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Manual</dt>
          <dd className="font-medium text-foreground">{data.override?.status?.label ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Encuestas</dt>
          <dd className="font-medium text-foreground">{data.surveys.count.toLocaleString("es-CO")}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Última encuesta</dt>
          <dd className="font-medium text-foreground">{data.surveys.lastAt ? new Date(data.surveys.lastAt).toLocaleDateString("es-CO") : "—"}</dd>
        </div>
      </dl>
      {data.auto?.description && <p className="text-[11px] text-muted-foreground">{data.auto.label}: {data.auto.description}</p>}
      {data.override && (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <p className="text-foreground">
              <b>{data.override.status?.label}</b> {data.override.by ? `por ${data.override.by}` : ""} · {new Date(data.override.at).toLocaleString("es-CO")}
            </p>
            {data.override.reason && <p className="text-muted-foreground">{data.override.reason}</p>}
          </div>
          {canEdit && (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => setConfirm("clear")}>
              <Undo2 className="h-3.5 w-3.5" /> Quitar
            </button>
          )}
        </div>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="block w-48">
            <span className="mb-1 block text-xs font-medium text-foreground">Poner estado manual</span>
            <DropdownSelect value={key} onChange={setKey} options={[{ value: "", label: "Elige un estado" }, ...data.statuses.map((s) => ({ value: s.key, label: `${s.label}${s.blocks ? " (bloquea)" : ""}` }))]} />
          </label>
          <input className={`${inputClass} min-w-[12rem] flex-1`} placeholder="Motivo (opcional)" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className={primaryButton} disabled={busy || !key} onClick={() => setConfirm("set")}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar
          </button>
        </div>
      )}
      {data.history.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Historial ({data.history.length})</summary>
          <ul className="mt-2 space-y-1">
            {data.history.map((h, i) => (
              <li key={i} className="text-muted-foreground">
                {new Date(h.changedAt).toLocaleString("es-CO")} · {h.fromKey ? `${label(h.fromKey)} → ` : ""}
                <b className="text-foreground">{label(h.toKey)}</b> · {h.source === "manual" ? `manual${h.byName ? ` (${h.byName})` : ""}` : "automático"}
                {h.reason ? ` · ${h.reason}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ConfirmModal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          const c = confirm;
          setConfirm(null);
          await save(c === "set" ? key : null);
        }}
        title={confirm === "set" ? `Marcar como «${chosen?.label ?? ""}»` : "Quitar el estado manual"}
        description={
          confirm === "set"
            ? `${chosen?.blocks ? "La persona no se invitará a proyectos ni recibirá campañas. " : ""}El estado manual prevalece sobre el automático hasta que lo quites.`
            : "La persona vuelve a su estado automático."
        }
        confirmLabel={confirm === "set" ? "Guardar" : "Quitar"}
        variant={confirm === "set" && chosen?.blocks ? "danger" : "warning"}
      />
    </div>
  );
}
