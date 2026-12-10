import 'reflect-metadata';
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class {} }));
import { ConversationFlowsService } from './conversation-flows.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const SRC = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

function setup(names: string[] = []) {
  const src: any = {
    id: SRC,
    tenantId: TENANT,
    name: 'invitacion_modelo',
    description: 'Invita a los registrados',
    status: 'active',
    runCount: 19,
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      { id: 'a', type: 'start_flow', position: { x: 1, y: 1 }, data: { targetFlowId: SRC } },
      { id: 'b', type: 'start_flow', position: { x: 2, y: 2 }, data: { targetFlowId: OTHER } },
      { id: 'h', type: 'http_request', position: { x: 3, y: 3 }, data: { http: { headers: [{ name: 'Authorization', value: 'Bearer secreto' }] } } },
    ],
    edges: [{ id: 'e1', source: 'start', target: 'a' }],
    triggers: { version: 2, inboxIds: [], items: [{ id: 'kw', type: 'keyword', keywords: ['hola'], matchType: 'exact' }] },
  };
  const flowRepo: any = {
    findOne: jest.fn(async ({ where }: any) => (where.id === SRC && where.tenantId === TENANT ? JSON.parse(JSON.stringify(src)) : null)),
    find: jest.fn(async () => names.map((name) => ({ name }))),
    create: jest.fn((x: any) => x),
    save: jest.fn(async (x: any) => x),
  };
  const service = new ConversationFlowsService(flowRepo, {} as any, {} as any, {} as any, {} as any, {} as any);
  return { service, flowRepo, src };
}

describe('duplicar un flujo', () => {
  it('queda en borrador, sin inicios y con otro id', async () => {
    const { service, flowRepo } = setup();
    const copy = await service.duplicate(SRC, TENANT);
    expect(copy.id).not.toBe(SRC);
    expect(copy).toMatchObject({ status: 'draft', runCount: 0, tenantId: TENANT, name: 'invitacion_modelo (copia)', description: 'Invita a los registrados' });
    expect(flowRepo.save).toHaveBeenCalledTimes(1);
  });

  it('copia nodos, conexiones y disparadores; un flujo que se llamaba a sí mismo ahora llama a la copia', async () => {
    const { service } = setup();
    const copy = await service.duplicate(SRC, TENANT);
    expect(copy.nodes.map((n) => n.id)).toEqual(['start', 'a', 'b', 'h']);
    expect(copy.edges).toEqual([{ id: 'e1', source: 'start', target: 'a' }]);
    expect(JSON.stringify(copy.triggers)).toContain('hola');
    expect((copy.nodes[1].data as any).targetFlowId).toBe(copy.id);
    expect((copy.nodes[2].data as any).targetFlowId).toBe(OTHER);
  });

  it('conserva los valores sensibles de las peticiones (no copia la versión enmascarada)', async () => {
    const { service } = setup();
    const copy = await service.duplicate(SRC, TENANT);
    expect((copy.nodes[3].data as any).http.headers[0].value).toBe('Bearer secreto');
  });

  it('el nombre de la copia no se repite', async () => {
    const { service } = setup(['invitacion_modelo', 'invitacion_modelo (copia)', 'invitacion_modelo (copia 2)']);
    expect((await service.duplicate(SRC, TENANT)).name).toBe('invitacion_modelo (copia 3)');
  });

  it('no duplica flujos de otra cuenta', async () => {
    const { service } = setup();
    await expect(service.duplicate(SRC, '44444444-4444-4444-8444-444444444444')).rejects.toThrow('Flujo no encontrado');
  });
});
