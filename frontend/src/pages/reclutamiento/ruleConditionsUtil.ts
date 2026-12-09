import { useMemo } from "react";
import type { QualityConfig, QualityRule, ResponseField } from "@/services/reclutamiento";

export const EMPTY_RULE: QualityRule = { match: "all", conditions: [{ column: "", op: "vacio" }] };

const fieldText = (f: ResponseField) => (f.source === "hoja" ? `${f.key} · ${f.label}` : f.label);

/** Opciones de campo para las condiciones: datos comunes, campos de cada fuente y datos del DANE. */
export function useRuleFieldOptions(cfg: QualityConfig) {
  return useMemo(
    () => [
      ...(cfg.dataFields ?? []).map((d) => ({ value: d.key, label: `Dato · ${d.label}` })),
      ...cfg.daneFields.map((d) => ({ value: d.key, label: `DANE · ${d.label}` })),
      ...cfg.fields.map((f) => ({ value: f.key, label: `${f.source === "hoja" ? "Hoja" : "Cuestionario"} · ${fieldText(f)}` })),
    ],
    [cfg.fields, cfg.daneFields, cfg.dataFields],
  );
}

/** Texto de un campo o dato (para mostrar condiciones). */
export function fieldName(cfg: QualityConfig, k: string) {
  if (k.startsWith("dane:")) return `DANE: ${cfg.daneFields.find((d) => d.key === k)?.label ?? k}`;
  if (k.startsWith("dato:")) return cfg.dataFields?.find((d) => d.key === k)?.label ?? k;
  const f = cfg.fields.find((x) => x.key === k);
  return f ? fieldText(f) : k;
}

/** Las condiciones en una frase: «Estrato» es una de «1, 2» y … */
export function ruleText(cfg: QualityConfig, r: QualityRule | null) {
  const opLabel = (op: string) => cfg.operators.find((o) => o.op === op)?.label ?? op;
  if (!r?.conditions.length) return "Sin condiciones";
  return r.conditions.map((c) => `«${fieldName(cfg, c.column)}» ${opLabel(c.op)}${c.ref ? ` «${fieldName(cfg, c.ref)}»` : c.value ? ` «${c.value}»` : ""}`).join(r.match === "any" ? " o " : " y ");
}

/** ¿Las condiciones están completas? */
export function ruleComplete(cfg: QualityConfig, rule: QualityRule) {
  const needsValue = (op: string) => cfg.operators.find((o) => o.op === op)?.needsValue ?? false;
  return rule.conditions.length > 0 && rule.conditions.every((c) => c.column && (!needsValue(c.op) || (c.ref !== undefined ? !!c.ref : !!c.value?.trim())));
}
