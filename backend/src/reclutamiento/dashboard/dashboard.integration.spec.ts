/**
 * Panel de la cuenta reclutadora. Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentDashboardController } from './dashboard.controller';

const suite = testDbEnabled ? describe : describe.skip;
suite('Panel de la cuenta reclutadora (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let T: Tenant;
  let ORG: Tenant;
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'RC', slug: 'rc-dash', isOrganization: true } as any) as unknown as Tenant);
    T = await t.save(t.create({ name: 'Frescas', slug: 'frescas-dash', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  it('junta segmentos, embudo, niveles y encuestas por día', async () => {
    for (const table of ['recruitment_surveyor_scores', 'recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_responses', 'recruitment_quotas', 'project_members', 'recruitment_project', 'clients']) await ds.query(`DELETE FROM ${table}`);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: T.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: T.id });
    const [m1] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'A') RETURNING id`, [ORG.id]);
    const [m2] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'B') RETURNING id`, [ORG.id]);
    const [local] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'B') RETURNING id`, [T.id]);
    await ds.query(
      `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status, project_record_id, contract_type, contract_accepted_at)
       VALUES ($1, $2, $3, 'invited', NULL, NULL, NULL), ($1, $4, $3, 'contract_signed', $5, 3, now() - interval '2 days')`,
      [ORG.id, m1.id, T.id, m2.id, local.id],
    );
    await ds.query(`INSERT INTO recruitment_surveyor_scores (project_id, cedula, record_id, total, valid, days, level, last_at, computed_at) VALUES ($1, '1', $2, 12, 10, 2, 'B · Bueno', now(), now()), ($1, '2', NULL, 3, 1, 1, 'Datos insuficientes', now() - interval '20 days', now())`, [p.id, local.id]);
    const [r] = await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash, submitted_at, surveyor_doc) VALUES ($1, 'hoja', 'U1', '{}', 'h', now(), '1') RETURNING id`, [p.id]);
    await ds.query(`INSERT INTO recruitment_quality_results (row_id, project_id, outcomes, suggestion, fallas, alertas, quotas, evaluated_at) VALUES ($1, $2, '{}', 'aprobada', 0, 0, '{}', now())`, [r.id, p.id]);
    const quotas = { list: async () => ({ countMode: 'valida', evaluatedAt: null, quotas: [], totals: { goal: 0, cuenta: 0, sobrecuota: 0, revision: 0 } }) };
    const out = await new RecruitmentDashboardController(quotas as any, ds).get(T.id);
    expect(out.funnel).toEqual({ invited: 1, contract_signed: 1 });
    expect(out.surveyors).toEqual({ total: 2, active7: 1, byLevel: { 'B · Bueno': 1, 'Datos insuficientes': 1 }, unlinked: 1, perDay: 5 });
    expect(out.process).toMatchObject({ contracted: 1, contractedIdle: 0, producing: 1, stalled7: 0, byContractType: { 1: 0, 2: 0, 3: 1 }, daysToFirstSurvey: 2 });
    expect(out.process.weekly).toHaveLength(8);
    expect(out.process.weekly.reduce((a, w) => a + w.contracts, 0)).toBe(1);
    expect(out.process.weekly[7].starters).toBe(1);
    expect(out.responses).toMatchObject({ total: 1, suggestion: { aprobada: 1, revisar: 0, anulada: 0 }, review: { pendiente: 1, aprobada: 0, anulada: 0 } });
    expect(out.responses.byDay).toHaveLength(14);
    expect(out.responses.byDay[13].total).toBe(1);
  });
});
