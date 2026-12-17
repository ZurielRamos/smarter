import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { Save, Trash2, Wifi, WifiOff, CheckCircle2, XCircle, Loader2, AlertTriangle } from "lucide-react";
import { api } from "@/services/api";
import { AutomationsSection } from "./AutomationsSection";
import { FirstMessageTemplateSection } from "./FirstMessageTemplateSection";

interface Inbox {
  id: string;
  tenantId: string;
  name: string;
  channel: string;
  status: string;
  channelName: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
  /** Cuenta de mensajes de Meta con la que se envía (y se factura). Vacío: Meta la elige según el token. */
  messagingAccountId?: string | null;
  pageId: string | null;
  accessToken: string | null;
  metadata: Record<string, any> | null;
  createdAt: string;
}

/**
 * Reusable inbox settings content — renders without its own page header.
 * Can be used inside InboxSettings page or embedded in Canales panel.
 */
/** Evento para que la lista de canales se recargue (p. ej. al conectar una bandeja de email). */
export const INBOXES_CHANGED = "smarter:inboxes-changed";

export function InboxSettingsContent({ inboxId, onDeleted }: { inboxId: string; onDeleted?: () => void }) {
  const { slug } = useParams();
  const navigate = useNavigate();

  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");

  // WhatsApp connect
  const [connecting, setConnecting] = useState(false);
  const [waConfig, setWaConfig] = useState<{ appId: string; configId: string; featureType?: string | null; coexistenceFeatureType?: string | null } | null>(null);


  // Email config
  const [smtpForm, setSmtpForm] = useState({ host: "", port: 465, secure: true, user: "", pass: "", fromName: "", fromEmail: "", defaultSubject: "" });
  const [smtpSaving, setSmtpSaving] = useState(false);
  const [smtpSaved, setSmtpSaved] = useState(false);
  const [smtpTesting, setSmtpTesting] = useState(false);
  const [smtpTestResult, setSmtpTestResult] = useState<{ success: boolean; error?: string } | null>(null);

  // SMS
  const [smsSender, setSmsSender] = useState("");
  const [smsSaving, setSmsSaving] = useState(false);
  const [smsSaved, setSmsSaved] = useState(false);

  // Llamada
  const [callVoice, setCallVoice] = useState("Mariana");
  const [callSaving, setCallSaving] = useState(false);
  const [callSaved, setCallSaved] = useState(false);

  // Mailgun (Email Transaccional)
  const [mailgunForm, setMailgunForm] = useState({ fromName: "", fromEmail: "", defaultSubject: "" });
  const [mailgunSaving, setMailgunSaving] = useState(false);
  const [mailgunSaved, setMailgunSaved] = useState(false);
  const [mailgunDomain, setMailgunDomain] = useState("");
  const [mailgunDnsRecords, setMailgunDnsRecords] = useState<{ type: string; name: string; value: string; purpose: string; valid?: boolean }[]>([]);
  const [mailgunVerifying, setMailgunVerifying] = useState(false);
  const [mailgunVerifyResult, setMailgunVerifyResult] = useState<{ verified: boolean; results?: any[] } | null>(null);

  useEffect(() => {
    setLoading(true);
    api.get<Inbox>(`/chats/inboxes/${inboxId}`)
      .then(({ data }) => {
        setInbox(data);
        setName(data.name);
        if (data.channel === "email") {
          const smtp = data.metadata?.smtp || {};
          setSmtpForm({
            host: smtp.host || "",
            port: smtp.port || 465,
            secure: smtp.secure ?? true,
            user: smtp.user || "",
            pass: smtp.pass || "",
            fromName: smtp.fromName || "",
            fromEmail: smtp.fromEmail || "",
            defaultSubject: smtp.defaultSubject || "",
          });
        }
        if (data.channel === "sms") setSmsSender(data.metadata?.sender || "");
        if (data.channel === "llamada") setCallVoice(data.metadata?.voice || "Mariana");
        if (data.channel === "email_transaccional") {
          api.get(`/email-config/inbox/${data.id}`).then(({ data: cfg }) => {
            if (cfg) {
              setMailgunForm({ fromName: cfg.fromName || "", fromEmail: cfg.fromEmail || "", defaultSubject: data.metadata?.defaultSubject || "" });
              setMailgunDomain(cfg.domain || "");
            }
          }).catch(() => {});
          api.get(`/email-config/inbox/${data.id}/dns-records`).then(({ data: dns }) => {
            if (dns?.records) setMailgunDnsRecords(dns.records);
          }).catch(() => {});
        }
        if (data.channel === "whatsapp" && data.status !== "connected") preloadWaConfig();
      })
      .finally(() => setLoading(false));
  }, [inboxId]);

  const preloadWaConfig = async () => {
    try {
      const { data } = await api.get("/chats/whatsapp/config");
      setWaConfig(data);
    } catch {}
  };

  const handleWhatsAppConnect = (coexistence = false) => {
    if (!inbox || !waConfig) return;
    if (!waConfig.configId) { alert("Falta el WhatsApp Config ID (META_WA_CONFIG_ID) en el servidor. No se puede iniciar el Embedded Signup."); return; }
    if (!waConfig.appId) { alert("Falta el App ID (META_APP_ID) en el servidor."); return; }
    setConnecting(true);

    const FB = (window as any).FB;
    if (!FB) { alert("Facebook SDK no cargado. Recarga la página."); setConnecting(false); return; }

    FB.init({ appId: waConfig.appId, xfbml: true, version: "v21.0" });

    FB.login(
      (response: any) => {
        if (response.authResponse?.code) {
          api.post("/chats/whatsapp/embedded-signup", {
            code: response.authResponse.code,
            inboxId: inbox.id,
          }).then(({ data }) => {
            setInbox(data);
            setConnecting(false);
          }).catch(() => { setConnecting(false); });
        } else { setConnecting(false); }
      },
      {
        config_id: waConfig.configId,
        response_type: "code",
        override_default_response_type: true,
        // Mismos extras que el enlace de onboarding de Meta. En coexistencia se
        // fuerza el featureType de la app WhatsApp Business; si no, solo se usa
        // el del servidor (META_WA_FEATURE_TYPE) cuando está definido.
        extras: {
          setup: {},
          ...(coexistence
            ? { featureType: waConfig.coexistenceFeatureType || "whatsapp_business_app_onboarding" }
            : waConfig.featureType ? { featureType: waConfig.featureType } : {}),
          sessionInfoVersion: "3",
          version: "v4",
        },
      }
    );
  };

  const handleSmtpSave = async () => {
    if (!inbox || !smtpForm.host || !smtpForm.user || !smtpForm.pass) return;
    setSmtpSaving(true);
    setSmtpTestResult(null);
    try {
      await api.put(`/chats/inboxes/${inbox.id}/smtp`, smtpForm);
      setSmtpSaved(true);
      setTimeout(() => setSmtpSaved(false), 2000);
      // Refresh inbox
      const { data } = await api.get<Inbox>(`/chats/inboxes/${inbox.id}`);
      setInbox(data);
    } catch {} finally { setSmtpSaving(false); }
  };

  const handleSmtpTest = async () => {
    if (!inbox || !smtpForm.host || !smtpForm.user || !smtpForm.pass) return;
    setSmtpTesting(true);
    setSmtpTestResult(null);
    try {
      const { data } = await api.post(`/chats/inboxes/${inbox.id}/smtp/test`, smtpForm);
      setSmtpTestResult(data);
    } catch (err: any) {
      setSmtpTestResult({ success: false, error: "Error de conexión" });
    } finally { setSmtpTesting(false); }
  };

  const handleSave = async () => {
    if (!inbox || !name.trim()) return;
    setSaving(true);
    try {
      const { data } = await api.put<Inbox>(`/chats/inboxes/${inbox.id}`, { name: name.trim() });
      setInbox(data);
    } catch {} finally { setSaving(false); }
  };

  const handleSmsSave = async () => {
    if (!inbox) return;
    setSmsSaving(true);
    try {
      await api.put(`/chats/inboxes/${inbox.id}`, { metadata: { ...inbox.metadata, sender: smsSender } });
      setSmsSaved(true);
      setTimeout(() => setSmsSaved(false), 2000);
    } catch {} finally { setSmsSaving(false); }
  };

  const handleCallSave = async () => {
    if (!inbox) return;
    setCallSaving(true);
    try {
      await api.put(`/chats/inboxes/${inbox.id}`, { metadata: { ...inbox.metadata, voice: callVoice } });
      setCallSaved(true);
      setTimeout(() => setCallSaved(false), 2000);
    } catch {} finally { setCallSaving(false); }
  };

  const handleMailgunSave = async () => {
    if (!inbox || !mailgunForm.fromEmail || !mailgunForm.fromName) return;
    setMailgunSaving(true);
    try {
      await api.post(`/email-config/inbox/${inbox.id}`, {
        tenantId: inbox.tenantId,
        fromEmail: mailgunForm.fromEmail,
        fromName: mailgunForm.fromName,
        provider: "mailgun",
      });
      await api.put(`/chats/inboxes/${inbox.id}`, { metadata: { ...inbox.metadata, defaultSubject: mailgunForm.defaultSubject } });
      setMailgunSaved(true);
      setTimeout(() => setMailgunSaved(false), 2000);
      const domain = mailgunForm.fromEmail.split("@")[1];
      setMailgunDomain(domain);
      await refreshInboxStatus();
      const { data: dns } = await api.get(`/email-config/inbox/${inbox.id}/dns-records`);
      if (dns?.records) setMailgunDnsRecords(dns.records);
    } catch {} finally { setMailgunSaving(false); }
  };

  const refreshInboxStatus = async () => {
    if (!inbox) return;
    try {
      const { data } = await api.get(`/chats/inboxes/${inbox.id}`);
      setInbox(data);
    } catch {}
    window.dispatchEvent(new Event(INBOXES_CHANGED));
  };
  const handleVerifyDomain = async () => {
    if (!inbox) return;
    setMailgunVerifying(true);
    setMailgunVerifyResult(null);
    try {
      const { data } = await api.post(`/email-config/inbox/${inbox.id}/verify`);
      setMailgunVerifyResult(data);
      // Con el dominio verificado la bandeja queda conectada: se refrescan su estado y la lista de canales.
      await refreshInboxStatus();
      const { data: dns } = await api.get(`/email-config/inbox/${inbox.id}/dns-records`);
      if (dns?.records) setMailgunDnsRecords(dns.records);
    } catch {
      setMailgunVerifyResult({ verified: false, results: [{ record: "Error", status: "error", detail: "No se pudo verificar" }] });
    } finally { setMailgunVerifying(false); }
  };

  // Delete modal
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!inbox || deleteConfirmName !== inbox.name) return;
    setDeleting(true);
    try {
      await api.delete(`/chats/inboxes/${inbox.id}`);
      setShowDeleteModal(false);
      onDeleted?.();
    } catch {} finally {
      setDeleting(false);
    }
  };

  if (loading || !inbox) {
    return <div className="flex items-center justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-2xl space-y-6">
        {/* General */}
        <div className="bg-card rounded-xl border border-border p-5">
          <h2 className="text-sm font-semibold text-foreground mb-3">Información general</h2>
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">Nombre</label>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
            </div>
            <button onClick={handleSave} disabled={saving || name.trim() === inbox.name} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium disabled:opacity-50">
              <Save className="h-3 w-3" /> {saving ? "Guardando..." : "Guardar"}
            </button>
          </div>
        </div>

        {/* Automatizaciones por palabra clave */}
        <AutomationsSection inboxId={inbox.id} tenantId={inbox.tenantId} />

        {/* Plantilla de bienvenida al primer mensaje (solo WhatsApp) */}
        {inbox.channel === "whatsapp" && (
          <FirstMessageTemplateSection inboxId={inbox.id} />
        )}

        {/* Channel-specific config */}
        {inbox.channel === "sms" && (
          <div className="bg-card rounded-xl border border-sky-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">Configuración SMS</h2>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">Remitente (Sender ID)</label>
              <input type="text" value={smsSender} onChange={(e) => { setSmsSender(e.target.value); setSmsSaved(false); }} placeholder="MiEmpresa" maxLength={11} className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              <p className="text-[10px] text-muted-foreground mt-1">Máximo 11 caracteres alfanuméricos.</p>
            </div>
            <button onClick={handleSmsSave} disabled={smsSaving} className="mt-3 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium disabled:opacity-50">
              {smsSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : smsSaved ? <CheckCircle2 className="h-3 w-3" /> : <Save className="h-3 w-3" />}
              {smsSaved ? "Guardado" : "Guardar"}
            </button>
            <div className="mt-3 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25">
              <p className="text-[10px] text-amber-800 dark:text-amber-300"><strong>Nota:</strong> Remitente personalizado no activo de momento.</p>
            </div>
          </div>
        )}

        {inbox.channel === "llamada" && (
          <div className="bg-card rounded-xl border border-purple-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">Configuración de Llamadas</h2>
            <label className="block text-xs font-medium text-muted-foreground mb-2">Voz</label>
            <div className="grid grid-cols-4 gap-2">
              {["Mariana", "Penelope", "Conchita", "Mia", "Lucia", "Enrique", "Miguel"].map((v) => (
                <button key={v} onClick={() => { setCallVoice(v); setCallSaved(false); }} className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${callVoice === v ? "border-purple-500 bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300" : "border-border text-muted-foreground hover:bg-muted"}`}>{v}</button>
              ))}
            </div>
            <button onClick={handleCallSave} disabled={callSaving} className="mt-3 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium disabled:opacity-50">
              {callSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : callSaved ? <CheckCircle2 className="h-3 w-3" /> : <Save className="h-3 w-3" />}
              {callSaved ? "Guardado" : "Guardar"}
            </button>
          </div>
        )}

        {inbox.channel === "form" && (
          <div className="bg-card rounded-xl border border-violet-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-2">Formulario</h2>
            <p className="text-[11px] text-muted-foreground mb-4">
              Configura los campos y apariencia del formulario público vinculado a esta bandeja.
            </p>
            <button
              onClick={async () => {
                try {
                  const { data: forms } = await api.get("/forms", { params: { tenantId: inbox.tenantId } });
                  const linked = forms.find((f: any) => f.inboxId === inbox.id);
                  if (linked) navigate(`/${slug}/forms/${linked.id}`);
                } catch {}
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium"
            >
              Editar formulario
            </button>
          </div>
        )}

        {inbox.channel === "chat" && (
          <div className="bg-card rounded-xl border border-teal-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-2">Chat Widget</h2>
            <p className="text-[11px] text-muted-foreground mb-4">
              Configura la apariencia del widget y obtén el código para instalarlo en tu sitio web.
            </p>
            <button
              onClick={() => navigate(`/${slug}/chat-widget/${inbox.id}`)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium"
            >
              Configurar widget
            </button>
          </div>
        )}

        {inbox.channel === "email" && (
          <div className="bg-card rounded-xl border border-orange-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">Configuración SMTP</h2>
            <p className="text-[11px] text-muted-foreground mb-4">Configura las credenciales SMTP para enviar correos desde esta bandeja.</p>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Servidor SMTP</label>
                  <input type="text" value={smtpForm.host} onChange={(e) => setSmtpForm({ ...smtpForm, host: e.target.value })} placeholder="smtp.gmail.com" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">Puerto</label>
                    <input type="number" value={smtpForm.port} onChange={(e) => setSmtpForm({ ...smtpForm, port: parseInt(e.target.value) || 465 })} className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">SSL/TLS</label>
                    <button
                      type="button"
                      onClick={() => setSmtpForm({ ...smtpForm, secure: !smtpForm.secure })}
                      className={`w-full px-3 py-2 rounded-lg border text-sm font-medium transition-colors ${smtpForm.secure ? "border-green-300 dark:border-green-500/40 bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-300" : "border-border text-muted-foreground"}`}
                    >
                      {smtpForm.secure ? "Sí" : "No"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Usuario</label>
                  <input type="text" value={smtpForm.user} onChange={(e) => setSmtpForm({ ...smtpForm, user: e.target.value })} placeholder="usuario@dominio.com" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Contraseña</label>
                  <input type="password" value={smtpForm.pass} onChange={(e) => setSmtpForm({ ...smtpForm, pass: e.target.value })} placeholder="••••••••" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Nombre remitente</label>
                  <input type="text" value={smtpForm.fromName} onChange={(e) => setSmtpForm({ ...smtpForm, fromName: e.target.value })} placeholder="Mi Empresa" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Email remitente</label>
                  <input type="email" value={smtpForm.fromEmail} onChange={(e) => setSmtpForm({ ...smtpForm, fromEmail: e.target.value })} placeholder="correo@dominio.com" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">Asunto por defecto (conversaciones)</label>
                <input type="text" value={smtpForm.defaultSubject} onChange={(e) => setSmtpForm({ ...smtpForm, defaultSubject: e.target.value })} placeholder="Nuevo mensaje" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                <p className="text-[10px] text-muted-foreground mt-1">Se usa cuando se envía un mensaje desde la conversación</p>
              </div>
            </div>

            <div className="flex items-center gap-2 mt-4">
              <button onClick={handleSmtpTest} disabled={smtpTesting || !smtpForm.host || !smtpForm.user || !smtpForm.pass} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-orange-300 dark:border-orange-500/40 text-orange-700 dark:text-orange-300 hover:bg-orange-50 dark:hover:bg-orange-500/10 text-xs font-medium disabled:opacity-50">
                {smtpTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wifi className="h-3 w-3" />}
                Probar conexión
              </button>
              <button onClick={handleSmtpSave} disabled={smtpSaving || !smtpForm.host || !smtpForm.user || !smtpForm.pass} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium disabled:opacity-50">
                {smtpSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : smtpSaved ? <CheckCircle2 className="h-3 w-3" /> : <Save className="h-3 w-3" />}
                {smtpSaved ? "Guardado" : "Guardar SMTP"}
              </button>
            </div>

            {smtpTestResult && (
              <div className={`mt-3 p-2.5 rounded-lg border text-xs ${smtpTestResult.success ? "bg-green-50 dark:bg-green-500/10 border-green-200 dark:border-green-500/25 text-green-700 dark:text-green-300" : "bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/25 text-red-700 dark:text-red-300"}`}>
                {smtpTestResult.success ? (
                  <div className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3" /> Conexión SMTP exitosa</div>
                ) : (
                  <div className="flex items-center gap-1.5"><XCircle className="h-3 w-3" /> {smtpTestResult.error || "Error de conexión"}</div>
                )}
              </div>
            )}
          </div>
        )}

        {inbox.channel === "email_transaccional" && (
          <div className="bg-card rounded-xl border border-red-200 p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">Email Transaccional — Mailgun</h2>
            <p className="text-[11px] text-muted-foreground mb-4">Configura tu dominio de envío. Los correos se envían vía Mailgun API.</p>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Nombre remitente</label>
                  <input type="text" value={mailgunForm.fromName} onChange={(e) => setMailgunForm({ ...mailgunForm, fromName: e.target.value })} placeholder="Mi Empresa" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">Email remitente</label>
                  <input type="email" value={mailgunForm.fromEmail} onChange={(e) => setMailgunForm({ ...mailgunForm, fromEmail: e.target.value })} placeholder="noreply@tu-dominio.com" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">Asunto por defecto</label>
                <input type="text" value={mailgunForm.defaultSubject} onChange={(e) => setMailgunForm({ ...mailgunForm, defaultSubject: e.target.value })} placeholder="Nuevo mensaje" className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
            </div>

            <div className="flex items-center gap-2 mt-4">
              <button onClick={handleMailgunSave} disabled={mailgunSaving || !mailgunForm.fromEmail || !mailgunForm.fromName} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-700 hover:bg-brand-600 text-white text-xs font-medium disabled:opacity-50">
                {mailgunSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : mailgunSaved ? <CheckCircle2 className="h-3 w-3" /> : <Save className="h-3 w-3" />}
                {mailgunSaved ? "Guardado" : "Guardar configuración"}
              </button>
              {mailgunDomain && (
                <button onClick={handleVerifyDomain} disabled={mailgunVerifying} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-500/40 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-medium disabled:opacity-50">
                  {mailgunVerifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wifi className="h-3 w-3" />}
                  Verificar dominio
                </button>
              )}
            </div>

            {mailgunDomain && (
              <div className="mt-4 border border-border rounded-lg p-4">
                <h3 className="text-xs font-semibold text-foreground mb-2">Registros DNS para: <span className="text-red-600">{mailgunDomain}</span></h3>
                <p className="text-[10px] text-muted-foreground mb-3">Agrega estos registros en tu proveedor de DNS para verificar tu dominio.</p>

                {mailgunDnsRecords.length > 0 ? (
                  <div className="space-y-2">
                    {mailgunDnsRecords.map((record, idx) => (
                      <div key={idx} className={`p-2.5 rounded-lg border text-[11px] ${record.valid ? "bg-green-50 dark:bg-green-500/10 border-green-200 dark:border-green-500/25" : "bg-muted border-border"}`}>
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-foreground">{record.type}</span>
                          {record.valid !== undefined && (
                            <span className={`text-[10px] font-medium ${record.valid ? "text-green-600" : "text-amber-600"}`}>
                              {record.valid ? "✓ Verificado" : "⚠ Pendiente"}
                            </span>
                          )}
                        </div>
                        <div className="text-muted-foreground"><span className="font-medium">Name:</span> {record.name}</div>
                        <div className="text-muted-foreground break-all"><span className="font-medium">Value:</span> {record.value}</div>
                        {record.purpose && <div className="text-muted-foreground mt-1">{record.purpose}</div>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">Guarda la configuración para ver los registros DNS requeridos.</p>
                )}

                {mailgunVerifyResult && (
                  <div className={`mt-3 p-2.5 rounded-lg border text-xs ${mailgunVerifyResult.verified ? "bg-green-50 dark:bg-green-500/10 border-green-200 dark:border-green-500/25 text-green-700 dark:text-green-300" : "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/25 text-amber-700 dark:text-amber-300"}`}>
                    {mailgunVerifyResult.verified ? (
                      <div className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3" /> Dominio verificado correctamente</div>
                    ) : (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1"><XCircle className="h-3 w-3" /> Dominio no verificado</div>
                        {mailgunVerifyResult.results?.map((r: any, i: number) => (
                          <div key={i} className="ml-4 text-[10px]">{r.record}: {r.status === "ok" ? "✓" : `✗ ${r.detail || ""}`}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Connection status (WhatsApp, Messenger, Instagram) */}
        {!["sms", "email", "email_transaccional", "llamada", "form", "chat"].includes(inbox.channel) && (
          <div className="bg-card rounded-xl border border-border p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">Conexión</h2>
            <div className="flex items-center gap-3">
              {inbox.status === "connected" ? (
                <div className="flex items-center gap-2 text-green-600"><Wifi className="h-4 w-4" /><span className="text-sm font-medium">Conectado</span></div>
              ) : (
                <div className="flex items-center gap-2 text-red-500"><WifiOff className="h-4 w-4" /><span className="text-sm font-medium">Desconectado</span></div>
              )}
              {inbox.channelName && <span className="text-xs text-muted-foreground">· {inbox.channelName}</span>}
            </div>
            {inbox.status === "connected" ? (
              <>
                <div className="mt-3 pt-3 border-t border-border space-y-1 text-xs">
                  {inbox.phoneNumberId && <div className="flex justify-between"><span className="text-muted-foreground">Phone Number ID</span><span className="font-mono text-foreground">{inbox.phoneNumberId}</span></div>}
                  {inbox.wabaId && <div className="flex justify-between"><span className="text-muted-foreground">WABA ID</span><span className="font-mono text-foreground">{inbox.wabaId}</span></div>}
                  {inbox.pageId && <div className="flex justify-between"><span className="text-muted-foreground">Page ID</span><span className="font-mono text-foreground">{inbox.pageId}</span></div>}
                </div>
                {inbox.channel === "whatsapp" && <MessagingAccountField inbox={inbox} onSaved={setInbox} />}
                <button
                  onClick={async () => {
                    try {
                      const { data } = await api.put<Inbox>(`/chats/inboxes/${inbox.id}`, {
                        status: "disconnected",
                        accessToken: null,
                        pageId: null,
                        phoneNumberId: null,
                        wabaId: null,
                        channelName: null,
                      });
                      setInbox(data);
                    } catch {}
                  }}
                  className="mt-3 flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-medium"
                >
                  <WifiOff className="h-3 w-3" /> Desconectar
                </button>
              </>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={() => {
                    if (inbox.channel === "whatsapp") {
                      handleWhatsAppConnect();
                    } else {
                      window.location.href = `/api/chats/oauth/connect?inboxId=${inbox.id}&channel=${inbox.channel}`;
                    }
                  }}
                  disabled={connecting || (inbox.channel === "whatsapp" && !waConfig)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-xs font-medium disabled:opacity-50"
                >
                  {connecting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wifi className="h-3 w-3" />}
                  {connecting ? "Conectando..." : "Conectar"}
                </button>
                {inbox.channel === "whatsapp" && (
                  <button
                    onClick={() => handleWhatsAppConnect(true)}
                    disabled={connecting || !waConfig}
                    title="Para un número que ya usas en la app WhatsApp Business del celular. Podrás seguir usando la app y tu historial se sincroniza."
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-green-600 text-green-700 dark:text-green-400 hover:bg-green-50 dark:hover:bg-green-500/10 text-xs font-medium disabled:opacity-50"
                  >
                    Conectar número de la app WhatsApp Business
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Danger zone */}
        <div className="bg-card rounded-xl border border-red-200 dark:border-red-500/30 p-5">
          <h2 className="text-sm font-semibold text-red-600 dark:text-red-400 mb-1">Zona de peligro</h2>
          <p className="text-[11px] text-muted-foreground mb-3">Eliminar esta bandeja borrará todas las conversaciones asociadas.</p>
          <button onClick={() => setShowDeleteModal(true)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 text-xs font-medium">
            <Trash2 className="h-3 w-3" /> Eliminar bandeja
          </button>
        </div>
      </div>

      {/* Delete confirmation modal */}
      {showDeleteModal && inbox && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-card rounded-xl shadow-xl w-full max-w-md p-6 mx-4">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="h-5 w-5 text-red-500" />
              <h3 className="text-base font-semibold text-foreground">Eliminar bandeja</h3>
            </div>
            <p className="text-sm text-muted-foreground mb-1">
              Esta acción no se puede deshacer. Se eliminará la bandeja <strong>{inbox.name}</strong> y todas sus conversaciones asociadas.
            </p>
            <p className="text-sm text-muted-foreground mb-4">
              Escribe <strong>{inbox.name}</strong> para confirmar:
            </p>
            <input
              type="text"
              value={deleteConfirmName}
              onChange={(e) => setDeleteConfirmName(e.target.value)}
              placeholder={inbox.name}
              className="w-full px-3 py-2 rounded-lg border border-border text-sm focus:outline-none focus:ring-2 focus:ring-red-300 mb-4"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setShowDeleteModal(false); setDeleteConfirmName(""); }}
                className="px-3 py-1.5 rounded-lg border border-border text-sm text-muted-foreground hover:bg-muted"
              >
                Cancelar
              </button>
              <button
                onClick={handleDelete}
                disabled={deleteConfirmName !== inbox.name || deleting}
                className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
              >
                {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Cuenta de mensajes de Meta del canal. Hace falta cuando el token llega a más de una cuenta de mensajes del número,
 * o cuando Meta elige una sobre la que el token no tiene permiso (error #10 «Viewer cannot access the provided Paid
 * Message Account»). Suele ser el mismo id de la cuenta de WhatsApp (WABA).
 */
function MessagingAccountField({ inbox, onSaved }: { inbox: Inbox; onSaved: (i: Inbox) => void }) {
  const [value, setValue] = useState(inbox.messagingAccountId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const current = inbox.messagingAccountId ?? "";
  const clean = value.trim();
  const save = async (next: string) => {
    if (next && !/^\d{5,25}$/.test(next)) return setError("Debe ser un id numérico de Meta");
    setSaving(true);
    setError("");
    try {
      const { data } = await api.put<Inbox>(`/chats/inboxes/${inbox.id}`, { messagingAccountId: next || null });
      onSaved(data);
      setValue(data.messagingAccountId ?? "");
    } catch {
      setError("No se pudo guardar");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-3 pt-3 border-t border-border space-y-1.5">
      <label htmlFor={`ma-${inbox.id}`} className="block text-xs font-medium text-foreground">Cuenta de mensajes (Meta)</label>
      <div className="flex gap-2">
        <input
          id={`ma-${inbox.id}`}
          className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-xs"
          inputMode="numeric"
          placeholder="Vacío: Meta la elige según el token"
          value={value}
          onChange={(e) => { setValue(e.target.value.replace(/\D/g, "")); setError(""); }}
        />
        {inbox.wabaId && !clean && (
          <button type="button" className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted" onClick={() => setValue(inbox.wabaId!)}>
            Usar WABA ID
          </button>
        )}
        <button type="button" disabled={saving || clean === current} className="rounded-lg bg-brand-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50" onClick={() => save(clean)}>
          {saving ? "Guardando…" : "Guardar"}
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Con qué cuenta envía y factura Meta los mensajes. Indícala si los envíos fallan con «Viewer cannot access the provided Paid Message Account»; normalmente es el WABA ID.
      </p>
      {error && <p className="text-[11px] text-red-600">{error}</p>}
    </div>
  );
}
