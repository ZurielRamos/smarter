/**
 * Encuestadores de Survey → contactos de la base central. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest survey-contact-sync
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { SurveySyncService } from './survey-sync.service';
import { normalizeSurveyUser } from './survey-contact-sync';
import { phoneKey } from '../contact-network/contact-network.service';

const suite = testDbEnabled ? describe : describe.skip;

suite('Encuestadores de Survey → contactos (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let sync: SurveySyncService;
  let ORG: Tenant;
  const user = (over: Record<string, unknown> = {}) => ({
    id: 10, nombre: '  Ana   María Gómez ', cedula: '1.032.456.789', email: 'ANA@x.co', telefono: '300 111 2222', telefono_indicativo: '57',
    direccion: 'Calle 1', ciudad: 'Medellín', departamento: 'Antioquia', estado: 1, recomendado: null, modified: '2026-01-01 00:00:00', ...over,
  });
  const contacts = () => ds.getRepository(ClientRecord).find({ where: { tenantId: ORG.id } });

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    await ds.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_clients_tenant_phone ON clients (tenant_id, LOWER(TRIM(phone))) WHERE phone IS NOT NULL AND phone <> ''`);
    sync = new SurveySyncService(ds, { get: () => undefined } as any);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM survey_contact_links');
    await ds.query('DELETE FROM clients');
  });

  it('normaliza nombre, cédula, correo y teléfono', () => {
    expect(normalizeSurveyUser(user())).toMatchObject({ fullName: 'Ana María Gómez', firstName: 'Ana', lastName: 'María Gómez', documentNumber: '1.032.456.789', email: 'ana@x.co', phone: '3001112222', countryCode: '+57' });
    expect(normalizeSurveyUser(user({ telefono: '12', cedula: '' }))).toMatchObject({ phone: null, countryCode: null, documentNumber: null });
    expect(normalizeSurveyUser(user({ telefono: '+57 300 111 2222' }))).toMatchObject({ phone: '3001112222', countryCode: '+57' });
    expect(normalizeSurveyUser(user({ telefono: '573001112222', telefono_indicativo: null }))).toMatchObject({ phone: '3001112222', countryCode: '+57' });
  });
  it('clave de teléfono: indicativo aparte, dentro del número o ausente es el mismo teléfono', () => {
    expect(phoneKey('3001112222', '+57')).toBe('573001112222');
    expect(phoneKey('573001112222', null)).toBe('573001112222');
    expect(phoneKey('300 111 2222', null)).toBe('573001112222');
    expect(phoneKey('+57 300-111-2222', '57')).toBe('573001112222');
    expect(phoneKey('3001112222', '+1')).toBe('13001112222');
    expect(phoneKey('12345', null)).toBeNull();
  });
  it('sin cédula ni correo en común, se liga por teléfono a un contacto sin cédula (aunque tenga el indicativo dentro)', async () => {
    const repo = ds.getRepository(ClientRecord);
    const existing = await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Ana WhatsApp', phone: '573001112222' } as any) as unknown as ClientRecord);
    expect(await sync.contacts.applyInbound(ORG.id, user())).toBe('linked');
    const all = await contacts();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: existing.id, documentNumber: '1.032.456.789', fullName: 'Ana María Gómez' });
  });

  it('crea el contacto con los datos de Survey y no lo reescribe si nada cambió', async () => {
    expect(await sync.contacts.applyInbound(ORG.id, user())).toBe('created');
    const [c] = await contacts();
    expect(c).toMatchObject({ fullName: 'Ana María Gómez', documentType: 'CC', documentNumber: '1.032.456.789', phone: '3001112222', city: 'Medellín', region: 'Antioquia' });
    expect(c.customData).toMatchObject({ survey: { userId: 10, estado: 1, estadoLabel: 'Activo' } });
    expect(await sync.contacts.applyInbound(ORG.id, user())).toBe('echo');
  });

  it('se liga por cédula a un contacto que ya existía, y un cambio en Survey lo actualiza sin borrar lo que Survey no tiene', async () => {
    const repo = ds.getRepository(ClientRecord);
    const existing = await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Ana', documentNumber: '1032456789', jobTitle: 'Supervisora', birthDate: '1990-01-01' } as any) as unknown as ClientRecord);
    expect(await sync.contacts.applyInbound(ORG.id, user({ direccion: null }))).toBe('linked');
    expect(await sync.contacts.applyInbound(ORG.id, user({ email: 'nuevo@x.co', direccion: null }))).toBe('updated');
    const all = await contacts();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: existing.id, email: 'nuevo@x.co', jobTitle: 'Supervisora' });
  });

  it('dos usuarios de Survey con la misma cédula son el mismo contacto; sin cédula se empareja por correo', async () => {
    await sync.contacts.applyInbound(ORG.id, user({ id: 1 }));
    await sync.contacts.applyInbound(ORG.id, user({ id: 2, email: 'otro@x.co' }));
    await sync.contacts.applyInbound(ORG.id, user({ id: 3, cedula: null, email: 'sincedula@x.co', telefono: null }));
    await sync.contacts.applyInbound(ORG.id, user({ id: 4, cedula: null, email: 'SINCEDULA@x.co', nombre: 'Otro nombre', telefono: null }));
    expect(await contacts()).toHaveLength(2);
    const [{ n }] = await ds.query('SELECT count(*)::int AS n FROM survey_contact_links');
    expect(n).toBe(4);
  });

  it('si el teléfono ya es de otro contacto con otra cédula, se crea sin teléfono', async () => {
    const repo = ds.getRepository(ClientRecord);
    await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Otra', documentNumber: '999888777', phone: '3001112222' } as any));
    expect(await sync.contacts.applyInbound(ORG.id, user())).toBe('created');
    const ana = (await contacts()).find((c) => c.documentNumber === '1.032.456.789');
    expect(ana).toMatchObject({ phone: null, city: 'Medellín' });
  });

  it('en paralelo, la misma cédula no crea dos contactos', async () => {
    await Promise.all([1, 2, 3, 4, 5].map((id) => sync.contacts.applyInbound(ORG.id, user({ id, email: `p${id}@x.co`, telefono: null }))));
    expect(await contacts()).toHaveLength(1);
  });

  it('por lotes: crea, liga por cédula, correo y teléfono, une repetidos, evita teléfonos de otra persona y no reescribe lo igual', async () => {
    const repo = ds.getRepository(ClientRecord);
    const existing = await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Ya estaba', documentNumber: '555666777', jobTitle: 'Supervisora' } as any) as unknown as ClientRecord);
    await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Dueña del teléfono', documentNumber: '111222333', phone: '3009990000' } as any));
    const byPhone = await repo.save(repo.create({ tenantId: ORG.id, firstName: 'Solo teléfono', phone: '+57 310 000 0001' } as any) as unknown as ClientRecord);
    const page = [
      user({ id: 1 }),
      user({ id: 2, email: 'otro@x.co', telefono: null }), // misma cédula que 1
      user({ id: 3, cedula: '555.666.777', nombre: 'Luis Pérez', email: 'luis@x.co', telefono: null }), // ya existía
      user({ id: 4, cedula: null, email: 'sincedula@x.co', telefono: null }),
      user({ id: 5, cedula: null, email: 'SINCEDULA@x.co', telefono: null }), // mismo correo que 4
      user({ id: 6, cedula: '444555666', nombre: 'Por Teléfono', email: 'tel@x.co', telefono: '3100000001' }), // teléfono de «Solo teléfono»
      user({ id: 7, cedula: '777888999', nombre: 'Otra Persona', email: 'otra@x.co', telefono: '3009990000' }), // teléfono de otra cédula
    ];
    const r = await sync.contacts.applyBatch(ORG.id, page);
    expect(r).toMatchObject({ created: 3, updated: 2 });
    const all = await contacts();
    expect(all).toHaveLength(6);
    expect(all.find((c) => c.id === byPhone.id)).toMatchObject({ documentNumber: '444555666', fullName: 'Por Teléfono' });
    expect(all.find((c) => c.id === existing.id)).toMatchObject({ fullName: 'Luis Pérez', jobTitle: 'Supervisora' });
    expect(all.find((c) => c.documentNumber === '777888999')).toMatchObject({ phone: null });
    const [{ n }] = await ds.query('SELECT count(*)::int AS n FROM survey_contact_links');
    expect(n).toBe(7);
    expect(Number((await ds.query('SELECT count(*)::int AS n FROM contact_sync_queue'))[0]?.n ?? 0)).toBe(0);
    const again = await sync.contacts.applyBatch(ORG.id, page);
    expect(again).toMatchObject({ created: 0, updated: 0, skipped: 7 });
    expect(await contacts()).toHaveLength(6);
  });
});
