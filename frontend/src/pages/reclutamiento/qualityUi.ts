import type { QualityOutcome, QualitySeverity, QualitySuggestion, ReviewEstado } from "@/services/reclutamiento";

export const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};
export const SUGGESTION: Record<QualitySuggestion, { label: string; cls: string }> = {
  aprobada: { label: "Aprobada", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" },
  revisar: { label: "Revisar", cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" },
  anulada: { label: "Anulada", cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300" },
};
export const REVIEW: Record<ReviewEstado, { label: string; cls: string }> = {
  aprobada: { label: "Aprobada", cls: "bg-emerald-600 text-white" },
  anulada: { label: "Anulada", cls: "bg-red-600 text-white" },
};
export const OUTCOME: Record<QualityOutcome, { dot: string; label: string }> = {
  pasa: { dot: "bg-emerald-500", label: "Pasa" },
  alerta: { dot: "bg-amber-500", label: "Alerta" },
  falla: { dot: "bg-red-500", label: "Falla" },
  no_aplica: { dot: "bg-gray-300 dark:bg-gray-600", label: "No aplica" },
};
export const SEVERITY_LABEL: Record<QualitySeverity, string> = { bloqueante: "Bloqueante", alerta: "Alerta", informativo: "Informativo" };
