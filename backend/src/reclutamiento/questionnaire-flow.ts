/**
 * Utilidades para el cuestionario del proyecto sobre el flowJson de la encuesta (formato Meta Flow).
 * Solo se lee la estructura, salvo al agregar preguntas de texto para columnas de la hoja.
 */

/**
 * Columnas que exige el importador de Survey, con su cabecera exacta, y de dónde las saca el adaptador:
 * A y B de la propia respuesta, F de la cédula del contacto encuestador, M de la pregunta que se elija.
 */
export const FIXED_COLUMNS = {
  A: { header: 'ID de respuesta', kind: 'response_id' as const },
  B: { header: 'Respuesta iniciada', kind: 'started_at' as const },
  F: { header: 'Cédula del encuestador:', kind: 'surveyor' as const },
  M: { header: '1.1. Municipio donde es realizada la Encuesta:', kind: 'question' as const },
};
export const RESERVED_LETTERS = Object.keys(FIXED_COLUMNS);


/** Límite de Meta para la etiqueta de un campo. */
const LABEL_MAX = 20;

const FIELD_TYPES = new Set(['TextInput', 'TextArea', 'Dropdown', 'RadioButtonsGroup', 'CheckboxGroup', 'DatePicker', 'CalendarPicker', 'ChipsSelector', 'OptIn', 'PhotoPicker', 'DocumentPicker']);

export interface FlowQuestion {
  name: string;
  label: string;
  /** Enunciado completo: el texto que va justo antes del campo, o la etiqueta si no hay. */
  statement: string;
  type: string;
  options: { id: string; title: string }[];
}

/** Preguntas del flowJson en orden de aparición (incluidas las condicionales). */
export function listQuestions(flowJson: unknown): FlowQuestion[] {
  const out: FlowQuestion[] = [];
  const seen = new Set<string>();
  const TEXT_TYPES = new Set(['TextBody', 'TextHeading', 'TextSubheading', 'TextCaption', 'RichText']);
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return;
    let lastText: string | null = null;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const n = node as Record<string, any>;
      if (TEXT_TYPES.has(n.type)) {
        const t = Array.isArray(n.text) ? n.text.join(' ') : n.text;
        lastText = typeof t === 'string' && t.trim() ? t.trim() : lastText;
        continue;
      }
      if (n.name && FIELD_TYPES.has(n.type) && !seen.has(String(n.name))) {
        seen.add(String(n.name));
        const label = String(n.label ?? n.name);
        // El texto previo es el enunciado si la etiqueta es su versión corta (o si no hay etiqueta propia).
        const statement = lastText && (label.endsWith('…') || lastText.startsWith(label.replace(/…$/, ''))) ? lastText : label;
        lastText = null;
        out.push({
          name: String(n.name),
          label,
          statement,
          type: String(n.type),
          options: Array.isArray(n['data-source']) ? n['data-source'].map((o: any) => ({ id: String(o.id), title: String(o.title) })) : [],
        });
      }
      walk(n.children);
      walk(n.then);
      walk(n.else);
    }
  };
  const screens = (flowJson as { screens?: unknown[] })?.screens;
  if (Array.isArray(screens)) for (const s of screens) walk((s as any)?.layout?.children);
  return out;
}

const shortLabel = (text: string) => (text.length <= LABEL_MAX ? text : `${text.slice(0, LABEL_MAX - 1).trimEnd()}…`);

/** Bloque de una pregunta de texto: el enunciado completo como texto y el campo con etiqueta corta. */
function questionBlock(name: string, header: string, label?: string) {
  return [
    { type: 'TextBody', text: header },
    { type: 'TextInput', name, label: shortLabel(label ?? header), 'input-type': 'text', required: false },
  ];
}

/** Cuestionario inicial: una pantalla con título y el botón de envío, lista para diseñar. */
export function questionnaireStarter(title: string): Record<string, any> {
  return {
    version: '7.3',
    data_api_version: '3.0',
    routing_model: { SCREEN_INICIO: [] },
    screens: [
      {
        id: 'SCREEN_INICIO',
        title: 'Cuestionario',
        terminal: true,
        success: true,
        data: {},
        layout: {
          type: 'SingleColumnLayout',
          children: [
            {
              type: 'Form',
              name: 'form_screen_inicio',
              children: [
                { type: 'TextHeading', text: title.slice(0, 80) || 'Cuestionario' },
                { type: 'Footer', label: 'Enviar', 'on-click-action': { name: 'complete', payload: {} } },
              ],
            },
          ],
        },
      },
    ],
  };
}

/**
 * Agrega preguntas de texto al final de la última pantalla (antes del botón) y las suma al envío.
 * Devuelve un flowJson nuevo; no modifica el original.
 */
export function appendTextQuestions(flowJson: Record<string, any>, questions: { name: string; header: string }[]): Record<string, any> {
  const copy = JSON.parse(JSON.stringify(flowJson));
  const screens: any[] = Array.isArray(copy.screens) ? copy.screens : [];
  const screen = [...screens].reverse().find((s) => s?.terminal) ?? screens[screens.length - 1];
  if (!screen) throw new Error('El cuestionario no tiene pantallas');
  screen.layout = screen.layout ?? { type: 'SingleColumnLayout', children: [] };
  screen.layout.children = screen.layout.children ?? [];
  let form = screen.layout.children.find((c: any) => c?.type === 'Form');
  if (!form) {
    form = { type: 'Form', name: `form_${String(screen.id).toLowerCase()}`, children: [] };
    screen.layout.children.push(form);
  }
  form.children = form.children ?? [];
  let footerIdx = form.children.findIndex((c: any) => c?.type === 'Footer');
  if (footerIdx < 0) {
    form.children.push({ type: 'Footer', label: 'Enviar', 'on-click-action': { name: 'complete', payload: {} } });
    footerIdx = form.children.length - 1;
  }
  const footer = form.children[footerIdx];
  footer['on-click-action'] = footer['on-click-action'] ?? { name: 'complete', payload: {} };
  footer['on-click-action'].payload = footer['on-click-action'].payload ?? {};
  const blocks = questions.flatMap((q) => questionBlock(q.name, q.header));
  form.children.splice(footerIdx, 0, ...blocks);
  for (const q of questions) footer['on-click-action'].payload[q.name] = `\${form.${q.name}}`;
  return copy;
}

/** Letra de columna (1 = A, 27 = AA) y su inverso. */
export function columnLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
export function columnNumber(letter: string): number {
  return letter.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);
}
