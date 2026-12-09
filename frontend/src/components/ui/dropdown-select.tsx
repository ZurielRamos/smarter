import { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check, Search } from "lucide-react";
import { cn } from "@/lib/utils";

interface Option {
  value: string;
  label: string;
}

interface DropdownSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  className?: string;
  /** Buscador en el menú. Por defecto, cuando hay más de 8 opciones. */
  searchable?: boolean;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function DropdownSelect({ value, onChange, options, className, searchable }: DropdownSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const withSearch = searchable ?? options.length > 8;
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Posición del menú en coordenadas de viewport (el menú se renderiza en un
  // portal en <body> para que NINGÚN ancestro con overflow lo recorte).
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const selected = options.find((o) => o.value === value);

  const updatePosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const menuMaxHeight = 320;
    const spaceBelow = window.innerHeight - r.bottom;
    // Si no cabe debajo y hay más espacio arriba, abrir hacia arriba.
    const openUp = spaceBelow < Math.min(menuMaxHeight, 200) && r.top > spaceBelow;
    setPos({
      top: openUp ? r.top - 4 : r.bottom + 4,
      left: r.left,
      width: r.width,
    });
    // Guardamos también si abre hacia arriba usando top negativo via transform.
    (updatePosition as any)._openUp = openUp;
  }, []);

  const toggle = () => {
    if (!open) {
      updatePosition();
      setQuery("");
    }
    setOpen((v) => !v);
  };

  // Todas las palabras de la búsqueda, sin tildes ni mayúsculas.
  const words = fold(query).split(/\s+/).filter(Boolean);
  const shown = words.length ? options.filter((o) => words.every((w) => fold(o.label).includes(w))) : options;
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const reposition = () => updatePosition();
    document.addEventListener("mousedown", handleClick);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, updatePosition]);

  const openUp = (updatePosition as any)._openUp as boolean | undefined;

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      <button
        type="button"
        onClick={toggle}
        className={cn(
          "flex items-center justify-between gap-2 w-full px-3 py-2 text-sm border rounded-lg bg-card whitespace-nowrap transition-colors",
          open ? "border-brand-400 ring-1 ring-brand-400" : "border-border hover:border-border"
        )}
      >
        <span className="font-medium text-foreground truncate" title={selected?.label || value}>
          {selected?.label || value}
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform shrink-0", open && "rotate-180")} />
      </button>

      {open && pos &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: "fixed",
              top: openUp ? undefined : pos.top,
              bottom: openUp ? window.innerHeight - pos.top : undefined,
              left: pos.left,
              minWidth: pos.width,
              // Ancho suficiente para leer opciones largas, sin salirse de la pantalla.
              width: withSearch ? Math.min(Math.max(pos.width, 420), window.innerWidth - pos.left - 8) : undefined,
              maxWidth: Math.max(pos.width, Math.min(520, window.innerWidth - pos.left - 8)),
            }}
            className="z-[9999] flex max-h-[320px] flex-col bg-card border border-border rounded-lg shadow-lg"
          >
            {withSearch && (
              <div className="relative border-b border-border p-1.5">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setOpen(false);
                    if (e.key === "Enter" && shown[0]) {
                      e.preventDefault();
                      pick(shown[0].value);
                    }
                  }}
                  placeholder="Buscar…"
                  aria-label="Buscar opción"
                  className="w-full rounded-md border border-border bg-background py-1.5 pl-7 pr-2 text-sm outline-none focus:border-brand-400"
                />
              </div>
            )}
            <div className="overflow-y-auto p-1">
              {shown.length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">Sin resultados</p>}
              {shown.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  title={option.label}
                  onClick={() => pick(option.value)}
                  className={cn(
                    "flex items-start gap-2 w-full px-3 py-1.5 text-sm rounded-md text-left transition-colors",
                    option.value === value ? "bg-brand-50 text-brand-700" : "text-foreground hover:bg-muted",
                  )}
                >
                  <Check className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", option.value === value ? "opacity-100" : "opacity-0")} />
                  <span className={withSearch ? "break-words" : "truncate"}>{option.label}</span>
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
