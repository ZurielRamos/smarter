import 'reflect-metadata';
import { ConversationFlowEngine } from './conversation-flow.engine';
import { ConversationFlow } from './conversation-flow.entity';

const flow = {
  id: 'f1',
  tenantId: 't1',
  name: 'Prueba',
  status: 'active',
  nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
    { id: 'm1', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Hola' } },
    { id: 'm2', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Chao' } },
  ],
  edges: [
    { id: 'e1', source: 'start', sourceHandle: 'next', target: 'm1' },
    { id: 'e2', source: 'm1', sourceHandle: 'next', target: 'm2' },
  ],
} as unknown as ConversationFlow;

describe('traza de ejecución', () => {
  it('registra los nodos recorridos en orden', async () => {
    const r = await new ConversationFlowEngine().start(flow, {}, async () => null, {});
    expect(r.trace?.map((s) => [s.flowId, s.nodeId, s.type])).toEqual([
      ['f1', 'start', 'start'],
      ['f1', 'm1', 'message'],
      ['f1', 'm2', 'message'],
    ]);
  });
});

describe('Conversación con IA: primer mensaje', () => {
  it('lleva encabezado y pie con las variables resueltas', async () => {
    const f = {
      id: 'f2',
      tenantId: 't1',
      name: 'IA',
      status: 'active',
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
        {
          id: 'ai',
          type: 'ai_agent',
          position: { x: 0, y: 0 },
          data: {
            agent: {
              source: 'custom',
              outcomes: [{ id: 'ok', name: 'Listo' }],
              firstMessage: 'Hola {{nombre}}',
              firstHeader: 'Soporte {{nombre}}',
              firstFooter: 'Responde cuando quieras',
            },
          },
        },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'next', target: 'ai' }],
    } as unknown as ConversationFlow;
    const r = await new ConversationFlowEngine().start(f, { nombre: 'Ana' }, async () => null, {});
    expect(r.messages[0]).toMatchObject({
      text: 'Hola Ana',
      header: 'Soporte Ana',
      footer: 'Responde cuando quieras',
    });
    expect(r.state?.waitingFor).toBe('agent');
  });
});

describe('notas de voz', () => {
  const buttonFlow = (transcribeAudio: boolean) =>
    ({
      id: 'f3',
      tenantId: 't1',
      name: 'Voz',
      status: 'active',
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
        {
          id: 'm',
          type: 'message',
          position: { x: 0, y: 0 },
          data: {
            text: '¿Qué quieres?',
            buttons: [
              { id: 'a', title: 'Ver pagos' },
              { id: 'b', title: 'No me interesa' },
            ],
            noMatch: transcribeAudio ? { transcribeAudio: true } : undefined,
          },
        },
        { id: 'ok', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Pagos' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'next', target: 'm' },
        { id: 'e2', source: 'm', sourceHandle: 'btn:a', target: 'ok' },
      ],
    }) as unknown as ConversationFlow;
  const engineWith = (transcript: string | null) =>
    new ConversationFlowEngine({ transcribe: async () => transcript } as any);
  const resume = async (f: ConversationFlow, engine: ConversationFlowEngine) => {
    const started = await engine.start(f, {}, async () => f, {});
    return engine.resume(
      started.state,
      {},
      { text: null, media: { type: 'audio', url: 'https://x/a.ogg' } },
      async () => f,
      {},
    );
  };
  it('con la opción activa, el audio se transcribe y elige el botón', async () => {
    const r = await resume(buttonFlow(true), engineWith('quiero ver pagos'));
    expect(r.messages.map((m) => m.text)).toEqual(['Pagos']);
  });
  it('sin la opción, el audio no se transcribe', async () => {
    const r = await resume(buttonFlow(false), engineWith('quiero ver pagos'));
    expect(r.messages.map((m) => m.text)).not.toContain('Pagos');
  });
});
