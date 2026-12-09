import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Eye,
  FileSignature,
  FileSpreadsheet,
  Info,
  Link2,
  Loader2,
  MessageCircle,
  PencilLine,
  RefreshCw,
  Save,
  Search,
  Target,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { TenantSearchSelect } from "@/components/TenantSearchSelect";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ModalShell, Segmented, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { SheetTabPicker } from "./SheetTabPicker";
import { COUNTRY_CODES } from "@/lib/country-codes";
import {
  reclutamientoApi,
  type ProjectClientOption,
  type ProjectSettings,
  type ProjectSettingsInput,
  type SurveyProjectOption,
} from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";

const MAX_SURVEY_ID = 2147483647;

/** Opciones de «Versión del paz y salvo» (`configuracion_id` en Survey). */
const SETTLEMENT_OPTIONS = [
  { value: "", label: "Sin definir" },
  { value: "1", label: "Strategee LLC" },
  { value: "2", label: "Research Control" },
];

type Coordination = "unset" | "yes" | "no";

interface Form {
  name: string;
  description: string;
  surveyId: string;
  organizationTenantId: string;
  clientOrganizationId: string;
  sample: number | null;
  fieldClosed: boolean;
  enabled: boolean;
  coordination: Coordination;
  coordinationValue: string;
  coordinationDescription: string;
  settlementConfigId: string;
  contractIndependent: string;
  contractCoordinated: string;
  contractCoordinator: string;
  welcomeEmail: string;
  pricesIndependent: string;
  pricesCoordinated: string;
  bonuses: string;
  driveId: string;
  sheetIndex: string;
  whatsappCountry: string;
  whatsappNumber: string;
}

const toForm = (p: ProjectSettings): Form => ({
  name: p.name,
  description: p.description,
  surveyId: p.surveyId == null ? "" : String(p.surveyId),
  organizationTenantId: p.organizationTenantId ?? "",
  clientOrganizationId: p.clientOrganizationId ?? "",
  sample: p.sample,
  fieldClosed: p.fieldClosed,
  enabled: p.surveyStatus !== 0,
  coordination: p.hasCoordination == null ? "unset" : p.hasCoordination ? "yes" : "no",
  coordinationValue: p.coordinationValue,
  coordinationDescription: p.coordinationDescription,
  settlementConfigId: p.settlementConfigId == null ? "" : String(p.settlementConfigId),
  contractIndependent: p.contractIndependent,
  contractCoordinated: p.contractCoordinated,
  contractCoordinator: p.contractCoordinator,
  welcomeEmail: p.welcomeEmail,
  pricesIndependent: p.pricesIndependent,
  pricesCoordinated: p.pricesCoordinated,
  bonuses: p.bonuses,
  driveId: p.driveId,
  sheetIndex: p.sheetIndex,
  whatsappCountry: p.whatsappCountry ?? "",
  whatsappNumber: p.whatsappNumber,
});

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};

const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

