import { Fragment, useEffect, useState, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, Mail, Phone, MapPin, Calendar, Tag, MessageSquare, Camera, MoreHorizontal, StickyNote, Plus, Trash2, User, ArrowRightLeft, UserPlus, Send, Pencil, Clock, ShoppingCart, CalendarCheck, Presentation, Star, FileText, Zap, Workflow, CheckCircle2, X, GraduationCap, Trophy, Loader2, ChevronDown } from "lucide-react";
import { getRecordCourses, type RecordCoursesResult } from "@/services/cursos";
import { WhatsAppIcon, MessengerIcon, InstagramIcon, FormIcon } from "@/components/ChannelIcons";
import { getClient, getConversationsByRecord, getNotes, deleteNote, getActivities, getInboxes, getContactEvents, createContactEvent, deleteContactEvent, getCustomFields, getFlowSubmissionsByRecord } from "@/services/api";
import type { ClientRecord, ConversationRecord, NoteRecord, ActivityRecord, ContactEventRecord, CustomField, FlowSubmissionRecord } from "@/services/api";
import { FlowSubmissionModal } from "@/components/flow-builder/FlowSubmissionModal";
import { ContactOriginCard } from "@/components/ContactOriginCard";
import { ContactCompanies } from "@/pages/empresas/ContactCompanies";
import { ContactNetworkCard } from "@/components/contact-network/ContactNetworkCard";
import { ContactEncuestas } from "@/pages/reclutamiento/ContactEncuestas";
import { NetworkStatusCard } from "@/components/contact-network/NetworkStatusCard";
import { ContactScore, NetworkScoreCard } from "@/pages/reclutamiento/ContactScore";

import { ATTRIBUTION_FIELD_KEYS, ATTRIBUTION_GROUP, isUuid } from "@/lib/attribution-fields";
import { useAuth } from "@/context/AuthContext";
import { AddNoteModal } from "./AddNoteModal";
import { EditRecordModal } from "./EditRecordModal";
import { ConversationPreviewModal } from "./ConversationPreviewModal";
import { ChannelPickerModal } from "./ChannelPickerModal";
import { toast } from "sonner";
import headerBg from "@/assets/header-background.jpg";

const statusColors: Record<string, { bg: string; text: string; label: string }> = {
  lead: { bg: "bg-blue-100 dark:bg-blue-500/15", text: "text-blue-700 dark:text-blue-300", label: "Lead" },
  contactado: { bg: "bg-sky-100 dark:bg-sky-500/15", text: "text-sky-700 dark:text-sky-300", label: "Contactado" },
  interesado: { bg: "bg-indigo-100 dark:bg-indigo-500/15", text: "text-indigo-700 dark:text-indigo-300", label: "Interesado" },
  oportunidad: { bg: "bg-amber-100 dark:bg-amber-500/15", text: "text-amber-700 dark:text-amber-300", label: "Oportunidad" },
  cliente: { bg: "bg-green-100 dark:bg-green-500/15", text: "text-green-700 dark:text-green-300", label: "Cliente" },
  premium: { bg: "bg-purple-100 dark:bg-purple-500/15", text: "text-purple-700 dark:text-purple-300", label: "Premium" },
  fidelizado: { bg: "bg-emerald-100 dark:bg-emerald-500/15", text: "text-emerald-700 dark:text-emerald-300", label: "Fidelizado" },
  inactivo: { bg: "bg-muted", text: "text-muted-foreground", label: "Inactivo" },
  perdido: { bg: "bg-red-100 dark:bg-red-500/15", text: "text-red-700 dark:text-red-300", label: "Perdido" },
  // Legacy support
  active: { bg: "bg-green-100 dark:bg-green-500/15", text: "text-green-700 dark:text-green-300", label: "Activo" },
  inactive: { bg: "bg-muted", text: "text-muted-foreground", label: "Inactivo" },
  blocked: { bg: "bg-red-100 dark:bg-red-500/15", text: "text-red-700 dark:text-red-300", label: "Bloqueado" },
};

const genderLabels: Record<string, string> = {
  male: "Masculino",
  female: "Femenino",
  other: "Otro",
  prefer_not_to_say: "Prefiere no decir",
};

const CHANNEL_ICONS: Record<string, { icon: React.ComponentType<{ className?: string }>; color: string; bg: string }> = {
  whatsapp: { icon: WhatsAppIcon, color: "text-green-600", bg: "bg-green-50" },
  messenger: { icon: MessengerIcon, color: "text-blue-600", bg: "bg-blue-50" },
  instagram: { icon: Camera, color: "text-pink-600", bg: "bg-pink-50" },
  sms: { icon: MessageSquare, color: "text-sky-600", bg: "bg-sky-50" },
  llamada: { icon: Phone, color: "text-purple-600", bg: "bg-purple-50" },
  email: { icon: Mail, color: "text-orange-600", bg: "bg-orange-50" },
  form: { icon: FormIcon, color: "text-purple-600", bg: "bg-purple-50" },
};

// Claves de campos de sistema (mismo listado que ClientSchema) para detectar
// campos de sistema aunque el flag isSystem no venga marcado.
const SYSTEM_FIELD_KEYS = [
  "firstName", "lastName", "fullName", "documentType", "documentNumber",
  "phone", "countryCode", "email", "gender", "birthDate",
  "city", "region",
  "status", "channelSource", "source", "score",
  "optInWhatsapp", "optInEmail",
  "createdAt", "lastContactAt", "lastActivityAt", "tags",
];

// Orden de grupos conocidos (mismo criterio que ClientSchema).
const GROUP_ORDER = ["identificacion", "contacto", "demografia", "ubicacion", "segmentacion", "consentimiento", "actividad"];

// Etiquetas legibles para los grupos. Si un grupo no está aquí se muestra
// capitalizando su clave.
const GROUP_LABELS: Record<string, string> = {
  identificacion: "Identificación",
  contacto: "Contacto",
  demografia: "Demografía",
  ubicacion: "Ubicación",
  segmentacion: "Segmentación",
  consentimiento: "Consentimiento y etiquetas",
  actividad: "Actividad",
  general: "General",
};

