import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Layers, Loader2, MapPin, Search, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { qualityApi, type ResponseField, type WorklistRow } from "@/services/reclutamiento";
import { SUGGESTION, apiError } from "./qualityUi";

interface Point {
  lat: number;
  lng: number;
}
interface SearchHit extends Point {
  name: string;
  detail: string;
}
interface DanePoint {
  matchTipo: string;
  distanciaM: number | null;
  manzana: { codigo: string; municipioNombre: string | null; departamentoNombre: string | null; comuna: string | null } | null;
  estrato: { predominante: number | null; pctPredominante: number | null } | null;
  vivienda: { hogares: number } | null;
}

const COLOMBIA = { minLat: -4.3, maxLat: 13.5, minLng: -82, maxLng: -66.8 };
const inColombia = (p: Point) => p.lat >= COLOMBIA.minLat && p.lat <= COLOMBIA.maxLat && p.lng >= COLOMBIA.minLng && p.lng <= COLOMBIA.maxLng && !(p.lat === 0 && p.lng === 0);
const toPoint = (lat: unknown, lng: unknown): Point | null => {
  const p = { lat: Number(String(lat ?? "").replace(",", ".")), lng: Number(String(lng ?? "").replace(",", ".")) };
  return lat != null && lng != null && Number.isFinite(p.lat) && Number.isFinite(p.lng) && inColombia(p) ? p : null;
};
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const metersBetween = (a: Point, b: Point) => {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const distanceText = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toLocaleString("es-CO", { maximumFractionDigits: 1 })} km`);
const pin = (color: string) =>
  L.divIcon({
    className: "",
    iconSize: [26, 34],
    iconAnchor: [13, 34],
    html: `<svg width="26" height="34" viewBox="0 0 26 34"><path d="M13 0C5.8 0 0 5.8 0 13c0 9.7 13 21 13 21s13-11.3 13-21C26 5.8 20.2 0 13 0z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="13" cy="13" r="4.5" fill="#fff"/></svg>`,
  });

/**
 * Reasignar a mano la ubicación de una encuesta: se elige el campo de referencia (p. ej. el barrio declarado), se
 * ubica en el mapa (búsqueda en OpenStreetMap, otras encuestas con el mismo barrio como guía) y se marca el punto
 * con un clic. Se ve la manzana del DANE del punto antes de guardar. La fuente (la hoja) no se modifica.
 */
