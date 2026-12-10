/**
 * Botones URL dinámicos de plantillas de WhatsApp.
 *
 * Meta guarda como ejemplo la URL completa (https://dominio/ruta/muestra), pero
 * al enviar solo acepta el texto que reemplaza a {{1}} (el sufijo de la URL).
 */

const hasVar = (s?: string): boolean => /\{\{\d+\}\}/.test(s || '');

/** Convierte el ejemplo de Meta (URL completa) en el valor que reemplaza a {{1}}. */
export function urlButtonExampleSuffix(btn: any): string | undefined {
  const raw = Array.isArray(btn?.example) ? btn.example[0] : btn?.example;
  if (!raw || !String(raw).trim()) return undefined;
  const example = String(raw);
  const prefix = String(btn?.url || '').split(/\{\{\d+\}\}/)[0];
  return prefix && example.startsWith(prefix) ? example.slice(prefix.length) : example;
}

/** Variables del cuerpo ("1", "2"...), ordenadas, sin las claves button_<n>. */
export function bodyVariableValues(variables: Record<string, string>): string[] {
  return Object.entries(variables)
    .filter(([k]) => /^\d+$/.test(k))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, v]) => v);
}

/**
 * Componentes `button` (sub_type url) para los botones URL con variable.
 * Valor de cada botón: `variables["button_<índice>"]`; si falta, el sufijo del
 * ejemplo de la plantilla. Sin definición de plantilla, usa las claves
 * `button_<índice>` presentes en `variables`.
 */
export function buildUrlButtonComponents(
  variables: Record<string, string>,
  templateComponents?: any[] | null,
): any[] {
  const out: any[] = [];
  const push = (idx: number, text: string) =>
    out.push({
      type: 'button',
      sub_type: 'url',
      index: String(idx),
      parameters: [{ type: 'text', text }],
    });
  const defButtons: any[] | undefined = (templateComponents || []).find(
    (c: any) => String(c?.type).toUpperCase() === 'BUTTONS',
  )?.buttons;
  if (defButtons) {
    defButtons.forEach((btn, idx) => {
      if (String(btn?.type).toUpperCase() !== 'URL' || !hasVar(btn?.url)) return;
      const value = (variables[`button_${idx}`] || '').trim() || urlButtonExampleSuffix(btn);
      if (value) push(idx, value);
    });
    return out;
  }
  for (const [key, value] of Object.entries(variables)) {
    const m = /^button_(\d+)$/.exec(key);
    if (m && value && value.trim()) push(Number(m[1]), value.trim());
  }
  return out;
}
