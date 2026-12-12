import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Copy, ExternalLink, Globe, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { api } from "@/services/api";
import { Field, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { orgPortalApi, portalError, type OrgPortalConfig, type PortalTemplateKey } from "@/services/orgPortal";

interface InboxOption {
  id: string;
  name: string;
  channel: string;
  connected: boolean;
}
interface Template {
  name: string;
  language: string;
}
/** Procesos de la plataforma que envían WhatsApp. Las variables las llena Smarter según la estructura de la plantilla. */
const TEMPLATE_PROCESSES: { key: PortalTemplateKey; label: string; hint: string }[] = [
  { key: "verificationCode", label: "Código de verificación (registro)", hint: "A quien ya trabajó con ustedes, para recuperar sus datos. Plantilla de autenticación: el código en {{1}}." },
  { key: "loginCode", label: "Código de inicio de sesión", hint: "Para entrar sin contraseña. Plantilla de autenticación: el código en {{1}}." },
  { key: "accountConfirmation", label: "Confirmación de cuenta", hint: "Al registrarse, con el enlace para crear la contraseña. {{1}} = nombre, {{2}} = enlace, o un botón de URL dinámica que termine en ?token={{1}}." },
  { key: "passwordReset", label: "Recuperación de contraseña", hint: "Enlace para restablecerla. Mismas variables que la confirmación de cuenta." },
  { key: "accountActivated", label: "Registro exitoso", hint: "Cuando crea su contraseña y la cuenta queda activa. {{1}} = nombre, {{2}} = enlace a la plataforma." },
  { key: "profileUpdated", label: "Agradecimiento por actualizar datos", hint: "Cuando alguien que ya tiene cuenta actualiza su registro. {{1}} = nombre, {{2}} = enlace a la plataforma." },
];

const CHANNELS = [
  { value: "email", label: "Solo correo" },
  { value: "phone", label: "Solo WhatsApp" },
  { value: "both", label: "Correo o WhatsApp" },
];

/** Configuración del portal de la organización (ruta /:slug/red/portal). */
export function PortalOrganizacion() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantId = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenantId ?? "";
  const [cfg, setCfg] = useState<OrgPortalConfig | null>(null);
  const [inboxes, setInboxes] = useState<InboxOption[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [waTemplates, setWaTemplates] = useState<Template[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    orgPortalApi.getConfig(tenantId).then(setCfg).catch((e) => toast.error(portalError(e, "No se pudo cargar el portal")));
    api
      .get<InboxOption[]>("/chats/campaign-inboxes", { params: { tenantId } })
      .then(({ data }) => setInboxes(data.filter((i) => i.connected && i.channel === "whatsapp")))
      .catch(() => setInboxes([]));
  }, [tenantId]);

  useEffect(() => {
    if (!cfg?.whatsappInboxId) {
      setTemplates([]);
      return;
    }
    api
      .get<Template[]>("/campaigns/whatsapp/templates", { params: { inboxId: cfg.whatsappInboxId } })
      .then(({ data }) => setTemplates(data))
      .catch(() => setTemplates([]));
  }, [cfg?.whatsappInboxId]);
  const waInboxId = cfg?.whatsapp?.inboxId;
  useEffect(() => {
    if (!waInboxId) {
      setWaTemplates([]);
      return;
    }
    api
      .get<Template[]>("/campaigns/whatsapp/templates", { params: { inboxId: waInboxId } })
      .then(({ data }) => setWaTemplates(data))
      .catch(() => setWaTemplates([]));
  }, [waInboxId]);

  if (!cfg) return <Spinner />;
  const url = `${window.location.origin}/portal/${cfg.slug}`;
  const set = (patch: Partial<OrgPortalConfig>) => setCfg({ ...cfg, ...patch });
  // La plantilla del código de registro que se configuraba antes pasa a la lista de procesos.
  const legacy = cfg.registration;
  const wa: NonNullable<OrgPortalConfig["whatsapp"]> =
    cfg.whatsapp ??
    (legacy?.whatsappInboxId
      ? { inboxId: legacy.whatsappInboxId, templates: legacy.whatsappTemplateName ? { verificationCode: { name: legacy.whatsappTemplateName, language: legacy.whatsappLanguage ?? "es" } } : {} }
      : {});
  const usesWhatsApp = cfg.verificationChannel === "phone" || cfg.verificationChannel === "both";

  const save = async () => {
    setSaving(true);
    try {
      const { slug: _s, ...rest } = cfg;
      setCfg(await orgPortalApi.saveConfig(tenantId, { ...rest, whatsapp: wa }));
      toast.success("Portal guardado");
    } catch (e) {
      toast.error(portalError(e, "No se pudo guardar el portal"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <Link to={`/${slug}/red`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Volver a Red de personas">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Globe className="h-4 w-4 text-muted-foreground" /> Portal de la organización
          </h1>
          <p className="text-xs text-muted-foreground">Donde tus encuestadores ingresan a ver sus datos y sus proyectos</p>
        </div>
        <button type="button" className={`${primaryButton} ml-auto`} disabled={saving} onClick={save}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Guardar
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-2xl space-y-4">
          <section className="space-y-2 rounded-xl border border-border bg-card p-4">
            <p className="text-xs font-medium text-foreground">Enlace del portal</p>
            <div className="flex gap-2">
              <input className={inputClass} readOnly value={url} />
              <button type="button" className={secondaryButton} onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Enlace copiado"))}>
                <Copy className="h-3.5 w-3.5" /> Copiar
              </button>
              <a href={url} target="_blank" rel="noreferrer" className={secondaryButton}>
                <ExternalLink className="h-3.5 w-3.5" /> Abrir
              </a>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Solo ingresan las personas de la base central con usuario en Survey y al menos un contrato enviado, firmado o activo. A los demás no se les envía código.
            </p>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <Field label="Título">
              <input className={inputClass} maxLength={120} value={cfg.title ?? ""} placeholder="Portal de encuestadores" onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="Bienvenida">
              <textarea
                className={inputClass}
                rows={2}
                maxLength={500}
                value={cfg.welcome ?? ""}
                placeholder="Ingresa con el correo o el teléfono que tienes registrado en Survey."
                onChange={(e) => set({ welcome: e.target.value })}
              />
            </Field>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <Field label="Cómo se verifican" hint="El código llega por correo o por WhatsApp (con una plantilla de Meta que tenga el código en {{1}}).">
              <DropdownSelect value={cfg.verificationChannel ?? "email"} onChange={(v) => set({ verificationChannel: v as OrgPortalConfig["verificationChannel"] })} options={CHANNELS} />
            </Field>
            {cfg.verificationChannel !== "phone" && (
              <>
                <Field label="Asunto del correo (opcional)">
                  <input className={inputClass} maxLength={150} value={cfg.emailTemplate?.subject ?? ""} placeholder="Tu código de acceso" onChange={(e) => set({ emailTemplate: { ...cfg.emailTemplate, subject: e.target.value } })} />
                </Field>
                <Field label="Texto del correo (opcional)" hint="Usa {{code}} donde va el código.">
                  <textarea
                    className={inputClass}
                    rows={3}
                    maxLength={2000}
                    value={cfg.emailTemplate?.body ?? ""}
                    placeholder="Tu código de acceso al portal es: {{code}}"
                    onChange={(e) => set({ emailTemplate: { ...cfg.emailTemplate, body: e.target.value } })}
                  />
                </Field>
              </>
            )}
            {usesWhatsApp && (
              <>
                <Field label="Canal de WhatsApp">
                  {inboxes.length ? (
                    <DropdownSelect
                      value={cfg.whatsappInboxId ?? ""}
                      onChange={(v) => set({ whatsappInboxId: v || undefined, whatsappTemplateName: undefined })}
                      options={[{ value: "", label: "Elige el canal" }, ...inboxes.map((i) => ({ value: i.id, label: i.name }))]}
                    />
                  ) : (
                    <span className="block text-xs text-amber-700">La organización no tiene un canal de WhatsApp conectado.</span>
                  )}
                </Field>
                {cfg.whatsappInboxId && (
                  <Field label="Plantilla de Meta con el código">
                    <DropdownSelect
                      value={cfg.whatsappTemplateName ? `${cfg.whatsappTemplateName}|${cfg.whatsappLanguage ?? "es"}` : ""}
                      onChange={(v) => {
                        const [name, language] = v.split("|");
                        set({ whatsappTemplateName: name || undefined, whatsappLanguage: language || undefined });
                      }}
                      options={[{ value: "", label: templates.length ? "Elige la plantilla" : "No hay plantillas aprobadas" }, ...templates.map((t) => ({ value: `${t.name}|${t.language}`, label: `${t.name} (${t.language})` }))]}
                    />
                  </Field>
                )}
              </>
            )}
          </section>
          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div>
              <p className="text-xs font-medium text-foreground">Plataforma de encuestadores</p>
              <p className="text-[11px] text-muted-foreground">
                Donde las personas se registran, crean su contraseña e inician sesión. Los correos de confirmación y de contraseña se envían siempre; el WhatsApp, si eliges su plantilla.
              </p>
            </div>
            <Field label="Dominio de la plataforma" hint="Los enlaces para crear o restablecer la contraseña apuntan a este dominio (…/portal/contrasena?token=…).">
              <input className={inputClass} maxLength={200} value={cfg.platformUrl ?? ""} placeholder="https://encuestadores.researchctrl.com" onChange={(e) => set({ platformUrl: e.target.value })} />
              {!cfg.platformUrl?.trim() && (
                <span className="mt-1 block text-xs text-amber-700">Sin dominio no se pueden enviar los enlaces para crear o restablecer la contraseña.</span>
              )}
            </Field>
            <Field label="Canal de WhatsApp">
              {inboxes.length ? (
                <DropdownSelect
                  value={wa.inboxId ?? ""}
                  onChange={(v) => set({ whatsapp: { inboxId: v || undefined, templates: {} } })}
                  options={[{ value: "", label: "Sin WhatsApp (solo correo)" }, ...inboxes.map((i) => ({ value: i.id, label: i.name }))]}
                />
              ) : (
                <span className="block text-xs text-amber-700">La organización no tiene un canal de WhatsApp conectado. Los mensajes saldrán solo por correo y no se podrán enviar códigos.</span>
              )}
            </Field>
            {wa.inboxId && (
              <div className="space-y-3 border-t border-border pt-3">
                {TEMPLATE_PROCESSES.map((p) => {
                  const t = wa.templates?.[p.key];
                  return (
                    <Field key={p.key} label={p.label} hint={p.hint}>
                      <DropdownSelect
                        value={t ? `${t.name}|${t.language}` : ""}
                        onChange={(v) => {
                          const [name, language] = v.split("|");
                          const templates = { ...wa.templates };
                          if (name) templates[p.key] = { name, language: language || "es" };
                          else delete templates[p.key];
                          set({ whatsapp: { ...wa, templates } });
                        }}
                        options={[
                          { value: "", label: waTemplates.length ? "Sin plantilla (no se envía por WhatsApp)" : "No hay plantillas aprobadas" },
                          ...waTemplates.map((x) => ({ value: `${x.name}|${x.language}`, label: `${x.name} (${x.language})` })),
                        ]}
                      />
                    </Field>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
