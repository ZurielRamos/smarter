import 'reflect-metadata';
import { ConversationFlowEngine } from './conversation-flow.engine';
import { ConversationFlow } from './conversation-flow.entity';
const flowWith = (actions: any[]): ConversationFlow =>
  ({
    id: 'f1',
    tenantId: 't1',
    name: 'Validación',
    status: 'active',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      { id: 'act', type: 'action', position: { x: 0, y: 0 }, data: { actions } },
      { id: 'msg', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Gracias' } },
    ],
    edges: [
      { id: 'e1', source: 'start', sourceHandle: 'next', target: 'act' },
      { id: 'e2', source: 'act', sourceHandle: 'next', target: 'msg' },
    ],
  }) as unknown as ConversationFlow;
describe('acciones de validación telefónica', () => {
  const engine = new ConversationFlowEngine();
  const run = (actions: any[], vars: Record<string, string>) => engine.start(flowWith(actions), vars, async () => null, { hasContact: true } as any);
  it('dejan el resultado y las respuestas como efecto, con la validación de la conversación', async () => {
    const r = await run(
      [
        { type: 'validation_answer', variable: 'edad', value: '{{edad}}' },
        { type: 'validation_result', validationResult: 'confirmada', value: 'Confirmó {{encuestado_nombre}}' },
      ],
      { validacion_id: 'v1', edad: '30', encuestado_nombre: 'Ana' },
    );
    expect(r.effects.validations).toEqual([
      { validationId: 'v1', kind: 'answer', key: 'edad', value: '30' },
      { validationId: 'v1', kind: 'result', key: 'confirmada', value: 'Confirmó Ana' },
    ]);
    expect(r.messages.map((m) => m.text)).toEqual(['Gracias']);
  });
  it('sin validación en la conversación no hacen nada', async () => {
    const r = await run([{ type: 'validation_result', validationResult: 'confirmada' }], {});
    expect(r.effects.validations ?? []).toEqual([]);
  });
});
