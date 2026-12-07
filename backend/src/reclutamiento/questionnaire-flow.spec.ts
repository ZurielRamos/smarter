import { appendTextQuestions, columnLetter, columnNumber, listQuestions, questionnaireStarter } from './questionnaire-flow';
import { isControlHeader as isReviewHeader } from './review/review.constants';

describe('questionnaire-flow', () => {
  it('el cuestionario inicial es libre: solo un título y el botón de envío', () => {
    const flow = questionnaireStarter('Porkcolombia | Frescas');
    expect(listQuestions(flow)).toEqual([]);
    expect(flow.screens[0].layout.children[0].children.at(-1).type).toBe('Footer');
  });

  it('agrega preguntas antes del botón, con el enunciado completo y etiqueta de 20 caracteres', () => {
    const flow = questionnaireStarter('X');
    const header = '¿Con qué frecuencia compra carne de cerdo fresca?';
    const out = appendTextQuestions(flow, [{ name: 'col_c', header }]);
    const children = out.screens[0].layout.children[0].children;
    expect(children.at(-1).type).toBe('Footer');
    const input = children.find((c: any) => c.name === 'col_c');
    expect(input.label.length).toBeLessThanOrEqual(20);
    expect(children.at(-1)['on-click-action'].payload.col_c).toBe('${form.col_c}');
    const [q] = listQuestions(out);
    expect(q).toMatchObject({ name: 'col_c', statement: header });
    expect(listQuestions(flow)).toHaveLength(0); // no modifica el original
  });

  it('letras de columna y cabeceras de revisión', () => {
    expect([1, 26, 27, 52, 703].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
    expect(['A', 'Z', 'AA', 'AZ'].map(columnNumber)).toEqual([1, 26, 27, 52]);
    expect(isReviewHeader(' Estado Telefónico ')).toBe(true);
    expect(isReviewHeader('Estado')).toBe(true);
    expect(isReviewHeader('Estado civil')).toBe(false);
  });
});
