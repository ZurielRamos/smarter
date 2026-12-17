import { Field, inputClass } from "@/components/FormKit";
import { usePortalConfig } from "./PortalConfigContext";

/** Plataforma de encuestadores: dominio al que apuntan los enlaces de los mensajes. */
export function PortalPlataforma() {
  const { cfg, set } = usePortalConfig();
  if (!cfg) return null;
  const base = (cfg.platformUrl ?? "").trim().replace(/\/$/, "");
  const links = [
    { label: "Registro", path: "/portal/registro" },
    { label: "Crear o restablecer la contraseña", path: "/portal/contrasena?token=…" },
    { label: "Estudios", path: "/portal#estudios" },
  ];
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <Field label="Dominio de la plataforma" hint="Los enlaces de los correos y de los WhatsApp apuntan a este dominio. https (http solo para localhost).">
        <input className={inputClass} maxLength={200} value={cfg.platformUrl ?? ""} placeholder="https://encuestadores.researchctrl.com" onChange={(e) => set({ platformUrl: e.target.value })} />
      </Field>
      {!base ? (
        <p className="text-xs text-amber-700">Sin dominio no se pueden enviar los enlaces para crear o restablecer la contraseña.</p>
      ) : (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-foreground">Enlaces de la plataforma</p>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {links.map((l) => (
              <li key={l.path} className="flex flex-wrap gap-x-2">
                <span className="w-56 shrink-0">{l.label}</span>
                <code className="break-all text-foreground">{base}{l.path}</code>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted-foreground">
            En las plantillas de WhatsApp con botón de URL dinámica, la URL base debe ser <code>{base}/portal/contrasena?token={"{{1}}"}</code>.
          </p>
        </div>
      )}
    </section>
  );
}
