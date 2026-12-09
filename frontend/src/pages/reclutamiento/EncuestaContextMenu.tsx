import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Ban, Check, ClipboardCopy, Crosshair, Eye, Filter, MapPin, PhoneCall, Search, Send, SquareCheck, Undo2, User, X } from "lucide-react";
import type { Quota, Worklist, WorklistRow } from "@/services/reclutamiento";
import { OUTCOME, SUGGESTION } from "./qualityUi";
import { VALIDATION } from "./validationUi";

export interface MenuAction {
  /** Filtros que se agregan a los actuales (página 1). */
  filter: (patch: Record<string, string | undefined>) => void;
  clearFilters: () => void;
  open: (r: WorklistRow) => void;
  review: (rowIds: string[], estado: "aprobada" | "anulada" | null) => void;
  toggleSelect: (id: string) => void;
  openContact: (contactId: string) => void;
  /** Reasignar a mano la ubicación (modal con mapa). */
  relocate: (r: WorklistRow) => void;
  /** Validación telefónica: enviar (una o las seleccionadas) y registrar el resultado. */
  sendValidation: (rowIds: string[]) => void;
  registerValidation: (r: WorklistRow) => void;
}

/**
 * Menú del clic derecho en una encuesta: filtros a partir de la encuesta (encuestador, segmento, estado, criterio,
 * fuente, valor de la celda), revisión (de la encuesta o de las seleccionadas) y atajos (detalle, contacto, mapa,
 * copiar).
 */
