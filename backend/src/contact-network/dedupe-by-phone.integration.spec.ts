/**
 * Limpieza de duplicados por teléfono en una cuenta. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest dedupe-by-phone
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource, IsNull } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { Note } from '../records/note.entity';
import { Activity } from '../records/activity.entity';
import { EmailUnsubscribe } from '../providers/email-unsubscribe.entity';
import { RecordsService } from '../records/records.service';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ContactNetworkService } from './contact-network.service';
import { applyDedupeByPhone, planDedupeByPhone } from './dedupe-by-phone';
const suite = testDbEnabled ? describe : describe.skip;
suite('Duplicados por teléfono en una cuenta (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let records: RecordsService;
  let ORG: Tenant;
  let P: Tenant;
  const repo = () => ds.getRepository(ClientRecord);
  // Escritura directa (como datos previos): sin pasar por la red.
  const raw = async (tenant: Tenant, data: Record<string, unknown>) => {
    const cols = Object.keys(data);
    return ds.transaction(async (em) => {
      await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
      const [r] = await em.query(`INSERT INTO clients (tenant_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`, [tenant.id, ...cols.map((c) => data[c])]);
      return r.id as string;
    });
  };
  const alive = (t: Tenant) => repo().find({ where: { tenantId: t.id, deletedAt: IsNull() } as any });
  const run = async () => {
    const { plan, report } = await planDedupeByPhone(ds, P.id);
    return applyDedupeByPhone(ds, records, net, P.id, plan, report);
  };
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    records = new RecordsService(repo(), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe), {} as any, {} as any, {} as any, ds);
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any, records);
    await net.installTrigger();
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'RC', slug: 'rc-dd', isOrganization: true } as any) as unknown as Tenant);
    P = await t.save(t.create({ name: 'Frescas', slug: 'p-dd' } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: P.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['project_members', 'notes', 'contact_sync_queue', 'clients']) await ds.query(`DELETE FROM ${table}`);
  });
  it('fusiona los repetidos sin ligar: queda el que tiene historial', async () => {
    const a = await raw(P, { first_name: 'A', phone: '3001110000', created_at: '2026-01-01' });
    const b = await raw(P, { first_name: 'B', phone: '573001110000', email: 'b@x.co' });
    await ds.getRepository(Note).save({ tenantId: P.id, recordId: b, content: 'nota' } as any);
    const r = await run();
    expect(r).toMatchObject({ fusionados: 1, ligados: 0, saltados: [] });
    const l = await alive(P);
    expect(l.map((c) => c.id)).toEqual([b]);
    expect(await ds.getRepository(Note).count({ where: { recordId: b } })).toBe(1);
    expect((await repo().findOneByOrFail({ id: a })).deletedAt).not.toBeNull();
  });
  it('no toca grupos con cédulas distintas', async () => {
    await raw(P, { first_name: 'A', phone: '3001110000', document_number: '111' });
    await raw(P, { first_name: 'B', phone: '3001110000', document_number: '222' });
    const r = await run();
    expect(r.saltados).toEqual([expect.objectContaining({ motivo: 'cédulas distintas' })]);
    expect(await alive(P)).toHaveLength(2);
  });
  it('un contacto propio con el teléfono de una persona del proyecto se fusiona con el contacto que creó la vinculación', async () => {
    const master = await raw(ORG, { first_name: 'Ana', full_name: 'Ana Gómez', document_number: '1032', phone: '3001112222', country_code: '+57' });
    const created = await raw(P, { first_name: 'Ana', full_name: 'Ana Gómez', document_number: '1032', master_record_id: master, source: 'Red de contactos' });
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, project_record_id, status) VALUES ($1, $2, $3, $4, 'contract_signed')`, [ORG.id, master, P.id, created]);
    const own = await raw(P, { first_name: 'Anita WA', phone: '573001112222', created_at: '2026-01-01' });
    // Persona central que no está en este proyecto: su contacto propio no se liga.
    await raw(ORG, { first_name: 'Otra', document_number: '9', phone: '3150000000' });
    const lead = await raw(P, { first_name: 'Lead', phone: '3150000000' });
    const r = await run();
    expect(r).toMatchObject({ fusionados: 1, ligados: 1, saltados: [] });
    const l = await alive(P);
    expect(l.map((c) => c.id).sort()).toEqual([own, lead].sort());
    expect(l.find((c) => c.id === own)).toMatchObject({ masterRecordId: master, fullName: 'Ana Gómez', documentNumber: '1032', phone: '573001112222' });
    expect(l.find((c) => c.id === lead)?.masterRecordId).toBeNull();
    const [m] = await ds.query(`SELECT project_record_id, status FROM project_members WHERE project_tenant_id = $1`, [P.id]);
    expect(m).toEqual({ project_record_id: own, status: 'contract_signed' });
    expect(((await repo().findOneByOrFail({ id: own })).customData as any)?.estado_proyecto).toBe('Contrato firmado');
    // Una segunda corrida no encuentra nada.
    const again = await planDedupeByPhone(ds, P.id);
    expect(again.plan).toHaveLength(0);
  });
});
