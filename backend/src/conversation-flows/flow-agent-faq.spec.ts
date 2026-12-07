import { buildAgentPrompt, AGENT_FAQ_MAX_CHARS } from './flow-agent.util';
import { FlowAiService } from './flow-ai.service';
import type { FlowAgentConfig } from './conversation-flow.entity';
/** Preguntas frecuentes del proyecto como base de conocimiento del nodo «Conversación con IA». */
describe('Conversación con IA: preguntas frecuentes del proyecto', () => {
  const config: FlowAgentConfig = { source: 'custom', instructions: 'Invita al proyecto Frescas.', outcomes: [{ id: 'done', name: 'Acepta' }], useProjectFaq: true };
  const faq = [
    { question: '¿Cuánto pagan?', answer: '$12.000 por encuesta efectiva.' },
    { question: '¿Dónde es?', answer: 'Medellín y Bogotá.' },
  ];
  it('el prompt suma las preguntas frecuentes a las instrucciones', () => {
    const p = buildAgentPrompt(config, { data: {}, faq });
    expect(p).toContain('Invita al proyecto Frescas.');
    expect(p).toContain('PREGUNTAS FRECUENTES DEL PROYECTO');
    expect(p).toContain('P: ¿Cuánto pagan?\nR: $12.000 por encuesta efectiva.');
    expect(p.indexOf('Invita al proyecto')).toBeLessThan(p.indexOf('PREGUNTAS FRECUENTES'));
  });
  it('sin preguntas (o vacías) no agrega la sección, y respeta el tope de texto', () => {
    expect(buildAgentPrompt(config, { data: {} })).not.toContain('PREGUNTAS FRECUENTES');
    expect(buildAgentPrompt(config, { data: {}, faq: [{ question: ' ', answer: 'x' }] })).not.toContain('PREGUNTAS FRECUENTES');
    const big = Array.from({ length: 30 }, (_, i) => ({ question: `Pregunta ${i}`, answer: 'x'.repeat(1000) }));
    const p = buildAgentPrompt(config, { data: {}, faq: big });
    expect((p.match(/^P: /gm) || []).length).toBeLessThan(30);
    expect(p.length).toBeLessThan(AGENT_FAQ_MAX_CHARS + 4000);
  });
  it('en cada turno carga las del proyecto de la cuenta (solo si el nodo las usa), con caché', async () => {
    const prompts: string[] = [];
    const bots = { runFlowAgent: jest.fn(async (p: any) => { prompts.push(p.flowPrompt); return { text: 'hola', toolCalls: [], usage: null }; }) };
    const ds = { query: jest.fn(async () => [{ faq }]) };
    const svc = new FlowAiService({ get: () => 'key' } as any, { canSpend: async () => true } as any, bots as any, ds as any);
    jest.spyOn(svc as any, 'canSpend').mockResolvedValue(true);
    jest.spyOn(svc as any, 'charge').mockResolvedValue(undefined);
    const base = { tenantId: 'T', flowId: 'F', history: [], known: { data: {} } };
    await svc.converse({ ...base, config });
    await svc.converse({ ...base, config });
    await svc.converse({ ...base, config: { ...config, useProjectFaq: undefined } });
    expect(prompts[0]).toContain('¿Dónde es?');
    expect(prompts[2]).not.toContain('PREGUNTAS FRECUENTES');
    expect(ds.query).toHaveBeenCalledTimes(1);
    expect(ds.query).toHaveBeenCalledWith(expect.stringContaining('recruitment_project'), ['T']);
  });
});
