import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, Filter, Loader2, Send, Users } from "lucide-react";
import { toast } from "sonner";
import { api, type CustomField } from "@/services/api";
import { contactNetworkApi, type InviteFilter, type InvitePreview, type InviteResult } from "@/services/contactNetwork";
import { ConfirmModal } from "@/components/ConfirmModal";
import { Field, Spinner, inputClass, primaryButton, secondaryButton } from "@/components/FormKit";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { WhatsAppTemplateSelector } from "@/components/campaigns/WhatsAppTemplateSelector";
import { FilterPanel, isFilterComplete, type FilterCondition } from "../FilterPanel";
import { SectionHeader } from "./SectionHeader";
import { useTenantId } from "./useTenantId";

interface InboxOption {
  id: string;
  name: string;
  channel: string;
  connected: boolean;
  channelName: string | null;
}

const apiError = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(", ") : msg || fallback;
};
const fmt = (n: number) => n.toLocaleString("es-CO");
const defaultListName = () => `Invitación ${new Date().toLocaleDateString("es-CO")}`;

/**
 * Invitar desde la base central: se filtran las personas de la organización por cualquier campo, se
 * invitan (quedan como contactos de esta cuenta, en «Invitado») y se arma la campaña con la lista.
 */
export function Invitar() {
  const tenantId = useTenantId();
  const { slug } = useParams();
  const navigate = useNavigate();
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const [orgName, setOrgName] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [filters, setFilters] = useState<FilterCondition[]>([{ id: "in-project", field: "network.inProject", operator: "equals", value: "false" }]);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [listName, setListName] = useState(defaultListName);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<InviteResult | null>(null);
  const [inboxes, setInboxes] = useState<InboxOption[]>([]);
  const [inboxId, setInboxId] = useState("");
  const [creatingCampaign, setCreatingCampaign] = useState(false);
  const [template, setTemplate] = useState<{ name: string; language: string } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});

  const complete: InviteFilter[] = useMemo(
    () => filters.filter(isFilterComplete).map(({ field, operator, value }) => ({ field, operator, value })),
    [filters],
  );
  const filterKey = JSON.stringify(complete);

  useEffect(() => {
    if (!tenantId) return;
    contactNetworkApi
      .inviteFields(tenantId)
      .then((r) => {
        setFields(r.fields);
        setOrgName(r.organization.name);
      })
      .catch((e) => setLoadError(apiError(e, "No se pudieron cargar los campos de la base central")));
    api
      .get<InboxOption[]>("/chats/campaign-inboxes", { params: { tenantId } })
      .then(({ data }) => {
        // La invitación siempre va por WhatsApp con una plantilla de Meta.
        const usable = data.filter((i) => i.connected && i.channel === "whatsapp");
        setInboxes(usable);
        if (usable[0]) setInboxId(usable[0].id);
      })
      .catch(() => setInboxes([]));
  }, [tenantId]);

  // Vista previa con los filtros completos (espera a que se deje de escribir).
  useEffect(() => {
    if (!tenantId || !fields) return;
    setPreviewing(true);
    const t = setTimeout(() => {
      contactNetworkApi
        .invitePreview(tenantId, complete)
        .then(setPreview)
        .catch((e) => {
          setPreview(null);
          toast.error(apiError(e, "No se pudo calcular cuántas personas cumplen los filtros"));
        })
        .finally(() => setPreviewing(false));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, fields, filterKey]);

  const doInvite = async () => {
    try {
      const r = await contactNetworkApi.invite(tenantId, complete, listName);
      setResult(r);
      setConfirm(false);
      toast.success(`${fmt(r.contacts)} personas en la lista «${r.listName}»`);
    } catch (e) {
      toast.error(apiError(e, "No se pudo invitar"));
      setConfirm(false);
    }
  };

  const createCampaign = async () => {
    if (!result || !inboxId) return;
    if (!template) {
      toast.error("Elige la plantilla de Meta de la invitación");
      return;
    }
    setCreatingCampaign(true);
    try {
      const data = await contactNetworkApi.inviteCampaign(tenantId, {
        listId: result.listId,
        inboxId,
        templateName: template.name,
        templateLanguage: template.language,
        variableMapping: mapping,
        name: result.listName,
      });
      navigate(`/${slug}/comunicaciones/campanas/${data.id}`);
    } catch (e) {
      toast.error(apiError(e, "No se pudo crear la campaña"));
    } finally {
      setCreatingCampaign(false);
    }
  };

  if (loadError) {
    return (
      <div className="flex h-full flex-col">
        <SectionHeader title="Invitar desde la base central" subtitle="Ofrece el proyecto a personas de la organización." />
        <p className="m-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">{loadError}</p>
      </div>
    );
  }
  if (!fields) return <Spinner />;

  const toInvite = preview ? preview.total - preview.alreadyInProject : 0;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <SectionHeader
        title="Invitar desde la base central"
        subtitle={`Filtra a las personas de ${orgName} por cualquier campo, invítalas al proyecto y envíales una campaña desde el canal de esta cuenta.`}
      >
        <button type="button" className={secondaryButton} onClick={() => setFiltersOpen((v) => !v)}>
          <Filter className="h-3.5 w-3.5" />
          Filtros{complete.length ? ` (${complete.length})` : ""}
        </button>
      </SectionHeader>
      <FilterPanel open={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} onChange={setFilters} fields={fields} />

      <div className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-4xl space-y-4">
          <ol className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">
            <li className="rounded-lg border border-border p-3"><b className="text-foreground">1. Filtra</b> las personas de la base central.</li>
            <li className="rounded-lg border border-border p-3"><b className="text-foreground">2. Invita:</b> quedan como contactos de esta cuenta, en estado «Invitado», y en una lista.</li>
            <li className="rounded-lg border border-border p-3"><b className="text-foreground">3. Envía</b> la campaña con esa lista desde el canal de esta cuenta.</li>
          </ol>

          <div className="rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
              <Users className="h-4 w-4 text-muted-foreground" />
              {previewing && !preview ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : preview ? (
                <p className="text-sm text-foreground">
                  <b>{fmt(preview.total)}</b> personas cumplen los filtros
                  {preview.alreadyInProject > 0 && <span className="text-muted-foreground"> · {fmt(preview.alreadyInProject)} ya están en este proyecto</span>}
                  {preview.blocked > 0 && (
                    <span className="text-red-700 dark:text-red-300" title="Su estado en la red bloquea (No contactar, Bloqueado…) o en Survey están como «No contactar»">
                      {" "}
                      · {fmt(preview.blocked)} no se invitan por su estado
                    </span>
                  )}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">Sin resultados</p>
              )}
              {previewing && preview && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
            </div>
            {preview && preview.sample.length > 0 ? (
              <table className="w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Nombre</th>
                    <th className="px-4 py-2 font-medium">Cédula</th>
                    <th className="px-4 py-2 font-medium">Teléfono</th>
                    <th className="px-4 py-2 font-medium">Ciudad</th>
                    <th className="px-4 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((p) => (
                    <tr key={p.id} className="border-t border-border">
                      <td className="px-4 py-2 text-foreground">{p.fullName || "Sin nombre"}</td>
                      <td className="px-4 py-2">{p.documentNumber || "—"}</td>
                      <td className="px-4 py-2">{p.phone || "—"}</td>
                      <td className="px-4 py-2">{p.city || "—"}</td>
                      <td className="px-4 py-2 text-right">{p.inProject && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px]">Ya está</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {preview && preview.total > preview.sample.length && (
              <p className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">Muestra de {preview.sample.length} de {fmt(preview.total)}.</p>
            )}
          </div>

          {!result ? (
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
              <div className="min-w-60 flex-1">
                <Field label="Nombre de la lista" hint="La lista queda en Contactos de esta cuenta; con ella se envía la campaña.">
                  <input className={inputClass} value={listName} maxLength={100} onChange={(e) => setListName(e.target.value)} />
                </Field>
              </div>
              <button type="button" className={primaryButton} disabled={!preview || preview.total === 0 || previewing || !listName.trim()} onClick={() => setConfirm(true)}>
                <Send className="h-3.5 w-3.5" />
                Invitar {preview ? fmt(preview.total) : ""} personas
              </button>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900 dark:bg-emerald-950/30">
              <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                {fmt(result.contacts)} personas en la lista «{result.listName}»
              </p>
              <p className="text-xs text-muted-foreground">
                {fmt(result.invited)} quedaron invitadas al proyecto
                {result.alreadyInProject > 0 && ` y ${fmt(result.alreadyInProject)} ya estaban (conservan su estado)`}. Son contactos de esta cuenta ligados a la base central.
              </p>
              <p className="text-xs text-foreground">
                La invitación se envía siempre con una <b>plantilla aprobada por Meta</b> del canal de WhatsApp que elijas. Las plantillas son las de ese canal.
              </p>
              <div className="max-w-md">
                <Field label="Canal de WhatsApp de la invitación">
                  {inboxes.length ? (
                    <DropdownSelect
                      value={inboxId}
                      onChange={(v) => {
                        setInboxId(v);
                        setTemplate(null);
                        setMapping({});
                      }}
                      options={inboxes.map((i) => ({ value: i.id, label: `${i.name}${i.channelName ? ` · ${i.channelName}` : ""}` }))}
                    />
                  ) : (
                    <span className="block text-xs text-amber-700">Esta cuenta no tiene un canal de WhatsApp conectado. Conéctalo con Meta en Comunicaciones → Canales.</span>
                  )}
                </Field>
              </div>
              {inboxId && (
                <div className="rounded-lg border border-border bg-card p-3">
                  <WhatsAppTemplateSelector
                    key={inboxId}
                    selectedTemplate={template?.name ?? null}
                    selectedLanguage={template?.language ?? null}
                    variableMapping={mapping}
                    onTemplateChange={(name, language) => setTemplate({ name, language })}
                    onMappingChange={setMapping}
                    onSave={createCampaign}
                    saving={creatingCampaign}
                    tenantId={tenantId}
                    inboxId={inboxId}
                  />
                  <p className="mt-2 text-[11px] text-muted-foreground">Al guardar la plantilla se crea la campaña con la lista y te lleva a ella para programarla o enviarla.</p>
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => {
                    setResult(null);
                    setListName(defaultListName());
                  }}
                >
                  Hacer otra invitación
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={doInvite}
        title={`¿Invitar a ${preview ? fmt(preview.total) : ""} personas?`}
        description={`${toInvite > 0 ? `${fmt(toInvite)} se agregarán a esta cuenta como contactos en estado «Invitado». ` : ""}${
          preview && preview.alreadyInProject > 0 ? `${fmt(preview.alreadyInProject)} ya están en el proyecto y conservan su estado. ` : ""
        }Todas quedarán en la lista «${listName.trim()}». Todavía no se envía ningún mensaje.`}
        confirmLabel="Invitar"
      />
    </div>
  );
}
