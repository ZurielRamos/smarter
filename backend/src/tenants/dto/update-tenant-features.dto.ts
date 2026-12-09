export class UpdateTenantFeaturesDto {
  /** Activa/desactiva el módulo de Empresas */
  companies?: boolean;
  /** Activa/desactiva el módulo de Proyectos */
  projects?: boolean;
  /** Ciclo de estados de proyecto configurable para el tenant */
  projectStatuses?: string[];
  /** Activa/desactiva el módulo de Comunicaciones (chat, campañas, canales) */
  comunicaciones?: boolean;
  /** Activa/desactiva el módulo de Encuestas */
  encuestas?: boolean;
  /** Activa/desactiva el módulo de Cursos (academy / campañas con ranking) */
  cursos?: boolean;
  /** Activa/desactiva el módulo de Automatizaciones (canvas de flujos e integraciones) */
  automatizaciones?: boolean;
  /** Activa/desactiva el módulo de Reclutamiento (cuenta reclutadora de encuestadores) */
  reclutamiento?: boolean;
  /** Activa/desactiva el módulo de Estudios (cuenta cliente: socios reclutadores y estudios publicados) */
  estudios?: boolean;
  /** Sincroniza las empresas `client` de esta cuenta organización con Survey. Solo cuentas organización. */
  surveySync?: boolean;
  /** Organización Research: sus personas de la base central tienen estados (Nuevo, Activo, Bloqueado…). Solo cuentas organización. */
  research?: boolean;
}
