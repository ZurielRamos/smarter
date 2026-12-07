import { DataSource } from 'typeorm';

/**
 * Migración: elimina las tablas del módulo de reclutamiento anterior (perfiles,
 * contratos, pagos, portal, prospectos y proyectos con landing). El módulo ahora
 * es un único proyecto por cuenta (tabla `recruitment_project`, que crea la
 * sincronización de TypeORM).
 *
 * Es destructiva y no se puede deshacer. Se niega a correr si alguna tabla tiene
 * filas, salvo que se indique ALLOW_DROP_RECRUITMENT_LEGACY=1. Haz un respaldo antes.
 *
 * `recruitment_projects` (plural) es la tabla anterior; la nueva es `recruitment_project`.
 *
 * Ejecutar manualmente:
 *   npx ts-node -r tsconfig-paths/register src/migrations/run-migration.ts
 */
const LEGACY_TABLES = [
  'prospect_status_events',
  'project_prospects',
  'reward_ledger',
  'surveyor_payment_methods',
  'surveyor_contracts',
  'contract_counters',
  'contract_templates',
  'profile_documents',
  'recruit_otps',
  'recruit_invitations',
  'recruit_portal_configs',
  'contact_profiles',
  'recruitment_projects',
  // Modelo previo al anterior (por si aún existen).
  'project_memberships',
  'study_assignments',
  'project_studies',
  'study_batches',
  'client_studies',
];

export async function dropRecruitmentLegacy(dataSource: DataSource): Promise<void> {
  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  try {
    await queryRunner.startTransaction();
    const existing: Array<{ table_name: string }> = await queryRunner.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ANY($1)`,
      [LEGACY_TABLES],
    );
    const withRows: string[] = [];
    for (const { table_name } of existing) {
      const [{ n }] = await queryRunner.query(`SELECT count(*)::int AS n FROM "${table_name}"`);
      if (n > 0) withRows.push(`${table_name} (${n})`);
    }
    if (withRows.length > 0 && process.env.ALLOW_DROP_RECRUITMENT_LEGACY !== '1') {
      throw new Error(`Hay datos en las tablas anteriores de reclutamiento: ${withRows.join(', ')}. Respáldalos y ejecuta con ALLOW_DROP_RECRUITMENT_LEGACY=1.`);
    }
    for (const { table_name } of existing) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${table_name}" CASCADE`);
      console.log(`[Migration] Tabla ${table_name} eliminada`);
    }
    await queryRunner.commitTransaction();
    console.log('[Migration] ✓ Migración 010 completada exitosamente');
  } catch (error) {
    await queryRunner.rollbackTransaction();
    console.error('[Migration] ✗ Error, se hizo rollback:', error);
    throw error;
  } finally {
    await queryRunner.release();
  }
}
