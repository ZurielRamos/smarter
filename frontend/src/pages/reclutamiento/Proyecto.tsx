import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  Info,
  Megaphone,
  Loader2,
  RefreshCw,
  Save,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { TenantSearchSelect } from "@/components/TenantSearchSelect";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Spinner, inputClass, primaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { NumberField } from "@/components/ui/number-field";
import { SheetTabPicker } from "./SheetTabPicker";
import {
  reclutamientoApi,
  type PortalInfo,
  type ProjectClientOption,
  type ProjectSettings,
  type ProjectSettingsInput,
  type SurveyProjectOption,
} from "@/services/reclutamiento";
import { SectionHeader } from "./SectionHeader";

const MAX_SURVEY_ID = 2147483647;

/** Opciones de «Versión del paz y salvo» (`configuracion_id` en Survey). */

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
  /** Ficha pública del estudio; las listas se editan una por línea. */
  portal: Omit<PortalInfo, "tasks" | "requirements"> & { tasks: string; requirements: string };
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
  portal: { ...p.portal, tasks: p.portal.tasks.join("\n"), requirements: p.portal.requirements.join("\n") },
});
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);
const PORTAL_STATUS_OPTIONS = [
  { value: "abierto", label: "Abierto (recibe postulaciones)" },
  { value: "proximamente", label: "Próximamente" },
  { value: "cerrado", label: "Cerrado" },
];
const MODALITY_OPTIONS = [
  { value: "", label: "Elige la modalidad" },
  { value: "presencial", label: "Presencial" },
  { value: "telefonica", label: "Telefónica" },
  { value: "virtual", label: "Virtual" },
  { value: "mixta", label: "Mixta" },
];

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



