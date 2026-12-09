import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Ban, Loader2, Lock, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { StatusBadge } from "@/components/contact-network/NetworkStatusCard";
import { contactNetworkApi, type NetworkStatusDef, type NetworkStatusList } from "@/services/contactNetwork";

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};
const COLOR_LABEL: Record<string, string> = {
  gray: "Gris",
  blue: "Azul",
  indigo: "Índigo",
  violet: "Violeta",
  green: "Verde",
  amber: "Ámbar",
  orange: "Naranja",
  red: "Rojo",
  black: "Negro",
};

/**
 * Estados de las personas de la base central (organización Research): los automáticos (regla fija; nombre y color
 * editables) y los manuales de la organización. Un estado que bloquea saca a la persona de invitaciones y campañas.
 */
export function EstadosRed() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.id ?? "";
  const [data, setData] = useState<NetworkStatusList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<NetworkStatusDef | null>(null);
  const [draft, setDraft] = useState({ label: "", color: "red", blocks: true, description: "" });

  useEffect(() => {
    if (!tenantId) return;
    contactNetworkApi
      .statuses(tenantId)
      .then(setData)
      .catch((e) => setError(apiError(e, "No se pudieron cargar los estados")));
  }, [tenantId]);
  const run = async (key: string, fn: () => Promise<NetworkStatusList>, ok: string) => {
    setBusy(key);
    try {
      setData(await fn());
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar"));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className="m-6 rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">{error}</p>;
  if (!data) return <Spinner />;
  const colorOptions = data.colors.map((c) => ({ value: c, label: COLOR_LABEL[c] ?? c }));
  const auto = data.statuses.filter((s) => s.kind === "auto");
  const manual = data.statuses.filter((s) => s.kind === "manual");
  const row = (s: NetworkStatusDef) => (
    <li key={s.id} className="grid grid-cols-[1fr_8rem_7rem_auto] items-start gap-3 px-4 py-3">
      <div className="min-w-0 space-y-1">
        <input
          className={`${inputClass} py-1.5 text-sm`}
          defaultValue={s.label}
          maxLength={60}
          aria-label={`Nombre del estado ${s.label}`}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== s.label) run(s.id, () => contactNetworkApi.updateStatus(tenantId, s.id, { label: v }), "Nombre guardado");
          }}
        />
        <p className="text-[11px] text-muted-foreground">{s.description}</p>
      </div>
      <DropdownSelect value={s.color} onChange={(v) => v !== s.color && run(s.id, () => contactNetworkApi.updateStatus(tenantId, s.id, { color: v }), "Color guardado")} options={colorOptions} />
      <div className="pt-1.5 text-xs">
        {s.kind === "manual" ? (
          <label className="flex items-center gap-1.5 text-foreground">
            <input type="checkbox" checked={s.blocks} disabled={busy !== null} onChange={(e) => run(s.id, () => contactNetworkApi.updateStatus(tenantId, s.id, { blocks: e.target.checked }), "Guardado")} />
            Bloquea
          </label>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Lock className="h-3 w-3" /> Automático
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <StatusBadge label={`${(s.people ?? 0).toLocaleString("es-CO")}`} color={s.color} />
        {s.kind === "manual" && (
          <button type="button" aria-label={`Quitar el estado ${s.label}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600" onClick={() => setToRemove(s)}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </li>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <Link to={`/${slug}/red`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Volver a la red de personas">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-base font-semibold text-foreground">Estados de la red</h1>
          <p className="text-xs text-muted-foreground">El estado de cada persona de la base central. Se recalcula solo cada 10 minutos; el manual prevalece.</p>
        </div>
        <button type="button" className={`${secondaryButton} ml-auto`} disabled={busy !== null} onClick={() => run("recompute", () => contactNetworkApi.recomputeStatuses(tenantId), "Estados recalculados")}>
          {busy === "recompute" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Recalcular ahora
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-5 p-5">
          {data.pending > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{data.pending.toLocaleString("es-CO")} personas aún sin estado: usa «Recalcular ahora».</p>}
          <section className="rounded-xl border border-border bg-card">
            <header className="border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold text-foreground">Automáticos</h2>
              <p className="text-xs text-muted-foreground">
                Salen de los datos de la persona, en este orden: Activo (encuestas en los últimos {data.activeDays} días), Inactivo, Con contrato, Registrado, Invitado y Nuevo. Puedes cambiar su nombre y color.
              </p>
            </header>
            <ul className="divide-y divide-border">
              {auto.map(row)}
            </ul>
          </section>
          <section className="rounded-xl border border-border bg-card">
            <header className="border-b border-border px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">Manuales</h2>
              <p className="text-xs text-muted-foreground">
                Los pone una persona desde el contacto y prevalecen sobre el automático. <Ban className="inline h-3 w-3" /> «Bloquea»: no se invita a proyectos ni recibe campañas. Quien en
                Survey está como «No contactar» ({data.surveyNoContact.toLocaleString("es-CO")}) también queda bloqueado.
              </p>
            </header>
            <ul className="divide-y divide-border">
              {manual.map(row)}
            </ul>
            <div className="grid grid-cols-[1fr_8rem_7rem_auto] items-center gap-3 border-t border-border px-4 py-3">
              <input className={`${inputClass} py-1.5 text-sm`} placeholder="Nuevo estado manual (p. ej. Vetado por el cliente)" value={draft.label} maxLength={60} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              <DropdownSelect value={draft.color} onChange={(v) => setDraft({ ...draft, color: v })} options={colorOptions} />
              <label className="flex items-center gap-1.5 text-xs text-foreground">
                <input type="checkbox" checked={draft.blocks} onChange={(e) => setDraft({ ...draft, blocks: e.target.checked })} /> Bloquea
              </label>
              <button
                type="button"
                className={primaryButton}
                disabled={busy !== null || !draft.label.trim()}
                onClick={async () => {
                  if (await run("new", () => contactNetworkApi.createStatus(tenantId, { ...draft, label: draft.label.trim() }), "Estado creado")) setDraft({ label: "", color: "red", blocks: true, description: "" });
                }}
              >
                <Plus className="h-3.5 w-3.5" /> Agregar
              </button>
            </div>
          </section>
        </div>
      </div>
      <ConfirmModal
        open={!!toRemove}
        onClose={() => setToRemove(null)}
        onConfirm={async () => {
          const s = toRemove!;
          setToRemove(null);
          await run(s.id, () => contactNetworkApi.removeStatus(tenantId, s.id), "Estado quitado");
        }}
        title={`Quitar «${toRemove?.label ?? ""}»`}
        description={`${toRemove?.people ? `${toRemove.people} personas lo tienen y vuelven a su estado automático. ` : ""}El historial se conserva.`}
        confirmLabel="Quitar"
        variant="danger"
      />
    </div>
  );
}