// Campos que no tienen sentido mostrar como fila normal en la ficha.
const HIDDEN_FIELD_KEYS = new Set(["firstName", "lastName", "fullName", "countryCode", "documentType"]);

function groupLabel(key: string): string {
  return GROUP_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

interface FieldGroupView {
  key: string;
  label: string;
  fields: CustomField[];
}

// Esquema por defecto usado si el tenant aún no tiene definiciones de campos
// cargadas. Mantiene la ficha funcional agrupando la información básica.
const DEFAULT_FIELDS: CustomField[] = ([
  { fieldKey: "email", fieldLabel: "Email", fieldType: "text", fieldGroup: "contacto", sortOrder: 0 },
  { fieldKey: "phone", fieldLabel: "Teléfono", fieldType: "text", fieldGroup: "contacto", sortOrder: 1 },
  { fieldKey: "channelSource", fieldLabel: "Canal", fieldType: "text", fieldGroup: "contacto", sortOrder: 2 },
  { fieldKey: "status", fieldLabel: "Estado", fieldType: "select", fieldGroup: "segmentacion", sortOrder: 0 },
  { fieldKey: "score", fieldLabel: "Score", fieldType: "number", fieldGroup: "segmentacion", sortOrder: 1 },
  { fieldKey: "source", fieldLabel: "Fuente", fieldType: "text", fieldGroup: "segmentacion", sortOrder: 2 },
  { fieldKey: "gender", fieldLabel: "Género", fieldType: "select", fieldGroup: "demografia", sortOrder: 0 },
  { fieldKey: "birthDate", fieldLabel: "Fecha de nacimiento", fieldType: "date", fieldGroup: "demografia", sortOrder: 1 },
  { fieldKey: "documentNumber", fieldLabel: "Documento", fieldType: "text", fieldGroup: "identificacion", sortOrder: 0 },
  { fieldKey: "city", fieldLabel: "Ciudad", fieldType: "text", fieldGroup: "ubicacion", sortOrder: 0 },
  { fieldKey: "region", fieldLabel: "Región", fieldType: "text", fieldGroup: "ubicacion", sortOrder: 1 },
  { fieldKey: "optInWhatsapp", fieldLabel: "Opt-in WhatsApp", fieldType: "boolean", fieldGroup: "consentimiento", sortOrder: 0 },
  { fieldKey: "optInEmail", fieldLabel: "Opt-in Email", fieldType: "boolean", fieldGroup: "consentimiento", sortOrder: 1 },
  { fieldKey: "tags", fieldLabel: "Etiquetas", fieldType: "array", fieldGroup: "consentimiento", sortOrder: 2 },
] as Partial<CustomField>[]).map((f, i) => ({
  id: `default-${f.fieldKey}`,
  tenantId: "",
  options: null,
  isRequired: false,
  isSystem: true,
  isUnique: false,
  isNullable: true,
  defaultValue: null,
  validations: null,
  createdAt: "",
  sortOrder: i,
  ...f,
} as CustomField));

/**
 * Agrupa las definiciones de campos por `fieldGroup` (igual que ClientSchema),
 * ordena los grupos con GROUP_ORDER y los campos por `sortOrder`.
 */
function buildFieldGroups(fields: CustomField[]): FieldGroupView[] {
  const grouped: Record<string, CustomField[]> = {};
  for (const f of fields) {
    if (HIDDEN_FIELD_KEYS.has(f.fieldKey)) continue;
    // La atribución se muestra en la tarjeta "Origen"; no se repite como filas de la ficha.
    if (f.fieldGroup === ATTRIBUTION_GROUP || ATTRIBUTION_FIELD_KEYS.includes(f.fieldKey)) continue;
    const g = f.fieldGroup || "general";
    if (!grouped[g]) grouped[g] = [];
    grouped[g].push(f);
  }

  const groupKeys = Object.keys(grouped).sort((a, b) => {
    const ia = GROUP_ORDER.indexOf(a);
    const ib = GROUP_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    if (a === "general") return 1;
    if (b === "general") return -1;
    return a.localeCompare(b);
  });

  return groupKeys.map((key) => ({
    key,
    label: groupLabel(key),
    fields: grouped[key].slice().sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
  }));
}

/**
 * Obtiene y formatea el valor de un campo para el contacto. Los campos de
 * sistema se leen desde el propio record; los personalizados desde customData.
 */
function formatFieldValue(field: CustomField, client: ClientRecord, inboxMap: Record<string, string> = {}): string | null {
  const isSystem = field.isSystem || SYSTEM_FIELD_KEYS.includes(field.fieldKey);
  let raw: any;
  if (isSystem) {
    raw = (client as any)[field.fieldKey];
  } else {
    raw = client.customData ? client.customData[field.fieldKey] : undefined;
  }

  if (raw === null || raw === undefined || raw === "") return null;

  // Formatos especiales por clave de sistema.
  switch (field.fieldKey) {
    case "channelSource":
      // Puede ser el UUID de un inbox: mostrar su nombre, nunca el UUID crudo.
      return inboxMap[String(raw)] || (isUuid(String(raw)) ? "Canal eliminado" : String(raw));
    case "gender":
      return genderLabels[raw] || String(raw);
    case "phone":
      return `${client.countryCode || ""} ${raw}`.trim();
    case "documentNumber":
      return `${client.documentType || ""} ${raw}`.trim();
    case "optInWhatsapp":
    case "optInEmail":
      return raw ? "Sí" : "No";
    case "score":
      return Number(raw) > 0 ? String(raw) : null;
    case "lastContactAt":
    case "lastActivityAt":
      return new Date(raw).toLocaleString("es-CO");
  }

  // Formato por tipo de campo.
  switch (field.fieldType) {
    case "boolean":
      return raw ? "Sí" : "No";
    case "date":
      return new Date(raw).toLocaleDateString("es-CO");
    case "array":
      return Array.isArray(raw) ? raw.join(", ") : String(raw);
    default:
      return String(raw);
  }
}

export function ClientDetail() {
  const { slug, id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const currentRole = user?.tenantRoles.find((tr) => tr.tenant.slug === slug);
  const tenantId = currentRole?.tenantId || "";
  const cursosEnabled = !!currentRole?.tenant?.features?.cursos;
  const companiesEnabled = !!currentRole?.tenant?.features?.companies;
  // En las cuentas de reclutamiento lo principal es el trabajo de la persona en el proyecto: sus datos van contraídos.
  const recruitmentEnabled = !!currentRole?.tenant?.features?.reclutamiento;
  // Organización Research: cada persona de la base central tiene su estado en la red.
  const researchOrg = !!currentRole?.tenant?.isOrganization && currentRole?.tenant?.features?.research === true;
  const canEditNetworkStatus = !!user?.isSuperAdmin || currentRole?.role === "owner" || currentRole?.role === "admin";
  const [client, setClient] = useState<ClientRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [flowSubmissions, setFlowSubmissions] = useState<FlowSubmissionRecord[]>([]);
  const [flowSubsLoading, setFlowSubsLoading] = useState(false);
  const [selectedSubmission, setSelectedSubmission] = useState<FlowSubmissionRecord | null>(null);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [notes, setNotes] = useState<NoteRecord[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [previewConversation, setPreviewConversation] = useState<ConversationRecord | null>(null);
  const [showChannelPicker, setShowChannelPicker] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [activitiesLoading, setActivitiesLoading] = useState(false);
  const [activitiesPage, setActivitiesPage] = useState(1);
  const [activitiesTotal, setActivitiesTotal] = useState(0);
  const [loadingMoreActivities, setLoadingMoreActivities] = useState(false);
  const timelineRef = useRef<HTMLDivElement>(null);
  const [contactEvents, setContactEvents] = useState<ContactEventRecord[]>([]);
  const [contactEventsLoading, setContactEventsLoading] = useState(false);
  const [showEventForm, setShowEventForm] = useState(false);
  const [eventForm, setEventForm] = useState({ type: 'purchase', name: '', value: '', currency: 'COP' });
  const [recordCourses, setRecordCourses] = useState<RecordCoursesResult | null>(null);
  const [recordCoursesLoading, setRecordCoursesLoading] = useState(false);
  // id de inbox -> nombre, para resolver channelSource cuando guarda el UUID del inbox
  const [inboxMap, setInboxMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!tenantId) return;
    getInboxes(tenantId)
      .then((list) => setInboxMap(Object.fromEntries(list.map((i) => [i.id, i.name]))))
      .catch(() => setInboxMap({}));
  }, [tenantId]);

  useEffect(() => {
    if (!id || !tenantId || !cursosEnabled) return;
    setRecordCoursesLoading(true);
    getRecordCourses(tenantId, id)
      .then(setRecordCourses)
      .catch(() => setRecordCourses(null))
      .finally(() => setRecordCoursesLoading(false));
  }, [id, tenantId, cursosEnabled]);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    getClient(id)
      .then((data) => setClient(data))
      .catch(() => navigate(`/${slug}/clients`))
      .finally(() => setLoading(false));
  }, [id, slug, navigate]);

  useEffect(() => {
    if (!id) return;
    setConversationsLoading(true);
    getConversationsByRecord(id)
      .then((res) => setConversations(res.data))
      .catch(() => setConversations([]))
      .finally(() => setConversationsLoading(false));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    setFlowSubsLoading(true);
    getFlowSubmissionsByRecord(id)
      .then((res) => setFlowSubmissions(res))
      .catch(() => setFlowSubmissions([]))
      .finally(() => setFlowSubsLoading(false));
  }, [id]);

  useEffect(() => {
    if (!tenantId) return;
    getCustomFields(tenantId)
      .then((fields) => setCustomFields(fields))
      .catch(() => setCustomFields([]));
  }, [tenantId]);

  const loadNotes = () => {
    if (!id) return;
    setNotesLoading(true);
    getNotes(id)
      .then((res) => setNotes(res.data))
      .catch(() => setNotes([]))
      .finally(() => setNotesLoading(false));
  };

  useEffect(() => { loadNotes(); }, [id]);

  useEffect(() => {
    if (!id) return;
    setActivitiesLoading(true);
    setActivitiesPage(1);
    getActivities(id, 1, 10).then((res) => {
      setActivities(res.data);
      setActivitiesTotal(res.total);
    }).catch(() => setActivities([])).finally(() => setActivitiesLoading(false));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    setContactEventsLoading(true);
    getContactEvents(id).then((res) => setContactEvents(res.data)).catch(() => setContactEvents([])).finally(() => setContactEventsLoading(false));
  }, [id]);

  const loadMoreActivities = async () => {
    if (!id || loadingMoreActivities || activities.length >= activitiesTotal) return;
    setLoadingMoreActivities(true);
    const nextPage = activitiesPage + 1;
    try {
      const res = await getActivities(id, nextPage, 10);
      setActivities((prev) => [...prev, ...res.data]);
      setActivitiesPage(nextPage);
      setActivitiesTotal(res.total);
    } catch { /* ignore */ }
    setLoadingMoreActivities(false);
  };

  const handleTimelineScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
      loadMoreActivities();
    }
  };

  const handleCreateEvent = async () => {
    if (!id || !tenantId || !eventForm.name) return;
    try {
      await createContactEvent({
        tenantId,
        recordId: id,
        type: eventForm.type,
        name: eventForm.name,
        value: eventForm.value ? parseFloat(eventForm.value) : undefined,
        currency: eventForm.currency,
        actorId: user?.id,
        actorName: user?.name,
      });
      toast.success("Evento registrado");
      setShowEventForm(false);
      setEventForm({ type: 'purchase', name: '', value: '', currency: 'COP' });
      getContactEvents(id).then((res) => setContactEvents(res.data)).catch(() => {});
    } catch {
      toast.error("Error al registrar evento");
    }
  };

  if (!client && !loading) return null;

  const fullName = client ? [client.firstName, client.lastName].filter(Boolean).join(" ") || "Sin nombre" : "";
  const status = statusColors[client?.status || "active"] || statusColors.active;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <div
        className="relative px-5 pt-3 pb-3 rounded-b-2xl overflow-hidden shrink-0"
        style={{ backgroundImage: `url(${headerBg})`, backgroundSize: "cover", backgroundPosition: "center" }}
      >
        <div className="absolute inset-0 bg-gradient-to-r from-black/60 to-black/30" />
        <div className="relative z-10 flex items-center gap-3">
          <button
            onClick={() => navigate(`/${slug}/clients`)}
            className="h-9 w-9 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h1 className="text-lg font-semibold text-white">Información del contacto</h1>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-600" />
        </div>
      ) : client ? (
        <div className="flex-1 overflow-y-auto px-8 py-6">
          <div className={`${recruitmentEnabled ? "max-w-6xl" : "max-w-5xl"} grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-6`}>

            {/* Left Column - Profile Card + Activity */}
            <div className="space-y-6">
              {/* Profile Card */}
              <div className="relative bg-card rounded-xl border border-border p-6 text-center">
                <button
                  onClick={() => setShowEditModal(true)}
                  title="Editar contacto"
                  className="absolute top-3 right-3 h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <div className={`relative h-20 w-20 mx-auto rounded-full flex items-center justify-center text-3xl font-semibold text-muted-foreground ${client.hasAdTracking ? "ring-3 ring-blue-500 ring-offset-2 bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-500/20 dark:to-indigo-500/20" : "bg-muted"}`}>
                  {client.avatarUrl ? (
                    <img src={client.avatarUrl} alt={fullName} className="h-full w-full rounded-full object-cover" />
                  ) : (
                    (client.firstName?.[0] || client.email?.[0] || "?").toUpperCase()
                  )}
                  {client.hasAdTracking && (client.adLastPlatform || client.adFirstPlatform) && (
                    <span className="absolute -bottom-0.5 -right-0.5 h-5 w-5 rounded-full bg-card border border-border flex items-center justify-center shadow-sm">
                      {(client.adLastPlatform || client.adFirstPlatform) === 'meta' && <svg className="h-3 w-3" viewBox="0 0 24 24" fill="#1877F2"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>}
                      {(client.adLastPlatform || client.adFirstPlatform) === 'google' && <svg className="h-3 w-3" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>}
                      {(client.adLastPlatform || client.adFirstPlatform) === 'tiktok' && <svg className="h-3 w-3" viewBox="0 0 24 24" fill="#000"><path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.88 2.89 2.89 0 01-2.88-2.88 2.89 2.89 0 012.88-2.88c.28 0 .56.04.82.11v-3.5a6.37 6.37 0 00-.82-.05A6.34 6.34 0 003.15 15.7a6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.34-6.34V9.4a8.16 8.16 0 004.76 1.52v-3.4a4.85 4.85 0 01-1-.83z"/></svg>}
                      {(client.adLastPlatform || client.adFirstPlatform) === 'linkedin' && <svg className="h-3 w-3" viewBox="0 0 24 24" fill="#0A66C2"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>}
                      {(client.adLastPlatform || client.adFirstPlatform) === 'organic' && <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"/></svg>}
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-semibold text-foreground mt-3">{fullName}</h2>
                <p className="text-sm text-muted-foreground mt-0.5">{client.email || "Sin email"}</p>
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium mt-2 ${status.bg} ${status.text}`}>
                  {status.label}
                </span>

                {/* Action buttons */}
                <div className="flex items-center justify-center gap-4 mt-5 pt-5 border-t border-border">
                  {client.phone && (
                    <ActionButton icon={Phone} label="Llamar" onClick={() => window.open(`tel:${client.phone}`)} />
                  )}
                  {client.email && (
                    <ActionButton icon={Mail} label="Email" onClick={() => window.open(`mailto:${client.email}`)} />
                  )}
                  <ActionButton icon={MessageSquare} label="Mensaje" onClick={() => setShowChannelPicker(true)} />
                  <ActionButton icon={MoreHorizontal} label="Más" onClick={() => {}} />
                </div>
              </div>

              {/* Origen / atribución */}
              <ContactOriginCard client={client} tenantId={tenantId} />
              {/* Empresas vinculadas */}
              {companiesEnabled && slug && id && <ContactCompanies slug={slug} tenantId={tenantId} recordId={id} />}
              {/* Base central y proyectos (red de contactos) */}
              {tenantId && id && <ContactNetworkCard tenantId={tenantId} recordId={id} refreshKey={client?.updatedAt} />}
              {/* Activity / Conversations */}
              <div className="bg-card rounded-xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-4">Conversaciones</h3>
                {conversationsLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-emerald-600" />
                  </div>
                ) : conversations.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">No hay conversaciones</p>
                ) : (
                  <div className="space-y-2">
                    {conversations.map((conv) => {
                      const channel = conv.inbox?.channel || "";
                      const channelInfo = CHANNEL_ICONS[channel] || { icon: MessageSquare, color: "text-muted-foreground", bg: "bg-muted" };
                      const ChannelIcon = channelInfo.icon;
                      return (
                        <button
                          key={conv.id}
                          onClick={() => setPreviewConversation(conv)}
                          className="w-full flex items-start gap-3 p-3 rounded-lg border border-border hover:bg-muted transition-colors text-left"
                        >
                          <div className={`h-8 w-8 rounded-lg ${channelInfo.bg} flex items-center justify-center shrink-0 mt-0.5`}>
                            <ChannelIcon className={`h-4 w-4 ${channelInfo.color}`} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium text-foreground truncate">
                                {conv.inbox?.name || "Mensaje"}
                              </span>
                              {conv.unreadCount > 0 && (
                                <span className="h-4 min-w-[16px] px-1 rounded-full bg-emerald-500 text-white text-[10px] font-medium flex items-center justify-center shrink-0">
                                  {conv.unreadCount}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              {conv.lastMessage || "Sin mensajes"}
                            </p>
                            {conv.lastMessageAt && (
                              <p className="text-[11px] text-muted-foreground mt-0.5">
                                {new Date(conv.lastMessageAt).toLocaleString("es-CO")}
                              </p>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Flow Submissions */}
              <div className="bg-card rounded-xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
                  <Workflow className="h-4 w-4 text-green-600" />
                  Respuestas de Flows
                </h3>
                {flowSubsLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-emerald-600" />
                  </div>
                ) : flowSubmissions.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    Sin respuestas de Flows
                  </p>
                ) : (
                  <div className="space-y-2">
                    {flowSubmissions.map((sub) => {
                      const completed = sub.status === "completed";
                      const count = Object.keys(sub.responseData || {}).filter(
                        (k) => k !== "flow_token" && k !== "completed",
                      ).length;
                      return (
                        <button
                          key={sub.id}
                          onClick={() => setSelectedSubmission(sub)}
                          className="w-full flex items-start gap-3 p-3 rounded-lg border border-border hover:bg-muted transition-colors text-left"
                        >
                          <div className="h-8 w-8 rounded-lg bg-green-50 dark:bg-green-500/15 flex items-center justify-center shrink-0 mt-0.5">
                            <Workflow className="h-4 w-4 text-green-600" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium text-foreground truncate">
                                {sub.flow?.name || "Respuesta de Flow"}
                              </span>
                              <span
                                className={`text-[9px] px-1.5 py-0.5 rounded font-medium shrink-0 flex items-center gap-1 ${
                                  completed
                                    ? "bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300"
                                    : "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                                }`}
                              >
                                {completed && <CheckCircle2 className="h-2.5 w-2.5" />}
                                {completed ? "Completado" : "En proceso"}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {count} respuesta{count !== 1 ? "s" : ""} ·{" "}
                              {new Date(sub.completedAt || sub.createdAt).toLocaleString("es-CO")}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Cursos (solo si el tenant tiene el módulo activo) */}
              {cursosEnabled && (
                <div className="bg-card rounded-xl border border-border p-5">
                  <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
                    <GraduationCap className="h-4 w-4 text-brand-600" />
                    Cursos
                  </h3>
                  {recordCoursesLoading ? (
                    <div className="flex items-center justify-center py-6">
                      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    </div>
                  ) : !recordCourses || recordCourses.courses.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">
                      Sin cursos inscritos
                    </p>
                  ) : (
                    <>
                      {/* Resumen */}
                      <div className="grid grid-cols-3 gap-2 mb-3">
                        <div className="rounded-lg bg-muted/50 p-2 text-center">
                          <p className="text-base font-bold text-foreground">{recordCourses.summary.completed}</p>
                          <p className="text-[10px] text-muted-foreground">Completados</p>
                        </div>
                        <div className="rounded-lg bg-muted/50 p-2 text-center">
                          <p className="text-base font-bold text-foreground">{recordCourses.summary.inProgress}</p>
                          <p className="text-[10px] text-muted-foreground">En progreso</p>
                        </div>
                        <div className="rounded-lg bg-muted/50 p-2 text-center">
                          <p className="text-base font-bold text-foreground">
                            {recordCourses.summary.avgScore.toFixed(1)}
                          </p>
                          <p className="text-[10px] text-muted-foreground">Promedio</p>
                        </div>
                      </div>
                      {/* Lista de cursos */}
                      <div className="space-y-2">
                        {recordCourses.courses.map((c) => {
                          const finished = c.status === "passed" || c.status === "completed";
                          const statusMap: Record<string, { label: string; cls: string }> = {
                            passed: { label: "Aprobado", cls: "bg-green-50 text-green-700 dark:bg-green-500/15 dark:text-green-300" },
                            completed: { label: "Completado", cls: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
                            in_progress: { label: "En progreso", cls: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
                            invited: { label: "Invitado", cls: "bg-muted text-muted-foreground" },
                            failed: { label: "Reprobado", cls: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
                          };
                          const st = statusMap[c.status] || { label: c.status, cls: "bg-muted text-muted-foreground" };
                          return (
                            <div
                              key={c.courseId}
                              className="flex items-start gap-3 p-3 rounded-lg border border-border"
                            >
                              <div className="h-8 w-8 rounded-lg bg-brand-50 dark:bg-brand-500/15 flex items-center justify-center shrink-0 mt-0.5">
                                <GraduationCap className="h-4 w-4 text-brand-600" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-medium text-foreground truncate">{c.courseName}</span>
                                  <span className={`text-[9px] px-1.5 py-0.5 rounded font-medium shrink-0 ${st.cls}`}>
                                    {st.label}
                                  </span>
                                </div>
                                <div className="flex items-center gap-3 mt-0.5 text-[11px] text-muted-foreground">
                                  {finished && <span>Calificación: {c.weightedScore.toFixed(1)}</span>}
                                  {c.rank != null && (
                                    <span className="inline-flex items-center gap-1">
                                      <Trophy className="h-3 w-3 text-yellow-500" /> Puesto #{c.rank}
                                    </span>
                                  )}
                                  {!finished && <span>{c.completedLessons} clases completadas</span>}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Notes */}
              <div className="bg-card rounded-xl border border-border p-5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-semibold text-foreground">Notas</h3>
                  <button
                    onClick={() => setShowNoteModal(true)}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 font-medium transition-colors"
                  >
                    <Plus className="h-3 w-3" />
                    Agregar
                  </button>
                </div>
                {notesLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-emerald-600" />
                  </div>
                ) : notes.length === 0 ? (
                  <div className="text-center py-6">
                    <StickyNote className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">Sin notas aún</p>
                    <button
                      onClick={() => setShowNoteModal(true)}
                      className="text-xs text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 font-medium mt-1"
                    >
                      Crear la primera nota
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {notes.map((note) => {
                      const isAuthor = user?.id === note.authorId;
                      const createdAt = new Date(note.createdAt);
                      const withinOneHour = (Date.now() - createdAt.getTime()) < 3600000;
                      const canDelete = isAuthor && withinOneHour;

                      return (
                        <div key={note.id} className="group p-3 rounded-lg border border-border hover:bg-muted transition-colors">
                          <div className="flex items-start justify-between gap-2">
                            <div
                              className="text-xs text-foreground leading-relaxed flex-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_a]:text-emerald-600 dark:[&_a]:text-emerald-400 [&_a]:underline [&_b]:font-semibold"
                              dangerouslySetInnerHTML={{ __html: note.content }}
                            />
                            {canDelete && (
                              <button
                                onClick={async () => {
                                  if (confirm("¿Eliminar esta nota?")) {
                                    await deleteNote(note.id);
                                    toast.success("Nota eliminada");
                                    loadNotes();
                                  }
                                }}
                                className="h-5 w-5 rounded flex items-center justify-center text-muted-foreground hover:text-red-500 opacity-0 group-hover:opacity-100 transition-all shrink-0"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-2 text-[11px] text-muted-foreground">
                            {note.authorName && (
                              <>
                                <User className="h-3 w-3" />
                                <span>{note.authorName}</span>
                                <span>·</span>
                              </>
                            )}
                            <span>{new Date(note.createdAt).toLocaleString("es-CO")}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Contact Events */}
              <div className="bg-card rounded-xl border border-border p-5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Zap className="h-4 w-4 text-amber-500" />
                    Eventos de conversión
                  </h3>
                  <button
                    onClick={() => setShowEventForm(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-brand-600 dark:text-brand-300 hover:bg-brand-50 dark:hover:bg-brand-700/40 rounded-lg transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Registrar
                  </button>
                </div>

                {/* Events list */}
                {contactEventsLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-amber-500" />
                  </div>
                ) : contactEvents.length === 0 ? (
                  <div className="text-center py-6">
                    <Zap className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
                    <p className="text-xs text-muted-foreground">Sin eventos registrados</p>
                    <p className="text-[11px] text-muted-foreground/70 mt-1">Registra hitos como compras, citas o demos</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {contactEvents.map((evt) => (
                      <div key={evt.id} className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-muted group">
                        <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center shrink-0">
                          {evt.type === 'purchase' && <ShoppingCart className="h-4 w-4 text-green-600" />}
                          {evt.type === 'appointment' && <CalendarCheck className="h-4 w-4 text-blue-600" />}
                          {evt.type === 'demo' && <Presentation className="h-4 w-4 text-purple-600" />}
                          {evt.type === 'qualified' && <Star className="h-4 w-4 text-amber-600" />}
                          {evt.type === 'proposal' && <FileText className="h-4 w-4 text-indigo-600" />}
                          {evt.type === 'registration' && <UserPlus className="h-4 w-4 text-cyan-600" />}
                          {evt.type === 'subscription' && <ArrowRightLeft className="h-4 w-4 text-emerald-600" />}
                          {evt.type === 'custom' && <Zap className="h-4 w-4 text-muted-foreground" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">{evt.name}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {new Date(evt.createdAt).toLocaleDateString()} — {evt.actorName || 'Sistema'}
                            {evt.dispatched && <span className="ml-1.5 text-green-600 dark:text-green-400">✓ Reportado a ads</span>}
                          </p>
                        </div>
                        {evt.value && (
                          <span className="text-sm font-semibold text-foreground">
                            {Number(evt.value).toLocaleString()} {evt.currency}
                          </span>
                        )}
                        <button
                          onClick={async () => {
                            await deleteContactEvent(evt.id);
                            setContactEvents((prev) => prev.filter((e) => e.id !== evt.id));
                            toast.success("Evento eliminado");
                          }}
                          className="p-1 rounded text-muted-foreground hover:text-red-500 opacity-0 group-hover:opacity-100 transition-all"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Timeline */}
              <div className="bg-card rounded-xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-4">Timeline</h3>
                {activitiesLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-emerald-600" />
                  </div>
                ) : activities.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">Sin actividad registrada</p>
                ) : (
                  <div
                    ref={timelineRef}
                    onScroll={handleTimelineScroll}
                    className="relative max-h-[400px] overflow-y-auto pr-1"
                  >
                    {/* Vertical line */}
                    <div className="absolute left-[11px] top-2 bottom-2 w-px bg-border" />
                    <div className="space-y-4">
                      {activities.map((activity) => (
                        <TimelineItem key={activity.id} activity={activity} />
                      ))}
                    </div>
                    {loadingMoreActivities && (
                      <div className="flex items-center justify-center py-3">
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-emerald-600" />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right Column - Contact Info (agrupado según el esquema de campos) */}
            <div className="space-y-6">
              {researchOrg && tenantId && id && slug && <NetworkStatusCard tenantId={tenantId} slug={slug} recordId={id} canEdit={canEditNetworkStatus} />}
              {currentRole?.tenant?.isOrganization && tenantId && id && <NetworkScoreCard tenantId={tenantId} recordId={id} />}
              {(() => {
                const groups = orderGroups(buildFieldGroups(customFields.length > 0 ? customFields : DEFAULT_FIELDS), recruitmentEnabled);
                const encuestas = recruitmentEnabled && tenantId && id && slug ? <ContactEncuestas tenantId={tenantId} slug={slug} recordId={id} refreshKey={client?.updatedAt} /> : null;
                // Reclutamiento primero, luego las encuestas de la persona, y después el resto de datos (contraídos).
                return encuestas && !groups.some(isRecruitmentGroup) ? encuestas : null;
              })()}
              {orderGroups(buildFieldGroups(customFields.length > 0 ? customFields : DEFAULT_FIELDS), recruitmentEnabled).map((group) => (
                <Fragment key={group.key}>
                <InfoSection
                  title={group.label}
                  collapsible={recruitmentEnabled && !isRecruitmentGroup(group)}
                  highlight={recruitmentEnabled && isRecruitmentGroup(group)}
                >
                  {group.fields.map((field) => {
                    // La sección de etiquetas se renderiza con chips.
                    if (field.fieldKey === "tags") {
                      if (!client.tags || client.tags.length === 0) {
                        return <InfoRow key={field.id} label={field.fieldLabel} value={null} />;
                      }
                      return (
                        <div key={field.id} className="flex items-center justify-between py-2.5 border-b border-border last:border-0">
                          <span className="text-sm text-muted-foreground">{field.fieldLabel}</span>
                          <div className="flex flex-wrap gap-1 justify-end max-w-[60%]">
                            {client.tags.map((tag) => (
                              <span key={tag} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/25">
                                <Tag className="h-2.5 w-2.5" />
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    }
                    // El estado se muestra como badge de color.
                    if (field.fieldKey === "status") {
                      return <InfoRow key={field.id} label={field.fieldLabel} value={status.label} badge badgeClass={`${status.bg} ${status.text}`} />;
                    }
                    return <InfoRow key={field.id} label={field.fieldLabel} value={formatFieldValue(field, client, inboxMap)} />;
                  })}
                </InfoSection>
                {recruitmentEnabled && isRecruitmentGroup(group) && tenantId && id && slug && (
                  <>
                    <ContactScore tenantId={tenantId} slug={slug} recordId={id} refreshKey={client?.updatedAt} />
                    <ContactEncuestas tenantId={tenantId} slug={slug} recordId={id} refreshKey={client?.updatedAt} />
                  </>
                )}
                </Fragment>
              ))}

              {/* Timestamps */}
              <InfoSection title="Fechas" collapsible={recruitmentEnabled}>
                <InfoRow label="Último contacto" value={client.lastContactAt ? new Date(client.lastContactAt).toLocaleString("es-CO") : null} />
                <InfoRow label="Última actividad" value={client.lastActivityAt ? new Date(client.lastActivityAt).toLocaleString("es-CO") : null} />
                <InfoRow label="Creado" value={new Date(client.createdAt).toLocaleString("es-CO")} />
                <InfoRow label="Actualizado" value={new Date(client.updatedAt).toLocaleString("es-CO")} />
              </InfoSection>
            </div>
          </div>
        </div>
      ) : null}

      {/* Note Modal */}
      {showNoteModal && client && (
        <AddNoteModal
          client={client}
          onClose={() => setShowNoteModal(false)}
          onSaved={() => { setShowNoteModal(false); toast.success("Nota guardada"); loadNotes(); }}
        />
      )}

      {/* Edit Contact Modal */}
      {showEditModal && client && (
        <EditRecordModal
          tenantId={tenantId}
          client={client}
          onClose={() => setShowEditModal(false)}
          onUpdated={(updated) => {
            setClient(updated);
            setShowEditModal(false);
            toast.success("Contacto actualizado");
          }}
        />
      )}

      {/* Conversation Preview Modal */}
      {previewConversation && (
        <ConversationPreviewModal
          conversation={previewConversation}
          onClose={() => setPreviewConversation(null)}
          onGoToConversation={() => { navigate(`/${slug}/comunicaciones/conversaciones/${previewConversation.id}`); }}
        />
      )}

      {/* Flow Submission Modal */}
      {selectedSubmission && (
        <FlowSubmissionModal
          submission={selectedSubmission}
          onClose={() => setSelectedSubmission(null)}
        />
      )}

      {/* Channel Picker Modal (Mensaje) */}
      {showChannelPicker && id && (
        <ChannelPickerModal
          tenantId={tenantId}
          recordId={id}
          conversations={conversations}
          onClose={() => setShowChannelPicker(false)}
          onSelect={(conversation) => {
            setShowChannelPicker(false);
            navigate(`/${slug}/comunicaciones/conversaciones/${conversation.id}`);
          }}
        />
      )}

      {/* Event Registration Modal */}
      {showEventForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm" onClick={() => setShowEventForm(false)}>
          <div className="w-full max-w-md bg-card text-card-foreground rounded-2xl shadow-2xl border border-border overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="px-6 py-5 border-b border-border bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-500/10 dark:to-orange-500/10">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-amber-100 dark:bg-amber-500/15 flex items-center justify-center">
                  <Zap className="h-5 w-5 text-amber-600" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-foreground">Registrar evento de conversión</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">Este evento queda en el historial del contacto y puede notificarse a plataformas de ads</p>
                </div>
              </div>
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-5">
              {/* Event Type Selection */}
              <div>
                <label className="block text-xs font-medium text-foreground mb-2">¿Qué ocurrió?</label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { value: 'purchase', label: 'Compra', desc: 'Venta cerrada', icon: ShoppingCart, color: 'text-green-600' },
                    { value: 'appointment', label: 'Cita', desc: 'Reunión agendada', icon: CalendarCheck, color: 'text-blue-600' },
                    { value: 'demo', label: 'Demo', desc: 'Demostración realizada', icon: Presentation, color: 'text-purple-600' },
                    { value: 'qualified', label: 'Calificado', desc: 'Lead cualificado', icon: Star, color: 'text-amber-600' },
                    { value: 'proposal', label: 'Propuesta', desc: 'Cotización enviada', icon: FileText, color: 'text-indigo-600' },
                    { value: 'registration', label: 'Registro', desc: 'Se registró', icon: UserPlus, color: 'text-cyan-600' },
                    { value: 'subscription', label: 'Suscripción', desc: 'Plan activado', icon: ArrowRightLeft, color: 'text-emerald-600' },
                    { value: 'custom', label: 'Otro', desc: 'Evento personalizado', icon: Zap, color: 'text-gray-600' },
                  ] as const).map((opt) => {
                    const Icon = opt.icon;
                    const isSelected = eventForm.type === opt.value;
                    return (
                      <button
                        key={opt.value}
                        onClick={() => setEventForm({ ...eventForm, type: opt.value, name: eventForm.name || opt.label })}
                        className={`flex items-center gap-2.5 p-3 rounded-xl border text-left transition-all ${isSelected ? "border-brand-500 bg-brand-50/50 dark:bg-brand-700/30 ring-1 ring-brand-500/20" : "border-border hover:bg-muted"}`}
                      >
                        <Icon className={`h-4 w-4 shrink-0 ${isSelected ? opt.color : "text-muted-foreground"}`} />
                        <div>
                          <p className={`text-sm font-medium ${isSelected ? "text-foreground" : "text-foreground"}`}>{opt.label}</p>
                          <p className="text-[10px] text-muted-foreground">{opt.desc}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Event Name */}
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Nombre del evento</label>
                <input
                  type="text"
                  value={eventForm.name}
                  onChange={(e) => setEventForm({ ...eventForm, name: e.target.value })}
                  placeholder="Ej: Compra Plan Premium, Demo producto, Cita presencial..."
                  className="w-full px-3.5 py-2.5 text-sm border border-border bg-background text-foreground placeholder:text-muted-foreground rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400"
                />
                <p className="text-[11px] text-muted-foreground mt-1">Describe brevemente qué pasó con este contacto</p>
              </div>

              {/* Value */}
              <div>
                <label className="block text-xs font-medium text-foreground mb-1.5">Valor monetario <span className="text-muted-foreground font-normal">(opcional)</span></label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={eventForm.value}
                    onChange={(e) => setEventForm({ ...eventForm, value: e.target.value })}
                    placeholder="0"
                    className="flex-1 px-3.5 py-2.5 text-sm border border-border bg-background text-foreground placeholder:text-muted-foreground rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400"
                  />
                  <select
                    value={eventForm.currency}
                    onChange={(e) => setEventForm({ ...eventForm, currency: e.target.value })}
                    className="w-24 px-3 py-2.5 text-sm border border-border bg-background text-foreground rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400"
                  >
                    <option value="COP">COP</option>
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                    <option value="MXN">MXN</option>
                  </select>
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">Si este evento tiene un valor de venta, se reportará a las plataformas de ads</p>
              </div>

              {/* Info box */}
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-blue-50 border border-blue-100 dark:bg-blue-500/10 dark:border-blue-500/25">
                <svg className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                <p className="text-[11px] text-blue-700 dark:text-blue-300 leading-relaxed">
                  Si este contacto llegó desde un anuncio (Google, Meta, TikTok), este evento se reportará automáticamente a la plataforma de ads como una conversión.
                </p>
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-border bg-muted flex items-center justify-end gap-3">
              <button
                onClick={() => setShowEventForm(false)}
                className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground font-medium transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={handleCreateEvent}
                disabled={!eventForm.name}
                className="px-5 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors disabled:opacity-50 shadow-sm"
              >
                Registrar evento
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ActionButton({ icon: Icon, label, onClick }: { icon: React.ElementType; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex flex-col items-center gap-1 group">
      <div className="h-10 w-10 rounded-full border border-border flex items-center justify-center group-hover:bg-muted transition-colors">
        <Icon className="h-4.5 w-4.5 text-muted-foreground" />
      </div>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </button>
  );
}

/** Grupo de campos «Reclutamiento» (estado en el proyecto, contrato…). */
function isRecruitmentGroup(g: { key: string; label: string }) {
  return g.key.toLowerCase() === "reclutamiento" || g.label.toLowerCase() === "reclutamiento";
}

/** En cuentas de reclutamiento, el grupo «Reclutamiento» va primero. */
function orderGroups<T extends { key: string; label: string }>(groups: T[], recruitment: boolean): T[] {
  if (!recruitment) return groups;
  return [...groups.filter(isRecruitmentGroup), ...groups.filter((g) => !isRecruitmentGroup(g))];
}

/** Sección de datos del contacto. `collapsible`: empieza contraída y se abre con un clic; `highlight`: destacada. */
function InfoSection({ title, children, collapsible = false, highlight = false }: { title: string; children: React.ReactNode; collapsible?: boolean; highlight?: boolean }) {
  const [open, setOpen] = useState(!collapsible);
  return (
    <div className={`rounded-xl overflow-hidden ${highlight ? "border-2 border-brand-300 bg-brand-50/40 dark:border-brand-800 dark:bg-brand-950/20" : "bg-card border border-border"}`}>
      {collapsible ? (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`flex w-full items-center justify-between px-5 py-3 text-left hover:bg-muted/50 ${open ? "border-b border-border" : ""}`}>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      ) : (
        <div className="px-5 py-3 border-b border-border">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        </div>
      )}
      {open && <div className="px-5">{children}</div>}
    </div>
  );
}

function InfoRow({ label, value, badge, badgeClass }: { label: string; value: string | null | undefined; badge?: boolean; badgeClass?: string }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-border last:border-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      {badge ? (
        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${badgeClass}`}>
          {value || "—"}
        </span>
      ) : (
        <span className="text-sm font-medium text-foreground text-right max-w-[60%] truncate">{value || "—"}</span>
      )}
    </div>
  );
}

function TimelineItem({ activity }: { activity: ActivityRecord }) {
  const iconMap: Record<string, { icon: React.ElementType; bg: string; color: string }> = {
    status_changed: { icon: ArrowRightLeft, bg: "bg-blue-100 dark:bg-blue-500/15", color: "text-blue-600 dark:text-blue-400" },
    assigned: { icon: UserPlus, bg: "bg-indigo-100 dark:bg-indigo-500/15", color: "text-indigo-600 dark:text-indigo-400" },
    note_created: { icon: StickyNote, bg: "bg-amber-100 dark:bg-amber-500/15", color: "text-amber-600 dark:text-amber-400" },
    message_received: { icon: MessageSquare, bg: "bg-green-100 dark:bg-green-500/15", color: "text-green-600 dark:text-green-400" },
    message_sent: { icon: Send, bg: "bg-emerald-100 dark:bg-emerald-500/15", color: "text-emerald-600 dark:text-emerald-400" },
    contact_created: { icon: Plus, bg: "bg-muted", color: "text-muted-foreground" },
    contact_updated: { icon: Pencil, bg: "bg-muted", color: "text-muted-foreground" },
    tag_added: { icon: Tag, bg: "bg-purple-100 dark:bg-purple-500/15", color: "text-purple-600 dark:text-purple-400" },
    tag_removed: { icon: Tag, bg: "bg-red-100 dark:bg-red-500/15", color: "text-red-600 dark:text-red-400" },
    conversion_event: { icon: Zap, bg: "bg-amber-100 dark:bg-amber-500/15", color: "text-amber-600 dark:text-amber-400" },
  };
  const config = iconMap[activity.type] || { icon: Clock, bg: "bg-muted", color: "text-muted-foreground" };
  const Icon = config.icon;

  return (
    <div className="flex items-start gap-3 relative">
      <div className={`h-[22px] w-[22px] rounded-full ${config.bg} flex items-center justify-center shrink-0 z-10`}>
        <Icon className={`h-3 w-3 ${config.color}`} />
      </div>
      <div className="flex-1 min-w-0 pt-0.5">
        <p className="text-xs text-foreground">{activity.description || activity.type}</p>
        <div className="flex items-center gap-2 mt-0.5">
          {activity.actorName && <span className="text-[11px] text-muted-foreground">{activity.actorName}</span>}
          <span className="text-[11px] text-muted-foreground">{new Date(activity.createdAt).toLocaleString("es-CO")}</span>
        </div>
      </div>
    </div>
  );
}

// El modal de detalle de respuesta de Flow se extrajo a un componente
// compartido para reutilizarlo también en el chat: ver
// components/flow-builder/FlowSubmissionModal.
