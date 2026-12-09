import { Plus, X } from "lucide-react";
import { inputClass, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import type { QualityConfig, QualityRule } from "@/services/reclutamiento";
import { useRuleFieldOptions } from "./ruleConditionsUtil";

/**
 * Editor de condiciones (reglas de calidad y segmentos): campo, operador y valor fijo u otro campo; todas o alguna.
 */
export function RuleConditions({ cfg, rule, onChange, intro }: { cfg: QualityConfig; rule: QualityRule; onChange: (r: QualityRule) => void; intro: string }) {
  const fieldOptions = useRuleFieldOptions(cfg);
  const setCond = (i: number, patch: Partial<QualityRule["conditions"][number]>) => onChange({ ...rule, conditions: rule.conditions.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const needsValue = (op: string) => cfg.operators.find((o) => o.op === op)?.needsValue ?? false;
  const allowsRef = (op: string) => cfg.operators.find((o) => o.op === op)?.allowsRef ?? false;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-foreground">
        {intro}
        <div className="w-28">
          <DropdownSelect
            value={rule.match}
            onChange={(v) => onChange({ ...rule, match: v as QualityRule["match"] })}
            options={[
              { value: "all", label: "todas" },
              { value: "any", label: "alguna" },
            ]}
          />
        </div>
        las condiciones:
      </div>
      <ul className="space-y-2">
        {rule.conditions.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <div className="w-72">
              <DropdownSelect value={c.column} onChange={(v) => setCond(i, { column: v })} options={[{ value: "", label: "Elige el campo o dato" }, ...fieldOptions]} />
            </div>
            <div className="w-60">
              <DropdownSelect
                value={c.op}
                onChange={(v) => setCond(i, { op: v, value: needsValue(v) ? c.value : undefined, ref: needsValue(v) && allowsRef(v) ? c.ref : undefined })}
                options={cfg.operators.map((o) => ({ value: o.op, label: o.label }))}
              />
            </div>
            {needsValue(c.op) && allowsRef(c.op) && (
              <div className="w-36">
                <DropdownSelect
                  value={c.ref !== undefined ? "ref" : "value"}
                  onChange={(v) => setCond(i, v === "ref" ? { ref: "", value: undefined } : { ref: undefined, value: "" })}
                  options={[
                    { value: "value", label: "un valor" },
                    { value: "ref", label: "otro campo o dato" },
                  ]}
                />
              </div>
            )}
            {needsValue(c.op) &&
              (c.ref !== undefined ? (
                <div className="w-72">
                  <DropdownSelect value={c.ref} onChange={(v) => setCond(i, { ref: v })} options={[{ value: "", label: "Elige con qué comparar" }, ...fieldOptions]} />
                </div>
              ) : (
                <input className={`${inputClass} w-44`} value={c.value ?? ""} placeholder="Valor" onChange={(e) => setCond(i, { value: e.target.value })} />
              ))}
            {rule.conditions.length > 1 && (
              <button type="button" aria-label="Quitar condición" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={() => onChange({ ...rule, conditions: rule.conditions.filter((_, k) => k !== i) })}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {rule.conditions.length < 10 && (
          <button type="button" className={secondaryButton} onClick={() => onChange({ ...rule, conditions: [...rule.conditions, { column: "", op: "vacio" }] })}>
            <Plus className="h-3.5 w-3.5" /> Condición
          </button>
        )}
        <span className="text-[11px] text-muted-foreground">
          «Dato» usa el campo asignado en cada fuente (sirve para todas). Los textos se comparan sin tildes ni mayúsculas; si los dos lados tienen un número, se comparan los números. Si usa datos del DANE y la encuesta no tiene ubicación, no aplica.
        </span>
      </div>
    </div>
  );
}
