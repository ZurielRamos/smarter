import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Search, X } from "lucide-react";
import { api } from "@/services/api";

interface TenantOption {
  id: string;
  name: string;
  slug?: string;
}

interface TenantSearchSelectProps {
  /** ID de la cuenta seleccionada ("" = ninguna) */
  value: string;
  onChange: (id: string) => void;
  /** Omite esta cuenta y sus descendientes de los resultados */
  excludeId?: string;
  /** Solo cuentas marcadas como Cuenta Organización */
  organizationsOnly?: boolean;
  /** Texto de «ninguna» (también el del botón para quitar) */
  emptyLabel?: string;
  placeholder?: string;
  className?: string;
}

/** Selector de cuentas con búsqueda en el servidor (soporta muchas cuentas). */
export function TenantSearchSelect({
  value,
  onChange,
  excludeId,
  organizationsOnly = false,
  emptyLabel = "Sin cuenta padre",
  placeholder = emptyLabel,
  className = "",
}: TenantSearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<TenantOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<TenantOption | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Resuelve el nombre de la cuenta seleccionada cuando solo se conoce el ID.
  useEffect(() => {
    if (!value) {
      setSelected(null);
      return;
    }
    if (selected?.id === value) return;
    let cancelled = false;
    api
      .get<TenantOption>(`/tenants/${value}`)
      .then(({ data }) => !cancelled && setSelected({ id: data.id, name: data.name, slug: data.slug }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Búsqueda con debounce mientras el desplegable está abierto.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .get<TenantOption[]>("/tenants/search", { params: { q: query, limit: 20, excludeId, organizationsOnly: organizationsOnly || undefined } })
        .then(({ data }) => !cancelled && setOptions(data))
        .catch(() => !cancelled && setOptions([]))
        .finally(() => !cancelled && setLoading(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, excludeId, organizationsOnly]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (opt: TenantOption | null) => {
    setSelected(opt);
    onChange(opt?.id ?? "");
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-border bg-background text-sm text-left focus:outline-none focus:ring-2 focus:ring-brand-500"
      >
        <span className={selected ? "text-foreground truncate" : "text-muted-foreground truncate"}>
          {selected?.name ?? placeholder}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {value && (
            <span
              role="button"
              aria-label={`Quitar: ${emptyLabel}`}
              onClick={(e) => {
                e.stopPropagation();
                pick(null);
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </span>
          )}
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        </span>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-lg border border-border bg-card shadow-lg">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre..."
              className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
          <ul className="max-h-56 overflow-y-auto py-1">
            <li>
              <button
                type="button"
                onClick={() => pick(null)}
                className="w-full px-3 py-2 text-sm text-left text-muted-foreground hover:bg-muted"
              >
                {emptyLabel}
              </button>
            </li>
            {options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => pick(o)}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm text-left text-foreground hover:bg-muted"
                >
                  <span className="truncate">{o.name}</span>
                  {o.id === value && <Check className="h-4 w-4 text-brand-600 shrink-0" />}
                </button>
              </li>
            ))}
            {!loading && options.length === 0 && (
              <li className="px-3 py-2 text-sm text-muted-foreground">Sin resultados</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
