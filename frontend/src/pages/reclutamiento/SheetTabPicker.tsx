import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { inputClass, secondaryButton } from "@/components/FormKit";
import { reclutamientoApi, type SheetTabs } from "@/services/reclutamiento";

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

/**
 * Pestaña de la hoja de Google como lista desplegable con las pestañas reales (las lee Survey). Si la hoja no se
 * puede leer, queda el campo de texto.
 */
export function SheetTabPicker({
  tenantId,
  sheetId,
  value,
  onChange,
  onUseSheet,
  enabled,
}: {
  tenantId: string;
  sheetId: string;
  value: string;
  onChange: (tab: string) => void;
  /** Sin id: propone la hoja que ya usan los proyectos de Survey. */
  onUseSheet: (sheetId: string) => void;
  enabled: boolean;
}) {
  const [data, setData] = useState<SheetTabs | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<SheetTabs | null>(null);

  const load = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const r = await reclutamientoApi.getSheetTabs(tenantId, id || undefined);
      if (id) setData(r);
      else setSuggested(r);
    } catch (e) {
      if (id) setData(null);
      setError(apiError(e, "No se pudieron leer las pestañas"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!enabled || !tenantId) return;
    const id = sheetId.trim();
    setData(null);
    if (!id) {
      load("");
      return;
    }
    if (id.length < 20) return;
    const t = setTimeout(() => load(id), 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tenantId, sheetId]);

  if (!enabled) {
    return <input className={inputClass} maxLength={255} value={value} placeholder="Ejemplo: Respuestas" onChange={(e) => onChange(e.target.value)} />;
  }
  if (!sheetId.trim()) {
    return (
      <div className="space-y-1.5">
        <input className={inputClass} disabled value="" placeholder="Primero indica el id de la hoja" />
        {suggested && (
          <button type="button" className={secondaryButton} onClick={() => onUseSheet(suggested.sheetId)}>
            Usar la hoja «{suggested.title}» ({suggested.tabs.length} pestañas)
          </button>
        )}
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-1.5">
        <input className={inputClass} maxLength={255} value={value} placeholder="Ejemplo: Respuestas" onChange={(e) => onChange(e.target.value)} />
        {loading ? (
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Leyendo las pestañas de la hoja…
          </p>
        ) : error ? (
          <p className="text-[11px] text-amber-700 dark:text-amber-300">
            {error}{" "}
            <button type="button" className="font-medium underline" onClick={() => load(sheetId.trim())}>
              Reintentar
            </button>
          </p>
        ) : null}
      </div>
    );
  }
  const exists = !value || data.tabs.some((t) => t.title === value);
  const options = [
    { value: "", label: "Elige la pestaña" },
    ...(exists ? [] : [{ value, label: `${value} (no existe en la hoja)` }]),
    ...data.tabs.map((t) => ({
      value: t.title,
      label: `${t.title}${t.rows ? ` · ${t.rows.toLocaleString("es-CO")} filas` : ""}${t.projects.length ? ` · usada por ${t.projects.map((p) => p.nombre).join(", ")}` : ""}`,
    })),
  ];
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <DropdownSelect value={value} onChange={onChange} options={options} />
        </div>
        <button type="button" className={secondaryButton} aria-label="Volver a leer las pestañas" onClick={() => load(sheetId.trim())} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">Hoja «{data.title}» · {data.tabs.length} pestañas.</p>
      {!exists && <p className="text-[11px] text-amber-700 dark:text-amber-300">La pestaña «{value}» ya no existe en la hoja: elige la correcta.</p>}
    </div>
  );
}
