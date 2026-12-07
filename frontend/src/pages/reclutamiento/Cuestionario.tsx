import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Columns3,
  FileSpreadsheet,
  Info,
  Loader2,
  Lock,
  PencilLine,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlink,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { FlowBuilder } from "@/components/flow-builder/FlowBuilder";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { REVIEW_CRITERIA, reclutamientoApi, type Questionnaire, type QuestionnaireColumn, type ReviewCriterion, type SheetComparisonRow } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";

type Tab = "preguntas" | "columnas";

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

const KIND_LABEL: Record<QuestionnaireColumn["kind"], string> = {
  response_id: "Id de la respuesta en Smarter",
  started_at: "Fecha en que se inició la encuesta",
  surveyor: "Cédula del contacto encuestador",
  question: "Pregunta",
  review: "Revisión",
  other: "Otra columna de la hoja",
};

/** Cuestionario del proyecto: preguntas (encuesta de Smarter) y columnas de la hoja de respuestas. */
export function Cuestionario() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.id;

  const [data, setData] = useState<Questionnaire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("preguntas");
  const [creating, setCreating] = useState(false);
  const [builderKey, setBuilderKey] = useState(0);

  const reload = async () => {
    if (!tenantId) return;
    try {
      setData(await reclutamientoApi.getQuestionnaire(tenantId));
    } catch (e) {
      setError(apiError(e, "No se pudo cargar el cuestionario"));
    }
  };
  useEffect(() => {
    void reload();
  }, [tenantId]); // reload solo depende de tenantId

  async function create() {
    if (!tenantId) return;
    setCreating(true);
    try {
      setData(await reclutamientoApi.createQuestionnaire(tenantId));
      toast.success("Cuestionario creado");
    } catch (e) {
      toast.error(apiError(e, "No se pudo crear el cuestionario"));
    } finally {
      setCreating(false);
    }
  }

  if (error) return <p className="p-5 text-sm text-red-600">{error}</p>;
  if (!data || !tenantId) return <Spinner />;

  if (!data.survey) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <SectionHeader title="Cuestionario" subtitle="Las preguntas del estudio y su formato para Survey" />
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-5 p-5">
            <HowItWorks />
            <div className="rounded-xl border border-dashed border-border p-8 text-center">
              <ClipboardList className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium text-foreground">Este proyecto aún no tiene cuestionario</p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                Diseñas el cuestionario libremente, con pantallas y condiciones. Smarter lo convierte al formato que recibe Survey. Si el proyecto ya tiene hoja de respuestas, después puedes traer sus columnas.
              </p>
              <button type="button" className={`${primaryButton} mt-4`} onClick={create} disabled={creating}>
                {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Crear cuestionario
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const questions = data.columns.filter((c) => c.kind === "question" && !c.orphan).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title="Cuestionario" subtitle={`${questions} pregunta(s) · ${data.columns.length} columna(s) en el formato de Survey`}>
        <div role="tablist" className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5">
          {(
            [
              ["preguntas", "Preguntas", <PencilLine key="p" className="h-3.5 w-3.5" />],
              ["columnas", "Formato para Survey", <Columns3 key="c" className="h-3.5 w-3.5" />],
            ] as const
          ).map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => {
                setTab(key);
                if (key === "columnas") void reload();
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium ${tab === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </SectionHeader>

      {tab === "preguntas" ? (
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <p className="mb-3 flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" />
            Diseña el cuestionario libremente. Smarter lo convierte al formato que recibe Survey: revisa en «Formato para Survey» de qué columna sale cada pregunta y elige cuál es el municipio. Las etiquetas de los campos admiten 20 caracteres (límite de WhatsApp); escribe el enunciado completo en un texto justo encima y Smarter lo usa como cabecera.
          </p>
          <div className="min-h-0 flex-1">
            <FlowBuilder
              key={builderKey}
              flowJson={data.survey.flowJson ?? {}}
              flowId={data.survey.id}
              canEdit={data.survey.status !== "archived"}
              onSaved={() => void reload()}
              apiBase="/surveys"
              showMetaValidation={false}
            />
          </div>
        </div>
      ) : (
        <ColumnsTab
          tenantId={tenantId}
          data={data}
          onChange={(q, rebuild) => {
            setData(q);
            if (rebuild) setBuilderKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}

function HowItWorks() {
  return (
    <div className="rounded-xl border border-border bg-muted/40 p-4">
      <div className="flex gap-3">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
        <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p className="text-sm font-medium text-foreground">¿Cómo llega a Survey?</p>
          <p>
            Survey recibe las encuestas como una hoja: una columna por pregunta y una fila por encuesta, importadas por letra de columna. Smarter traduce el cuestionario a ese formato; el formulario no tiene que parecerse a la hoja.
          </p>
          <ul className="list-disc space-y-1 pl-4">
            <li>
              <b className="text-foreground">Columnas que exige Survey:</b> A «ID de respuesta» y B «Respuesta iniciada» salen de la encuesta en Smarter; F «Cédula del encuestador:» sale del contacto encuestador; M es la pregunta que elijas como municipio.
            </li>
            <li>
              <b className="text-foreground">Cada pregunta tiene su letra:</b> la toma al crearse. Cuando ya hay respuestas, la letra no cambia (Survey y los segmentos dependen de ella) y, si borras la pregunta, su columna queda vacía.
            </li>
            <li>
              <b className="text-foreground">Revisión (aparte de la encuesta):</b> la encuesta queda tal como la llenó el encuestador. El estado final, los criterios, los comentarios y las correcciones de los revisores se guardan aparte, y al armar la hoja se agregan al final: los criterios que uses y, de última, «Estado Final», que decide el pago en Survey.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}

function ColumnsTab({ tenantId, data, onChange }: { tenantId: string; data: Questionnaire; onChange: (q: Questionnaire, rebuildBuilder?: boolean) => void }) {
  const [editing, setEditing] = useState<QuestionnaireColumn | null>(null);
  const [busy, setBusy] = useState<"review" | "compare" | "adopt" | "remove" | "download" | null>(null);
  const [toRemove, setToRemove] = useState<QuestionnaireColumn | null>(null);
  const [comparison, setComparison] = useState<{ rows: SheetComparisonRow[]; sheetName: string } | null>(null);
  const [confirmAdopt, setConfirmAdopt] = useState(false);
  const hasSheet = !!data.sheet.driveId && !!data.sheet.sheetIndex;

  const fixedCols = data.columns.filter((c) => c.fixed);
  const otherCols = data.columns.filter((c) => !c.fixed);
  const mColumn = data.columns.find((c) => c.letter === "M");
  const municipalityOptions = [
    { value: "", label: "Elige la pregunta del municipio" },
    ...data.columns
      .filter((c) => c.kind === "question" && c.fieldName && !c.orphan)
      .map((c) => ({ value: c.fieldName!, label: c.letter === "M" ? c.questionLabel ?? c.fieldName! : `${c.header} (${c.questionLabel ?? c.fieldName})` })),
  ];
  const setMunicipality = async (fieldName: string) => {
    setBusy("remove");
    try {
      onChange(await reclutamientoApi.setQuestionnaireMunicipality(tenantId, fieldName || null), false);
      toast.success(fieldName ? "Municipio elegido: esa pregunta sale en la columna M" : "La columna M quedó sin pregunta");
    } catch (e) {
      toast.error(apiError(e, "No se pudo elegir el municipio"));
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!toRemove) return;
    const target = toRemove;
    const res = await run("remove", () => reclutamientoApi.removeQuestionnaireColumn(tenantId, target.letter), `Columna ${target.letter} quitada`);
    setToRemove(null);
    if (res) onChange(res);
  };

  const toggleCriterion = async (key: ReviewCriterion, on: boolean) => {
    const next = REVIEW_CRITERIA.map((c) => c.key).filter((k) => (k === key ? on : data.reviewCriteria.includes(k)));
    const res = await run("review", () => reclutamientoApi.setReviewCriteria(tenantId, next), on ? "Criterio agregado a la revisión" : "Criterio quitado de la revisión");
    if (res) onChange(res, false);
  };

  const download = async () => {
    const blob = await run("download", () => reclutamientoApi.downloadSurveySheet(tenantId));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hoja-survey.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  async function run<T>(kind: NonNullable<typeof busy>, fn: () => Promise<T>, ok?: string) {
    setBusy(kind);
    try {
      const result = await fn();
      if (ok) toast.success(ok);
      return result;
    } catch (e) {
      toast.error(apiError(e, "No se pudo completar la acción"));
      return null;
    } finally {
      setBusy(null);
    }
  }

  const compare = async () => {
    const res = await run("compare", () => reclutamientoApi.compareQuestionnaireSheet(tenantId));
    if (res) setComparison(res);
  };
  const adopt = async () => {
    const res = await run("adopt", () => reclutamientoApi.adoptQuestionnaireSheet(tenantId), "Se tomaron las columnas de la hoja");
    setConfirmAdopt(false);
    if (res) {
      onChange(res, true);
      setComparison(null);
    }
  };

  const counts = comparison
    ? {
        match: comparison.rows.filter((r) => r.status === "match").length,
        mismatch: comparison.rows.filter((r) => r.status === "mismatch").length,
        onlySheet: comparison.rows.filter((r) => r.status === "only_sheet").length,
        onlySmarter: comparison.rows.filter((r) => r.status === "only_smarter").length,
      }
    : null;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-5 p-5">
        <HowItWorks />

        {data.warnings.map((w) => (
          <p key={w} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-foreground dark:border-amber-600/50 dark:bg-amber-500/10">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
            {w}
          </p>
        ))}

        <section className="rounded-xl border border-border bg-card">
          <header className="flex flex-col gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">
                <FileSpreadsheet className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Hoja de Drive del proyecto</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {hasSheet ? `Pestaña «${data.sheet.sheetIndex}». Survey la lee con su cuenta de servicio.` : "Indica el id de la hoja y la pestaña en la ficha General para poder compararla."}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryButton} disabled={!hasSheet || busy !== null} onClick={compare}>
                {busy === "compare" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Comparar con la hoja
              </button>
            </div>
          </header>
          {comparison && counts && (
            <div className="space-y-3 p-4">
              <p className="text-xs text-muted-foreground">
                <b className="text-foreground">{counts.match}</b> coinciden · <b className={counts.mismatch ? "text-red-600" : "text-foreground"}>{counts.mismatch}</b> distintas ·{" "}
                <b className="text-foreground">{counts.onlySheet}</b> solo en la hoja · <b className="text-foreground">{counts.onlySmarter}</b> solo en Smarter
              </p>
              <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-muted text-[11px] text-muted-foreground">
                    <tr>
                      <th className="px-3 py-1.5">Col.</th>
                      <th className="px-3 py-1.5">En la hoja</th>
                      <th className="px-3 py-1.5">En Smarter</th>
                      <th className="px-3 py-1.5">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {comparison.rows.map((r) => (
                      <tr key={r.letter}>
                        <td className="px-3 py-1.5 font-mono">{r.letter}</td>
                        <td className="px-3 py-1.5 text-foreground">{r.sheetHeader ?? "—"}</td>
                        <td className="px-3 py-1.5 text-foreground">{r.smarterHeader ?? "—"}</td>
                        <td className="px-3 py-1.5">
                          {r.status === "match" ? (
                            <span className="text-green-700 dark:text-green-300">Coincide</span>
                          ) : r.status === "mismatch" ? (
                            <span className="text-red-600">Distinta</span>
                          ) : r.status === "only_sheet" ? (
                            <span className="text-amber-700 dark:text-amber-300">Falta en Smarter</span>
                          ) : r.status === "control" ? (
                            <span className="text-muted-foreground">Revisión (Survey la reconoce por su cabecera)</span>
                          ) : (
                            <span className="text-muted-foreground">Falta en la hoja</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(counts.onlySheet > 0 || counts.mismatch > 0) && (
                <div className="flex flex-col gap-2 rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs dark:border-brand-700 dark:bg-brand-700/20 sm:flex-row sm:items-center sm:justify-between">
                  <p className="leading-relaxed text-foreground">
                    Para que Smarter y la hoja coincidan, puedes tomar la estructura de la hoja: cada columna que falte se crea como pregunta de texto con su cabecera exacta; las de revisión quedan como criterios del control de revisión.
                  </p>
                  <button type="button" className={primaryButton} onClick={() => setConfirmAdopt(true)} disabled={busy !== null}>
                    Tomar columnas de la hoja
                  </button>
                </div>
              )}
              {counts.onlySmarter > 0 && (
                <p className="text-[11px] text-muted-foreground">Las columnas que solo están en Smarter se agregarán al final de la hoja cuando Smarter empiece a escribir respuestas en ella.</p>
              )}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-border bg-card">
          <header className="flex gap-3 border-b border-border px-4 py-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">
              <Lock className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-foreground">Columnas que exige Survey</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">Van siempre en la misma letra y con esta cabecera exacta. Smarter las llena así:</p>
            </div>
          </header>
          <ul className="divide-y divide-border">
            {fixedCols.map((c) => (
              <li key={c.letter} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center">
                <span className="flex h-6 w-9 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs font-semibold text-foreground">{c.letter}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">{c.header}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{c.letter === "M" ? "Pregunta del cuestionario que responde el municipio de la encuesta" : KIND_LABEL[c.kind]}</p>
                </div>
                {c.letter === "M" && (
                  <div className="w-full sm:w-72">
                    <DropdownSelect value={mColumn?.fieldName ?? ""} onChange={(v) => void setMunicipality(v)} options={municipalityOptions} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-4 py-2 text-[11px] leading-relaxed text-muted-foreground">
            La cédula sale del contacto encuestador que hizo la encuesta (su número de documento), no de una pregunta. Si el encuestador no tiene cédula en su contacto, Survey marcará la encuesta como no válida.
          </p>
        </section>

        <section className="rounded-xl border border-border bg-card">
          <header className="flex flex-col gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">
                <Columns3 className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Preguntas y demás columnas</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">En el orden de la hoja. La cabecera es el texto exacto que verá Survey; si el proyecto ya tiene hoja, debe coincidir con ella.</p>
              </div>
            </div>
          </header>
          <ul className="divide-y divide-border">
            {otherCols.length === 0 && <li className="px-4 py-3 text-xs text-muted-foreground">Aún no hay preguntas. Créalas en la pestaña «Preguntas».</li>}
            {otherCols.map((c) => (
              <li key={c.letter} className="flex items-start gap-3 px-4 py-2.5">
                <span className="mt-0.5 flex h-6 w-9 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs font-semibold text-foreground">{c.letter}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">{c.header}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>{KIND_LABEL[c.kind]}</span>
                    {c.kind === "question" && !c.orphan && c.questionLabel && <span>· Campo «{c.questionLabel}» ({c.fieldName})</span>}
                    {c.orphan && (
                      <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                        <Unlink className="h-3 w-3" /> Sin pregunta: se borró del cuestionario, la columna se conserva
                      </span>
                    )}
                  </p>
                </div>
                {c.fixed ? (
                  <Badge icon={<Lock className="h-3 w-3" />}>Fija</Badge>
                ) : (
                  <div className="flex shrink-0 gap-1">
                    <button type="button" aria-label={`Editar la cabecera de ${c.letter}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setEditing(c)}>
                      <PencilLine className="h-3.5 w-3.5" />
                    </button>
                    {c.removable && (
                      <button
                        type="button"
                        aria-label={`Quitar la columna ${c.letter}`}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10"
                        onClick={() => setToRemove(c)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {data.hasResponses ? (
            <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">El cuestionario ya tiene respuestas: las columnas ya no se pueden quitar.</p>
          ) : (
            <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
              Mientras no haya respuestas puedes quitar columnas (salvo las fijas). Si la hoja ya tiene esa columna, Smarter no la deja quitar para no correr las demás.
            </p>
          )}
        </section>

        <section className="rounded-xl border border-border bg-card">
          <header className="flex flex-col gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Control de revisión (al final de la hoja)</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  No es parte de la encuesta: sale de la revisión de cada respuesta. Va siempre después de la última pregunta y se corre solo cuando agregas preguntas.
                </p>
              </div>
            </div>
            <button type="button" className={secondaryButton} disabled={busy !== null || !data.survey} onClick={download}>
              {busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Columns3 className="h-3.5 w-3.5" />}
              Descargar hoja para Survey
            </button>
          </header>
          <div className="space-y-2 px-4 py-3">
            <p className="text-[11px] text-muted-foreground">Criterios que usan los revisores (opcionales). Cada uno va como su observación seguida de su estado (Buena, Mala o No define).</p>
            <div className="flex flex-wrap gap-2">
              {REVIEW_CRITERIA.map((c) => {
                const on = data.reviewCriteria.includes(c.key);
                return (
                  <label
                    key={c.key}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${on ? "border-brand-300 bg-brand-50 text-brand-800 dark:bg-brand-700/30 dark:text-brand-100" : "border-border text-foreground"}`}
                  >
                    <input type="checkbox" checked={on} disabled={busy !== null} onChange={(e) => toggleCriterion(c.key, e.target.checked)} />
                    {c.label}
                  </label>
                );
              })}
            </div>
          </div>
          <ul className="divide-y divide-border border-t border-border">
            {data.control.map((c) => (
              <li key={c.header} className="flex items-center gap-3 px-4 py-2">
                <span className="flex h-6 w-9 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs font-semibold text-foreground">{c.letter || "—"}</span>
                <p className="flex-1 text-sm text-foreground">{c.header}</p>
                {c.header === "Estado Final" && <Badge icon={<Lock className="h-3 w-3" />}>Siempre · decide el pago</Badge>}
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
            Survey paga las encuestas con estado final Aprobada o Apr Espec; Anulada y Recuperada no se pagan, y sin estado final la encuesta no entra en la liquidación. Al importar la hoja, Survey solo aplica Aprobada y Anulada; Apr Espec y Recuperada se ponen dentro de Survey.
          </p>
        </section>
      </div>

      {editing && (
        <HeaderModal
          column={editing}
          onClose={() => setEditing(null)}
          onSave={async (header) => {
            try {
              onChange(await reclutamientoApi.updateQuestionnaireColumn(tenantId, editing.letter, header));
              toast.success(`Cabecera de ${editing.letter} actualizada`);
              setEditing(null);
            } catch (e) {
              toast.error(apiError(e, "No se pudo guardar la cabecera"));
            }
          }}
        />
      )}
      <ConfirmModal
        open={!!toRemove}
        onClose={() => setToRemove(null)}
        onConfirm={remove}
        title={`Quitar la columna ${toRemove?.letter ?? ""}`}
        description={
          toRemove && toRemove.kind === "question" && !toRemove.orphan
              ? `La pregunta «${toRemove.questionLabel}» sigue en el cuestionario: tomará la siguiente letra libre. La letra ${toRemove.letter} queda libre para otra pregunta.`
              : "La letra queda libre para la próxima pregunta."
        }
        confirmLabel="Quitar"
        variant="warning"
        loading={busy === "remove"}
      />
      <ConfirmModal
        open={confirmAdopt}
        onClose={() => setConfirmAdopt(false)}
        onConfirm={adopt}
        title="Tomar las columnas de la hoja"
        description="Las columnas de la hoja pasarán al cuestionario con su letra y su cabecera exacta. Las que falten se crearán como preguntas de texto al final del cuestionario; después puedes cambiar su tipo en «Preguntas». Las de revisión no pasan al cuestionario: sus criterios quedan activos en el control de revisión. No se borra nada."
        confirmLabel="Tomar columnas"
        variant="warning"
        loading={busy === "adopt"}
      />
    </div>
  );
}

function Badge({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
      {icon}
      {children}
    </span>
  );
}

function HeaderModal({ column, onClose, onSave }: { column: QuestionnaireColumn; onClose: () => void; onSave: (header: string) => Promise<void> }) {
  const [header, setHeader] = useState(column.header);
  const [saving, setSaving] = useState(false);
  return (
    <ModalShell title={`Cabecera de la columna ${column.letter}`} onClose={onClose} busy={saving}>
      <form
        className="space-y-4 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          await onSave(header.trim());
          setSaving(false);
        }}
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          Escribe el texto exacto de la cabecera en la hoja, con mayúsculas, tildes y signos. Si no coincide, Survey rechaza el Excel al subirlo.
          {column.questionLabel && ` Esta columna guarda las respuestas del campo «${column.questionLabel}».`}
        </p>
        <textarea className={inputClass} rows={3} value={header} onChange={(e) => setHeader(e.target.value)} autoFocus />
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button type="submit" className={primaryButton} disabled={saving || !header.trim() || header.trim() === column.header}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Guardar cabecera
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
