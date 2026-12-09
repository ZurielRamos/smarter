import { api, type CustomField } from "./api";

export type MemberStatus = "invited" | "registered" | "contract_sent" | "contract_signed" | "active" | "withdrawn";

export const MEMBER_STATUS_LABEL: Record<MemberStatus, string> = {
  invited: "Invitado",
  registered: "Registrado",
  contract_sent: "Contrato enviado",
  contract_signed: "Contrato firmado",
  active: "Activo",
  withdrawn: "Retirado",
};

export interface ProjectMembership {
  id: string;
  projectTenantId: string;
  projectName: string;
  projectSlug: string;
  projectRecordId: string;
  status: MemberStatus;
  joinedAt: string;
}

export interface RecordNetwork {
  role: "organization" | "project";
  master: {
    id: string;
    name: string | null;
    documentNumber: string | null;
    organization: { id: string; name: string; slug: string } | null;
    status: { key: string | null; label: string | null; color: string; blocks: boolean; surveyRating: string | null } | null;
  } | null;
  memberships: ProjectMembership[];
  organizationLinked: boolean;
}

export interface NetworkPerson {
  id: string;
  name: string;
  documentNumber: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  networkStatus: string | null;
  networkStatusKey: string | null;
  networkBlocked: boolean;
  surveyRating: string | null;
  projects: { projectTenantId: string; projectName: string; projectSlug: string; status: MemberStatus; joinedAt: string }[];
}

export interface NetworkPeople {
  total: number;
  people: NetworkPerson[];
  projects: { projectTenantId: string; projectName: string; projectSlug: string; people: number; signed: number }[];
}

export interface MergeReport {
  status: "idle" | "running" | "done" | "failed";
  startedAt?: string;
  finishedAt?: string | null;
  projects?: number;
  contacts?: number;
  linked?: number;
  mastersCreated?: number;
  withoutDocument?: number;
  duplicates?: { projectTenantId: string; documentNumber: string; recordIds: string[] }[];
  error?: string | null;
}

export interface InviteFilter {
  field: string;
  operator: string;
  value: string;
}
export interface InvitePreview {
  total: number;
  alreadyInProject: number;
  /** Cumplen los filtros, pero su estado en la red bloquea (o en Survey están como «No contactar»). */
  blocked: number;
  sample: { id: string; fullName: string | null; documentNumber: string | null; phone: string | null; city: string | null; inProject: boolean }[];
}
export interface InviteResult {
  matched: number;
  invited: number;
  alreadyInProject: number;
  contacts: number;
  listId: string;
  listName: string;
}
export interface NetworkStatusDef {
  id: string;
  key: string;
  label: string;
  color: string;
  kind: "auto" | "manual";
  blocks: boolean;
  description: string | null;
  sortOrder: number;
  people?: number;
}
export interface NetworkStatusList {
  activeDays: number;
  colors: string[];
  statuses: NetworkStatusDef[];
  pending: number;
  surveyNoContact: number;
}
export interface PersonNetworkStatus {
  status: NetworkStatusDef | null;
  auto: NetworkStatusDef | null;
  override: { status: NetworkStatusDef | null; reason: string | null; by: string | null; at: string } | null;
  blocks: boolean;
  surveyRating: string | null;
  surveys: { count: number; lastAt: string | null };
  statuses: NetworkStatusDef[];
  history: { fromKey: string | null; toKey: string; source: "auto" | "manual"; reason: string | null; byName: string | null; changedAt: string }[];
}
/** Colores de los estados de la red (fondo / texto). */
export const STATUS_COLOR_CLASS: Record<string, string> = {
  gray: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
  blue: "bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200",
  indigo: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200",
  violet: "bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-200",
  green: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200",
  orange: "bg-orange-100 text-orange-800 dark:bg-orange-950/50 dark:text-orange-200",
  red: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200",
  black: "bg-gray-900 text-white dark:bg-black",
};
export const SURVEY_RATING_CLASS: Record<string, string> = {
  Recomendado: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200",
  Normal: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200",
  Malo: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-200",
  "No contactar": "bg-gray-900 text-white dark:bg-black",
};
export const contactNetworkApi = {
  statuses: async (tenantId: string) => (await api.get<NetworkStatusList>(`/contact-network/${tenantId}/statuses`)).data,
  createStatus: async (tenantId: string, body: { label: string; color: string; blocks: boolean; description?: string }) =>
    (await api.post<NetworkStatusList>(`/contact-network/${tenantId}/statuses`, body)).data,
  updateStatus: async (tenantId: string, id: string, body: Partial<{ label: string; color: string; blocks: boolean; description: string }>) =>
    (await api.put<NetworkStatusList>(`/contact-network/${tenantId}/statuses/${id}`, body)).data,
  removeStatus: async (tenantId: string, id: string) => (await api.delete<NetworkStatusList>(`/contact-network/${tenantId}/statuses/${id}`)).data,
  recomputeStatuses: async (tenantId: string) => (await api.post<NetworkStatusList & { changed: number }>(`/contact-network/${tenantId}/statuses/recompute`)).data,
  personStatus: async (tenantId: string, recordId: string) => (await api.get<PersonNetworkStatus>(`/contact-network/${tenantId}/people/${recordId}/status`)).data,
  setPersonStatus: async (tenantId: string, recordId: string, body: { statusKey: string | null; reason?: string }) =>
    (await api.put<PersonNetworkStatus>(`/contact-network/${tenantId}/people/${recordId}/status`, body)).data,
  inviteFields: async (tenantId: string) =>
    (await api.get<{ organization: { id: string; name: string }; fields: CustomField[] }>(`/contact-network/${tenantId}/invite/fields`)).data,
  invitePreview: async (tenantId: string, filters: InviteFilter[]) =>
    (await api.post<InvitePreview>(`/contact-network/${tenantId}/invite/preview`, { filters })).data,
  inviteCampaign: async (
    tenantId: string,
    body: { listId: string; inboxId: string; templateName: string; templateLanguage: string; variableMapping: Record<string, string>; name: string },
  ) => (await api.post<{ id: string }>(`/contact-network/${tenantId}/invite/campaign`, body)).data,
  invite: async (tenantId: string, filters: InviteFilter[], listName: string) =>
    (await api.post<InviteResult>(`/contact-network/${tenantId}/invite`, { filters, listName })).data,
  record: async (tenantId: string, recordId: string) => (await api.get<RecordNetwork>(`/contact-network/${tenantId}/records/${recordId}`)).data,
  people: async (tenantId: string, params: { q?: string; projectTenantId?: string; page?: number }) =>
    (await api.get<NetworkPeople>(`/contact-network/${tenantId}/people`, { params })).data,
  startMerge: async (tenantId: string) => (await api.post<MergeReport>(`/contact-network/${tenantId}/merge`)).data,
  mergeStatus: async (tenantId: string) => (await api.get<MergeReport>(`/contact-network/${tenantId}/merge`)).data,
};
