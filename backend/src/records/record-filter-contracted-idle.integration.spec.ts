/**
 * Filtro «Con contrato y sin encuestas»: misma definición que la tarjeta del panel de reclutamiento.
 * Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from './record.entity';
import { Note } from './note.entity';
import { Activity } from './activity.entity';
import { EmailUnsubscribe } from '../providers/email-unsubscribe.entity';
import { RecordsService } from './records.service';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { RecruitmentDashboardController } from '../reclutamiento/dashboard/dashboard.controller';

const suite = testDbEnabled ? describe : describe.skip;

suite('Filtro «Con contrato y sin encuestas» (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let records: RecordsService;
  let ORG: Tenant;
  let T: Tenant;
  let projectId: string;
  const ids: Record<string, string> = {};

  const names = async (operator: string, value: string) =>
    (await records.filteredQuery(T.id, [{ field: 'recruitment.contractedIdle', operator, value }]).select('client.fullName', 'name').orderBy('client.full_name', 'ASC').getRawMany()).map((r: any) => r.name);

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    records = new RecordsService(ds.getRepository(ClientRecord), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe), {} as any, {} as any, {} as any, ds);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'RC', slug: 'rc-idle', isOrganization: true } as any) as unknown as Tenant);
    T = await t.save(t.create({ name: 'Frescas', slug: 'frescas-idle', features: { reclutamiento: true } } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: T.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: T.id })).id;
    // A: firmado sin encuestas · B: firmado con encuestas · C: activo sin encuestas · D: invitado · E: firmado con fila de score en 0
    for (const [key, status, total] of [['A', 'contract_signed', null], ['B', 'contract_signed', 5], ['C', 'active', null], ['D', 'invited', null], ['E', 'contract_signed', 0]] as const) {
      const [master] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, $2) RETURNING id`, [ORG.id, key]);
      const [local] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, $2) RETURNING id`, [T.id, key]);
      ids[key] = local.id;
      await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, project_record_id, status) VALUES ($1, $2, $3, $4, $5)`, [ORG.id, master.id, T.id, local.id, status]);
      if (total !== null) {
        await ds.query(`INSERT INTO recruitment_surveyor_scores (project_id, cedula, record_id, total, valid, days, level, last_at, computed_at) VALUES ($1, $2, $3, $4, 0, 0, 'B · Bueno', now(), now())`, [projectId, `c${key}`, local.id, total]);
      }
    }
  });
  afterAll(async () => {
    await db?.close();
  });

  it('«Sí» deja a los contratados sin encuestas; «No» al resto', async () => {
    expect(await names('equals', 'true')).toEqual(['A', 'C', 'E']);
    expect(await names('equals', 'false')).toEqual(['B', 'D']);
    expect(await names('not_equals', 'true')).toEqual(['B', 'D']);
  });

  it('la lista suma lo mismo que la tarjeta del panel', async () => {
    const quotas = { list: async () => ({ countMode: 'valida', evaluatedAt: null, quotas: [], totals: { goal: 0, cuenta: 0, sobrecuota: 0, revision: 0 } }) };
    const out = await new RecruitmentDashboardController(quotas as any, ds).get(T.id);
    expect(out.process.contractedIdle).toBe((await names('equals', 'true')).length);
  });

  it('rechaza operadores y valores que no tienen sentido', async () => {
    await expect(names('contains', 'x')).rejects.toThrow();
    await expect(names('equals', 'quizás')).rejects.toThrow();
  });
});
