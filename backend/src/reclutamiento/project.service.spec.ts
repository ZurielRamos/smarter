// El almacenamiento de medios importa `uuid` (solo ESM), que Jest no carga; aquí se reemplaza por un doble.
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { BadRequestException } from '@nestjs/common';
import { ProjectService } from './project.service';

function setup(existing: any = null) {
  const saved: any[] = [];
  const repo: any = {
    findOne: jest.fn(async () => existing),
    create: jest.fn((x: any) => ({ ...x })),
    save: jest.fn(async (x: any) => {
      saved.push(x);
      existing = x;
      return x;
    }),
  };
  const ORG = '11111111-1111-4111-8111-111111111111';
  const NOT_ORG = '22222222-2222-4222-8222-222222222222';
  const tenants: any = {
    findOne: jest.fn(async ({ where }: any) =>
      where.id === ORG ? { id: ORG, name: 'Org', isOrganization: true } : where.id === NOT_ORG ? { id: NOT_ORG, name: 'Otra', isOrganization: false } : null,
    ),
  };
  const media: any = { isOwnUrl: jest.fn(() => true), deleteByUrl: jest.fn(async () => undefined) };
  repo.createQueryBuilder = () => ({
    insert: () => ({ values: (v: any) => ({ orIgnore: () => ({ execute: async () => { existing = existing ?? { ...v, faq: [], landing: null }; } }) }) }),
  });
  repo.findOneOrFail = jest.fn(async () => existing);
  const orgs: any = { findOne: jest.fn(async () => null), find: jest.fn(async () => []) };
  return { service: new ProjectService(repo, tenants, orgs, media), repo, saved, media, ORG, NOT_ORG };
}

describe('ProjectService.save', () => {
  it('crea el proyecto con nombre, descripción e id survey', async () => {
    const { service, saved } = setup();
    await service.save('t1', { name: '  Café  ', description: ' Estudio ', surveyId: '123' }, false);
    expect(saved[0]).toMatchObject({ tenantId: 't1', name: 'Café', description: 'Estudio', surveyId: 123 });
  });

  it('acepta id survey vacío o null como sin valor', async () => {
    const { service, saved } = setup();
    await service.save('t1', { name: 'A', surveyId: '' }, false);
    await service.save('t1', { name: 'A', surveyId: null }, false);
    expect(saved.map((s) => s.surveyId)).toEqual([null, null]);
  });

  it.each(['abc', '12.5', '-3', 9999999999, 1.5])('rechaza id survey inválido (%p)', async (surveyId) => {
    const { service } = setup();
    await expect(service.save('t1', { name: 'A', surveyId }, false)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exige nombre', async () => {
    const { service } = setup();
    await expect(service.save('t1', { name: '   ' }, false)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('solo un superadmin cambia la organización', async () => {
    const a = setup();
    await expect(a.service.save('t1', { name: 'A', organizationTenantId: a.ORG }, false)).rejects.toBeInstanceOf(BadRequestException);
    expect(a.saved).toHaveLength(0);

    const b = setup();
    await b.service.save('t1', { name: 'A', organizationTenantId: b.ORG }, true);
    expect(b.saved[0].organizationTenantId).toBe(b.ORG);
  });

  it('la organización debe existir, ser organización y no ser la propia cuenta', async () => {
    const { service, NOT_ORG } = setup();
    await expect(service.save('t1', { name: 'A', organizationTenantId: NOT_ORG }, true)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save('t1', { name: 'A', organizationTenantId: '33333333-3333-4333-8333-333333333333' }, true)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save('t1', { name: 'A', organizationTenantId: 'no-uuid' }, true)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save('22222222-2222-4222-8222-222222222222', { name: 'A', organizationTenantId: NOT_ORG }, true)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sin organizationTenantId no la toca; vacío la quita', async () => {
    const { service, saved, ORG } = setup();
    await service.save('t1', { name: 'A', organizationTenantId: ORG }, true);
    await service.save('t1', { name: 'B' }, true);
    expect(saved[1].organizationTenantId).toBe(ORG);
    await service.save('t1', { name: 'C', organizationTenantId: '' }, true);
    expect(saved[2].organizationTenantId).toBeNull();
  });
});

describe('preguntas frecuentes', () => {
  it('guarda la lista en orden y crea el proyecto si no existía', async () => {
    const { service, saved } = setup();
    const out = await service.saveFaq('t1', { items: [{ question: ' ¿Cuánto? ', answer: ' Nada ' }, { question: 'B', answer: 'b' }] });
    expect(out.items.map((i) => i.question)).toEqual(['¿Cuánto?', 'B']);
    expect(saved[0]).toMatchObject({ tenantId: 't1', faq: out.items });
  });

  it('rechaza lo que no es una lista, preguntas vacías y listas largas', async () => {
    const { service } = setup();
    await expect(service.saveFaq('t1', { items: 'x' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveFaq('t1', { items: [{ question: '', answer: 'a' }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveFaq('t1', { items: [{ question: 'a', answer: '' }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveFaq('t1', { items: Array.from({ length: 31 }, () => ({ question: 'a', answer: 'b' })) })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sin proyecto guardado devuelve una lista vacía', async () => {
    expect(await setup().service.getFaq('t1')).toEqual({ items: [] });
  });
});

describe('landing', () => {
  it('sin guardar devuelve la landing por defecto, con las preguntas fuera de ella', async () => {
    const landing = await setup().service.getLanding('t1');
    expect(landing.content.hero.title).toContain('{{proyecto}}');
    expect(landing.content.faq).toEqual({ title: 'Preguntas frecuentes' });
    expect(landing.sections.find((s) => s.id === 'faq')?.enabled).toBe(true);
  });

  it('guarda, normaliza y rechaza valores inválidos', async () => {
    const { service, saved } = setup();
    const base = await service.getLanding('t1');
    const out = await service.saveLanding('t1', { ...base, brand: { ...base.brand, primaryColor: '#ABCDEF' } });
    expect(out.brand.primaryColor).toBe('#abcdef');
    expect(saved[0].landing.brand.primaryColor).toBe('#abcdef');
    await expect(service.saveLanding('t1', { ...base, brand: { ...base.brand, primaryColor: 'rojo' } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.saveLanding('t1', { ...base, content: { ...base.content, footer: { ...base.content.footer, links: [{ label: 'x', url: 'javascript:alert(1)' }] } } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('solo acepta imágenes subidas desde el editor', async () => {
    const { service, media } = setup();
    media.isOwnUrl.mockReturnValue(false);
    const base = await service.getLanding('t1');
    await expect(service.saveLanding('t1', { ...base, brand: { ...base.brand, logoUrl: 'https://evil.test/x.png' } })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('borra del almacenamiento la imagen que se quita', async () => {
    const { service, media } = setup();
    const base = await service.getLanding('t1');
    await service.saveLanding('t1', { ...base, brand: { ...base.brand, logoUrl: 'https://cdn.test/a.webp' } });
    await service.saveLanding('t1', { ...base, brand: { ...base.brand, logoUrl: '' } });
    expect(media.deleteByUrl).toHaveBeenCalledWith('https://cdn.test/a.webp');
  });
});