export function ReubicarEncuestaModal({
  tenantId,
  row,
  fields,
  title,
  onClose,
  onSaved,
}: {
  tenantId: string;
  row: WorklistRow;
  fields: ResponseField[];
  title: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const own = useMemo(() => fields.filter((f) => f.source === row.source), [fields, row.source]);
  const defaultField = useMemo(
    () => (own.find((f) => /barrio/i.test(f.label)) ?? own.find((f) => /direcci|vereda|sector/i.test(f.label)) ?? own[0])?.key ?? "",
    [own],
  );
  const [field, setField] = useState(defaultField);
  const value = (row.values[field] ?? "").trim();
  const fieldLabel = own.find((f) => f.key === field)?.label ?? "";
  const municipio = (row.municipio ?? "").trim();
  // Ubicación actual (la reasignada, si tiene) y la de la fuente.
  const current = toPoint(row.lat, row.lng);
  const original = row.relocated ? toPoint(row.relocated.originalLat, row.relocated.originalLng) : current;

  const [query, setQuery] = useState([value, municipio].filter(Boolean).join(", "));
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [others, setOthers] = useState<{ id: string; rowNumber: number | null; lat: number; lng: number }[]>([]);
  const [point, setPoint] = useState<Point | null>(null);
  const [dane, setDane] = useState<DanePoint | null>(null);
  const [daneLoading, setDaneLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [satellite, setSatellite] = useState(false);

  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const tiles = useRef<{ streets: L.TileLayer; satellite: L.TileLayer } | null>(null);
  const guide = useRef<L.LayerGroup | null>(null);
  const hitsLayer = useRef<L.LayerGroup | null>(null);
  const marker = useRef<L.Marker | null>(null);

  // Mapa: calles u ortofoto, la ubicación de la fuente (gris) y la actual reasignada (si tiene).
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current).setView(current ? [current.lat, current.lng] : [4.6, -74.1], current ? 16 : 6);
    const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m);
    const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 19,
      attribution: "Imágenes &copy; Esri",
    });
    tiles.current = { streets, satellite: sat };
    guide.current = L.layerGroup().addTo(m);
    hitsLayer.current = L.layerGroup().addTo(m);
    if (original) {
      L.marker([original.lat, original.lng], { icon: pin("#6b7280"), interactive: true })
        .bindTooltip("Ubicación de la fuente", { direction: "top", offset: [0, -30] })
        .addTo(m);
    }
    if (row.relocated && current) {
      L.marker([current.lat, current.lng], { icon: pin("#0ea5e9") })
        .bindTooltip("Ubicación reasignada actual", { direction: "top", offset: [0, -30] })
        .addTo(m);
    }
    m.on("click", (e: L.LeafletMouseEvent) => setPoint({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    // El modal termina de medirse después de montar.
    const t = setTimeout(() => m.invalidateSize(), 120);
    return () => {
      clearTimeout(t);
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    const t = tiles.current;
    if (!m || !t) return;
    if (satellite) {
      m.removeLayer(t.streets);
      t.satellite.addTo(m);
    } else {
      m.removeLayer(t.satellite);
      t.streets.addTo(m);
    }
  }, [satellite]);

  // Nuevo punto: marcador arrastrable.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!point) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (!marker.current) {
      marker.current = L.marker([point.lat, point.lng], { icon: pin("#e11d48"), draggable: true, zIndexOffset: 1000 })
        .bindTooltip("Nueva ubicación (arrástrala para ajustar)", { direction: "top", offset: [0, -30] })
        .addTo(m);
      marker.current.on("dragend", () => {
        const ll = marker.current!.getLatLng();
        setPoint({ lat: ll.lat, lng: ll.lng });
      });
    } else marker.current.setLatLng([point.lat, point.lng]);
  }, [point]);

  // Manzana del DANE del nuevo punto.
  useEffect(() => {
    if (!point) {
      setDane(null);
      return;
    }
    setDaneLoading(true);
    const t = setTimeout(() => {
      api
        .get<DanePoint>("/geo/manzana", { params: { lat: point.lat, lng: point.lng } })
        .then(({ data }) => setDane(data))
        .catch(() => setDane(null))
        .finally(() => setDaneLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [point]);

  // Guía: otras encuestas con el mismo valor del campo (mismo barrio) y el mismo municipio.
  useEffect(() => {
    if (!field) return;
    setQuery([value, municipio].filter(Boolean).join(", "));
    let alive = true;
    qualityApi
      .locationContext(tenantId, row.id, field)
      .then((c) => {
        if (!alive) return;
        setOthers(c.others);
        const g = guide.current;
        if (!g) return;
        g.clearLayers();
        for (const o of c.others) {
          L.circleMarker([o.lat, o.lng], { radius: 5, color: "#fff", weight: 1.5, fillColor: "#6366f1", fillOpacity: 0.9 })
            .bindTooltip(`Fila ${o.rowNumber ?? "—"} · mismo ${fieldLabel || "valor"}`)
            .addTo(g);
        }
      })
      .catch(() => alive && setOthers([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field]);

  const search = async (q: string) => {
    if (!q.trim()) return;
    setSearching(true);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=6&countrycodes=co&accept-language=es&q=${encodeURIComponent(q.trim())}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      const list: { lat: string; lon: string; name?: string; display_name: string }[] = res.ok ? await res.json() : [];
      const out = list
        .map((h) => ({ lat: Number(h.lat), lng: Number(h.lon), name: h.name || h.display_name.split(",")[0], detail: h.display_name }))
        .filter((h) => inColombia(h));
      setHits(out);
      const l = hitsLayer.current;
      l?.clearLayers();
      out.forEach((h, i) =>
        L.circleMarker([h.lat, h.lng], { radius: 7, color: "#f59e0b", weight: 2, fillColor: "#fde68a", fillOpacity: 0.9 })
          .bindTooltip(`${i + 1}. ${h.name}`)
          .on("click", () => setPoint({ lat: h.lat, lng: h.lng }))
          .addTo(l!),
      );
      if (out[0]) map.current?.flyTo([out[0].lat, out[0].lng], 16, { duration: 0.6 });
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  };

  // Al abrir: busca el barrio declarado; si no hay resultados, centra en las otras encuestas del mismo barrio.
  const searched = useRef(false);
  useEffect(() => {
    if (searched.current || !query) return;
    searched.current = true;
    search(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fitOthers = () => {
    if (!others.length || !map.current) return;
    map.current.fitBounds(L.latLngBounds(others.map((o) => [o.lat, o.lng] as [number, number])).pad(0.3), { maxZoom: 17 });
  };
  useEffect(() => {
    if (hits && hits.length === 0 && others.length) fitOthers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hits, others.length]);

  const daneMunicipio = dane?.manzana?.municipioNombre ?? null;
  const otherMunicipio = !!(point && daneMunicipio && municipio && !fold(daneMunicipio).includes(fold(municipio)) && !fold(municipio).includes(fold(daneMunicipio)));
  const save = async () => {
    if (!point) return;
    setSaving(true);
    try {
      const out = await qualityApi.setLocation(tenantId, row.id, { lat: point.lat, lng: point.lng, reference: value ? `${fieldLabel}: ${value}` : undefined });
      toast.success(out.evaluation ? `Ubicación reasignada · sugerido: ${SUGGESTION[out.evaluation.suggestion].label}` : "Ubicación reasignada");
      onSaved();
    } catch (e) {
      toast.error(apiError(e, "No se pudo guardar la ubicación"));
    } finally {
      setSaving(false);
    }
  };
  const reset = async () => {
    try {
      await qualityApi.clearLocation(tenantId, row.id);
      toast.success("Volvió a la ubicación de la fuente");
      onSaved();
    } catch (e) {
      toast.error(apiError(e, "No se pudo restablecer la ubicación"));
    }
  };

  return (
    <ModalShell title={`Reasignar ubicación · ${title}`} onClose={onClose} busy={saving} size="xl">
      <div className="grid gap-0 md:grid-cols-[20rem_1fr]">
        <aside className="space-y-4 border-b border-border p-4 text-xs md:border-b-0 md:border-r">
          <div>
            <p className="mb-1 font-medium text-foreground">Campo de referencia</p>
            <DropdownSelect value={field} onChange={setField} options={own.map((f) => ({ value: f.key, label: f.label }))} />
            <div className="mt-2 rounded-lg bg-muted/50 p-2.5">
              <p className="text-[11px] text-muted-foreground">{fieldLabel || "Valor declarado"}</p>
              <p className="text-sm font-semibold text-foreground">{value || "—"}</p>
              {municipio && <p className="mt-0.5 text-muted-foreground">Municipio declarado: {municipio}</p>}
            </div>
          </div>

          <div>
            <p className="mb-1 font-medium text-foreground">1. Ubicar en el mapa</p>
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                search(query);
              }}
            >
              <input className={`${inputClass} text-xs`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Barrio, municipio o dirección" />
              <button type="submit" className={secondaryButton} disabled={searching} aria-label="Buscar">
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              </button>
            </form>
            {hits && (
              <ul className="mt-2 max-h-40 space-y-1 overflow-auto">
                {hits.length === 0 ? (
                  <li className="text-muted-foreground">Sin resultados en OpenStreetMap. Ubícalo en el mapa o prueba otra búsqueda.</li>
                ) : (
                  hits.map((h, i) => (
                    <li key={`${h.lat},${h.lng}`}>
                      <button
                        type="button"
                        className="w-full rounded-md px-2 py-1 text-left hover:bg-muted"
                        onClick={() => {
                          map.current?.flyTo([h.lat, h.lng], 17, { duration: 0.5 });
                          setPoint({ lat: h.lat, lng: h.lng });
                        }}
                      >
                        <span className="font-medium text-foreground">
                          {i + 1}. {h.name}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground" title={h.detail}>
                          {h.detail}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
            {others.length > 0 && (
              <button type="button" onClick={fitOthers} className="mt-2 text-left text-brand-700 hover:underline">
                Ver {others.length} encuesta{others.length === 1 ? "" : "s"} con el mismo {fieldLabel ? `«${fieldLabel}»` : "valor"} en el mapa
              </button>
            )}
          </div>

          <div>
            <p className="mb-1 font-medium text-foreground">2. Marcar el nuevo punto</p>
            {!point ? (
              <p className="text-muted-foreground">Haz clic en el mapa (o en un resultado). Luego puedes arrastrar el marcador para ajustarlo.</p>
            ) : (
              <div className="space-y-1.5 rounded-lg border border-border p-2.5">
                <p className="font-mono text-[11px] text-foreground">
                  {point.lat.toFixed(6)}, {point.lng.toFixed(6)}
                </p>
                {original && <p className="text-muted-foreground">A {distanceText(metersBetween(original, point))} de la ubicación de la fuente</p>}
                {daneLoading ? (
                  <p className="text-muted-foreground">Consultando el DANE…</p>
                ) : dane?.manzana ? (
                  <p className="text-foreground">
                    <b>{dane.manzana.municipioNombre}</b>
                    {dane.manzana.comuna ? ` · ${dane.manzana.comuna}` : ""} · {dane.estrato?.predominante ? `estrato ${dane.estrato.predominante} (${dane.estrato.pctPredominante}%)` : "sin estrato"}
                    {dane.vivienda ? ` · ${dane.vivienda.hogares} hogares` : ""}
                    <span className="block text-[11px] text-muted-foreground">
                      Manzana {dane.manzana.codigo}
                      {dane.matchTipo !== "exacto" && dane.distanciaM != null ? ` · a ${Math.round(dane.distanciaM)} m` : ""}
                    </span>
                  </p>
                ) : (
                  <p className="text-amber-700 dark:text-amber-400">Sin manzana del DANE en este punto.</p>
                )}
                {otherMunicipio && <p className="text-amber-700 dark:text-amber-400">El punto está en {daneMunicipio}, no en {municipio}.</p>}
              </div>
            )}
          </div>

          {row.relocated && (
            <div className="rounded-lg bg-sky-50 p-2.5 text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
              <p>
                Reasignada{row.relocated.by ? ` por ${row.relocated.by}` : ""} el {new Date(row.relocated.at).toLocaleString("es-CO")}
                {row.relocated.reference ? ` (${row.relocated.reference})` : ""}.
              </p>
              <button type="button" className="mt-1 inline-flex items-center gap-1 font-medium hover:underline" onClick={() => setConfirmReset(true)}>
                <Undo2 className="h-3 w-3" /> Volver a la ubicación de la fuente
              </button>
            </div>
          )}
        </aside>

        <div className="relative min-h-[28rem]">
          <div ref={el} className="absolute inset-0 z-0" />
          <button
            type="button"
            onClick={() => setSatellite((v) => !v)}
            className="absolute right-3 top-3 z-[500] inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground shadow"
          >
            <Layers className="h-3.5 w-3.5" /> {satellite ? "Calles" : "Satélite"}
          </button>
          <div className="absolute bottom-3 left-3 z-[500] space-y-0.5 rounded-md bg-card/95 px-2 py-1.5 text-[11px] text-foreground shadow">
            <p className="flex items-center gap-1.5">
              <MapPin className="h-3 w-3 text-gray-500" /> Fuente
            </p>
            {row.relocated && (
              <p className="flex items-center gap-1.5">
                <MapPin className="h-3 w-3 text-sky-500" /> Reasignada actual
              </p>
            )}
            <p className="flex items-center gap-1.5">
              <MapPin className="h-3 w-3 text-rose-600" /> Nueva
            </p>
            <p className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" /> Mismo {fieldLabel ? "valor" : "barrio"}
            </p>
            <p className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border-2 border-amber-500 bg-amber-200" /> Búsqueda
            </p>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
        <p className="mr-auto text-[11px] text-muted-foreground">La hoja no se modifica: la nueva ubicación se guarda en Smarter y solo esta encuesta se vuelve a evaluar.</p>
        <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>
          Cancelar
        </button>
        <button type="button" className={primaryButton} onClick={save} disabled={!point || saving}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MapPin className="h-3.5 w-3.5" />} Guardar ubicación
        </button>
      </div>
      <ConfirmModal
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={reset}
        title="Volver a la ubicación de la fuente"
        description="Se quita la ubicación reasignada y la encuesta vuelve a usar las coordenadas de la hoja."
        confirmLabel="Restablecer"
        variant="warning"
      />
    </ModalShell>
  );
}
