/**
 * Revisión de respuestas (aparte de la encuesta) y la hoja para Survey. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest review.integration
 */
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { Survey } from '../../surveys/survey.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentQuestionnaireColumn } from '../entities/recruitment-questionnaire-column.entity';
import { QuestionnaireService } from '../questionnaire.service';
import { appendTextQuestions } from '../questionnaire-flow';
import { ReviewService } from './review.service';
import { ResponseReview } from './response-review.entity';
import { ResponseReviewComment } from './response-review-comment.entity';
import { ResponseCorrection } from './response-correction.entity';
import { sheetToCsv } from './survey-sheet';
const suite = testDbEnabled ? describe : describe.skip;
suite('Revisión de respuestas y hoja para Survey (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let questionnaire: QuestionnaireService;
  let reviews: ReviewService;
  let R: Tenant;
  let surveyId: string;
  const actor = { id: null, name: 'Rita Revisora' };
  const addResponse = async (data: Record<string, unknown>, document: string | null, createdAt = '2026-03-01T15:30:00Z') => {
    const [c] = await ds.query(`INSERT INTO clients (tenant_id, first_name, document_number) VALUES ($1, 'Enc', $2) RETURNING id`, [R.id, document]);
    const [r] = await ds.query(
      `INSERT INTO survey_responses (tenant_id, survey_id, response_data, record_id, created_at) VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id`,
      [R.id, surveyId, JSON.stringify(data), c.id, createdAt],
    );
    return r.id as string;
  };
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    questionnaire = new QuestionnaireService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentQuestionnaireColumn), ds.getRepository(Survey), ds);
    reviews = new ReviewService(
      ds.getRepository(RecruitmentProject),
      ds.getRepository(RecruitmentQuestionnaireColumn),
      ds.getRepository(Survey),
      ds.getRepository(ResponseReview),
      ds.getRepository(ResponseReviewComment),
      ds.getRepository(ResponseCorrection),
      ds,
    );
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Pork', slug: 'pork-rev', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['response_corrections', 'response_review_comments', 'response_reviews', 'survey_responses', 'recruitment_questionnaire_columns', 'recruitment_project', 'surveys', 'clients']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Pork' } as any);
    await questionnaire.create(R.id);
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    surveyId = p.questionnaireSurveyId!;
    const s = await ds.getRepository(Survey).findOneByOrFail({ id: surveyId });
    // Pregunta de texto (C), municipio con opciones (va a la M) y estrato (D).
    const flow = appendTextQuestions(s.flowJson!, [{ name: 'nombre', header: 'Nombre del entrevistado' }]);
    const form = flow.screens[0].layout.children[0];
    form.children.splice(form.children.length - 1, 0,
      { type: 'TextBody', text: 'Municipio' },
      { type: 'Dropdown', name: 'municipio', label: 'Municipio', 'data-source': [{ id: 'med', title: 'Medellín' }, { id: 'bog', title: 'Bogotá' }] },
      { type: 'TextBody', text: 'Estrato' },
      { type: 'RadioButtonsGroup', name: 'estrato', label: 'Estrato', 'data-source': [{ id: '3', title: 'Tres' }, { id: '4', title: 'Cuatro' }] },
    );
    await ds.getRepository(Survey).update({ id: surveyId }, { flowJson: flow });
    await questionnaire.setMunicipality(R.id, 'municipio');
    await questionnaire.get(R.id);
  });

  it('estado final y criterios: valida valores y solo los criterios que usa el proyecto', async () => {
    const id = await addResponse({ nombre: 'Ana', municipio: 'med', estrato: '3' }, '1032');
    await expect(reviews.setReview(R.id, id, { finalStatus: 'ok' }, actor)).rejects.toThrow('Estado final no válido');
    await expect(reviews.setReview(R.id, id, { criteria: { contenido: { state: 'buena' } } }, actor)).rejects.toThrow('no usa el criterio');
    await reviews.setCriteria(R.id, ['contenido', 'otro']);
    await expect(reviews.setReview(R.id, id, { criteria: { contenido: { state: 'regular' } } }, actor)).rejects.toThrow('Estado no válido');
    const v = await reviews.setReview(R.id, id, { finalStatus: 'aprobada', criteria: { contenido: { observation: ' Bien diligenciada ', state: 'buena' } } }, actor);
    expect(v.review).toMatchObject({ finalStatus: 'aprobada', criteria: { contenido: { observation: 'Bien diligenciada', state: 'buena' } }, reviewedByName: 'Rita Revisora' });
    expect(v.criteria).toEqual(['contenido']);
  });

  it('correcciones: la respuesta original no cambia; vale la última vigente y se puede revertir', async () => {
    const id = await addResponse({ nombre: 'Ana', municipio: 'med', estrato: '3' }, '1032');
    let v = await reviews.correct(R.id, id, { fieldName: 'estrato', value: '4', reason: 'Lo dijo en el audio' }, actor);
    v = await reviews.correct(R.id, id, { fieldName: 'nombre', value: 'Ana María' }, actor);
    expect(v.original).toMatchObject({ nombre: 'Ana', estrato: '3' });
    expect(v.effective).toMatchObject({ nombre: 'Ana María', estrato: '4' });
    expect(v.corrections[0]).toMatchObject({ fieldName: 'estrato', originalValue: '3', correctedValue: '4', reason: 'Lo dijo en el audio', authorName: 'Rita Revisora' });
    v = await reviews.revertCorrection(R.id, v.corrections[1].id, actor);
    expect(v.effective.nombre).toBe('Ana');
    const [raw] = await ds.query(`SELECT response_data FROM survey_responses WHERE id = $1`, [id]);
    expect(raw.response_data).toEqual({ nombre: 'Ana', municipio: 'med', estrato: '3' });
    await expect(reviews.correct(R.id, id, { fieldName: 'no_existe', value: 'x' }, actor)).rejects.toThrow('no está en el cuestionario');
  });

  it('comentarios en hilo; una respuesta liquidada no se puede cambiar', async () => {
    const id = await addResponse({ nombre: 'Ana' }, '1032');
    await reviews.addComment(R.id, id, 'Revisar la dirección', actor);
    const v = await reviews.addComment(R.id, id, 'Confirmada por teléfono', { id: null, name: 'Otro revisor' });
    expect(v.comments.map((c) => `${c.authorName}: ${c.body}`)).toEqual(['Rita Revisora: Revisar la dirección', 'Otro revisor: Confirmada por teléfono']);
    await reviews.setReview(R.id, id, { finalStatus: 'aprobada' }, actor);
    await ds.query(`UPDATE response_reviews SET locked = true WHERE response_id = $1`, [id]);
    await expect(reviews.setReview(R.id, id, { finalStatus: 'anulada' }, actor)).rejects.toThrow('liquidada');
    await expect(reviews.correct(R.id, id, { fieldName: 'nombre', value: 'X' }, actor)).rejects.toThrow('liquidada');
  });

  it('una respuesta de otro cuestionario no se revisa desde este proyecto', async () => {
    const [other] = await ds.query(`INSERT INTO surveys (tenant_id, name) VALUES ($1, 'Otra') RETURNING id`, [R.id]);
    const [r] = await ds.query(`INSERT INTO survey_responses (tenant_id, survey_id, response_data) VALUES ($1, $2, '{}') RETURNING id`, [R.id, other.id]);
    await expect(reviews.get(R.id, r.id)).rejects.toThrow('no es del cuestionario');
  });

  it('hoja para Survey: preguntas en su letra con correcciones, opciones con su título y el control al final', async () => {
    await reviews.setCriteria(R.id, ['contenido', 'telefonico']);
    const a = await addResponse({ nombre: 'Ana', municipio: 'med', estrato: '3' }, '1032');
    const b = await addResponse({ nombre: 'Luis', municipio: 'bog', estrato: '4' }, null, '2026-03-02T01:05:00Z');
    await reviews.correct(R.id, a, { fieldName: 'estrato', value: '4' }, actor);
    await reviews.setReview(R.id, a, { finalStatus: 'aprobada', criteria: { contenido: { observation: 'OK', state: 'buena' } } }, actor);
    await reviews.setReview(R.id, b, { finalStatus: 'anulada', criteria: { telefonico: { state: 'mala' } } }, actor);
    const sheet = await reviews.sheet(R.id);
    expect(sheet.headers.map((h) => `${h.letter}:${h.header}`)).toEqual([
      'A:ID de respuesta',
      'B:Respuesta iniciada',
      'C:Nombre del entrevistado',
      'E:Estrato',
      'F:Cédula del encuestador:',
      'M:1.1. Municipio donde es realizada la Encuesta:',
      'N:Contenido',
      'O:Estado Contenido',
      'P:Telefónico',
      'Q:Estado Telefónico',
      'R:Estado Final',
    ]);
    expect(sheet.rows[0]).toMatchObject({ A: a, B: '2026-03-01 10:30:00', C: 'Ana', E: 'Cuatro', F: '1032', M: 'Medellín', N: 'OK', O: 'Buena', P: '', Q: '', R: 'Aprobada' });
    expect(sheet.rows[1]).toMatchObject({ B: '2026-03-01 20:05:00', E: 'Cuatro', F: '', M: 'Bogotá', Q: 'Mala', R: 'Anulada' });
    expect(sheet.withoutSurveyor).toEqual([b]);
    // El CSV deja vacías las letras sin uso (D, G…L) para que cada dato quede en su columna.
    const csv = sheetToCsv(sheet).replace(/^\uFEFF/, '').split('\r\n');
    expect(csv[0].split(',')).toHaveLength(18);
    expect(csv[0].split(',')[12]).toBe('1.1. Municipio donde es realizada la Encuesta:');
    expect(csv[0].split(',')[3]).toBe('');
    expect(csv[0].split(',').at(-1)).toBe('Estado Final');
  });
});
