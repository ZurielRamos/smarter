import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Mail, MessageCircle, Send, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { Field, inputClass, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { orgPortalApi, portalError, type PortalTemplateKey } from "@/services/orgPortal";
import { usePortalConfig } from "./PortalConfigContext";

interface Template {
  name: string;
  language: string;
  category?: string;
  components?: { type: string; text?: string }[];
}

/** Procesos que envían mensajes. Las variables las llena Smarter según la estructura de la plantilla. */
const PROCESSES: { key: PortalTemplateKey; label: string; hint: string; email: boolean }[] = [
  { key: "accountConfirmation", label: "Confirmación de cuenta", email: true, hint: "Al registrarse, con el enlace para crear la contraseña. {{1}} = nombre, {{2}} = enlace, o un botón de URL dinámica que termine en ?token={{1}}." },
  { key: "accountActivated", label: "Registro exitoso", email: true, hint: "Cuando crea su contraseña y la cuenta queda activa. {{1}} = nombre, {{2}} = enlace a la plataforma." },
  { key: "profileUpdated", label: "Agradecimiento por actualizar datos", email: true, hint: "Cuando alguien que ya tiene cuenta actualiza su registro. {{1}} = nombre, {{2}} = enlace a la plataforma." },
  { key: "passwordReset", label: "Recuperación de contraseña", email: true, hint: "Enlace para restablecerla. Mismas variables que la confirmación de cuenta." },
  { key: "verificationCode", label: "Código de verificación (registro)", email: false, hint: "A quien ya trabajó con ustedes, para recuperar sus datos. Plantilla de autenticación: el código en {{1}}." },
  { key: "loginCode", label: "Código de inicio de sesión", email: false, hint: "Para entrar a la plataforma sin contraseña. Plantilla de autenticación: el código en {{1}}." },
];

const bodyOf = (t?: Template) => t?.components?.find((c) => c.type === "BODY")?.text ?? "";

/** Comunicación: canal de correo, canal de WhatsApp y plantilla de cada proceso, con envío de prueba. */
export function PortalComunicacion() {
  const { cfg, set, inboxes, wa, dirty, tenantId } = usePortalConfig();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [testing, setTesting] = useState<PortalTemplateKey | null>(null);
  const [results, setResults] = useState<Partial<Record<PortalTemplateKey, { email?: string; whatsapp?: string }>>>({});

  useEffect(() => {
    if (!wa.inboxId) {
      setTemplates([]);
      return;
    }
    setLoadingTemplates(true);
    api
      .get<Template[]>("/campaigns/whatsapp/templates", { params: { inboxId: wa.inboxId } })
      .then(({ data }) => setTemplates(data))
      .catch(() => setTemplates([]))
      .finally(() => setLoadingTemplates(false));
  }, [wa.inboxId]);

  if (!cfg) return null;
  const emailInboxes = inboxes.filter((i) => (i.channel === "email" || i.channel === "email_transaccional") && i.connected);
  const waInboxes = inboxes.filter((i) => i.channel === "whatsapp" && i.connected);
  const selectedEmail = inboxes.find((i) => i.id === cfg.email?.inboxId);
  const templateOptions = [
    { value: "", label: loadingTemplates ? "Cargando plantillas…" : templates.length ? "Sin plantilla (no se envía por WhatsApp)" : "No hay plantillas aprobadas" },
    ...templates.map((t) => ({ value: `${t.name}|${t.language}`, label: `${t.name} (${t.language})${t.category ? ` · ${t.category.toLowerCase()}` : ""}` })),
  ];
  const find = (v?: { name: string; language: string }) => (v ? templates.find((t) => t.name === v.name && t.language === v.language) : undefined);

  const setTemplate = (key: PortalTemplateKey, value: string) => {
    const [name, language] = value.split("|");
    const next = { ...wa.templates };
    if (name) next[key] = { name, language: language || "es" };
    else delete next[key];
    set({ whatsapp: { ...wa, templates: next } });
  };

  const test = async (key: PortalTemplateKey) => {
    if (dirty) return toast.error("Guarda los cambios antes de enviar una prueba");
    if (!testEmail.trim() && !testPhone.trim()) return toast.error("Escribe un correo o un celular para la prueba");
    setTesting(key);
    try {
      const r = await orgPortalApi.testMessage(tenantId, { process: key, email: testEmail.trim() || undefined, phone: testPhone.trim() || undefined });
      setResults((s) => ({ ...s, [key]: r }));
    } catch (e) {
      toast.error(portalError(e, "No se pudo enviar la prueba"));
    } finally {
      setTesting(null);
    }
  };

  return (
    <>
      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium text-foreground">
            <Mail className="h-3.5 w-3.5 text-muted-foreground" /> Correo
          </p>
          <p className="text-[11px] text-muted-foreground">Por donde salen los correos de confirmación, contraseña y agradecimiento. El contenido es fijo.</p>
        </div>
        <Field label="Canal de correo" hint="Un canal de email (SMTP) o de email transaccional con el dominio verificado. Se configuran en Comunicaciones › Canales.">
          <DropdownSelect
            value={cfg.email?.inboxId ?? ""}
            onChange={(v) => set({ email: v ? { inboxId: v } : {} })}
            options={[
              { value: "", label: "Correo de Smarter (predeterminado)" },
              ...emailInboxes.map((i) => ({ value: i.id, label: `${i.name}${i.channelName ? ` · ${i.channelName}` : ""} (${i.channel === "email" ? "SMTP" : "transaccional"})` })),
            ]}
          />
        </Field>
        {cfg.email?.inboxId && !selectedEmail?.connected && (
          <p className="text-xs text-amber-700">Este canal ya no está conectado o su dominio no está verificado: los correos fallarán.</p>
        )}
        {!emailInboxes.length && <p className="text-[11px] text-muted-foreground">La organización no tiene canales de correo conectados; se usa el correo de Smarter.</p>}
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium text-foreground">
            <MessageCircle className="h-3.5 w-3.5 text-muted-foreground" /> WhatsApp
          </p>
          <p className="text-[11px] text-muted-foreground">Un canal para todos los mensajes del portal. Cada proceso usa la plantilla aprobada en Meta que elijas.</p>
        </div>
        <Field label="Canal de WhatsApp">
          {waInboxes.length ? (
            <DropdownSelect
              value={wa.inboxId ?? ""}
              onChange={(v) => set({ whatsapp: { inboxId: v || undefined, templates: v === wa.inboxId ? wa.templates : {} } })}
              options={[{ value: "", label: "Sin WhatsApp (solo correo)" }, ...waInboxes.map((i) => ({ value: i.id, label: `${i.name}${i.channelName ? ` · ${i.channelName}` : ""}` }))]}
            />
          ) : (
            <span className="block text-xs text-amber-700">La organización no tiene un canal de WhatsApp conectado. Los mensajes saldrán solo por correo y no se podrán enviar códigos.</span>
          )}
        </Field>
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <div>
          <p className="text-xs font-medium text-foreground">Mensajes</p>
          <p className="text-[11px] text-muted-foreground">Plantilla de WhatsApp de cada proceso y envío de prueba con datos de ejemplo.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Correo para pruebas">
            <input className={inputClass} type="email" value={testEmail} placeholder="tu@correo.com" onChange={(e) => setTestEmail(e.target.value)} />
          </Field>
          <Field label="Celular para pruebas">
            <input className={inputClass} inputMode="tel" value={testPhone} placeholder="3001234567" onChange={(e) => setTestPhone(e.target.value)} />
          </Field>
        </div>
        {dirty && <p className="text-xs text-amber-700">Guarda los cambios para probar con la configuración nueva.</p>}

        <ul className="divide-y divide-border">
          {PROCESSES.map((p) => {
            const t = wa.templates?.[p.key];
            const r = results[p.key];
            return (
              <li key={p.key} className="space-y-2 py-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-foreground">{p.label}</p>
                    <p className="text-[11px] text-muted-foreground">{p.hint}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{p.email ? "Correo: siempre · " : "Correo: no aplica · "}WhatsApp: {t ? "sí" : "no"}</p>
                  </div>
                  <button type="button" className={secondaryButton} disabled={testing !== null} onClick={() => test(p.key)}>
                    {testing === p.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Probar
                  </button>
                </div>
                {wa.inboxId && <DropdownSelect value={t ? `${t.name}|${t.language}` : ""} onChange={(v) => setTemplate(p.key, v)} options={templateOptions} />}
                {bodyOf(find(t)) && <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-[11px] text-muted-foreground">{bodyOf(find(t))}</p>}
                {r && (
                  <div className="space-y-0.5 text-[11px]">
                    {r.email && <Result label="Correo" value={r.email} />}
                    {r.whatsapp && <Result label="WhatsApp" value={r.whatsapp} />}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

function Result({ label, value }: { label: string; value: string }) {
  const ok = value === "ok";
  return (
    <p className={`flex items-center gap-1.5 ${ok ? "text-emerald-700" : "text-red-700"}`}>
      {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
      {label}: {ok ? "enviado" : value}
    </p>
  );
}
