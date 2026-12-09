/**
 * Red de contactos sobre PostgreSQL real (trigger incluido). Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest contact-network
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ContactNetworkService, documentKey } from './contact-network.service';

const suite = testDbEnabled ? describe : describe.skip;

suite('Red de contactos (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let ORG: Tenant;
  let P1: Tenant;
  let P2: Tenant;
  let LOOSE: Tenant; // cuenta sin organización

  const records = () => ds.getRepository(ClientRecord);
  const mk = (tenant: Tenant, data: Partial<ClientRecord>) => records().save(records().create({ tenantId: tenant.id, ...data } as any) as unknown as ClientRecord);
  const drain = async () => {
    for (let i = 0; i < 10 && (await net.processQueue()) > 0; i++);
  };
  const get = (id: string) => records().findOneByOrFail({ id });
  const queued = async () => Number((await ds.query('SELECT count(*)::int AS n FROM contact_sync_queue'))[0].n);
  const members = () => ds.query('SELECT * FROM project_members ORDER BY joined_at');

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any);
    await net.installTrigger();
    await ds.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_clients_tenant_phone ON clients (tenant_id, LOWER(TRIM(phone))) WHERE phone IS NOT NULL AND phone <> ''`);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true } as any) as unknown as Tenant);
    P1 = await t.save(t.create({ name: 'Pork Frescas', slug: 'p1' } as any) as unknown as Tenant);
    P2 = await t.save(t.create({ name: 'Pork Procesados', slug: 'p2' } as any) as unknown as Tenant);
    LOOSE = await t.save(t.create({ name: 'Suelta', slug: 'loose' } as any) as unknown as Tenant);
    const p = ds.getRepository(RecruitmentProject);
    await p.insert([
      { tenantId: P1.id, name: 'P1', organizationTenantId: ORG.id },
      { tenantId: P2.id, name: 'P2', organizationTenantId: ORG.id },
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

  it('los encuestados de la validación telefónica nunca van a la base central ni se ligan con una persona de la red', async () => {
    const resp = await mk(P1, { firstName: 'Encuestado', documentNumber: '555', phone: '3009990000', customData: { validacion_encuestado: true, estado_proyecto: 'Encuestado (validación)' } } as any);
    expect(await queued()).toBe(0);
    await ds.query(`UPDATE clients SET email = 'e@x.co' WHERE id = $1`, [resp.id]);
    expect(await queued()).toBe(0);
    expect((await get(resp.id)).customData).toMatchObject({ estado_proyecto: 'Encuestado (validación)' }); // no queda «Invitado»
    // Una persona de la red con la misma cédula y teléfono llega al proyecto: no se liga al encuestado.
    const master = await mk(ORG, { firstName: 'Persona', documentNumber: '555', phone: '3009990000' });
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'invited')`, [ORG.id, master.id, P1.id]);
    await net.materializeProject(P1.id);
    const [m] = await members();
    expect(m.project_record_id).toBeTruthy();
    expect(m.project_record_id).not.toBe(resp.id);
    expect((await get(resp.id)).masterRecordId).toBeNull();
  });
  it('normaliza la cédula', () => {
    expect(documentKey(' 1.032.456-789 ')).toBe('1032456789');
    expect(documentKey('ab-12')).toBe('AB12');
    expect(documentKey('')).toBeNull();
  });

  it('un contacto con cédula en un proyecto crea la persona en la base central y su membresía', async () => {
    const local = await mk(P1, { firstName: 'Ana', lastName: 'Gómez', documentType: 'CC', documentNumber: '1032456789', phone: '3001112222', email: 'ana@x.co' });
    expect(await queued()).toBe(1);
    await drain();
    const linked = await get(local.id);
    expect(linked.masterRecordId).toBeTruthy();
    const master = await get(linked.masterRecordId!);
    expect(master).toMatchObject({ tenantId: ORG.id, firstName: 'Ana', documentNumber: '1032456789', phone: '3001112222', email: 'ana@x.co' });
    const [m] = await members();
    expect(m).toMatchObject({ organization_tenant_id: ORG.id, master_record_id: master.id, project_tenant_id: P1.id, project_record_id: local.id, status: 'invited' }); // fuera de Survey: invitado
    expect(await queued()).toBe(0); // las escrituras propias no se vuelven a encolar
  });

  it('la misma cédula en otro proyecto (con otro formato) se liga a la misma persona y completa sus datos', async () => {
    const a = await mk(P1, { firstName: 'Ana', documentNumber: '1032456789', phone: '3001112222' });
    await drain();
    const b = await mk(P2, { firstName: 'Ana', documentNumber: '1.032.456.789', city: 'Medellín' });
    await drain();
    const [la, lb] = [await get(a.id), await get(b.id)];
    expect(la.masterRecordId).toBe(lb.masterRecordId);
    expect(await records().count({ where: { tenantId: ORG.id } })).toBe(1);
    const master = await get(la.masterRecordId!);
    expect(master.city).toBe('Medellín');
    // La ciudad llegó también al proyecto 1; el teléfono, al proyecto 2.
    expect((await get(a.id)).city).toBe('Medellín');
    expect((await get(b.id)).phone).toBe('3001112222');
    expect(await members()).toHaveLength(2);
  });

  it('editar en un proyecto actualiza la base central y el otro proyecto; editar la central actualiza ambos', async () => {
    const a = await mk(P1, { firstName: 'Ana', documentNumber: '1032456789' });
    const b = await mk(P2, { firstName: 'Ana', documentNumber: '1032456789' });
    await drain();
    await records().update({ id: a.id }, { email: 'nuevo@x.co' });
    await drain();
    expect((await get(b.id)).email).toBe('nuevo@x.co');
    const masterId = (await get(a.id)).masterRecordId!;
    expect((await get(masterId)).email).toBe('nuevo@x.co');
    await records().update({ id: masterId }, { address: 'Calle 1 # 2-3' });
    await drain();
    expect((await get(a.id)).address).toBe('Calle 1 # 2-3');
    expect((await get(b.id)).address).toBe('Calle 1 # 2-3');
    expect(await queued()).toBe(0);
  });

  it('si el teléfono ya es de otro contacto en la cuenta destino, copia lo demás', async () => {
    await mk(P2, { firstName: 'Otra persona', phone: '3009998888' });
    const a = await mk(P1, { firstName: 'Ana', documentNumber: '1032456789' });
    const b = await mk(P2, { firstName: 'Ana', documentNumber: '1032456789' });
    await drain();
    await records().update({ id: a.id }, { phone: '3009998888', city: 'Cali' });
    await drain();
    const lb = await get(b.id);
    expect(lb.city).toBe('Cali');
    expect(lb.phone).toBeNull();
  });

  it('sin cédula o en una cuenta sin organización no se liga nada', async () => {
    const noDoc = await mk(P1, { firstName: 'Sin cédula', phone: '3001110000' });
    await mk(LOOSE, { firstName: 'Suelto', documentNumber: '999888777' });
    expect(await queued()).toBe(1);
    await drain();
    expect((await get(noDoc.id)).masterRecordId).toBeNull();
    expect(await records().count({ where: { tenantId: ORG.id } })).toBe(0);
  });

  it('la fusión inicial liga lo que ya existía y reporta duplicados y contactos sin cédula', async () => {
    // Datos previos al trigger: se simulan escribiendo con la sesión marcada.
    await ds.transaction(async (em) => {
      await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
      await em.query(
        `INSERT INTO clients (tenant_id, first_name, document_number) VALUES ($1, 'Ana', '1032456789'), ($1, 'Ana bis', '1032456789'), ($1, 'Sin doc', NULL), ($2, 'Luis', '80123456')`,
        [P1.id, P2.id],
      );
    });
    expect(await queued()).toBe(0);
    const report = net.startMerge(ORG.id);
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (report.status !== 'running') {
          clearInterval(t);
          resolve();
        }
      }, 20);
    });
    expect(report).toMatchObject({ status: 'done', projects: 2, contacts: 3, linked: 3, mastersCreated: 2, withoutDocument: 1 });
    expect(report.duplicates).toHaveLength(1);
    expect(await records().count({ where: { tenantId: ORG.id } })).toBe(2);
    expect(await members()).toHaveLength(2);
  });

  it('la organización ve todos los proyectos de la persona; un proyecto solo el suyo', async () => {
    const a = await mk(P1, { firstName: 'Ana', documentNumber: '1032456789' });
    await mk(P2, { firstName: 'Ana', documentNumber: '1032456789' });
    await drain();
    const masterId = (await get(a.id)).masterRecordId!;
    const fromOrg = await net.recordNetwork(ORG.id, masterId);
    expect(fromOrg!.memberships.map((m: any) => m.projectName).sort()).toEqual(['Pork Frescas', 'Pork Procesados']);
    const fromProject = await net.recordNetwork(P1.id, a.id);
    expect(fromProject!.memberships.map((m: any) => m.projectName)).toEqual(['Pork Frescas']);
    expect(fromProject!.master).toMatchObject({ id: masterId, organization: { name: 'Research Central' } });
    expect(await net.recordNetwork(P2.id, a.id)).toBeNull(); // no es de esa cuenta

    const report = await net.people(ORG.id, {});
    expect(report.total).toBe(1);
    expect(report.people[0].projects).toHaveLength(2);
    expect(report.projects.map((p: any) => [p.projectName, p.people])).toEqual([
      ['Pork Frescas', 1],
      ['Pork Procesados', 1],
    ]);
    expect((await net.people(ORG.id, { q: '1032' })).total).toBe(1);
    expect((await net.people(ORG.id, { projectTenantId: P2.id })).total).toBe(1);
  });
  describe('al ligar', () => {
    it('prima el nombre de la central y lo demás del contacto sube a la central', async () => {
      const master = await mk(ORG, { firstName: 'Ana', lastName: 'Gómez', fullName: 'Ana Gómez', documentNumber: '1032' } as any);
      const local = await mk(P1, { firstName: 'Anita', lastName: null, fullName: 'Anita WA', documentNumber: '1.032', email: 'ana@x.co' } as any);
      await drain();
      expect(await get(local.id)).toMatchObject({ masterRecordId: master.id, firstName: 'Ana', lastName: 'Gómez', fullName: 'Ana Gómez', email: 'ana@x.co' });
      expect(await get(master.id)).toMatchObject({ fullName: 'Ana Gómez', email: 'ana@x.co' });
    });
    it('después de ligado, un cambio de nombre en el proyecto sí sube a la central', async () => {
      const master = await mk(ORG, { firstName: 'Ana', fullName: 'Ana Gómez', documentNumber: '1032' } as any);
      const local = await mk(P1, { firstName: 'Anita', documentNumber: '1032' } as any);
      await drain();
      await records().update({ id: local.id }, { fullName: 'Ana María Gómez' } as any);
      await drain();
      expect(await get(master.id)).toMatchObject({ fullName: 'Ana María Gómez' });
    });
    it('sin cédula, se liga por teléfono a la persona central y toma su nombre y cédula', async () => {
      const master = await mk(ORG, { firstName: 'Luis', fullName: 'Luis Pérez', documentNumber: '2044', phone: '3005556666', countryCode: '+57' } as any);
      const lead = await mk(P1, { firstName: 'Lucho', fullName: 'Lucho 🙂', phone: '573005556666' } as any);
      await drain();
      expect(await get(lead.id)).toMatchObject({ masterRecordId: master.id, fullName: 'Luis Pérez', firstName: 'Luis', documentNumber: '2044' });
      expect(await get(master.id)).toMatchObject({ fullName: 'Luis Pérez' });
      expect((await members()).filter((m: any) => m.project_tenant_id === P1.id)).toHaveLength(1);
    });
    it('sin cédula, se liga por correo (sin importar mayúsculas) y toma su nombre y cédula', async () => {
      const master = await mk(ORG, { firstName: 'Marta', fullName: 'Marta Ríos', documentNumber: '3055', email: 'marta.rios@correo.co' } as any);
      const lead = await mk(P1, { firstName: 'Mar', email: '  Marta.Rios@Correo.co ' } as any);
      await drain();
      expect(await get(lead.id)).toMatchObject({ masterRecordId: master.id, fullName: 'Marta Ríos', documentNumber: '3055' });
      expect((await members()).filter((m: any) => m.project_tenant_id === P1.id)).toHaveLength(1);
    });
    it('con correo y sin cédula crea la persona central; el mismo correo en otro proyecto es la misma persona', async () => {
      const a = await mk(P1, { firstName: 'Esperanza', email: 'esperanza@correo.co' } as any);
      await drain();
      const masterId = (await get(a.id)).masterRecordId;
      expect(masterId).toBeTruthy();
      expect(await get(masterId!)).toMatchObject({ tenantId: ORG.id, email: 'esperanza@correo.co' });
      const b = await mk(P2, { firstName: 'Espe', email: 'ESPERANZA@correo.co' } as any);
      await drain();
      expect((await get(b.id)).masterRecordId).toBe(masterId);
      expect(await records().count({ where: { tenantId: ORG.id } })).toBe(1);
    });
    it('no se liga por correo a una persona central con otra cédula', async () => {
      const other = await mk(ORG, { firstName: 'Otro', documentNumber: '7777', email: 'compartido@correo.co' } as any);
      const local = await mk(P1, { firstName: 'Yo', documentNumber: '8888', email: 'compartido@correo.co' } as any);
      await drain();
      const m = (await get(local.id)).masterRecordId!;
      expect(m).not.toBe(other.id);
      expect(await get(m)).toMatchObject({ documentNumber: '8888' });
    });
    it('no se liga por teléfono a una persona central con otra cédula, y sin cédula no crea personas', async () => {
      await mk(ORG, { firstName: 'Luis', documentNumber: '2044', phone: '3005556666' } as any);
      const other = await mk(P1, { firstName: 'Otra', documentNumber: '9999', phone: '3005556666' } as any);
      const lead = await mk(P2, { firstName: 'Sin nada', phone: '3110000000' } as any);
      await drain();
      const o = await get(other.id);
      const masterOfOther = await get(o.masterRecordId!);
      expect(masterOfOther).toMatchObject({ documentNumber: '9999' });
      expect((await get(lead.id)).masterRecordId).toBeNull();
    });
  });
});
