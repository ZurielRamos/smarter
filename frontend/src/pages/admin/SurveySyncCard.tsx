import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, DownloadCloud } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { ConfirmModal } from "@/components/ConfirmModal";
import type { TenantFeatures } from "@/context/AuthContext";

interface SyncStatus {
  linked?: { clients: number; people: number };
  globalEnabled: boolean;
  active: boolean;
  backfilling: boolean;
  outbox: { pending: number; failed: number; sent: number };
  openConflicts: number;
  lastPullAt: string | null;
  lastPullError: string | null;
}

interface Props {
  tenantId: string;
  features: TenantFeatures | null;
  onFeaturesChange: (features: TenantFeatures) => void;
}

const apiMessage = (err: unknown, fallback: string) =>
  (err as { response?: { data?: { message?: string } } })?.response?.data?.message || fallback;

/**
 * Marcador «Sincronizar con Survey» de una cuenta organización y estado de la sincronización.
 * El interruptor global (SURVEY_SYNC_ENABLED) y la conexión se configuran en el servidor.
 */
export function SurveySyncCard({ tenantId, features, onFeaturesChange }: Props) {
  const enabled = features?.surveySync === true;
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState<"reconcile" | "backfill" | null>(null);
  const [confirmBackfill, setConfirmBackfill] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const { data } = await api.get<SyncStatus>(`/survey-sync/${tenantId}/status`);
      setStatus(data);
    } catch {
      setStatus(null);
    }
  }, [tenantId]);

  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      return;
    }
    loadStatus();
    const timer = setInterval(loadStatus, 15000);
    return () => clearInterval(timer);
  }, [enabled, loadStatus]);

  const toggle = async () => {
    setSaving(true);
    try {
      const { data } = await api.patch<{ features: TenantFeatures }>(`/tenants/${tenantId}/features`, { surveySync: !enabled });
      onFeaturesChange(data.features);
      toast.success(!enabled ? "Sincronización con Survey activada" : "Sincronización con Survey desactivada");
    } catch (err) {
      toast.error(apiMessage(err, "No se pudo actualizar la sincronización"));
    } finally {
      setSaving(false);
    }
  };

  const reconcile = async () => {
    setBusy("reconcile");
    try {
      const { data } = await api.post<{ enqueued: number }>(`/survey-sync/${tenantId}/reconcile`);
      toast.success(data.enqueued ? `${data.enqueued} cliente(s) en cola para enviar` : "Todo está al día");
      loadStatus();
    } catch (err) {
      toast.error(apiMessage(err, "No se pudo reconciliar"));
    } finally {
      setBusy(null);
    }
  };

  const backfill = async () => {
    setBusy("backfill");
    try {
      const { data } = await api.post<{ started: boolean }>(`/survey-sync/${tenantId}/backfill`);
      toast.success(data.started ? "Primera carga iniciada" : "La primera carga ya está en curso");
      loadStatus();
    } catch (err) {
      toast.error(apiMessage(err, "No se pudo iniciar la primera carga"));
    } finally {
      setBusy(null);
      setConfirmBackfill(false);
    }
  };

  return (
    <div className="mt-3">
      <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/50">
        <div className="min-w-0 pr-2">
          <p className="text-sm font-medium text-foreground">Sincronizar con Survey</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Los clientes (empresas de tipo cliente) de esta cuenta se mantienen iguales en Survey. Solo una cuenta puede hacerlo.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Sincronizar con Survey"
          disabled={saving}
          onClick={toggle}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 disabled:opacity-60 ${
            enabled ? "bg-brand-600" : "bg-gray-300 dark:bg-gray-600"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-card transition-transform shadow-sm ${
              enabled ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>

      {enabled && (
        <div className="mt-2 p-3 rounded-lg border border-border text-xs text-muted-foreground space-y-2">
          {!status ? (
            <p>Cargando estado…</p>
          ) : (
            <>
              {!status.globalEnabled && (
                <p className="text-amber-600">
                  El servidor tiene la sincronización apagada (SURVEY_SYNC_ENABLED). El marcador está activo, pero no se envía ni se recibe nada.
                </p>
              )}
              {status.linked && (
                <p>
                  Vinculados con Survey: <b className="text-foreground">{status.linked.clients}</b> cliente(s) en Empresas ·{" "}
                  <b className="text-foreground">{status.linked.people}</b> encuestador(es) en Contactos
                </p>
              )}
              <p>
                En cola: <b className="text-foreground">{status.outbox.pending}</b> · Fallidos:{" "}
                <b className={status.outbox.failed ? "text-red-600" : "text-foreground"}>{status.outbox.failed}</b> · Conflictos sin revisar:{" "}
                <b className={status.openConflicts ? "text-amber-600" : "text-foreground"}>{status.openConflicts}</b>
              </p>
              <p>
                Última lectura de Survey: {status.lastPullAt ? new Date(status.lastPullAt).toLocaleString() : "nunca"}
                {status.lastPullError && <span className="text-red-600"> · {status.lastPullError}</span>}
              </p>
              {status.backfilling && <p className="text-foreground">Primera carga en curso…</p>}
            </>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={reconcile}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border text-foreground hover:bg-muted disabled:opacity-60"
            >
              {busy === "reconcile" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Enviar diferencias
            </button>
            <button
              type="button"
              onClick={() => setConfirmBackfill(true)}
              disabled={busy !== null || status?.backfilling}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border text-foreground hover:bg-muted disabled:opacity-60"
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              Primera carga
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmBackfill}
        onClose={() => setConfirmBackfill(false)}
        onConfirm={backfill}
        title="Primera carga desde Survey"
        description="Se leen de nuevo desde el principio todos los clientes y encuestadores de Survey. Los clientes se vinculan por NIT (o nombre) con las empresas de tipo cliente y los que falten se crean. Los encuestadores se vinculan por cédula (o correo, si no tienen cédula) con los contactos de esta cuenta y los que falten se crean. Después se envían a Survey las empresas cliente que allí no existan. Con miles de encuestadores puede tardar varios minutos."
        confirmLabel="Iniciar"
        variant="warning"
        loading={busy === "backfill"}
      />
    </div>
  );
}
