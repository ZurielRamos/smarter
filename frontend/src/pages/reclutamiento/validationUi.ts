import type { ValidationResult, ValidationStatus } from "@/services/reclutamiento";

/** Estados de la validación telefónica (etiqueta y estilo del chip). */
export const VALIDATION: Record<ValidationStatus, { label: string; cls: string }> = {
  pendiente: { label: "En cola", cls: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300" },
  enviada: { label: "Enviada", cls: "bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300" },
  por_llamar: { label: "Por llamar", cls: "bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300" },
  confirmada: { label: "Confirmada", cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" },
  negada: { label: "Negada", cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300" },
  sin_respuesta: { label: "Sin respuesta", cls: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" },
  numero_invalido: { label: "Número inválido", cls: "bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300" },
  error: { label: "Error de envío", cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" },
};
export const VALIDATION_ORDER: ValidationStatus[] = ["pendiente", "enviada", "por_llamar", "confirmada", "negada", "sin_respuesta", "numero_invalido", "error"];
export const RESULT_OPTIONS: { value: ValidationResult | "por_llamar"; label: string }[] = [
  { value: "confirmada", label: "Confirmó la encuesta" },
  { value: "negada", label: "Negó la encuesta" },
  { value: "sin_respuesta", label: "No contestó" },
  { value: "numero_invalido", label: "Número equivocado o inválido" },
  { value: "por_llamar", label: "Volver a llamar" },
];
export const EVENT_LABEL: Record<string, string> = {
  encolada: "En cola",
  enviada: "Plantilla enviada",
  reintento: "Reintento",
  escalada: "Pasó a llamada",
  respuesta: "Respuesta",
  resultado: "Resultado",
  llamada: "Llamada",
  error: "Error",
};