/** Estado de la sincronización con Survey, explicado. */
function SyncBanner({ settings }: { settings: ProjectSettings }) {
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
        title="Este proyecto aún no está vinculado a Survey"
      >
        Elige el proyecto de Survey en «Proyecto de Survey» (abajo) para traer sus datos. Si aún no existe, créalo primero en Survey.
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

  // Los clientes son los de la organización elegida en el formulario (aunque aún no se guarde).
  const clientsOrgId = (canSetOrganization ? form?.organizationTenantId : settings?.organizationTenantId) || "";
  useEffect(() => {
    if (!tenantId || !clientsOrgId) {
      setClients([]);
      return;
    }
    let alive = true;
    reclutamientoApi
      .getProjectClients(tenantId, clientsOrgId !== settings?.organizationTenantId ? clientsOrgId : undefined)
      .then((c) => alive && setClients(c))
      .catch(() => alive && setClients([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, clientsOrgId, settings?.organizationTenantId]);

  const syncing = !!settings?.surveySync.active;
  // Lo que Survey exige se marca aunque el servidor esté apagado: se enviará al encenderse.
  const requiredMarks = !!settings?.surveySync.organizationFlag;
  const orgChanged = !!form && !!settings && form.organizationTenantId !== (settings.organizationTenantId ?? "");
  /** Textos: con la sincronización desactivada, la ficha no menciona Survey. */
  const copy = <T,>(survey: T, plain: T): T => (requiredMarks ? survey : plain);

  const surveyTrim = form?.surveyId.trim() ?? "";
  const surveyValid = syncing || surveyTrim === "" || (/^\d+$/.test(surveyTrim) && Number(surveyTrim) <= MAX_SURVEY_ID);

  const dirty = !!settings && !!form && JSON.stringify(toForm(settings)) !== JSON.stringify(form);
  const portalDatesOk = !form?.portal.startDate || !form.portal.endDate || form.portal.endDate >= form.portal.startDate;
  const canSave = dirty && surveyValid && portalDatesOk && !saving;

  const clientOptions = useMemo(() => {
    const opts = [
      { value: "", label: "Elige un cliente" },
      ...clients.map((c) => ({ value: c.id, label: c.inSurvey || !requiredMarks ? c.name : `${c.name} (se está enviando a Survey)` })),
    ];
    // El cliente guardado puede ya no estar en la lista (por ejemplo, eliminado).
    if (!orgChanged && settings?.clientOrganizationId && !clients.some((c) => c.id === settings.clientOrganizationId)) {
      opts.push({ value: settings.clientOrganizationId, label: settings.clientName ?? "Cliente eliminado" });
    }
    return opts;
  }, [clients, settings, requiredMarks, orgChanged]);


  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const setPortal = (patch: Partial<Form["portal"]>) => setForm((f) => (f ? { ...f, portal: { ...f.portal, ...patch } } : f));

  async function save() {
    if (!tenantId || !form || !canSave) return;
    setSaving(true);
    try {
      // Aquí solo se configura la cuenta: organización, cliente, proyecto de Survey y hoja. Lo demás vive en Survey.
      const input: ProjectSettingsInput = {
        ...(syncing ? {} : { surveyId: surveyTrim === "" ? null : Number(surveyTrim) }),
        ...(canSetOrganization ? { organizationTenantId: form.organizationTenantId || null } : {}),
        clientOrganizationId: form.clientOrganizationId || null,
        driveId: driveIdFrom(form.driveId.trim()),
        sheetIndex: form.sheetIndex,
        portal: { ...form.portal, tasks: lines(form.portal.tasks), requirements: lines(form.portal.requirements) },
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
        subtitle={copy("Organización, cliente y proyecto de Survey de esta cuenta, y la hoja de las encuestas. Los datos del proyecto se editan en Survey.", "Organización, cliente y la hoja de las encuestas de esta cuenta.")}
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
            {requiredMarks && <SyncBanner settings={settings} />}

            {/* 1. Proyecto */}
            <Section
              icon={<Building2 className="h-4 w-4" />}
              title="1. Organización, cliente y proyecto"
              description="A qué organización pertenece, para qué cliente es y con qué proyecto de Survey se sincroniza."
            >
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
                    // El cliente anterior era de otra organización: se vuelve a elegir.
                    onChange={(id) => setForm((f) => (f ? { ...f, organizationTenantId: id, clientOrganizationId: id === (settings.organizationTenantId ?? "") ? settings.clientOrganizationId ?? "" : "" } : f))}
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
                  !clientsOrgId
                      ? "Asigna primero una organización: los clientes son sus empresas de tipo «Cliente»."
                      : clients.length === 0
                        ? `${orgChanged ? "La organización elegida" : `«${settings.organizationName}»`} aún no tiene clientes. Créalos en su módulo Empresas con el tipo «Cliente».`
                        : "La empresa que contrató el estudio. Si no aparece, créala en Empresas de la organización con el tipo «Cliente»."
                }
              >
                <div className={!clientsOrgId ? "pointer-events-none opacity-50" : undefined}>
                  <DropdownSelect value={form.clientOrganizationId} onChange={(v) => set("clientOrganizationId", v)} options={clientOptions} />
                </div>
              </Item>

              {syncing || settings.surveyId != null || !requiredMarks ? (
                <SurveyProjectField
                  tenantId={tenantId!}
                  settings={settings}
                  client={clients.find((c) => c.id === form.clientOrganizationId) ?? null}
                  dirty={dirty}
                  available={syncing}
                  onLinked={load}
                />
              ) : (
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
              )}
            </Section>

            {/* 2. Hoja */}
            <Section
              icon={<FileSpreadsheet className="h-4 w-4" />}
              title="2. Hoja de Google Drive"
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


            {/* 3. Ficha del estudio */}
            <Section
              icon={<Megaphone className="h-4 w-4" />}
              title="3. Ficha del estudio"
              description="Lo que verán los encuestadores en el portal de estudios antes de postularse. Las ciudades se toman de los segmentos del proyecto."
            >
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
                <span>
                  <span className="block text-sm font-medium text-foreground">Publicar en el portal de estudios</span>
                  <span className="block text-[11px] text-muted-foreground">Sin publicar, la ficha se guarda pero no se muestra.</span>
                </span>
                <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={form.portal.visible} onChange={(e) => setPortal({ visible: e.target.checked })} />
              </label>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Item label="Estado de la convocatoria">
                  <DropdownSelect value={form.portal.status} onChange={(v) => setPortal({ status: v as PortalInfo["status"] })} options={PORTAL_STATUS_OPTIONS} />
                </Item>
                <Item label="Sector" help="Aparece como categoría del estudio. Ejemplo: «Consumo masivo».">
                  <input className={inputClass} maxLength={60} value={form.portal.sector} onChange={(e) => setPortal({ sector: e.target.value })} />
                </Item>
              </div>
              <Item label="Título público" help={`Vacío: se usa el nombre del proyecto («${settings.name || "sin nombre"}»).`}>
                <input className={inputClass} maxLength={120} value={form.portal.title} placeholder={settings.name} onChange={(e) => setPortal({ title: e.target.value })} />
              </Item>
              <Item label="Resumen" help="Una o dos líneas bajo el título.">
                <textarea className={`${inputClass} min-h-[3.5rem]`} maxLength={300} value={form.portal.summary} onChange={(e) => setPortal({ summary: e.target.value })} />
              </Item>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Item label="Modalidad">
                  <DropdownSelect value={form.portal.modality ?? ""} onChange={(v) => setPortal({ modality: (v || null) as PortalInfo["modality"] })} options={MODALITY_OPTIONS} />
                </Item>
                <Item label="Muestra" help="Viene de Survey.">
                  <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">{settings.sample != null ? `${settings.sample.toLocaleString("es-CO")} encuestas` : "Sin muestra"}</p>
                </Item>
                <Item label="Duración de la encuesta" help="En minutos.">
                  <NumberField value={form.portal.durationMinutes} onChange={(n) => setPortal({ durationMinutes: n })} min={1} max={600} decimals={0} className={inputClass} placeholder="15" />
                </Item>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Item label="Inicio">
                  <input type="date" className={inputClass} value={form.portal.startDate ?? ""} onChange={(e) => setPortal({ startDate: e.target.value || null })} />
                </Item>
                <Item label="Cierre" error={form.portal.startDate && form.portal.endDate && form.portal.endDate < form.portal.startDate ? "El cierre no puede ser antes del inicio." : null}>
                  <input type="date" className={inputClass} value={form.portal.endDate ?? ""} onChange={(e) => setPortal({ endDate: e.target.value || null })} />
                </Item>
              </div>
              <Item label="Sobre el estudio" help="De qué trata el estudio y cómo se hacen las encuestas.">
                <textarea className={`${inputClass} min-h-[5rem]`} maxLength={4000} value={form.portal.about} onChange={(e) => setPortal({ about: e.target.value })} />
              </Item>
              <Item label="Perfil del público objetivo" help="A quién se encuesta. Ejemplo: «Personas de 18 a 65 años, responsables de las compras del hogar».">
                <textarea className={`${inputClass} min-h-[3.5rem]`} maxLength={2000} value={form.portal.audience} onChange={(e) => setPortal({ audience: e.target.value })} />
              </Item>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Item label="Qué harás" help="Una tarea por línea (hasta 20).">
                  <textarea className={`${inputClass} min-h-[6rem]`} value={form.portal.tasks} onChange={(e) => setPortal({ tasks: e.target.value })} placeholder={"Abordar a las personas según la cuota asignada.\nAplicar el cuestionario digital completo."} />
                </Item>
                <Item label="Requisitos" help="Un requisito por línea (hasta 20).">
                  <textarea className={`${inputClass} min-h-[6rem]`} value={form.portal.requirements} onChange={(e) => setPortal({ requirements: e.target.value })} placeholder={"Mayor de 18 años y documento de identidad vigente.\nCelular o tablet con Android o iOS."} />
                </Item>
              </div>
            </Section>
            {/* Barra de guardado */}
            <div className="sticky bottom-0 -mx-5 border-t border-border bg-background/95 px-5 py-3 backdrop-blur">
              <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[11px] text-muted-foreground">
                  {dirty ? (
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
    </div>
  );
}

const SURVEY_STATUS: Record<number, { label: string; className: string }> = {
  0: { label: "Inhabilitado", className: "bg-muted text-muted-foreground" },
  1: { label: "Habilitado", className: "bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300" },
  2: { label: "Sin segmentos", className: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
};

/**
 * Proyecto de Survey con el que se sincroniza la cuenta: si ya está vinculado se muestra; si no, se elige de la lista
 * (los del cliente elegido, sin los vinculados a otra cuenta) y se vincula. Sus datos reemplazan los del formulario.
 */
function SurveyProjectField({
  tenantId,
  settings,
  client,
  dirty,
  available,
  onLinked,
}: {
  tenantId: string;
  settings: ProjectSettings;
  client: ProjectClientOption | null;
  dirty: boolean;
  /** La organización sincroniza con Survey (sin eso no se pueden listar ni vincular proyectos). */
  available: boolean;
  onLinked: (p: ProjectSettings) => void;
}) {
  const [items, setItems] = useState<SurveyProjectOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SurveyProjectOption | null>(null);
  const [linking, setLinking] = useState(false);
  const linked = settings.surveyId != null;

  useEffect(() => {
    if (linked || !available) return;
    reclutamientoApi
      .getSurveyProjects(tenantId)
      .then(setItems)
      .catch((e) => setLoadError(apiError(e, "No se pudo consultar Survey")));
  }, [tenantId, linked, available]);

  // Del cliente elegido (si ya está en Survey) y que no estén vinculados a otra cuenta; los más recientes primero.
  const options = useMemo(() => {
    const free = (items ?? []).filter((it) => !it.linkedTenantId || it.linkedTenantId === tenantId);
    const ofClient = client?.surveyId ? free.filter((it) => it.clienteId === client.surveyId) : free;
    return ofClient.sort((a, b) => b.id - a.id);
  }, [items, client, tenantId]);

  if (linked) {
    return (
      <Item label="Proyecto de Survey" help="Vinculado: lo que guardes aquí se copia a ese proyecto de Survey y lo que cambien allá aparece aquí.">
        <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
          <span className="min-w-0 truncate">{settings.name || "Proyecto"}</span>
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">#{settings.surveyId}</span>
        </p>
      </Item>
    );
  }

  if (!available) {
    return (
      <Item
        label="Proyecto de Survey"
        help={
          settings.organizationTenantId
            ? `«${settings.organizationName ?? "La organización"}» no tiene activo «Sincronizar con Survey». Un superadmin lo activa en la organización y aquí aparecen sus proyectos.`
            : "Elige primero la organización (debe tener activo «Sincronizar con Survey»)."
        }
      >
        <p className="rounded-lg border border-dashed border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">Sin proyecto de Survey</p>
      </Item>
    );
  }

  async function link() {
    if (!selected) return;
    setLinking(true);
    try {
      onLinked(await reclutamientoApi.linkSurveyProject(tenantId, selected.id));
      toast.success(`Vinculado con «${selected.nombre}»`);
      setSelected(null);
    } catch (e) {
      toast.error(apiError(e, "No se pudo vincular"));
    } finally {
      setLinking(false);
    }
  }

  const help = loadError
    ? `${loadError}. Revisa que Survey esté en línea y recarga la página.`
    : !items
      ? "Consultando los proyectos de Survey…"
      : client?.surveyId
        ? `${options.length} proyecto(s) de «${client.name}» en Survey sin vincular a otra cuenta. Si no aparece, créalo primero en Survey.`
        : "Elige el cliente para ver solo sus proyectos. Si no aparece, créalo primero en Survey.";

  return (
    <>
      <Item label="Proyecto de Survey" help={help}>
        <DropdownSelect
          value=""
          searchable
          onChange={(v) => setSelected(options.find((it) => String(it.id) === v) ?? null)}
          options={[
            { value: "", label: items ? "Elige el proyecto de Survey" : "Cargando…" },
            ...options.map((it) => ({
              value: String(it.id),
              label: `#${it.id} · ${it.nombre}${client?.surveyId ? "" : it.cliente ? ` · ${it.cliente}` : ""}${(SURVEY_STATUS[it.estado] ?? SURVEY_STATUS[1]).label !== "Habilitado" ? ` (${(SURVEY_STATUS[it.estado] ?? SURVEY_STATUS[1]).label.toLowerCase()})` : ""}`,
            })),
          ]}
        />
      </Item>
      <ConfirmModal
        open={!!selected}
        onClose={() => !linking && setSelected(null)}
        onConfirm={link}
        title="¿Vincular con este proyecto de Survey?"
        description={`Los datos de «${selected?.nombre ?? ""}» (#${selected?.id ?? ""}) reemplazarán los de este proyecto en Smarter: nombre, cliente, muestra, contratos, precios, bonos, Drive y WhatsApp.${dirty ? " Lo que tienes sin guardar en el formulario se perderá." : ""} Desde ese momento ambos proyectos se mantienen sincronizados.`}
        confirmLabel="Sí, vincular"
        variant="warning"
        loading={linking}
      />
    </>
  );
}
