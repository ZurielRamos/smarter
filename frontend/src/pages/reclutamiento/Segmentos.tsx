import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, Filter, Gift, Info, Loader2, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, Segmented, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import {
  reclutamientoApi,
  type Segment,
  type SegmentContractType,
  type SegmentFields,
  type SegmentList,
  type SurveyAnswer,
  type SurveyQuestion,
} from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";

const CONTRACT_TYPES: { value: string; label: string; help: string }[] = [
  { value: "", label: "Sin definir", help: "Survey lo deduce del nombre o la descripción." },
  { value: "0", label: "Todos", help: "Aplica a cualquier persona, sin validar su contrato." },
  { value: "1", label: "Coordinador", help: "Solo para quien dirige un grupo." },
  { value: "2", label: "Encuestador coordinado", help: "Solo para encuestadores con coordinador." },
  { value: "3", label: "Encuestador independiente", help: "Solo para encuestadores sin coordinador." },
];
const contractLabel = (t: SegmentContractType | null) => CONTRACT_TYPES.find((c) => c.value === (t == null ? "" : String(t)))?.label ?? "Sin definir";

const money = (n: number) => n.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

type Kind = "criteria" | "bonus";
type Sample = "unset" | "yes" | "no";

/** Segmentos del proyecto: las tarifas con las que se calculan las liquidaciones. */
export function Segmentos() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant.id;

  const [data, setData] = useState<SegmentList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Segment | "new" | null>(null);
  const [toDelete, setToDelete] = useState<Segment | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reload = () => {
    if (!tenantId) return;
    reclutamientoApi
      .getSegments(tenantId)
      .then(setData)
      .catch(() => setError("No se pudieron cargar los segmentos"));
  };
  useEffect(reload, [tenantId]);

  const syncing = !!data?.syncing;
  const criteria = useMemo(() => (data?.segments ?? []).filter((s) => s.questionId != null), [data]);
  const bonuses = useMemo(() => (data?.segments ?? []).filter((s) => s.questionId == null), [data]);

  async function remove() {
    if (!tenantId || !toDelete) return;
    setDeleting(true);
    try {
      await reclutamientoApi.deleteSegment(tenantId, toDelete.id);
      toast.success(syncing ? "Segmento borrado. Se borrará en Survey en unos segundos." : "Segmento borrado");
      reload();
    } catch (e) {
      toast.error(apiError(e, "No se pudo borrar el segmento"));
    } finally {
      setDeleting(false);
      setToDelete(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title="Segmentos" subtitle="Las tarifas con las que se calculan las liquidaciones del proyecto">
        <button type="button" className={primaryButton} onClick={() => setEditing("new")} disabled={!data}>
          <Plus className="h-3.5 w-3.5" />
          Nuevo segmento
        </button>
      </SectionHeader>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 p-5">
          <Explainer syncing={syncing} />

          {syncing && data && !data.projectInSurvey && (
            <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-foreground dark:border-amber-600/50 dark:bg-amber-500/10">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p className="leading-relaxed">
                El proyecto aún no está en Survey. Puedes crear segmentos ahora: se enviarán cuando el proyecto se cree o se vincule desde la ficha General. Los criterios por respuesta solo se pueden elegir cuando el proyecto ya está en Survey.
              </p>
            </div>
          )}

          {error ? (
            <p className="text-sm text-red-600">{error}</p>
          ) : !data ? (
            <Spinner />
          ) : data.segments.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center">
              <Tags className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium text-foreground">Este proyecto aún no tiene segmentos</p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                {syncing
                  ? "Sin segmentos, Survey no puede crear periodos ni liquidaciones. Empieza por la tarifa principal: por ejemplo, «Encuesta efectiva» con su valor."
                  : "Crea la tarifa principal del proyecto, por ejemplo «Encuesta efectiva» con su valor."}
              </p>
              <button type="button" className={`${primaryButton} mt-4`} onClick={() => setEditing("new")}>
                <Plus className="h-3.5 w-3.5" />
                Crear el primer segmento
              </button>
            </div>
          ) : (
            <>
              {(syncing || criteria.length > 0) && (
                <Group
                  icon={<Filter className="h-4 w-4" />}
                  title="Por criterio de respuesta"
                  description="Se pagan por cada encuesta aprobada cuya respuesta coincide con el criterio."
                  segments={criteria}
                  empty="Aún no hay segmentos por criterio."
                  onEdit={setEditing}
                  onDelete={setToDelete}
                />
              )}
              <Group
                icon={<Gift className="h-4 w-4" />}
                title={criteria.length > 0 || syncing ? "Sin criterio (bonificaciones y tarifas generales)" : "Segmentos del proyecto"}
                description="No dependen de una respuesta: se asignan al liquidar, por ejemplo un bono o una tarifa fija."
                segments={bonuses}
                empty="Aún no hay segmentos sin criterio."
                onEdit={setEditing}
                onDelete={setToDelete}
              />
            </>
          )}
        </div>
      </div>

      {editing && tenantId && data && (
        <SegmentModal
          tenantId={tenantId}
          segment={editing === "new" ? null : editing}
          syncing={syncing}
          projectInSurvey={data.projectInSurvey}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      <ConfirmModal
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title={`¿Borrar «${toDelete?.name ?? ""}»?`}
        description={
          syncing
            ? "También se borrará en Survey. Si el segmento ya se usó en liquidaciones o periodos, Survey no lo deja borrar: en ese caso volverá a aparecer aquí y verás el aviso en el estado de la sincronización."
            : "El segmento se borrará de este proyecto."
        }
        confirmLabel="Borrar"
        variant="danger"
        loading={deleting}
      />
    </div>
  );
}

function Explainer({ syncing }: { syncing: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-muted/40 p-4">
      <div className="flex gap-3">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
        <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p className="text-sm font-medium text-foreground">¿Qué es un segmento?</p>
          <p>
            Es una tarifa: un nombre y un valor por unidad. Al liquidar, cada encuestador recibe <b className="text-foreground">unidades × valor</b> por cada segmento.
            {syncing && " Son los valores que Survey usa de verdad; los «precios» de la ficha General son solo informativos."}
          </p>
          <ul className="list-disc space-y-1 pl-4">
            {syncing && (
              <li>
                <b className="text-foreground">Por criterio:</b> se paga cuando la respuesta a una pregunta del cuestionario coincide. Ejemplo: «Estrato» = «3» paga $12.000.
              </li>
            )}
            <li>
              <b className="text-foreground">{syncing ? "Sin criterio:" : "Tarifas:"}</b> {syncing ? "bonos o tarifas que se asignan al liquidar." : "cada segmento es un concepto de pago con su valor."}
            </li>
            <li>
              <b className="text-foreground">Afecta la muestra:</b> si sus unidades cuentan como encuestas hechas. Un bono normalmente no.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}

function Group({
  icon,
  title,
  description,
  segments,
  empty,
  onEdit,
  onDelete,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  segments: Segment[];
  empty: string;
  onEdit: (s: Segment) => void;
  onDelete: (s: Segment) => void;
}) {
  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="flex gap-3 border-b border-border px-4 py-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">{icon}</span>
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {title} <span className="font-normal text-muted-foreground">· {segments.length}</span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        </div>
      </header>
      {segments.length === 0 ? (
        <p className="p-4 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {segments.map((s) => (
            <li key={s.id} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{s.name}</span>
                  <SyncBadge state={s.syncState} surveyId={s.surveyId} />
                </div>
                {s.questionId != null && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Si <b className="text-foreground">{s.questionLabel ?? `pregunta ${s.questionId}`}</b> = <b className="text-foreground">{s.answerLabel ?? `respuesta ${s.answerId}`}</b>
                    {s.questionIdAdd != null && (
                      <>
                        {" "}
                        y <b className="text-foreground">{s.questionAddLabel ?? `pregunta ${s.questionIdAdd}`}</b> = <b className="text-foreground">{s.answerAddLabel ?? `respuesta ${s.answerIdAdd}`}</b>
                      </>
                    )}
                  </p>
                )}
                <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span>Contrato: {contractLabel(s.contractType)}</span>
                  <span>{s.affectsSample == null ? "Muestra: sin definir" : s.affectsSample ? "Cuenta para la muestra" : "No cuenta para la muestra"}</span>
                </p>
                {s.description && <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{s.description}</p>}
              </div>
              <span className="shrink-0 text-sm font-semibold text-foreground">{money(s.value)}</span>
              <div className="flex shrink-0 gap-1">
                <button type="button" aria-label={`Editar ${s.name}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => onEdit(s)}>
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Borrar ${s.name}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" onClick={() => onDelete(s)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SyncBadge({ state, surveyId }: { state: Segment["syncState"]; surveyId: number | null }) {
  if (state === "local") return null;
  if (state === "synced") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-1.5 py-0.5 text-[10px] font-medium text-green-800 dark:bg-green-500/15 dark:text-green-300">
        <CheckCircle2 className="h-3 w-3" /> En Survey #{surveyId}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
      <Clock className="h-3 w-3" /> Enviando a Survey
    </span>
  );
}

// ───────────────────────────── Crear y editar ─────────────────────────────

function SegmentModal({
  tenantId,
  segment,
  syncing,
  projectInSurvey,
  onClose,
  onSaved,
}: {
  tenantId: string;
  segment: Segment | null;
  syncing: boolean;
  projectInSurvey: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const canUseCriteria = syncing && projectInSurvey;
  const [kind, setKind] = useState<Kind>(segment?.questionId != null ? "criteria" : "bonus");
  const [name, setName] = useState(segment?.name ?? "");
  const [value, setValue] = useState<number | null>(segment?.value ?? null);
  const [description, setDescription] = useState(segment?.description ?? "");
  const [sample, setSample] = useState<Sample>(segment?.affectsSample == null ? "unset" : segment.affectsSample ? "yes" : "no");
  const [contractType, setContractType] = useState(segment?.contractType == null ? "" : String(segment.contractType));
  const [q1, setQ1] = useState(segment?.questionId != null ? String(segment.questionId) : "");
  const [a1, setA1] = useState(segment?.answerId != null ? String(segment.answerId) : "");
  const [useSecond, setUseSecond] = useState(segment?.questionIdAdd != null);
  const [q2, setQ2] = useState(segment?.questionIdAdd != null ? String(segment.questionIdAdd) : "");
  const [a2, setA2] = useState(segment?.answerIdAdd != null ? String(segment.answerIdAdd) : "");
  const [questions, setQuestions] = useState<SurveyQuestion[] | null>(null);
  const [answers1, setAnswers1] = useState<SurveyAnswer[] | null>(null);
  const [answers2, setAnswers2] = useState<SurveyAnswer[] | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!canUseCriteria) return;
    reclutamientoApi
      .getSurveyQuestions(tenantId)
      .then(setQuestions)
      .catch((e) => setLookupError(apiError(e, "No se pudieron traer las preguntas de Survey")));
  }, [tenantId, canUseCriteria]);

  useEffect(() => {
    if (!q1 || !canUseCriteria) return setAnswers1(null);
    reclutamientoApi.getSurveyAnswers(tenantId, Number(q1)).then(setAnswers1).catch(() => setAnswers1([]));
  }, [tenantId, q1, canUseCriteria]);
  useEffect(() => {
    if (!q2 || !canUseCriteria) return setAnswers2(null);
    reclutamientoApi.getSurveyAnswers(tenantId, Number(q2)).then(setAnswers2).catch(() => setAnswers2([]));
  }, [tenantId, q2, canUseCriteria]);

  const questionOptions = (exclude?: string) => [
    { value: "", label: "Elige una pregunta" },
    ...(questions ?? []).filter((q) => String(q.id) !== exclude).map((q) => ({ value: String(q.id), label: `${q.letter ? `${q.letter}. ` : ""}${q.nombre}${q.active ? "" : " (ya no está en el Drive)"}` })),
  ];
  const answerOptions = (list: SurveyAnswer[] | null, current: string, currentLabel: string | null) => {
    const opts = [{ value: "", label: list ? "Elige una respuesta" : "Elige primero la pregunta" }, ...(list ?? []).map((a) => ({ value: String(a.id), label: a.nombre }))];
    if (current && !opts.some((o) => o.value === current)) opts.push({ value: current, label: currentLabel ?? `Respuesta ${current}` });
    return opts;
  };

  const labelOf = <T extends { id: number; nombre: string }>(list: T[] | null, id: string, fallback: string | null) => list?.find((x) => String(x.id) === id)?.nombre ?? fallback;

  const missing: string[] = [];
  if (!name.trim()) missing.push("el nombre");
  if (value == null) missing.push("el valor");
  if (kind === "criteria") {
    if (!q1 || !a1) missing.push("la pregunta y la respuesta del criterio");
    if (useSecond && (!q2 || !a2)) missing.push("la pregunta y la respuesta del segundo criterio");
  }

  async function save() {
    if (missing.length) return;
    setSaving(true);
    const criteriaOn = kind === "criteria" && canUseCriteria;
    const input: Partial<SegmentFields> = {
      name: name.trim(),
      value: value!,
      description: description.trim(),
      affectsSample: sample === "unset" ? null : sample === "yes",
      contractType: contractType === "" ? null : (Number(contractType) as SegmentContractType),
      // Si no se pueden elegir criterios (sin Survey), no se envían: los que ya tuviera se conservan.
      ...(canUseCriteria
        ? {
            questionId: criteriaOn ? Number(q1) : null,
            questionLabel: criteriaOn ? labelOf(questions?.map((q) => ({ id: q.id, nombre: q.nombre })) ?? null, q1, segment?.questionLabel ?? null) : null,
            answerId: criteriaOn ? Number(a1) : null,
            answerLabel: criteriaOn ? labelOf(answers1, a1, segment?.answerLabel ?? null) : null,
            questionIdAdd: criteriaOn && useSecond ? Number(q2) : null,
            questionAddLabel: criteriaOn && useSecond ? labelOf(questions?.map((q) => ({ id: q.id, nombre: q.nombre })) ?? null, q2, segment?.questionAddLabel ?? null) : null,
            answerIdAdd: criteriaOn && useSecond ? Number(a2) : null,
            answerAddLabel: criteriaOn && useSecond ? labelOf(answers2, a2, segment?.answerAddLabel ?? null) : null,
          }
        : {}),
    };
    try {
      if (segment) await reclutamientoApi.updateSegment(tenantId, segment.id, input);
      else await reclutamientoApi.createSegment(tenantId, input);
      toast.success(syncing ? "Segmento guardado. Se enviará a Survey en unos segundos." : "Segmento guardado");
      onSaved();
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar el segmento"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell title={segment ? `Editar «${segment.name}»` : "Nuevo segmento"} onClose={onClose} busy={saving} wide>
      <form
        className="space-y-5 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {syncing && (
          <Segmented<Kind>
            label="¿Cómo se paga?"
            value={kind}
            onChange={setKind}
            options={[
              { value: "bonus", label: "Sin criterio", description: "Bono o tarifa que se asigna al liquidar." },
              {
                value: "criteria",
                label: "Por criterio de respuesta",
                description: canUseCriteria ? "Por cada encuesta aprobada cuya respuesta coincide." : "Disponible cuando el proyecto esté en Survey.",
              },
            ]}
            disabled={!canUseCriteria && kind === "bonus"}
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field label="Nombre" help="Cómo aparece en la liquidación. Ejemplo: «Encuesta efectiva estrato 3».">
            <input className={inputClass} maxLength={255} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="Valor por unidad" help="En pesos, sin puntos. Se multiplica por las unidades.">
            <NumberField value={value} onChange={setValue} min={0} decimals={2} placeholder="12000" className={inputClass} />
          </Field>
        </div>

        {kind === "criteria" && syncing && (
          <div className="space-y-4 rounded-xl border border-border bg-muted/30 p-4">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Elige la pregunta del cuestionario y la respuesta que activa este pago. Las preguntas vienen de la hoja de Drive del proyecto en Survey.
            </p>
            {!canUseCriteria ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">El proyecto aún no está en Survey: no hay preguntas para elegir.</p>
            ) : lookupError ? (
              <p className="text-xs text-red-600">{lookupError}</p>
            ) : !questions ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Trayendo preguntas de Survey…
              </p>
            ) : questions.length === 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">El proyecto no tiene preguntas en Survey. Survey las carga desde la hoja de Drive del proyecto.</p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Pregunta">
                    <DropdownSelect value={q1} onChange={(v) => { setQ1(v); setA1(""); }} options={questionOptions(q2)} />
                  </Field>
                  <Field label="Respuesta que paga">
                    <DropdownSelect value={a1} onChange={setA1} options={answerOptions(answers1, a1, segment?.answerLabel ?? null)} />
                  </Field>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input type="checkbox" className="h-3.5 w-3.5 accent-brand-600" checked={useSecond} onChange={(e) => setUseSecond(e.target.checked)} />
                  Agregar un segundo criterio (deben cumplirse los dos)
                </label>
                {useSecond && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Segunda pregunta">
                      <DropdownSelect value={q2} onChange={(v) => { setQ2(v); setA2(""); }} options={questionOptions(q1)} />
                    </Field>
                    <Field label="Respuesta">
                      <DropdownSelect value={a2} onChange={setA2} options={answerOptions(answers2, a2, segment?.answerAddLabel ?? null)} />
                    </Field>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <Segmented<Sample>
          label="¿Cuenta para la muestra?"
          hint={
            sample === "yes"
              ? "Sí: sus unidades se cuentan como encuestas hechas y bajan la muestra restante."
              : sample === "no"
                ? "No: se paga como otro concepto, sin contar como encuesta (lo normal en un bono)."
                : "Elige Sí si cada unidad es una encuesta realizada."
          }
          value={sample}
          onChange={setSample}
          options={[
            { value: "unset", label: "Sin definir" },
            { value: "yes", label: "Sí" },
            { value: "no", label: "No" },
          ]}
        />

        <Field label="¿A quién aplica?" help={CONTRACT_TYPES.find((c) => c.value === contractType)?.help}>
          <DropdownSelect value={contractType} onChange={setContractType} options={CONTRACT_TYPES.map(({ value, label }) => ({ value, label }))} />
        </Field>

        <Field label="Descripción" help="Opcional. Una nota para quien liquida: cuándo aplica, condiciones, etc.">
          <textarea className={inputClass} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>

        <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11px] text-muted-foreground">
            {missing.length ? <span className="text-amber-700 dark:text-amber-300">Falta {missing.join(", ")}.</span> : value != null ? `Cada unidad paga ${money(value)}.` : ""}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button type="submit" className={primaryButton} disabled={saving || missing.length > 0}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {segment ? "Guardar cambios" : "Crear segmento"}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-foreground">{label}</span>
      {children}
      {help && <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">{help}</span>}
    </div>
  );
}