export function EncuestaContextMenu({
  x,
  y,
  row,
  cell,
  data,
  quotas,
  selected,
  hasFilter,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  row: WorklistRow;
  /** Valor de la celda donde se hizo clic (si tiene). */
  cell: { label: string; value: string } | null;
  data: Worklist;
  quotas: Quota[];
  selected: Set<string>;
  hasFilter: boolean;
  actions: MenuAction;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // Que no se salga de la pantalla.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [onClose]);

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const cedula = row.surveyor?.cedula ?? (row.encuestador ? row.encuestador.replace(/\D/g, "") : "");
  const surveyorName = row.surveyor?.nombre ?? row.encuestador ?? "";
  const inQuotas = quotas.filter((q) => row.quotas[q.id]);
  const failing = data.criteria.filter((k) => ["falla", "alerta"].includes(row.outcomes[k.id]?.outcome ?? ""));
  const many = selected.size > 1 && selected.has(row.id);
  const ids = many ? [...selected] : [row.id];
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  const hasPoint = row.lat !== null && row.lng !== null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);

  return (
    <div
      ref={ref}
      role="menu"
      style={{ position: "fixed", left: pos.left, top: pos.top }}
      className="z-[9999] max-h-[80vh] w-72 overflow-y-auto rounded-lg border border-border bg-card p-1 text-sm shadow-xl"
      onContextMenu={(e) => e.preventDefault()}
    >
      <p className="truncate px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
        {row.source === "hoja" ? `Fila ${row.rowNumber}` : `#${row.sourceKey.slice(0, 8)}`}
        {surveyorName ? ` · ${surveyorName}` : ""}
      </p>
      <Group title="Filtrar">
        {cedula && <Item icon={<User />} label={`Encuestas de ${surveyorName || `C.C. ${cedula}`}`} onClick={run(() => actions.filter({ cedula }))} />}
        {inQuotas.slice(0, 6).map((q) => (
          <Item key={q.id} icon={<Filter />} label={`Segmento: ${q.name}`} onClick={run(() => actions.filter({ quotaId: q.id, quotaState: undefined }))} />
        ))}
        {inQuotas.some((q) => row.quotas[q.id] === "sobrecuota") && <Item icon={<Filter />} label="Sobrecuota (en algún segmento)" onClick={run(() => actions.filter({ quotaId: undefined, quotaState: "sobrecuota" }))} />}
        {row.suggestion && <Item icon={<Filter />} label={`Sugerido: ${SUGGESTION[row.suggestion].label}`} onClick={run(() => actions.filter({ suggestion: row.suggestion! }))} />}
        <Item icon={<Filter />} label={`Revisión: ${row.review ? (row.review.estado === "aprobada" ? "Aprobadas" : "Anuladas") : "Pendientes"}`} onClick={run(() => actions.filter({ review: row.review?.estado ?? "pendiente" }))} />
        {failing.slice(0, 6).map((k) => (
          <Item
            key={k.id}
            icon={<span className={`h-2 w-2 rounded-full ${OUTCOME[row.outcomes[k.id].outcome].dot}`} />}
            label={`${row.outcomes[k.id].outcome === "falla" ? "Fallan" : "Alerta"} en: ${k.label}`}
            onClick={run(() => actions.filter({ criterionId: k.id, outcome: row.outcomes[k.id].outcome }))}
          />
        ))}
        {row.validation && <Item icon={<Filter />} label={`Validación: ${VALIDATION[row.validation.status as keyof typeof VALIDATION]?.label ?? row.validation.status}`} onClick={run(() => actions.filter({ validation: row.validation!.status }))} />}
        {data.sources.length > 1 && <Item icon={<Filter />} label={`Fuente: ${row.source === "hoja" ? "Hoja de Google" : "Cuestionario"}`} onClick={run(() => actions.filter({ source: row.source }))} />}
        {cell?.value && <Item icon={<Search />} label={`Buscar «${cell.value.slice(0, 40)}»`} hint={cell.label} onClick={run(() => actions.filter({ q: cell.value.slice(0, 100) }))} />}
        {hasFilter && <Item icon={<X />} label="Quitar filtros" onClick={run(actions.clearFilters)} />}
      </Group>
      <Group title={many ? `Revisión de las ${ids.length} seleccionadas` : "Revisión"}>
        <Item icon={<Check className="text-emerald-600" />} label="Aprobar" onClick={run(() => actions.review(ids, "aprobada"))} />
        <Item icon={<Ban className="text-red-600" />} label="Anular" onClick={run(() => actions.review(ids, "anulada"))} />
        {(many || row.review) && <Item icon={<Undo2 />} label="Quitar revisión" onClick={run(() => actions.review(ids, null))} />}
      </Group>
      <Group title={many ? `Validación de las ${ids.length} seleccionadas` : "Validación telefónica"}>
        {(many || !row.validation) && <Item icon={<Send />} label="Enviar a validación" onClick={run(() => actions.sendValidation(ids))} />}
        {!many && <Item icon={<PhoneCall />} label={row.validation ? "Registrar resultado" : "Registrar llamada"} onClick={run(() => actions.registerValidation(row))} />}
      </Group>
      <Group title="Encuesta">
        <Item icon={<Eye />} label="Ver detalle" onClick={run(() => actions.open(row))} />
        <Item icon={<SquareCheck />} label={selected.has(row.id) ? "Quitar de la selección" : "Seleccionar"} onClick={run(() => actions.toggleSelect(row.id))} />
        {row.surveyor?.contactId && row.surveyor.where === "proyecto" && <Item icon={<User />} label="Abrir el contacto del encuestador" onClick={run(() => actions.openContact(row.surveyor!.contactId!))} />}
        <Item icon={<Crosshair />} label={row.relocated ? "Reasignar ubicación (ya reasignada)" : "Reasignar ubicación"} onClick={run(() => actions.relocate(row))} />
        {hasPoint && <Item icon={<MapPin />} label="Abrir en Google Maps" onClick={run(() => window.open(`https://www.google.com/maps?q=${lat},${lng}`, "_blank", "noopener"))} />}
        {cell?.value && <Item icon={<ClipboardCopy />} label="Copiar el valor" hint={cell.label} onClick={run(() => navigator.clipboard?.writeText(cell.value))} />}
        {cedula && <Item icon={<ClipboardCopy />} label="Copiar la cédula del encuestador" onClick={run(() => navigator.clipboard?.writeText(cedula))} />}
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-border py-1 first:border-t-0">
      <p className="px-3 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Item({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint?: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-foreground hover:bg-muted">
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
      <span className="min-w-0 flex-1 truncate" title={label}>
        {label}
      </span>
      {hint && <span className="max-w-[6rem] truncate text-[10px] text-muted-foreground">{hint}</span>}
    </button>
  );
}
