/**
 * Filtros avanzados y tablero de contactos sobre un PostgreSQL real: cada tipo
 * de columna con cada operador y que tabla y tablero
 * devuelvan lo mismo. Se omite sin base de pruebas (ver reclutamiento/testing/test-db.ts).
 */
import 'reflect-metadata';
// El almacenamiento de medios importa `uuid` (solo ESM), que Jest no carga; aquí no se usa.
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from './record.entity';
import { RecordsService } from './records.service';

type F = { field: string; operator: string; value: string };

(testDbEnabled ? describe : describe.skip)('Filtros de contactos y tablero (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let service: RecordsService;
  const ids: Record<string, string> = {};

  const names = async (filters: F[], tenant = 'a') =>
    (await service.findAll(1, 100, ids[`tenant_${tenant}`], 'name', 'ASC', undefined, undefined, filters)).data.map((r) => r.firstName);

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    service = new RecordsService(ds.getRepository(ClientRecord), null as any, null as any, null as any, null as any, null as any, null as any, ds);
    const mk = async <T>(entity: any, data: Record<string, unknown>): Promise<T> =>
      ds.getRepository(entity).save(ds.getRepository(entity).create(data)) as Promise<T>;
    for (const [t, recruit] of [['a', true], ['b', true], ['c', false]] as const) {
      ids[`tenant_${t}`] = (await mk<Tenant>(Tenant, { name: `Cuenta ${t}`, slug: `cuenta-${t}`, isActive: true, features: { reclutamiento: recruit } })).id;
    }
    const person = async (t: string, data: Record<string, unknown>) => {
      const r = await mk<ClientRecord>(ClientRecord, { tenantId: ids[`tenant_${t}`], ...data });
      ids[String(data.firstName)] = r.id;
      return r;
    };
    await person('a', { firstName: 'Ana', status: 'lead', company: 'Acme', score: 80, optInEmail: true, tags: ['vip', 'bogota'], customData: { estrato: '3', edad: '30', proyecto: 'Café' }, birthDate: '1990-05-10' });
    await person('a', { firstName: 'Beto', status: 'cliente', company: 'Beta SAS', score: 20, optInEmail: false, tags: [], customData: { estrato: '5', edad: 'no sé' } });
    await person('a', { firstName: 'Carla', status: 'lead', score: 50, language: 'en', customData: null });
    const deleted = await person('a', { firstName: 'Borrado', status: 'lead' });
    await ds.getRepository(ClientRecord).update(deleted.id, { deletedAt: new Date() });
    await person('c', { firstName: 'Ceci', status: 'lead' });
  });

  afterAll(async () => {
    await db?.close();
  });

  it('columnas que antes se buscaban en custom_data (empresa, idioma)', async () => {
    expect(await names([{ field: 'company', operator: 'contains', value: 'acm' }])).toEqual(['Ana']);
    expect(await names([{ field: 'language', operator: 'equals', value: 'en' }])).toEqual(['Carla']);
  });

  it('texto sin distinguir mayúsculas, número, sí/no y fecha', async () => {
    expect(await names([{ field: 'status', operator: 'equals', value: 'LEAD' }])).toEqual(['Ana', 'Carla']);
    expect(await names([{ field: 'status', operator: 'not_equals', value: 'lead' }])).toEqual(['Beto']);
    expect(await names([{ field: 'score', operator: 'greater_than', value: '40' }])).toEqual(['Ana', 'Carla']);
    expect(await names([{ field: 'score', operator: 'equals', value: '20' }])).toEqual(['Beto']);
    expect(await names([{ field: 'score', operator: 'is_empty', value: '' }])).toEqual([]);
    expect(await names([{ field: 'optInEmail', operator: 'equals', value: 'no' }])).toEqual(['Beto']);
    expect(await names([{ field: 'birthDate', operator: 'equals', value: '1990-05-10' }])).toEqual(['Ana']);
    expect(await names([{ field: 'birthDate', operator: 'is_not_empty', value: '' }])).toEqual(['Ana']);
  });

  it('etiquetas: contiene, es igual, vacío', async () => {
    expect(await names([{ field: 'tags', operator: 'equals', value: 'vip' }])).toEqual(['Ana']);
    expect(await names([{ field: 'tags', operator: 'contains', value: 'bog' }])).toEqual(['Ana']);
    expect(await names([{ field: 'tags', operator: 'is_empty', value: '' }])).toEqual(['Beto', 'Carla']);
  });

  it('campos personalizados: número dentro de texto sin romper con valores no numéricos', async () => {
    expect(await names([{ field: 'edad', operator: 'greater_than', value: '18' }])).toEqual(['Ana']);
    expect(await names([{ field: 'estrato', operator: 'equals', value: '5' }])).toEqual(['Beto']);
    expect(await names([{ field: 'proyecto', operator: 'is_empty', value: '' }])).toEqual(['Beto', 'Carla']);
  });

  it('rechaza con 400 lo que no se puede evaluar', async () => {
    await expect(names([{ field: 'score', operator: 'greater_than', value: 'mucho' }])).rejects.toMatchObject({ status: 400 });
    await expect(names([{ field: 'status', operator: 'drop', value: '' }])).rejects.toMatchObject({ status: 400 });
    await expect(names([{ field: "x'; --", operator: 'equals', value: '1' }])).rejects.toMatchObject({ status: 400 });
  });

  it('el tablero respeta los filtros y no cuenta contactos eliminados', async () => {
    const t = ids.tenant_a;
    expect(await service.getKanbanCounts(t, 'status')).toEqual({ lead: 2, cliente: 1 });
    const filters = [{ field: 'company', operator: 'is_not_empty', value: '' }];
    expect(await service.getKanbanCounts(t, 'status', undefined, undefined, filters)).toEqual({ lead: 1, cliente: 1 });
    const col = await service.getKanbanColumn(t, 'status', 'lead', undefined, 'name', 'ASC', 1, 20, undefined, undefined, filters);
    expect(col.data.map((r) => r.firstName)).toEqual(['Ana']);
    // Agrupar por idioma usa la columna real.
    expect(await service.getKanbanCounts(t, 'language')).toMatchObject({ en: 1 });
  });
});