/** Si el usuario pega la URL completa de la hoja, se queda solo con el id. */
const driveIdFrom = (value: string) => value.match(/\/spreadsheets\/d\/([^/?#]+)/)?.[1] ?? value;

// ───────────────────────────── Piezas de la ficha ─────────────────────────────

function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="flex gap-3 border-b border-border px-4 py-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </header>
      <div className="space-y-5 p-4">{children}</div>
    </section>
  );
}

/** Campo con etiqueta, marca de obligatorio, explicación y error. */
function Item({
  label,
  required,
  help,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  help?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-foreground">{label}</span>
        {required && (
          <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
            Obligatorio para Survey
          </span>
        )}
      </div>
      {children}
      {error ? (
        <p className="mt-1 text-[11px] text-red-600">{error}</p>
      ) : (
        help && <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{help}</p>
      )}
    </div>
  );
}

function Switch({ label, help, checked, onChange }: { label: string; help?: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-muted/40 p-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-foreground">{label}</p>
        {help && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{help}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${checked ? "bg-brand-600" : "bg-gray-300 dark:bg-gray-600"}`}
      >
        <span className={`inline-block h-4 w-4 transform rounded-full bg-card shadow-sm transition-transform ${checked ? "translate-x-6" : "translate-x-1"}`} />
      </button>
    </div>
  );
}

/**
 * Texto en HTML (contratos, correo, descripción) con vista previa. La vista previa se dibuja
 * en un iframe aislado (sin scripts), porque el HTML puede venir de Survey.
 */
function HtmlEditor({ value, onChange, rows = 6, placeholder }: { value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const [preview, setPreview] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-2 py-1">
        <span className="text-[11px] text-muted-foreground">{preview ? "Vista previa" : "HTML"}</span>
        <button type="button" className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setPreview((v) => !v)}>
          {preview ? <PencilLine className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          {preview ? "Editar" : "Ver cómo queda"}
        </button>
      </div>
      {preview ? (
        value.trim() ? (
          <iframe title="Vista previa" sandbox="" srcDoc={value} className="h-72 w-full bg-white" />
        ) : (
          <p className="p-3 text-xs text-muted-foreground">Aún no hay contenido.</p>
        )
      ) : (
        <textarea
          className="block w-full resize-y border-0 bg-background px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

/** Estado de la sincronización con Survey, explicado. */
function SyncBanner({ settings, onLink }: { settings: ProjectSettings; onLink: () => void }) {
  const sync = settings.surveySync;
  if (!settings.organizationTenantId) {
    return (
      <Banner tone="muted" icon={<Info className="h-4 w-4" />} title="Este proyecto no está conectado con Survey">
        Para que se sincronice, un superadmin debe asignarle una organización que tenga activo «Sincronizar con Survey». Mientras tanto, los datos solo se guardan en Smarter.
      </Banner>
    );
  }
  if (!sync.organizationFlag) {
    return (
      <Banner tone="muted" icon={<Info className="h-4 w-4" />} title="La organización no sincroniza con Survey">
        «{settings.organizationName}» no tiene activo «Sincronizar con Survey», así que los datos solo se guardan en Smarter.
      </Banner>
    );
  }
  if (!sync.serverEnabled) {
    return (
      <Banner tone="warning" icon={<AlertTriangle className="h-4 w-4" />} title="La sincronización está apagada en el servidor">
        La organización sincroniza con Survey, pero el servidor de Smarter la tiene apagada (SURVEY_SYNC_ENABLED). Lo que guardes ahora queda en Smarter y se enviará cuando se encienda, con «Enviar diferencias».
      </Banner>
    );
  }
  if (settings.surveyId == null) {
    return (
      <Banner
        tone="info"
        icon={<RefreshCw className="h-4 w-4" />}
        title="Este proyecto aún no existe en Survey"
        action={
          <button type="button" className={secondaryButton} onClick={onLink}>
            <Link2 className="h-3.5 w-3.5" />
            Vincular con uno existente
          </button>
        }
      >
        Tienes dos opciones: si el proyecto ya está creado en Survey, vincúlalo para traer sus datos. Si es nuevo, completa los campos marcados como obligatorios y guarda: se creará en Survey en unos segundos.
      </Banner>
    );
  }
  return (
    <Banner tone="success" icon={<CheckCircle2 className="h-4 w-4" />} title={`Sincronizado con el proyecto #${settings.surveyId} de Survey`}>
      Lo que guardes aquí se copia a Survey en unos segundos, y lo que cambien en Survey aparece aquí en menos de un minuto.
      {sync.syncedAt && ` Última sincronización: ${formatDate(sync.syncedAt)}.`}
    </Banner>
  );
}

const BANNER_TONES = {
  muted: "border-border bg-muted/40",
  info: "border-brand-200 bg-brand-50 dark:border-brand-700 dark:bg-brand-700/20",
  success: "border-green-200 bg-green-50 dark:border-green-700/50 dark:bg-green-500/10",
  warning: "border-amber-200 bg-amber-50 dark:border-amber-600/50 dark:bg-amber-500/10",
} as const;

function Banner({ tone, icon, title, action, children }: { tone: keyof typeof BANNER_TONES; icon: ReactNode; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-start sm:justify-between ${BANNER_TONES[tone]}`}>
      <div className="flex gap-3">
        <span className="mt-0.5 shrink-0 text-foreground">{icon}</span>
        <div>
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{children}</p>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

// ───────────────────────────── Página ─────────────────────────────

/** Ficha general del proyecto de la cuenta de reclutamiento. Incluye todos los campos del proyecto en Survey. */
export function Proyecto() {
  const { slug } = useParams();
  const { user } = useAuth();
  const tenantRole = user?.tenantRoles.find((tr) => tr.tenant.slug === slug);
  const tenantId = tenantRole?.tenant.id;
  // Elegir la organización es de superadmin; el resto solo la ve.
  const canSetOrganization = !!user?.isSuperAdmin;

  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [clients, setClients] = useState<ProjectClientOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);

  const load = (p: ProjectSettings) => {
    setSettings(p);
    setForm(toForm(p));
  };

  useEffect(() => {
    if (!tenantId) return;
    let alive = true;
    setSettings(null);
    reclutamientoApi
      .getProject(tenantId)
      .then((p) => alive && load(p))
      .catch(() => alive && setError("No se pudo cargar la configuración del proyecto"));
    return () => {
      alive = false;
    };
  }, [tenantId]);

  // Los clientes dependen de la organización guardada.
  useEffect(() => {
    if (!tenantId || !settings?.organizationTenantId) {
      setClients([]);
      return;
    }
    reclutamientoApi.getProjectClients(tenantId).then(setClients).catch(() => setClients([]));
  }, [tenantId, settings?.organizationTenantId]);

  const syncing = !!settings?.surveySync.active;
  // Lo que Survey exige se marca aunque el servidor esté apagado: se enviará al encenderse.
  const requiredMarks = !!settings?.surveySync.organizationFlag;
  const orgChanged = !!form && !!settings && form.organizationTenantId !== (settings.organizationTenantId ?? "");
  /** Textos: con la sincronización desactivada, la ficha no menciona Survey. */
  const copy = <T,>(survey: T, plain: T): T => (requiredMarks ? survey : plain);

  const surveyTrim = form?.surveyId.trim() ?? "";
  const surveyValid = syncing || surveyTrim === "" || (/^\d+$/.test(surveyTrim) && Number(surveyTrim) <= MAX_SURVEY_ID);
  const whatsappDigits = form?.whatsappNumber.replace(/\D+/g, "") ?? "";
  const whatsappError = !whatsappDigits
    ? null
    : !/^\d{4,15}$/.test(whatsappDigits)
      ? "El número debe tener entre 4 y 15 dígitos, sin el indicativo del país."
      : !form?.whatsappCountry
        ? "Elige el país para saber qué indicativo usar."
        : null;
  const coordinationValueError =
    form?.coordination === "yes" && form.coordinationValue.trim() && !(Number(form.coordinationValue.replace(",", ".")) > 0)
      ? "Escribe solo el número, mayor a cero (por ejemplo 5000)."
      : null;

  /** Lo que falta para poder guardar, en palabras. */
  const missing = useMemo(() => {
    if (!form) return [];
    const out: string[] = [];
    if (!form.name.trim()) out.push("el nombre");
    if (requiredMarks && !orgChanged) {
      if (!form.clientOrganizationId) out.push("el cliente");
      if (form.sample == null) out.push("la muestra");
      if (form.coordination === "unset") out.push("si tiene valor de coordinación");
    }
    return out;
  }, [form, requiredMarks, orgChanged]);

  const dirty = !!settings && !!form && JSON.stringify(toForm(settings)) !== JSON.stringify(form);
  const canSave = dirty && missing.length === 0 && surveyValid && !whatsappError && !coordinationValueError && !saving;

  const clientOptions = useMemo(() => {
    const opts = [
      { value: "", label: "Elige un cliente" },
      ...clients.map((c) => ({ value: c.id, label: c.inSurvey || !requiredMarks ? c.name : `${c.name} (se está enviando a Survey)` })),
    ];
    // El cliente guardado puede ya no estar en la lista (por ejemplo, eliminado).
    if (settings?.clientOrganizationId && !clients.some((c) => c.id === settings.clientOrganizationId)) {
      opts.push({ value: settings.clientOrganizationId, label: settings.clientName ?? "Cliente eliminado" });
    }
    return opts;
  }, [clients, settings, requiredMarks]);

  const countryOptions = useMemo(
    () => [{ value: "", label: "Elige el país" }, ...COUNTRY_CODES.map((c) => ({ value: c.iso, label: `${c.flag} ${c.name} (${c.dial})` }))],
    [],
  );
  const dial = COUNTRY_CODES.find((c) => c.iso === form?.whatsappCountry)?.dial;

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  async function save() {
    if (!tenantId || !form || !canSave) return;
    setSaving(true);
    try {
      const input: ProjectSettingsInput = {
        name: form.name.trim(),
        description: form.description.trim(),
        ...(syncing ? {} : { surveyId: surveyTrim === "" ? null : Number(surveyTrim) }),
        ...(canSetOrganization ? { organizationTenantId: form.organizationTenantId || null } : {}),
        // Al cambiar de organización el cliente anterior deja de valer: lo quita el servidor.
        ...(orgChanged ? {} : { clientOrganizationId: form.clientOrganizationId || null }),
        sample: form.sample,
        fieldClosed: form.fieldClosed,
        enabled: form.enabled,
        hasCoordination: form.coordination === "unset" ? null : form.coordination === "yes",
        coordinationValue: form.coordinationValue,
        coordinationDescription: form.coordinationDescription,
        settlementConfigId: form.settlementConfigId ? Number(form.settlementConfigId) : null,
        contractIndependent: form.contractIndependent,
        contractCoordinated: form.contractCoordinated,
        contractCoordinator: form.contractCoordinator,
        welcomeEmail: form.welcomeEmail,
        pricesIndependent: form.pricesIndependent,
        pricesCoordinated: form.pricesCoordinated,
        bonuses: form.bonuses,
        driveId: driveIdFrom(form.driveId.trim()),
        sheetIndex: form.sheetIndex,
        whatsappCountry: form.whatsappCountry || null,
        whatsappNumber: whatsappDigits,
      };
      load(await reclutamientoApi.saveProject(tenantId, input));
      toast.success(syncing ? "Proyecto guardado. Se enviará a Survey en unos segundos." : "Proyecto guardado");
    } catch (e: any) {
      toast.error(apiError(e, "No se pudo guardar el proyecto"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionHeader
        title="General"
        subtitle={copy("La ficha del proyecto: lo que verán los encuestadores y lo que usa Survey para contratos y pagos", "La ficha del proyecto: datos, muestra, pagos y contratos")}
      />
      <div className="flex-1 overflow-y-auto">
        {error ? (
          <p className="p-5 text-sm text-red-600">{error}</p>
        ) : !form || !settings ? (
          <Spinner />
        ) : (
          <form
            className="mx-auto max-w-3xl space-y-5 p-5 pb-0"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {requiredMarks && <SyncBanner settings={settings} onLink={() => setLinkOpen(true)} />}

            {/* 1. Proyecto */}
            <Section
              icon={<Building2 className="h-4 w-4" />}
              title="1. Datos básicos"
              description="Cómo se llama el proyecto, para qué cliente es y a qué organización pertenece."
            >
              <Item label="Nombre del proyecto" required={requiredMarks} help={copy("Es el nombre con el que se ve el proyecto en Survey y en sus liquidaciones. Ejemplo: «Porkcolombia | Frescas».", "Es el nombre con el que se identifica el proyecto. Ejemplo: «Porkcolombia | Frescas».")}>
                <input className={inputClass} value={form.name} maxLength={120} onChange={(e) => set("name", e.target.value)} />
              </Item>

              <Item label="Descripción" help={copy("Explica de qué trata el estudio. Survey la muestra en la ficha del proyecto. Admite HTML.", "Explica de qué trata el estudio. Admite HTML.")}>
                <HtmlEditor value={form.description} onChange={(v) => set("description", v)} rows={4} placeholder="<p>Estudio de percepción de carne de cerdo fresca…</p>" />
              </Item>

              <Item
                label="Organización"
                help={
                  canSetOrganization
                    ? "La cuenta organización que procesa este proyecto (por ejemplo, Research Central). Sus empresas de tipo cliente son las que puedes elegir abajo."
                    : "La asigna un superadmin. Sus empresas de tipo cliente son las que puedes elegir abajo."
                }
              >
                {canSetOrganization ? (
                  <TenantSearchSelect
                    value={form.organizationTenantId}
                    onChange={(id) => set("organizationTenantId", id)}
                    excludeId={tenantId}
                    organizationsOnly
                    emptyLabel="Sin organización"
                  />
                ) : (
                  <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">{settings.organizationName ?? "Sin organización"}</p>
                )}
              </Item>

              <Item
                label="Cliente"
                required={requiredMarks}
                help={
                  orgChanged
                    ? "Cambiaste la organización: guarda primero para ver sus clientes."
                    : !settings.organizationTenantId
                      ? "Asigna primero una organización: los clientes son sus empresas de tipo «Cliente»."
                      : clients.length === 0
                        ? `«${settings.organizationName}» aún no tiene clientes. Créalos en su módulo Empresas con el tipo «Cliente».`
                        : "La empresa que contrató el estudio. Si no aparece, créala en Empresas de la organización con el tipo «Cliente»."
                }
              >
                <div className={orgChanged || !settings.organizationTenantId ? "pointer-events-none opacity-50" : undefined}>
                  <DropdownSelect value={form.clientOrganizationId} onChange={(v) => set("clientOrganizationId", v)} options={clientOptions} />
                </div>
              </Item>

              <Item
                label={copy("Id del proyecto en Survey", "Id de referencia")}
                help={
                  syncing
                    ? "Lo asigna la sincronización: no hace falta escribirlo."
                    : requiredMarks
                      ? "La sincronización está apagada en el servidor: por ahora solo se guarda. Si escribes el id de un proyecto que ya existe en Survey, al encenderla se vinculará con él y se traerán sus datos."
                      : "Opcional. Número con el que se identifica este proyecto en otro sistema; solo se guarda como referencia."
                }
                error={!surveyValid ? "Debe ser un número entero positivo." : null}
              >
                <input className={inputClass} inputMode="numeric" value={form.surveyId} disabled={syncing} placeholder={syncing ? "Se asigna solo" : "Opcional"} onChange={(e) => set("surveyId", e.target.value)} />
              </Item>

              <Switch
                label="Proyecto habilitado"
                help={
                  !form.enabled
                    ? copy("Inhabilitado: en Survey deja de aparecer entre los proyectos activos.", "Inhabilitado: el proyecto queda inactivo.")
                    : copy("Habilitado: el proyecto está activo en Survey.", "Habilitado: el proyecto está activo.")
                }
                checked={form.enabled}
                onChange={(v) => set("enabled", v)}
              />
            </Section>

            {/* 2. Muestra */}
            <Section
              icon={<Target className="h-4 w-4" />}
              title="2. Muestra y trabajo de campo"
              description="Cuántas encuestas hay que hacer y si el campo sigue abierto."
            >
              <div className={`grid grid-cols-1 gap-4 ${requiredMarks ? "sm:grid-cols-2" : ""}`}>
                <Item label="Muestra" required={requiredMarks} help="Total de encuestas que se deben realizar en el proyecto.">
                  <NumberField value={form.sample} onChange={(v) => set("sample", v)} min={0} decimals={2} placeholder="Ejemplo: 300" className={inputClass} />
                </Item>
                {requiredMarks && (
                  <Item label="Muestra restante" help="Encuestas que faltan. La calcula Survey: empieza igual a la muestra y baja con cada liquidación.">
                    <input className={inputClass} value={settings.sampleRemaining ?? "Aún sin datos"} disabled />
                  </Item>
                )}
              </div>
              <Switch
                label="Campo cerrado"
                help={
                  form.fieldClosed
                    ? settings.fieldClosed && settings.fieldClosedAt
                      ? `Cerrado el ${formatDate(settings.fieldClosedAt)}. ${copy("Los encuestadores ya no pueden registrarse ni subir documentos para este proyecto.", "El trabajo de campo terminó.")}`
                      : copy("Al guardar se cierra el campo: los encuestadores ya no podrán registrarse ni subir documentos para este proyecto.", "Al guardar se marca el trabajo de campo como terminado.")
                    : copy(
                        "Abierto: los encuestadores pueden registrarse y trabajar en el proyecto. Ciérralo cuando termine el trabajo de campo.",
                        "Abierto: el trabajo de campo está en curso. Ciérralo cuando termine.",
                      )
                }
                checked={form.fieldClosed}
                onChange={(v) => set("fieldClosed", v)}
              />
            </Section>

            {/* 3. Coordinación */}
            <Section
              icon={<Users className="h-4 w-4" />}
              title="3. Coordinación"
              description="Si el proyecto paga a coordinadores por dirigir a un grupo de encuestadores."
            >
              <Segmented<Coordination>
                label="¿El proyecto tiene valor de coordinación?"
                hint={
                  requiredMarks && form.coordination === "unset"
                    ? "Obligatorio para Survey: elige Sí o No."
                    : copy("Si eliges Sí, el coordinador verá el valor y la descripción al completar su registro.", "Si eliges Sí, indica cuánto recibe el coordinador y en qué consiste el pago.")
                }
                value={form.coordination}
                onChange={(v) => set("coordination", v)}
                options={[
                  { value: "unset", label: "Sin definir" },
                  { value: "yes", label: "Sí" },
                  { value: "no", label: "No" },
                ]}
              />
              {form.coordination === "yes" && (
                <>
                  <Item label="Valor de coordinación" help="Cuánto recibe el coordinador. Escribe solo el número, sin puntos ni símbolo de moneda." error={coordinationValueError}>
                    <input className={inputClass} inputMode="decimal" maxLength={255} value={form.coordinationValue} placeholder="Ejemplo: 5000" onChange={(e) => set("coordinationValue", e.target.value)} />
                  </Item>
                  <Item label="Descripción de la coordinación" help="En qué consiste el pago: por encuesta, por encuestador a cargo, por periodo…">
                    <textarea className={inputClass} rows={3} value={form.coordinationDescription} onChange={(e) => set("coordinationDescription", e.target.value)} />
                  </Item>
                </>
              )}
            </Section>

            {/* 4. Precios */}
            <Section
              icon={<Wallet className="h-4 w-4" />}
              title="4. Precios y bonos"
              description={copy(
                "Texto informativo que Survey muestra al encuestador en el anexo del contrato y en el contrato firmado (PDF). No se usa para calcular pagos.",
                "Texto informativo sobre lo que se paga a los encuestadores según su forma de trabajo. No se usa para calcular pagos.",
              )}
            >
              <Item label="Precios para el encuestador independiente" help="El que trabaja por su cuenta, sin coordinador. Ejemplo: «Encuesta efectiva: $10.000».">
                <textarea className={inputClass} rows={3} value={form.pricesIndependent} onChange={(e) => set("pricesIndependent", e.target.value)} />
              </Item>
              <Item label="Precios para el encuestador coordinado" help="El que trabaja dentro del grupo de un coordinador.">
                <textarea className={inputClass} rows={3} value={form.pricesCoordinated} onChange={(e) => set("pricesCoordinated", e.target.value)} />
              </Item>
              <Item label="Bonos" help="Pagos adicionales y sus condiciones. Ejemplo: «Bono de $50.000 por completar 100 encuestas».">
                <textarea className={inputClass} rows={3} value={form.bonuses} onChange={(e) => set("bonuses", e.target.value)} />
              </Item>
            </Section>

            {/* 5. Contratos */}
            <Section
              icon={<FileSignature className="h-4 w-4" />}
              title="5. Contratos y correo de bienvenida"
              description={copy(
                "Los textos que Survey usa para contratar a cada persona según su rol. Están en HTML: usa «Ver cómo queda» para revisarlos antes de guardar.",
                "Los textos para contratar a cada persona según su rol. Están en HTML: usa «Ver cómo queda» para revisarlos antes de guardar.",
              )}
            >
              <Item label="Versión del paz y salvo" help="La empresa que emite el paz y salvo que firma el encuestador cuando se le termina de pagar.">
                <DropdownSelect value={form.settlementConfigId} onChange={(v) => set("settlementConfigId", v)} options={SETTLEMENT_OPTIONS} />
              </Item>
              <Item label="Contrato del coordinador" help="Lo firma quien dirige a un grupo de encuestadores.">
                <HtmlEditor value={form.contractCoordinator} onChange={(v) => set("contractCoordinator", v)} />
              </Item>
              <Item label="Contrato del encuestador coordinado" help="Lo firma el encuestador que trabaja bajo un coordinador.">
                <HtmlEditor value={form.contractCoordinated} onChange={(v) => set("contractCoordinated", v)} />
              </Item>
              <Item label="Contrato del encuestador independiente" help="Lo firma el encuestador que trabaja por su cuenta.">
                <HtmlEditor value={form.contractIndependent} onChange={(v) => set("contractIndependent", v)} />
              </Item>
              <Item label="Correo de bienvenida" help={copy("Se envía al encuestador cuando lo asignan al proyecto. Si está vacío, no se envía.", "Mensaje de bienvenida para el encuestador que se asigna al proyecto.")}>
                <HtmlEditor value={form.welcomeEmail} onChange={(v) => set("welcomeEmail", v)} />
              </Item>
              {requiredMarks && (settings.contractVersion != null || settings.surveyVersion != null) && (
                <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <Info className="mt-0.5 h-3 w-3 shrink-0" />
                  Dato de Survey: este proyecto usa la funcionalidad de contratos {settings.contractVersion === 0 ? "anterior" : "nueva"}
                  {settings.surveyVersion != null ? ` (versión del proyecto ${settings.surveyVersion})` : ""}.
                </p>
              )}
            </Section>

            {/* 6. Drive */}
            <Section
              icon={<FileSpreadsheet className="h-4 w-4" />}
              title="6. Hoja de Google Drive"
              description={copy("La hoja de cálculo donde se reciben las respuestas del estudio. Survey la lee para revisar cuestionarios y generar liquidaciones.", "La hoja de cálculo donde se reciben las respuestas del estudio.")}
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Item
                  label="Id de la hoja"
                  help={
                    <>
                      Es la parte de la URL entre <span className="font-mono">/d/</span> y la siguiente <span className="font-mono">/</span>. También puedes pegar la URL completa: se toma el id.
                    </>
                  }
                >
                  <input className={inputClass} maxLength={255} value={form.driveId} placeholder="1AbC…xyz" onChange={(e) => set("driveId", driveIdFrom(e.target.value))} />
                </Item>
                <Item label="Nombre de la pestaña" help={syncing ? "Las pestañas se leen de la hoja. Elige la que contiene las respuestas del estudio." : "La pestaña de la hoja que contiene las respuestas, tal como aparece abajo en Google Sheets."}>
                  <SheetTabPicker
                    tenantId={tenantId ?? ""}
                    sheetId={form.driveId}
                    value={form.sheetIndex}
                    onChange={(tab) => set("sheetIndex", tab)}
                    onUseSheet={(id) => set("driveId", id)}
                    enabled={syncing}
                  />
                </Item>
              </div>
            </Section>

            {/* 7. WhatsApp */}
            <Section
              icon={<MessageCircle className="h-4 w-4" />}
              title="7. WhatsApp del proyecto"
              description={copy("El número de WhatsApp asociado al proyecto en Survey. Es opcional: si lo dejas vacío, se borra también el país.", "El número de WhatsApp del proyecto. Es opcional: si lo dejas vacío, se borra también el país.")}
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Item label="País" help={copy("Define el indicativo. Survey lo guarda junto al número.", "Define el indicativo del número.")}>
                  <DropdownSelect value={form.whatsappCountry} onChange={(v) => set("whatsappCountry", v)} options={countryOptions} />
                </Item>
                <Item label="Número" help={dial ? `Sin el ${dial}: solo el número local.` : "Sin el indicativo del país."} error={whatsappError}>
                  <input className={inputClass} inputMode="numeric" maxLength={20} value={form.whatsappNumber} placeholder="Ejemplo: 3001234567" onChange={(e) => set("whatsappNumber", e.target.value)} />
                </Item>
              </div>
            </Section>

            {/* Barra de guardado */}
            <div className="sticky bottom-0 -mx-5 border-t border-border bg-background/95 px-5 py-3 backdrop-blur">
              <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[11px] text-muted-foreground">
                  {missing.length > 0 ? (
                    <span className="text-amber-700 dark:text-amber-300">Para guardar falta {missing.join(", ")}.</span>
                  ) : dirty ? (
                    syncing ? "Tienes cambios sin guardar. Al guardar se envían a Survey." : "Tienes cambios sin guardar."
                  ) : (
                    "Todo está guardado."
                  )}
                </p>
                <button type="submit" className={primaryButton} disabled={!canSave}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Guardar
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
      {linkOpen && tenantId && (
        <LinkSurveyModal
          tenantId={tenantId}
          onClose={() => setLinkOpen(false)}
          onLinked={(p) => {
            load(p);
            setLinkOpen(false);
          }}
        />
      )}
    </div>
  );
}

const SURVEY_STATUS: Record<number, { label: string; className: string }> = {
  0: { label: "Inhabilitado", className: "bg-muted text-muted-foreground" },
  1: { label: "Habilitado", className: "bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300" },
  2: { label: "Sin segmentos", className: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
};

/** Elige un proyecto existente de Survey y lo vincula; sus datos reemplazan los del formulario. */
function LinkSurveyModal({ tenantId, onClose, onLinked }: { tenantId: string; onClose: () => void; onLinked: (p: ProjectSettings) => void }) {
  const [items, setItems] = useState<SurveyProjectOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyAvailable, setOnlyAvailable] = useState(true);
  const [selected, setSelected] = useState<SurveyProjectOption | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    reclutamientoApi
      .getSurveyProjects(tenantId)
      .then(setItems)
      .catch((e) => setLoadError(apiError(e, "No se pudo consultar Survey")));
  }, [tenantId]);

  const isTaken = useCallback((it: SurveyProjectOption) => !!it.linkedTenantId && it.linkedTenantId !== tenantId, [tenantId]);
  const availableCount = (items ?? []).filter((it) => !isTaken(it)).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? [])
      .filter((it) => !onlyAvailable || !isTaken(it))
      .filter((it) => !q || it.nombre.toLowerCase().includes(q) || String(it.id) === q.replace("#", "") || (it.cliente ?? "").toLowerCase().includes(q))
      // Primero los que se pueden elegir; dentro, los más recientes.
      .sort((a, b) => Number(isTaken(a)) - Number(isTaken(b)) || b.id - a.id);
  }, [items, query, onlyAvailable, isTaken]);

  async function link() {
    if (!selected) return;
    setLinking(true);
    try {
      onLinked(await reclutamientoApi.linkSurveyProject(tenantId, selected.id));
      toast.success(`Vinculado con «${selected.nombre}»`);
    } catch (e) {
      toast.error(apiError(e, "No se pudo vincular"));
    } finally {
      setLinking(false);
      setConfirming(false);
    }
  }

  return (
    <>
      <ModalShell title="Vincular con un proyecto de Survey" onClose={onClose} busy={linking} wide>
        <div className="space-y-4 p-5">
          <ol className="grid gap-2 sm:grid-cols-3">
            {[
              ["1", "Busca el proyecto", "Por nombre, cliente o número (#58)."],
              ["2", "Selecciónalo", "Revisa que sea el de esta cuenta."],
              ["3", "Vincula", "Sus datos reemplazan los de aquí y desde entonces ambos se mantienen iguales."],
            ].map(([n, title, text]) => (
              <li key={n} className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[10px] font-semibold text-white">{n}</span>
                <span>
                  <span className="block text-xs font-medium text-foreground">{title}</span>
                  <span className="block text-[11px] leading-snug text-muted-foreground">{text}</span>
                </span>
              </li>
            ))}
          </ol>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                className={`${inputClass} pl-8`}
                placeholder="Buscar por nombre, cliente o #id"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoFocus
              />
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" className="h-3.5 w-3.5 accent-brand-600" checked={onlyAvailable} onChange={(e) => setOnlyAvailable(e.target.checked)} />
              Solo disponibles
            </label>
          </div>

          {loadError ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {loadError}. Revisa que Survey esté en línea y vuelve a abrir esta ventana.
              </span>
            </div>
          ) : !items ? (
            <Spinner />
          ) : (
            <>
              <p className="text-[11px] text-muted-foreground">
                {items.length} proyecto(s) en Survey · {availableCount} disponible(s) para vincular
                {filtered.length !== (onlyAvailable ? availableCount : items.length) ? ` · ${filtered.length} coinciden con la búsqueda` : ""}
              </p>
              <ul className="max-h-[22rem] space-y-2 overflow-y-auto pr-1" role="listbox" aria-label="Proyectos de Survey">
                {filtered.length === 0 && (
                  <li className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    {query ? "Ningún proyecto coincide con la búsqueda. Prueba con otra palabra o con el número del proyecto." : "No hay proyectos disponibles para vincular."}
                    {onlyAvailable && items.length > availableCount && (
                      <button type="button" className="mt-2 block w-full text-brand-600 hover:underline" onClick={() => setOnlyAvailable(false)}>
                        Mostrar también los ya vinculados
                      </button>
                    )}
                  </li>
                )}
                {filtered.map((it) => {
                  const taken = isTaken(it);
                  const active = selected?.id === it.id;
                  const status = SURVEY_STATUS[it.estado] ?? SURVEY_STATUS[1];
                  return (
                    <li key={it.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={active}
                        disabled={taken}
                        onClick={() => setSelected(it)}
                        className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                          active ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600 dark:bg-brand-700/25" : "border-border hover:bg-muted"
                        }`}
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${active ? "border-brand-600 bg-brand-600" : "border-border"}`}
                          aria-hidden
                        >
                          {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">{it.nombre}</span>
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">#{it.id}</span>
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Building2 className="h-3 w-3" />
                            <span className="truncate">{it.cliente ?? "Sin cliente"}</span>
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${status.className}`}>{status.label}</span>
                          {taken && <span className="text-[10px] text-muted-foreground">Ya vinculado a {it.linkedTenantName}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11px] text-muted-foreground">
            {selected ? (
              <>
                Seleccionado: <span className="font-medium text-foreground">{selected.nombre}</span> (#{selected.id})
              </>
            ) : (
              "Selecciona un proyecto de la lista."
            )}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={secondaryButton} onClick={onClose} disabled={linking}>
              Cancelar
            </button>
            <button type="button" className={primaryButton} disabled={!selected || linking} onClick={() => setConfirming(true)}>
              <Link2 className="h-3.5 w-3.5" />
              Vincular proyecto
            </button>
          </div>
        </div>
      </ModalShell>
      <ConfirmModal
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={link}
        title="¿Vincular con este proyecto de Survey?"
        description={`Los datos de «${selected?.nombre ?? ""}» (#${selected?.id ?? ""}) reemplazarán los de este proyecto en Smarter: nombre, cliente, muestra, contratos, precios, bonos, Drive y WhatsApp. Lo que tengas sin guardar en el formulario se perderá. Desde ese momento ambos proyectos se mantienen sincronizados.`}
        confirmLabel="Sí, vincular"
        variant="warning"
        loading={linking}
      />
    </>
  );
}
