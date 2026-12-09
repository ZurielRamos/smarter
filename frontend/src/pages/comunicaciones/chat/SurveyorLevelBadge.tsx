import type { Conversation } from "./types";

/** Estados del encuestador en el proyecto que cuentan como contrato firmado. */
const SIGNED = new Set(["contrato firmado", "activo"]);
const COLOR: Record<string, string> = {
  A: "bg-emerald-600 text-white",
  B: "bg-emerald-400 text-white",
  C: "bg-amber-400 text-white",
  D: "bg-orange-500 text-white",
  E: "bg-red-600 text-white",
};

/**
 * Nivel del encuestador (A–E) en la esquina inferior izquierda del avatar: solo en cuentas reclutadoras y para
 * contactos con contrato firmado. Sin nivel aún (menos de 10 encuestas), un punto gris.
 */
export function SurveyorLevelBadge({ record, size = "sm" }: { record: Conversation["record"]; size?: "sm" | "xs" }) {
  const cd = (record as { customData?: Record<string, unknown> } | null | undefined)?.customData;
  const estado = String(cd?.estado_proyecto ?? "").toLowerCase();
  if (!cd || !SIGNED.has(estado)) return null;
  const level = typeof cd.nivel_encuestador === "string" ? cd.nivel_encuestador : "";
  const score = typeof cd.score_general === "number" ? Math.round(cd.score_general) : null;
  const letter = /^[A-E]\b/.test(level) ? level.charAt(0) : null;
  const dim = size === "xs" ? "h-3.5 w-3.5 text-[7px]" : "h-4 w-4 text-[8px]";
  return (
    <span
      className={`absolute -bottom-0.5 -left-0.5 flex items-center justify-center rounded-full border-2 border-card font-bold leading-none shadow-sm ${dim} ${letter ? COLOR[letter] : "bg-gray-300 text-gray-600 dark:bg-gray-600 dark:text-gray-200"}`}
      title={letter ? `Encuestador nivel ${level}${score !== null ? ` · score ${score}` : ""}` : level ? "Encuestador con contrato: aún sin nivel (menos de 10 encuestas)" : "Encuestador con contrato: aún sin encuestas"}
    >
      {letter ?? "·"}
    </span>
  );
}
