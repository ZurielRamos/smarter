import { levelClass } from "./scoreConstants";

export function LevelBadge({ level, className = "" }: { level: string | null | undefined; className?: string }) {
  if (!level) return null;
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${levelClass(level)} ${className}`}>{level}</span>;
}

const barColor = (v: number) => (v >= 90 ? "bg-emerald-500" : v >= 80 ? "bg-emerald-400" : v >= 70 ? "bg-amber-400" : v >= 60 ? "bg-orange-400" : "bg-red-500");

/** Barra de una dimensión del score (0–100). */
export function ScoreBar({ label, value, weight, hint }: { label: string; value: number | null; weight?: number; hint?: string }) {
  return (
    <div title={hint}>
      <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground">
          {label}
          {weight !== undefined && <span className="text-[10px] text-muted-foreground"> · {weight}%</span>}
        </span>
        <span className="font-semibold text-foreground">{value === null ? "—" : Math.round(value)}</span>
      </div>
      <span className="block h-1.5 overflow-hidden rounded-full bg-muted">{value !== null && <span className={`block h-full ${barColor(value)}`} style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />}</span>
    </div>
  );
}

/** Mini gráfica de la evolución del score general. */
export function Sparkline({ values }: { values: (number | null)[] }) {
  const v = values.map((x) => (x === null ? null : Math.max(0, Math.min(100, x))));
  const pts = v.map((x, i) => (x === null ? null : `${(i / Math.max(1, v.length - 1)) * 100},${100 - x}`)).filter(Boolean);
  if (pts.length < 2) return null;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-10 w-full" aria-label="Evolución del score general">
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="3" vectorEffect="non-scaling-stroke" className="text-brand-600" />
    </svg>
  );
}
