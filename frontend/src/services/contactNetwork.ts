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
  master: { id: string; name: string | null; documentNumber: string | null; organization: { id: string; name: string; slug: string } | null } | null;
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
export const contactNetworkApi = {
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
