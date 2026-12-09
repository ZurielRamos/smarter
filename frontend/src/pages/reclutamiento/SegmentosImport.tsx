import { Fragment, useMemo, useRef, useState } from "react";
import { ArrowRight, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { quotasApi, type DimensionMode, type QualityConfig, type QuotaImportBody, type QuotaImportPreview, type QuotaList } from "@/services/reclutamiento";
import { apiError } from "./qualityUi";
import { useRuleFieldOptions } from "./ruleConditionsUtil";

/** Uso de una columna del archivo: meta, precio, nombre, no usar o el campo con el que se compara. */
type Target = "meta" | "precio" | "nombre" | "" | string;
const ROLES = new Set(["meta", "precio", "nombre"]);
const ROLE_LABEL: Record<string, string> = { meta: "Meta (encuestas)", precio: "Precio por encuesta", nombre: "Nombre del segmento" };
/** Rangos habituales («18 a 25», «65+», «menos de 18»): coincide con lo que acepta el servidor. */
const RANGE = /^\s*((de|entre)\s+)?\d+(\.\d+)?\s*(a|-|–|al|y|hasta)\s*\d+(\.\d+)?(\s*años?)?\s*$|^\s*\d+\s*(\+|o más|y más|en adelante)\s*$|^\s*(más|mayor(es)?|menos|menor(es)?)\s+(de|que)\s+\d+\s*$|^\s*hasta\s+\d+\s*$/i;

interface Column {
  index: number;
  header: string;
  values: { label: string; count: number }[];
}
interface Mapping {
  target: Target;
  mode: DimensionMode;
  /** Equivalencias: valor del archivo → valor en las encuestas (vacío = el mismo). */
  map: Record<string, string>;
}

/**
 * Carga masiva de segmentos desde Excel o CSV. Cada fila del archivo es un segmento; cada columna se mapea: meta,
 * precio, nombre, no usar, o el dato de las encuestas con el que se compara (igual, con equivalencias, o rango).
 */
export function SegmentosImport({ tenantId, cfg, groups, onClose, onDone }: { tenantId: string; cfg: QualityConfig; groups: { key: string; name: string }[]; onClose: () => void; onDone: (l: QuotaList) => void }) {
  const fieldOptions = useRuleFieldOptions(cfg);
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<QuotaImportPreview | null>(null);
  const [name, setName] = useState("");
  const [replaceGroup, setReplaceGroup] = useState("");
  const [mapping, setMapping] = useState<Record<number, Mapping>>({});
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const columns: Column[] = useMemo(() => {
    if (!preview) return [];
    return preview.headers.map((header, index) => {
      const counts = new Map<string, number>();
      for (const r of preview.rows) if (r[index]) counts.set(r[index], (counts.get(r[index]) ?? 0) + 1);
      return { index, header: header || `Columna ${index + 1}`, values: [...counts.entries()].map(([label, count]) => ({ label, count })) };
    });
  }, [preview]);

  const download = async () => {
    try {
      const blob = await quotasApi.template(tenantId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "plantilla-segmentos.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(apiError(e, "No se pudo descargar la plantilla"));
    }
  };
  const read = async (file: File) => {
    setBusy(true);
    setErrors([]);
    try {
      const p = await quotasApi.importPreview(tenantId, file);
      const s = p.suggestion;
      const next: Record<number, Mapping> = {};
      p.headers.forEach((h, i) => {
        const d = s.dimensions.find((x) => x.column === i);
        const target: Target = i === s.goalColumn ? "meta" : i === s.tariffColumn ? "precio" : i === s.nameColumn ? "nombre" : h.trim() ? (d?.field ?? "") : "";
        next[i] = { target, mode: d?.mode ?? "igual", map: Object.fromEntries((d?.values ?? []).filter((v) => v.value !== v.label).map((v) => [v.label, v.value])) };
      });
      setPreview(p);
      setMapping(next);
      setName((file.name || "Segmentos").replace(/\.(xlsx|xls|csv)$/i, ""));
      setOpen(null);
    } catch (e) {
      toast.error(apiError(e, "No se pudo leer el archivo"));
    } finally {
      setBusy(false);
    }
  };
  /** Meta, precio y nombre son únicos: al asignarlos a una columna, la anterior queda sin usar. */
  const setTarget = (index: number, target: Target) => {
    const next = { ...mapping };
    if (ROLES.has(target)) for (const [k, m] of Object.entries(next)) if (m.target === target) next[Number(k)] = { ...m, target: "" };
    const col = columns[index];
    const mode: DimensionMode = !ROLES.has(target) && target && col.values.length > 0 && col.values.every((v) => RANGE.test(v.label)) ? "rango" : (next[index]?.mode ?? "igual");
    next[index] = { ...next[index], target, mode };
    setMapping(next);
  };
  const setMap = (index: number, patch: Partial<Mapping>) => setMapping({ ...mapping, [index]: { ...mapping[index], ...patch } });

  const col = (role: string) => {
    const e = Object.entries(mapping).find(([, m]) => m.target === role);
    return e ? Number(e[0]) : null;
  };
  const goalColumn = col("meta");
  const compared = columns.filter((c) => mapping[c.index]?.target && !ROLES.has(mapping[c.index].target));
  const totalGoal = preview && goalColumn !== null ? preview.rows.reduce((a, r) => a + (Number(String(r[goalColumn] ?? "").replace(/[^\d]/g, "")) || 0), 0) : 0;
  const ok = !!preview && !!name.trim() && goalColumn !== null && compared.length > 0;
  const targetOptions = [
    { value: "", label: "No usar" },
    { value: "meta", label: "★ Meta (encuestas)" },
    { value: "precio", label: "★ Precio por encuesta" },
    { value: "nombre", label: "★ Nombre del segmento" },
    ...fieldOptions.map((o) => ({ value: o.value, label: `Comparar con ${o.label}` })),
  ];

  const submit = async () => {
    if (!preview || goalColumn === null) return;
    setBusy(true);
    setErrors([]);
    const body: QuotaImportBody = {
      name: name.trim(),
      replaceGroup: replaceGroup || undefined,
      goalColumn,
      tariffColumn: col("precio"),
      nameColumn: col("nombre"),
      dimensions: compared.map((c) => {
        const m = mapping[c.index];
        return { column: c.index, name: c.header, field: m.target, mode: m.mode, map: Object.fromEntries(Object.entries(m.map).filter(([k, v]) => v.trim() && v.trim() !== k)) };
      }),
      rows: preview.rows,
    };
    try {
      const out = await quotasApi.importRows(tenantId, body);
      toast.success(`${out.imported.toLocaleString("es-CO")} segmentos importados`);
      onDone(out);
    } catch (e: any) {
      const list = e?.response?.data?.errors;
      if (Array.isArray(list) && list.length) setErrors(list);
      toast.error(apiError(e, "No se pudo importar"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="Importar segmentos desde Excel" onClose={onClose} busy={busy} size="xl">
      <div className="space-y-4 p-5 text-xs">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-3">
          <FileSpreadsheet className="h-4 w-4 text-muted-foreground" />
          <p className="min-w-0 flex-1 text-muted-foreground">Cada fila del archivo es un segmento. Después de subirlo, indica qué es cada columna.</p>
          <button type="button" className={secondaryButton} onClick={download}>
            <Download className="h-3.5 w-3.5" /> Descargar plantilla
          </button>
          <input
            ref={input}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) read(f);
              e.target.value = "";
            }}
          />
          <button type="button" className={primaryButton} disabled={busy} onClick={() => input.current?.click()}>
            {busy && !preview ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {preview ? "Cambiar archivo" : "Subir archivo"}
          </button>
        </div>

        {preview && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block font-medium text-foreground">Nombre del grupo</span>
                <input className={inputClass} value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1 block font-medium text-foreground">Al importar</span>
                <DropdownSelect value={replaceGroup} onChange={setReplaceGroup} options={[{ value: "", label: "Agregar como grupo nuevo" }, ...groups.map((g) => ({ value: g.key, label: `Reemplazar «${g.name}»` }))]} />
              </label>
            </div>

            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full">
                <thead className="bg-muted text-left text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Columna del archivo</th>
                    <th className="w-8" />
                    <th className="px-3 py-2 font-medium">Se usa como</th>
                    <th className="px-3 py-2 font-medium">Cómo se compara</th>
                  </tr>
                </thead>
                <tbody>
                  {columns.map((c) => {
                    const m = mapping[c.index] ?? { target: "", mode: "igual" as DimensionMode, map: {} };
                    const role = ROLES.has(m.target);
                    const comparing = !!m.target && !role;
                    return (
                      <Fragment key={c.index}>
                        <tr className={`border-t border-border align-top ${m.target ? "" : "opacity-60"}`}>
                          <td className="px-3 py-2">
                            <p className="font-medium text-foreground">{c.header}</p>
                            <p className="truncate text-[11px] text-muted-foreground" title={c.values.map((v) => v.label).join(", ")}>
                              {c.values.length} valores: {c.values.slice(0, 4).map((v) => v.label).join(", ")}
                              {c.values.length > 4 ? "…" : ""}
                            </p>
                          </td>
                          <td className="pt-3 text-muted-foreground">
                            <ArrowRight className="h-3.5 w-3.5" />
                          </td>
                          <td className="w-[26rem] px-3 py-2">
                            <DropdownSelect value={m.target} onChange={(v) => setTarget(c.index, v)} options={targetOptions} />
                            {role && <p className="mt-1 text-[11px] font-medium text-brand-700">{ROLE_LABEL[m.target]}</p>}
                          </td>
                          <td className="w-[14rem] px-3 py-2">
                            {comparing ? (
                              <div className="space-y-1">
                                <DropdownSelect
                                  value={m.mode}
                                  onChange={(v) => setMap(c.index, { mode: v as DimensionMode })}
                                  options={[
                                    { value: "igual", label: "Igual al valor" },
                                    { value: "rango", label: "Rango numérico" },
                                  ]}
                                />
                                {m.mode === "igual" ? (
                                  <button type="button" className="text-brand-700 hover:underline" onClick={() => setOpen(open === c.index ? null : c.index)}>
                                    {open === c.index ? "Ocultar equivalencias" : `Equivalencias (${Object.values(m.map).filter(Boolean).length} de ${c.values.length})`}
                                  </button>
                                ) : (
                                  <p className="text-[11px] text-muted-foreground">«18 a 25», «65+», «menos de 18»…</p>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                        {comparing && m.mode === "igual" && open === c.index && (
                          <tr className="bg-muted/30">
                            <td colSpan={4} className="px-3 py-2">
                              <table className="w-full">
                                <thead className="text-left text-muted-foreground">
                                  <tr>
                                    <th className="py-1 font-medium">En el archivo</th>
                                    <th className="py-1 font-medium">En las encuestas (vacío = el mismo; varios, separados por coma)</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {c.values.map((v) => (
                                    <tr key={v.label}>
                                      <td className="w-1/3 py-0.5 pr-2 text-foreground">
                                        {v.label} <span className="text-muted-foreground">({v.count})</span>
                                      </td>
                                      <td className="py-0.5">
                                        <input
                                          className={`${inputClass} py-1 text-xs`}
                                          placeholder={v.label}
                                          value={m.map[v.label] ?? ""}
                                          onChange={(e) => setMap(c.index, { map: { ...m.map, [v.label]: e.target.value } })}
                                        />
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className={goalColumn === null || !compared.length ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>
              {goalColumn === null
                ? "Marca qué columna es la meta."
                : !compared.length
                  ? "Indica al menos una columna para comparar con las encuestas."
                  : `${preview.rows.length.toLocaleString("es-CO")} segmentos · meta total ${totalGoal.toLocaleString("es-CO")} · cada uno cuenta las encuestas que cumplen: ${compared.map((c) => c.header).join(" y ")}.`}{" "}
              Para el estrato usa «DANE · Estrato predominante».
            </p>

            {errors.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                <p className="mb-1 font-medium">No se importó nada. Corrige el archivo:</p>
                <ul className="list-disc space-y-0.5 pl-4">
                  {errors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="button" className={primaryButton} disabled={busy || !ok} onClick={() => (replaceGroup ? setConfirmReplace(true) : submit())}>
            {busy && preview && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Importar {preview ? `${preview.rows.length.toLocaleString("es-CO")} segmentos` : ""}
          </button>
        </div>
      </div>
      <ConfirmModal
        open={confirmReplace}
        onClose={() => setConfirmReplace(false)}
        onConfirm={async () => {
          setConfirmReplace(false);
          await submit();
        }}
        title="Reemplazar segmentos"
        description={`Se quitan los segmentos de «${groups.find((g) => g.key === replaceGroup)?.name ?? ""}» y se crean los del archivo. Las encuestas no se tocan.`}
        confirmLabel="Reemplazar"
        variant="warning"
      />
    </ModalShell>
  );
}
