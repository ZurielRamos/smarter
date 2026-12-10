/**
 * Panel de la cuenta central. Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { NetworkStatusService } from './network-status.service';
import { NetworkDashboardService } from './network-dashboard.service';
const suite = testDbEnabled ? describe : describe.skip;
suite('Panel de la cuenta central (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let ORG: Tenant;
  let P1: Tenant;
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'RC', slug: 'rc-cdash', isOrganization: true, features: { research: true } } as any) as unknown as Tenant);
    P1 = await t.save(t.create({ name: 'Frescas', slug: 'frescas-cdash', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  it('resume la red y los proyectos', async () => {
    for (const table of ['recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_responses', 'recruitment_quotas', 'project_members', 'recruitment_project', 'clients']) await ds.query(`DELETE FROM ${table}`);
    const st = new NetworkStatusService(ds);
    await st.ensureDefaults(ORG.id);
    const ins = (name: string, extra: string, custom: object) =>
      ds.query(`INSERT INTO clients (tenant_id, full_name, document_number, phone, region, custom_data) VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`, [ORG.id, name, ...extra.split('|').map((v) => v || null), JSON.stringify(custom)]);
    const [[a], [b]] = await Promise.all([
      ins('A', '1|300|ANTIOQUIA', { estado_red_clave: 'activo', survey: { userId: 5, recomendado: '2' }, nivel_red: 'B · Bueno', ha_firmado_contrato: true, ultima_liquidacion: new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10) }),
      ins('B', '|301|antioquia', { estado_red_clave: 'nuevo', survey: { recomendado: '3' }, ultima_liquidacion: '2020-01-01' }),
    ]);
    await ins('C', '||', { survey: { userId: 9 } });
    await ds.getRepository(RecruitmentProject).insert({ tenantId: P1.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: P1.id });
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'contract_signed'), ($1, $4, $3, 'invited')`, [ORG.id, a.id, P1.id, b.id]);
    await ds.query(`INSERT INTO recruitment_quotas (project_id, name, goal, rule) VALUES ($1, 'Q', 10, '[]')`, [p.id]);
    const [r1] = await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash, submitted_at, surveyor_doc) VALUES ($1, 'hoja', 'U1', '{}', 'h', now(), '1') RETURNING id`, [p.id]);
    await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash, submitted_at, surveyor_doc) VALUES ($1, 'hoja', 'U2', '{}', 'h', now(), '1')`, [p.id]);
    await ds.query(`INSERT INTO recruitment_quality_results (row_id, project_id, outcomes, suggestion, fallas, alertas, quotas, evaluated_at) VALUES ($1, $2, '{}', 'aprobada', 0, 0, '{}', now())`, [r1.id, p.id]);
    const out = await new NetworkDashboardService(ds, st).get(ORG.id);
    expect(out.people).toEqual({ total: 3, with_doc: 1, with_phone: 2, with_email: 0, in_survey: 2, contracted: 1, blocked: 1, new30: 3, liquidated60: 1, liquidated: 2 });
    expect(out.statuses.find((s) => s.key === 'activo')?.people).toBe(1);
    expect(out.pendingStatus).toBe(1);
    expect(out.ratings).toEqual({ '1': 1, '2': 1, '3': 1 });
    expect(out.levels).toEqual({ 'B · Bueno': 1 });
    expect(out.regions).toEqual([{ region: 'Antioquia', n: 2, active: 1 }]);
    expect(out.newByMonth).toHaveLength(6);
    expect(out.newByMonth[5].n).toBe(3);
    expect(out.projects).toMatchObject([{ name: 'Frescas', members: 2, contracted: 1, responses: 2, valid: 1, last7: 2, surveyors7: 1, goal: 10 }]);
    expect(out.weekly).toHaveLength(12);
    expect(out.weekly[11]).toMatchObject({ surveys: 2, surveyors: 1 });
  });
  it('reporta agentes: reclutados, tiempo de respuesta y sin responder', async () => {
    for (const table of ['messages', 'conversations', 'inboxes', 'project_members', 'recruitment_project', 'clients']) await ds.query(`DELETE FROM ${table}`);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: P1.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    const [u] = await ds.query(`INSERT INTO users (name, email, password) VALUES ('Ana', 'ana-agents@test.co', 'x') RETURNING id`);
    const [m1] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'M1') RETURNING id`, [ORG.id]);
    const [m2] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'M2') RETURNING id`, [ORG.id]);
    const [l1] = await ds.query(`INSERT INTO clients (tenant_id, full_name, assigned_to) VALUES ($1, 'L1', $2) RETURNING id`, [P1.id, u.id]);
    const [l2] = await ds.query(`INSERT INTO clients (tenant_id, full_name, assigned_to) VALUES ($1, 'L2', $2) RETURNING id`, [P1.id, u.id]);
    await ds.query(
      `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, project_record_id, status, contract_accepted_at)
       VALUES ($1, $2, $3, $4, 'contract_signed', now() - interval '2 days'), ($1, $5, $3, $6, 'invited', NULL)`,
      [ORG.id, m1.id, P1.id, l1.id, m2.id, l2.id],
    );
    const [ib] = await ds.query(`INSERT INTO inboxes (tenant_id, name, channel) VALUES ($1, 'WA', 'whatsapp') RETURNING id`, [P1.id]);
    const [c1] = await ds.query(`INSERT INTO conversations (inbox_id, record_id, contact_id, status, last_message_at) VALUES ($1, $2, 'c1', 'open', now()) RETURNING id`, [ib.id, l1.id]);
    const [c2] = await ds.query(`INSERT INTO conversations (inbox_id, record_id, contact_id, status, last_message_at) VALUES ($1, $2, 'c2', 'open', now() - interval '2 days') RETURNING id`, [ib.id, l2.id]);
    const msg = (c: string, dir: string, ago: string, sender: string | null = null, source: string | null = null) =>
      ds.query(`INSERT INTO messages (conversation_id, direction, content, sender_id, source, created_at) VALUES ($1, $2, 'x', $3, $4, now() - $5::interval)`, [c, dir, sender, source, ago]);
    // c1: el contacto escribe 2 veces, Ana responde 30 min después del primero (la campaña no cuenta).
    await msg(c1.id, 'outbound', '5 hours', u.id, 'campaign');
    await msg(c1.id, 'inbound', '4 hours');
    await msg(c1.id, 'inbound', '230 minutes');
    await msg(c1.id, 'outbound', '210 minutes', u.id);
    // c2: el contacto escribió hace 2 días y nadie respondió.
    await msg(c2.id, 'inbound', '2 days');
    const out = await new NetworkDashboardService(ds, new NetworkStatusService(ds)).agents(ORG.id, 30);
    expect(out.agents).toHaveLength(1);
    expect(out.agents[0]).toMatchObject({ name: 'Ana', assigned: 2, registered: 1, contracted: 1, contractedPeriod: 1, answered: 1, medianMinutes: 30, within1h: 1, pending: 1, pendingOver24: 1 });
    expect(out.totals).toMatchObject({ contractedPeriod: 1, answered: 1, within1h: 1, pending: 1, pendingOver24: 1 });
  });
});
