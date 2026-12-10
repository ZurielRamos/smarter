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

describe('acción «Crear contacto»', () => {
  const engine = new ConversationFlowEngine();
  const run = (actions: any[], vars: Record<string, string> = {}) =>
    engine.start(flowWith(actions), vars, async () => null, { hasContact: false });

  it('deja como efecto los campos con las variables resueltas y el flujo sigue', async () => {
    const r = await run(
      [{ type: 'create_contact', contactFields: [
        { field: 'phone', value: '{{tel}}' },
        { field: 'fullName', value: '{{nombre}}' },
        { field: 'city', value: '' },
      ] }],
      { tel: '3001234567', nombre: 'Ana Pérez' },
    );
    expect(r.effects.createContacts).toEqual([{ phone: '3001234567', fullName: 'Ana Pérez' }]);
    expect(r.messages.map((m) => m.text)).toEqual(['Listo']);
  });

  it('funciona aunque la conversación no tenga contacto vinculado', async () => {
    const r = await run([{ type: 'create_contact', contactFields: [{ field: 'phone', value: '3001234567' }] }]);
    expect(r.effects.createContacts).toHaveLength(1);
  });

  it('{{conversation_id}} se resuelve con el id de la conversación', () => {
    expect(engine.interpolate('c/{{conversation_id}}', {}, { conversationId: 'abc-123' })).toBe('c/abc-123');
  });
});
