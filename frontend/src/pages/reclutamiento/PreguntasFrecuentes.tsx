import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { reclutamientoApi, type FaqItem } from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";
import { useTenantId } from "./useTenantId";

const MAX_ITEMS = 30;

/** Preguntas y respuestas frecuentes del proyecto. La landing las muestra en su sección de preguntas. */
export function PreguntasFrecuentes() {
  const tenantId = useTenantId();
  const [items, setItems] = useState<FaqItem[] | null>(null);
  const [saved, setSaved] = useState("[]");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    let alive = true;
    reclutamientoApi
      .getFaq(tenantId)
      .then((list) => {
        if (!alive) return;
        setItems(list);
        setSaved(JSON.stringify(list));
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [tenantId]);

  if (error) return <p className="p-5 text-sm text-red-600">No se pudieron cargar las preguntas frecuentes</p>;
  if (!items) return <Spinner />;

  const update = (i: number, patch: Partial<FaqItem>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    setItems(next);
  };
  const dirty = JSON.stringify(items) !== saved;
  const incomplete = items.some((x) => !x.question.trim() || !x.answer.trim());

  async function save() {
    if (!items || incomplete) return;
    setSaving(true);
    try {
      const out = await reclutamientoApi.saveFaq(tenantId, items);
      setItems(out);
      setSaved(JSON.stringify(out));
      toast.success("Preguntas frecuentes guardadas");
    } catch (e: any) {
      const msg = e?.response?.data?.message;
      toast.error(Array.isArray(msg) ? msg.join(", ") : msg || "No se pudieron guardar las preguntas");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader title="Preguntas frecuentes" subtitle="Las dudas más comunes del proyecto, con su respuesta. Se muestran en la landing.">
        <button type="button" onClick={save} disabled={!dirty || incomplete || saving} className={primaryButton}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Guardar
        </button>
      </SectionHeader>
      <div className="flex-1 overflow-y-auto p-5">
      <div className="max-w-2xl space-y-3">
        {items.length === 0 && (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">Aún no hay preguntas.</p>
        )}

        {items.map((q, i) => (
          <div key={i} className="rounded-lg border border-border bg-background p-3">
            <div className="flex items-start gap-2">
              <div className="grid flex-1 gap-2">
                <input
                  aria-label={`Pregunta ${i + 1}`}
                  placeholder="Pregunta"
                  value={q.question}
                  maxLength={200}
                  onChange={(e) => update(i, { question: e.target.value })}
                  className={inputClass}
                />
                <textarea
                  aria-label={`Respuesta ${i + 1}`}
                  placeholder="Respuesta"
                  rows={3}
                  value={q.answer}
                  maxLength={1000}
                  onChange={(e) => update(i, { answer: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div className="flex flex-col">
                <button type="button" aria-label={`Subir pregunta ${i + 1}`} disabled={i === 0} onClick={() => move(i, -1)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-30">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Bajar pregunta ${i + 1}`} disabled={i === items.length - 1} onClick={() => move(i, 1)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-30">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Quitar pregunta ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-rose-500">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}

        <button type="button" disabled={items.length >= MAX_ITEMS} onClick={() => setItems([...items, { question: "", answer: "" }])} className={secondaryButton}>
          <Plus className="h-3.5 w-3.5" /> Agregar pregunta
        </button>
        {incomplete && <p className="text-[11px] text-amber-700 dark:text-amber-300">Cada pregunta necesita su respuesta para poder guardar.</p>}
      </div>
      </div>
    </div>
  );
}
