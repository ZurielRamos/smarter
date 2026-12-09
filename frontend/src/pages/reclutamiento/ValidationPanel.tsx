import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Loader2, MessageCircle, Phone, PhoneCall, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { validationApi, type ValidationDetail, type ValidationStatus, type WorklistRow } from "@/services/reclutamiento";
import { SUGGESTION, apiError } from "./qualityUi";
import { EVENT_LABEL, RESULT_OPTIONS, VALIDATION } from "./validationUi";

export function ValidationChip({ status }: { status: ValidationStatus }) {
  const v = VALIDATION[status];
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${v.cls}`}>{v.label}</span>;
}

/** Registrar el resultado de una validación (la llamada de un agente o lo que respondió por WhatsApp). */
export function ValidationResultModal({ tenantId, row, title, onClose, onSaved }: { tenantId: string; row: WorklistRow; title: string; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState<ValidationStatus>("confirmada");
  const [channel, setChannel] = useState<"llamada" | "whatsapp">("llamada");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const phone = row.validation?.phone;
  const save = async () => {
    setSaving(true);
    try {
      const out = await validationApi.setResult(tenantId, row.id, { status, channel, note: note.trim() || undefined });
      toast.success(`Validación: ${VALIDATION[out.status].label}${out.evaluation ? ` · sugerido: ${SUGGESTION[out.evaluation.suggestion].label}` : ""}`);
      onSaved();
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar el resultado"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <ModalShell title={`Resultado de la validación · ${title}`} onClose={onClose} busy={saving}>
      <div className="space-y-4 p-5 text-sm">
        {phone && (
          <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 font-medium text-foreground hover:bg-muted">
            <Phone className="h-4 w-4 text-brand-600" /> {phone}
            <span className="ml-auto text-xs font-normal text-muted-foreground">Llamar</span>
          </a>
        )}
        <div>
          <p className="mb-1.5 text-xs font-medium text-foreground">Canal</p>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs">
            {(
              [
                ["llamada", "Llamada"],
                ["whatsapp", "WhatsApp"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setChannel(k)} className={`rounded-md py-1.5 font-medium ${channel === k ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"}`}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-foreground">Resultado</p>
          {RESULT_OPTIONS.map((o) => (
            <label key={o.value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs ${status === o.value ? "border-brand-500 bg-brand-50 dark:bg-brand-950/40" : "border-border"}`}>
              <input type="radio" name="validation-result" checked={status === o.value} onChange={() => setStatus(o.value)} className="accent-brand-600" />
              <span className="text-foreground">{o.label}</span>
            </label>
          ))}
        </div>
        <textarea className={`${inputClass} min-h-[4rem] text-xs`} placeholder="Nota (opcional): qué dijo, a qué hora volver a llamar…" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
        <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>
          Cancelar
        </button>
        <button type="button" className={primaryButton} onClick={save} disabled={saving}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar
        </button>
      </div>
    </ModalShell>
  );
}

/** Sección «Validación telefónica» del detalle de la encuesta: estado, teléfono, respuestas, historial y acciones. */
export function ValidationSection({ tenantId, row, onChanged, onRegister, onSend }: { tenantId: string; row: WorklistRow; onChanged: () => void; onRegister: () => void; onSend: (retry: boolean) => void }) {
  const { slug } = useParams();
  const [detail, setDetail] = useState<ValidationDetail | null>(null);
  const [removing, setRemoving] = useState(false);
  const v = row.validation;
  useEffect(() => {
    if (!v) {
      setDetail(null);
      return;
    }
    let alive = true;
    validationApi
      .detail(tenantId, row.id)
      .then((d) => alive && setDetail(d))
      .catch(() => alive && setDetail(null));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, row.id, v?.status, v?.attempts]);
  const answers = Object.entries(detail?.validation?.answers ?? {});
  const retryable = v && ["sin_respuesta", "numero_invalido", "error"].includes(v.status);
  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-2">
        <h4 className="font-semibold text-foreground">Validación telefónica</h4>
        {v && <ValidationChip status={v.status} />}
      </div>
      {!v ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} onClick={() => onSend(false)}>
            <Send className="h-3.5 w-3.5" /> Enviar a validación
          </button>
          <button type="button" className={secondaryButton} onClick={onRegister}>
            <PhoneCall className="h-3.5 w-3.5" /> Registrar llamada
          </button>
        </div>
      ) : (
        <>
          <p className="text-muted-foreground">
            {v.phone ? (
              <a href={`tel:${v.phone.replace(/[^\d+]/g, "")}`} className="font-medium text-brand-700 hover:underline">
                {v.phone}
              </a>
            ) : (
              "Sin teléfono"
            )}
            {v.attempts ? ` · ${v.attempts} envío${v.attempts === 1 ? "" : "s"}` : ""}
            {v.by ? ` · resultado por ${v.by}${v.source === "flujo" ? " (flujo)" : ""}` : ""}
            {v.answeredAt ? ` · ${new Date(v.answeredAt).toLocaleString("es-CO")}` : ""}
          </p>
          {v.note && <p className="rounded-md bg-muted/50 px-2 py-1 text-foreground">{v.note}</p>}
          {answers.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md border border-border px-2 py-1.5">
              {answers.map(([k, val]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="text-foreground">{val}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondaryButton} onClick={onRegister}>
              <PhoneCall className="h-3.5 w-3.5" /> Registrar resultado
            </button>
            {v.conversationId && (
              <Link to={`/${slug}/comunicaciones/conversaciones/${v.conversationId}`} className={secondaryButton}>
                <MessageCircle className="h-3.5 w-3.5" /> Conversación
              </Link>
            )}
            {retryable && (
              <button type="button" className={secondaryButton} onClick={() => onSend(true)}>
                <Send className="h-3.5 w-3.5" /> Reintentar
              </button>
            )}
            <button type="button" className={`${secondaryButton} text-red-700`} onClick={() => setRemoving(true)} aria-label="Quitar validación">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          {detail && detail.events.length > 0 && (
            <ol className="space-y-0.5 border-l border-border pl-3">
              {detail.events.map((e) => (
                <li key={e.id} className="text-[11px] text-muted-foreground">
                  <span className="font-medium text-foreground">{EVENT_LABEL[e.type] ?? e.type}</span>
                  {e.detail ? ` · ${e.detail}` : ""} · {new Date(e.at).toLocaleString("es-CO")}
                  {e.byName ? ` · ${e.byName}` : ""}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      <ConfirmModal
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          try {
            await validationApi.remove(tenantId, row.id);
            toast.success("Validación quitada");
            onChanged();
          } catch (e) {
            toast.error(apiError(e, "No se pudo quitar la validación"));
          } finally {
            setRemoving(false);
          }
        }}
        title="Quitar la validación"
        description="Se borra la validación de esta encuesta y su historial. Si tenía un resultado con efecto, la sugerencia se vuelve a calcular."
        confirmLabel="Quitar"
        variant="danger"
      />
    </section>
  );
}
