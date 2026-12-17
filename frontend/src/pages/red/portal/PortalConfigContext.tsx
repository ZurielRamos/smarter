import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "@/services/api";
import { orgPortalApi, portalError, type OrgPortalConfig } from "@/services/orgPortal";

export interface InboxOption {
  id: string;
  name: string;
  channel: string;
  channelName: string | null;
  connected: boolean;
}

interface Ctx {
  tenantId: string;
  cfg: OrgPortalConfig | null;
  set: (patch: Partial<OrgPortalConfig>) => void;
  save: () => Promise<void>;
  saving: boolean;
  dirty: boolean;
  inboxes: InboxOption[];
  /** WhatsApp de la plataforma, con la plantilla del código de registro de la configuración anterior si no hay una nueva. */
  wa: NonNullable<OrgPortalConfig["whatsapp"]>;
}

const PortalConfig = createContext<Ctx | null>(null);

/** Configuración del portal compartida por sus secciones: se carga una vez y se guarda completa. */
export function PortalConfigProvider({ tenantId, children }: { tenantId: string; children: ReactNode }) {
  const [cfg, setCfg] = useState<OrgPortalConfig | null>(null);
  const [inboxes, setInboxes] = useState<InboxOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!tenantId) return;
    orgPortalApi.getConfig(tenantId).then(setCfg).catch((e) => toast.error(portalError(e, "No se pudo cargar el portal")));
    api
      .get<InboxOption[]>("/chats/campaign-inboxes", { params: { tenantId } })
      .then(({ data }) => setInboxes(data))
      .catch(() => setInboxes([]));
  }, [tenantId]);

  const wa = useMemo<NonNullable<OrgPortalConfig["whatsapp"]>>(() => {
    if (!cfg) return {};
    if (cfg.whatsapp) return cfg.whatsapp;
    const legacy = cfg.registration;
    return legacy?.whatsappInboxId
      ? { inboxId: legacy.whatsappInboxId, templates: legacy.whatsappTemplateName ? { verificationCode: { name: legacy.whatsappTemplateName, language: legacy.whatsappLanguage ?? "es" } } : {} }
      : { inboxId: cfg.whatsappInboxId };
  }, [cfg]);

  const set = useCallback((patch: Partial<OrgPortalConfig>) => {
    setCfg((c) => (c ? { ...c, ...patch } : c));
    setDirty(true);
  }, []);

  const save = useCallback(async () => {
    if (!cfg) return;
    setSaving(true);
    try {
      const { slug: _s, ...rest } = cfg;
      setCfg(await orgPortalApi.saveConfig(tenantId, { ...rest, whatsapp: wa }));
      setDirty(false);
      toast.success("Portal guardado");
    } catch (e) {
      toast.error(portalError(e, "No se pudo guardar el portal"));
    } finally {
      setSaving(false);
    }
  }, [cfg, tenantId, wa]);

  return <PortalConfig.Provider value={{ tenantId, cfg, set, save, saving, dirty, inboxes, wa }}>{children}</PortalConfig.Provider>;
}

export function usePortalConfig() {
  const ctx = useContext(PortalConfig);
  if (!ctx) throw new Error("usePortalConfig fuera de PortalConfigProvider");
  return ctx;
}
