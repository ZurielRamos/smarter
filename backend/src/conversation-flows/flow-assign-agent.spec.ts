import 'reflect-metadata';
import { ConversationFlowEngine } from './conversation-flow.engine';
import { ConversationFlow } from './conversation-flow.entity';

const flowWith = (actions: any[]): ConversationFlow =>
  ({
    id: 'f1',
    tenantId: 't1',
    name: 'Prueba',
    status: 'active',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      { id: 'act', type: 'action', position: { x: 0, y: 0 }, data: { actions } },
      { id: 'msg', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Listo' } },
    ],
    edges: [
      { id: 'e1', source: 'start', sourceHandle: 'next', target: 'act' },
      { id: 'e2', source: 'act', sourceHandle: 'next', target: 'msg' },
    ],
  }) as unknown as ConversationFlow;

describe('acción «Asignar agente»', () => {
  const engine = new ConversationFlowEngine();
  const run = (actions: any[], ctx: any = { hasContact: true }) => engine.start(flowWith(actions), {}, async () => null, ctx);

  it('deja el agente como efecto y el flujo sigue', async () => {
    const r = await run([{ type: 'assign_agent', agentId: 'u1' }]);
    expect(r.effects.assignAgent).toEqual({ agentId: 'u1', flowId: 'f1', flowName: 'Prueba' });
    expect(r.messages.map((m) => m.text)).toEqual(['Listo']);
  });

  it('con varias, gana la última', async () => {
    const r = await run([{ type: 'assign_agent', agentId: 'u1' }, { type: 'assign_agent', agentId: 'u2' }]);
    expect(r.effects.assignAgent?.agentId).toBe('u2');
  });

  it('sin agente o sin contacto vinculado no hace nada', async () => {
    expect((await run([{ type: 'assign_agent', agentId: '' }])).effects.assignAgent).toBeUndefined();
    expect((await run([{ type: 'assign_agent', agentId: 'u1' }], { hasContact: false })).effects.assignAgent).toBeUndefined();
  });
});
