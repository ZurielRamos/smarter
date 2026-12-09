import type { ScoreDimension } from "@/services/reclutamiento";

/** Color del nivel del encuestador. */
export const LEVEL_CLASS: Record<string, string> = {
  A: "bg-emerald-600 text-white",
  B: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200",
  C: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200",
  D: "bg-orange-100 text-orange-800 dark:bg-orange-950/50 dark:text-orange-200",
  E: "bg-red-600 text-white",
};
export const levelClass = (level: string | null | undefined) => LEVEL_CLASS[(level ?? "").charAt(0)] ?? "bg-muted text-muted-foreground";

export const DIM_HINT: Record<ScoreDimension, string> = {
  calidad: "Valor medio de sus encuestas: aprobada por el revisor = 100, anulada = 0; sin revisión, la sugerencia de Calidad (aprobada 100, revisar 60, anulada 0).",
  integridad: "Encuestas sin señales de fraude: coordenadas repetidas, desplazamiento imposible, tiempo entre encuestas, saturación de manzana, municipio o estrato que no cuadran.",
  productividad: "Encuestas válidas por día trabajado frente a la mediana del proyecto (la mediana = 75).",
  cuotas: "Parte de sus encuestas válidas que cuenta en algún segmento (sin sobrecuota).",
};

