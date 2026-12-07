import { MappingError } from './survey-client.mapper';
import { hashSurveySegment, normalizeSurveySegment, segmentToSurvey, surveySegmentToPatch } from './survey-segment.mapper';

const seg = (over: Record<string, unknown> = {}) =>
  ({ name: 'Estrato 3', value: 12000, description: null, questionId: 9, answerId: 31, questionIdAdd: null, answerIdAdd: null, affectsSample: true, contractType: 3, ...over }) as any;

describe('segmentos', () => {
  it('mapea a Survey y valida los criterios', () => {
    expect(segmentToSurvey(seg())).toEqual({ nombre: 'Estrato 3', valor: 12000, descripcion: null, pregunta_id: 9, respuesta_id: 31, pregunta_id_add: null, respuesta_id_add: null, afectar_muestra: 1, tipo_contrato: 3 });
    expect(() => segmentToSurvey(seg({ answerId: null }))).toThrow(MappingError);
    expect(() => segmentToSurvey(seg({ questionId: null, answerId: null, questionIdAdd: 5, answerIdAdd: 6 }))).toThrow(MappingError);
    expect(() => segmentToSurvey(seg({ name: ' ' }))).toThrow(MappingError);
    expect(() => segmentToSurvey(seg({ value: -1 }))).toThrow(MappingError);
  });

  it('desde Survey: normaliza, trae etiquetas y el hash coincide en ambos sentidos', () => {
    const raw = { id: '5', nombre: 'Estrato 3', valor: '12000', descripcion: '', pregunta_id: '9', respuesta_id: '31', pregunta_id_add: null, respuesta_id_add: null, afectar_muestra: '1', tipo_contrato: '3', pregunta: 'Estrato', respuesta: '3' };
    const { fields, labels } = normalizeSurveySegment(raw);
    const patch = surveySegmentToPatch(fields, labels);
    expect(patch).toMatchObject({ name: 'Estrato 3', value: 12000, questionLabel: 'Estrato', answerLabel: '3', affectsSample: true, contractType: 3 });
    expect(hashSurveySegment(segmentToSurvey(seg(patch)))).toBe(hashSurveySegment(fields));
    expect(normalizeSurveySegment({ ...raw, tipo_contrato: '9' }).fields.tipo_contrato).toBeNull();
  });
});
