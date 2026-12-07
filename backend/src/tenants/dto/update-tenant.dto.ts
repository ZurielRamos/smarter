export class UpdateTenantDto {
  name?: string;
  slug?: string;
  isActive?: boolean;
  isDev?: boolean;
  isOrganization?: boolean;
  maxAgents?: number;
  /** ID de la cuenta padre; null o vacío la quita */
  parentTenantId?: string | null;
  tableConfig?: Record<string, any>;
  features?: {
    companies?: boolean;
    projects?: boolean;
    projectStatuses?: string[];
  };
}
