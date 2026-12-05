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

describe('nodo «Esperar evento»', () => {
  const flow = {
    id: 'f4',
    tenantId: 't1',
    name: 'Firma',
    status: 'active',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      {
        id: 'wait',
        type: 'wait_event',
        position: { x: 0, y: 0 },
        data: { timeout: { enabled: true, after: 2, unit: 'days' } },
      },
      { id: 'ok', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Firmado {{estado}}' } },
      { id: 'late', type: 'message', position: { x: 0, y: 0 }, data: { text: 'Recuerda firmar' } },
    ],
    edges: [
      { id: 'e1', source: 'start', sourceHandle: 'next', target: 'wait' },
      { id: 'e2', source: 'wait', sourceHandle: 'next', target: 'ok' },
      { id: 'e3', source: 'wait', sourceHandle: 'timeout', target: 'late' },
    ],
  } as unknown as ConversationFlow;
  const loader = async () => flow;
  const engine = new ConversationFlowEngine();

  it('se queda esperando y arma el plazo', async () => {
    const r = await engine.start(flow, {}, loader, {});
    expect(r.state).toMatchObject({ nodeId: 'wait', waitingFor: 'event' });
    expect(r.timers.map((t) => t.kind)).toEqual(['timeout']);
  });

  it('lo que escribe el contacto no avanza ni cancela la espera', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const r = await engine.resume(started.state, {}, { text: 'ya firmé' }, loader, {});
    expect(r.handled).toBe(false);
    expect(r.state?.token).toBe(started.state?.token);
  });

  it('el evento sigue por «Evento recibido» con las variables recibidas', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const r = await engine.resumeFromEvent('f4', started.state, {}, { estado: 'ok' }, loader, {});
    expect(r.handled).toBe(true);
    expect(r.messages.map((m) => m.text)).toEqual(['Firmado ok']);
    expect(r.state).toBeNull();
  });

  it('un evento sin espera en ese flujo no hace nada', async () => {
    const started = await engine.start(flow, {}, loader, {});
    expect((await engine.resumeFromEvent('otro', started.state, {}, {}, loader, {})).handled).toBe(false);
    expect((await engine.resumeFromEvent('f4', null, {}, {}, loader, {})).handled).toBe(false);
  });

  it('al vencer el plazo sigue por «Sin respuesta»', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const timer = { kind: 'timeout' as const, step: 0, flowId: 'f4', nodeId: 'wait', token: started.state!.token! };
    const r = await engine.resumeFromTimer(timer, started.state, {}, loader, {});
    expect(r.messages.map((m) => m.text)).toEqual(['Recuerda firmar']);
  });
});

describe('«Esperar evento» con flujo a esperar', () => {
  const flow = {
    id: 'A',
    tenantId: 't1',
    name: 'Espera',
    status: 'active',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
      { id: 'wait', type: 'wait_event', position: { x: 0, y: 0 }, data: { awaitFlowIds: ['B', 'C'] } },
      {
        id: 'act',
        type: 'action',
        position: { x: 0, y: 0 },
        data: { actions: [{ type: 'set_variable', variable: 'firmado', value: 'si' }, { type: 'add_label', labelId: 'l1' }] },
      },
      { id: 'msg', type: 'message', position: { x: 0, y: 0 }, data: { text: 'No debe enviarse' } },
      { id: 'act2', type: 'action', position: { x: 0, y: 0 }, data: { actions: [{ type: 'set_variable', variable: 'tarde', value: 'si' }] } },
    ],
    edges: [
      { id: 'e1', source: 'start', sourceHandle: 'next', target: 'wait' },
      { id: 'e2', source: 'wait', sourceHandle: 'flow:B', target: 'act' },
      { id: 'e2c', source: 'wait', sourceHandle: 'flow:C', target: 'act2' },
      { id: 'e3', source: 'act', sourceHandle: 'next', target: 'msg' },
      { id: 'e4', source: 'msg', sourceHandle: 'next', target: 'act2' },
    ],
  } as unknown as ConversationFlow;
  const loader = async () => flow;
  const engine = new ConversationFlowEngine();

  it('corre las acciones y se detiene en el primer mensaje, sin enviarlo', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const r = await engine.resumeAfterFlowStart(started.state, {}, ['B'], loader, {});
    expect(r.handled).toBe(true);
    expect(r.messages).toEqual([]);
    expect(r.state).toBeNull();
    expect(r.variables.firmado).toBe('si');
    expect(r.variables.tarde).toBeUndefined();
    expect(r.effects.addLabelIds).toEqual(['l1']);
  });

  it('cada flujo esperado sigue por su propia salida', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const r = await engine.resumeAfterFlowStart(started.state, {}, ['C'], loader, {});
    expect(r.handled).toBe(true);
    expect(r.variables.tarde).toBe('si');
    expect(r.variables.firmado).toBeUndefined();
    expect(r.variables.awaited_flow_id).toBe('C');
  });

  it('un flujo que no está en la lista no lo continúa', async () => {
    const started = await engine.start(flow, {}, loader, {});
    const r = await engine.resumeAfterFlowStart(started.state, {}, ['Z'], loader, {});
    expect(r.handled).toBe(false);
    expect(r.state).toEqual(started.state);
  });
});
