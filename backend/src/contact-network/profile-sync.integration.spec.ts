/**
 * Perfil del encuestador (registro del portal) sobre PostgreSQL real: campos en las organizaciones Research y sus
 * cuentas reclutadoras, y respuestas copiadas entre la persona central y sus contactos locales.
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55433/smarter_test npx jest profile-sync
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ensureProfileFields, PROFILE_FIELD_DEFS } from '../reclutamiento/portal-application';
import { ContactNetworkService } from './contact-network.service';

const suite = testDbEnabled ? describe : describe.skip;

suite('Perfil del encuestador (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let ORG: Tenant, PLAIN: Tenant, P1: Tenant, P2: Tenant, LOOSE: Tenant;
  const records = () => ds.getRepository(ClientRecord);
  const mk = (tenant: Tenant, data: Partial<ClientRecord>) => records().save(records().create({ tenantId: tenant.id, ...data } as any) as unknown as ClientRecord);
  const get = (id: string) => records().findOneByOrFail({ id });
  const drain = async () => {
    for (let i = 0; i < 10 && (await net.processQueue()) > 0; i++);
  };
  const fieldKeys = async (t: Tenant) =>
    (await ds.query(`SELECT field_key FROM custom_fields WHERE tenant_id = $1 AND field_key LIKE 'reg\\_%' ORDER BY field_key`, [t.id])).map((r: any) => r.field_key);

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any);
    await net.installTrigger();
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true, features: { research: true, companies: true } } as any) as unknown as Tenant);
    PLAIN = await t.save(t.create({ name: 'Otra organización', slug: 'org2', isOrganization: true, features: { companies: true } } as any) as unknown as Tenant);
    P1 = await t.save(t.create({ name: 'Frescas', slug: 'p1', features: { reclutamiento: true } } as any) as unknown as Tenant);
    P2 = await t.save(t.create({ name: 'Procesados', slug: 'p2', features: { reclutamiento: true } } as any) as unknown as Tenant);
    LOOSE = await t.save(t.create({ name: 'De la otra', slug: 'p3', features: { reclutamiento: true } } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert([
      { tenantId: P1.id, name: 'P1', organizationTenantId: ORG.id },
      { tenantId: P2.id, name: 'P2', organizationTenantId: ORG.id },
      { tenantId: LOOSE.id, name: 'P3', organizationTenantId: PLAIN.id },
    ] as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM project_members');
    await ds.query('DELETE FROM contact_sync_queue');
    await ds.query('DELETE FROM clients');
  });

  it('crea los campos en las organizaciones Research y sus cuentas reclutadoras, y no en las demás; es idempotente', async () => {
    await ensureProfileFields(ds);
    await ensureProfileFields(ds);
    const expected = PROFILE_FIELD_DEFS.map((d) => d.key).sort();
    expect(await fieldKeys(ORG)).toEqual(expected);
    expect(await fieldKeys(P1)).toEqual(expected);
    expect(await fieldKeys(P2)).toEqual(expected);
    expect(await fieldKeys(PLAIN)).toEqual([]);
    expect(await fieldKeys(LOOSE)).toEqual([]);
    // Si cambian las opciones en el código, se actualizan.
    await ds.query(`UPDATE custom_fields SET options = '["x"]'::jsonb WHERE field_key = 'reg_travel'`);
    await ensureProfileFields(ds);
    const [f] = await ds.query(`SELECT options FROM custom_fields WHERE tenant_id = $1 AND field_key = 'reg_travel'`, [P1.id]);
    expect(f.options).toEqual(['Sí', 'No']);
  });

  it('las respuestas de la central llegan a los contactos de las cuentas reclutadoras y viceversa', async () => {
    const master = await mk(ORG, { firstName: 'Ana', documentNumber: '1032456789', phone: '3001112222', customData: { reg_transport: 'Moto', reg_travel: 'Sí' } } as any);
    const local = await mk(P1, { firstName: 'Ana', documentNumber: '1032456789' });
    await drain();
    expect((await get(local.id)).masterRecordId).toBe(master.id);
    expect((await get(local.id)).customData).toMatchObject({ reg_transport: 'Moto', reg_travel: 'Sí' });

    // La persona actualiza su registro en la central: el cambio llega al proyecto.
    await records().update({ id: master.id }, { customData: { ...(await get(master.id)).customData, reg_travel: 'No', reg_rural: 'Sí' } } as any);
    await drain();
    expect((await get(local.id)).customData).toMatchObject({ reg_travel: 'No', reg_rural: 'Sí', reg_transport: 'Moto' });

    // Editado en la cuenta reclutadora: llega a la central.
    await records().update({ id: local.id }, { customData: { ...(await get(local.id)).customData, reg_transport: 'Carro' } } as any);
    await drain();
    expect((await get(master.id)).customData).toMatchObject({ reg_transport: 'Carro' });
  });

  it('los contactos que se crean al invitar a un proyecto llevan el perfil; la tarea diaria completa a los ya ligados', async () => {
    const master = await mk(ORG, { firstName: 'Luis', documentNumber: '99887766', customData: { reg_rural: 'No' } } as any);
    await drain();
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'invited')`, [ORG.id, master.id, P2.id]);
    await net.materializeProject(P2.id);
    const [m] = await ds.query(`SELECT project_record_id FROM project_members WHERE project_tenant_id = $1`, [P2.id]);
    expect((await get(m.project_record_id)).customData).toMatchObject({ reg_rural: 'No' });

    // Un cambio escrito sin pasar por la cola (p. ej. SQL directo) se pone al día con refreshProfiles.
    await ds.query(`SET smarter.contact_sync = 'on'`);
    await ds.query(`UPDATE clients SET custom_data = custom_data || '{"reg_overnight": "Sí"}'::jsonb WHERE id = $1`, [master.id]);
    await ds.query(`RESET smarter.contact_sync`);
    expect(await net.refreshProfiles()).toBe(1);
    expect((await get(m.project_record_id)).customData).toMatchObject({ reg_rural: 'No', reg_overnight: 'Sí' });
    expect(await net.refreshProfiles()).toBe(0);
  });
});
