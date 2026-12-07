import { SetMetadata } from '@nestjs/common';

export const REQUIRES_FEATURE_KEY = 'requiresFeature';

/**
 * Marca un endpoint/controlador como dependiente de un feature flag del tenant.
 * Usar junto con ModuleFeatureGuard.
 *
 * @example
 * @RequiresFeature('projects')
 */
export type TenantFeature =
  | 'companies'
  | 'projects'
  | 'cursos'
  | 'automatizaciones'
  | 'reclutamiento'
  | 'encuestas'
  | 'estudios'
  | 'surveySync';

/**
 * Módulos activos por defecto: si el flag no está definido en el tenant se
 * consideran ACTIVOS (solo se apagan con `false` explícito). Hoy no hay
 * ninguno: todos los módulos opcionales se activan de forma explícita. Debe coincidir con `defaultOn` en frontend/src/config/modules.ts.
 */
export const DEFAULT_ON_FEATURES: ReadonlySet<TenantFeature> = new Set<TenantFeature>();

/**
 * Módulos siempre activos para todas las cuentas, sin importar el valor guardado
 * en `tenant.features`. Debe coincidir con `always` en frontend/src/config/modules.ts.
 */
export const ALWAYS_ON_FEATURES: ReadonlySet<TenantFeature> = new Set<TenantFeature>([
  'automatizaciones',
]);

/** Indica si un feature está activo para un tenant, respetando los valores por defecto. */
export function isFeatureEnabled(
  features: Record<string, unknown> | null | undefined,
  feature: TenantFeature,
): boolean {
  if (ALWAYS_ON_FEATURES.has(feature)) return true;
  const value = features?.[feature];
  if (value === undefined || value === null) return DEFAULT_ON_FEATURES.has(feature);
  return !!value;
}

export const RequiresFeature = (feature: TenantFeature) =>
  SetMetadata(REQUIRES_FEATURE_KEY, feature);
