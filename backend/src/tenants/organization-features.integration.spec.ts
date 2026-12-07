/**
 * Las cuentas organización siempre tienen el módulo Empresas. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest organization-features
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from './tenant.entity';
import { TenantsService } from './tenants.service';
import { UserTenant } from '../users/user-tenant.entity';
import { CustomField } from '../records/custom-field.entity';
import { ConversionEvent } from '../conversions/conversion-event.entity';

const suite = testDbEnabled ? describe : describe.skip;

suite('Cuentas organización y módulo Empresas (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let svc: TenantsService;
  const repo = () => ds.getRepository(Tenant);
  const rejects = async (p: Promise<unknown>): Promise<any> => {
    try {
      await p;
      return null;
    } catch (e) {
      return e;
    }
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    svc = new TenantsService(repo(), ds.getRepository(UserTenant), ds.getRepository(CustomField), ds.getRepository(ConversionEvent));
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM tenants');
  });

  it('crear una cuenta organización activa Empresas', async () => {
    const t = await svc.create({ name: 'Org', slug: 'org', isOrganization: true } as any, null);
    expect(t.features?.companies).toBe(true);
    const normal = await svc.create({ name: 'Normal', slug: 'normal' } as any, null);
    expect(normal.features?.companies).toBeUndefined();
  });

  it('marcar una cuenta como organización activa Empresas y conserva los demás flags', async () => {
    const t = await svc.create({ name: 'A', slug: 'a' } as any, null);
    await svc.update(t.id, { features: { cursos: true } as any });
    const updated = await svc.update(t.id, { isOrganization: true });
    expect(updated.features).toMatchObject({ companies: true, cursos: true });
  });

  it('no deja apagar Empresas en una organización, ni al quitar y poner la marca a la vez', async () => {
    const t = await svc.create({ name: 'Org', slug: 'org', isOrganization: true } as any, null);
    const e = await rejects(svc.update(t.id, { features: { companies: false } as any }));
    expect(e?.message).toContain('Empresas');
    expect((await repo().findOneByOrFail({ id: t.id })).features?.companies).toBe(true);
    const e2 = await rejects(svc.update(t.id, { isOrganization: true, features: { companies: false } as any }));
    expect(e2).not.toBeNull();
  });

  it('al dejar de ser organización Empresas sigue activo y ya se puede apagar', async () => {
    const t = await svc.create({ name: 'Org', slug: 'org', isOrganization: true } as any, null);
    const off = await svc.update(t.id, { isOrganization: false });
    expect(off.features?.companies).toBe(true);
    const updated = await svc.update(t.id, { features: { companies: false } as any });
    expect(updated.features?.companies).toBe(false);
  });

  it('al arrancar corrige las organizaciones existentes sin Empresas', async () => {
    await repo().insert([
      { name: 'Vieja', slug: 'vieja', isOrganization: true, features: null },
      { name: 'Apagada', slug: 'apagada', isOrganization: true, features: { companies: false, cursos: true } },
      { name: 'Normal', slug: 'normal2', isOrganization: false, features: null },
    ] as any);
    await svc.onModuleInit();
    const bySlug = async (slug: string) => (await repo().findOneByOrFail({ slug })).features;
    expect(await bySlug('vieja')).toEqual({ companies: true });
    expect(await bySlug('apagada')).toEqual({ companies: true, cursos: true });
    expect(await bySlug('normal2')).toBeNull();
    await svc.onModuleInit(); // idempotente
    expect(await bySlug('apagada')).toEqual({ companies: true, cursos: true });
  });
});
