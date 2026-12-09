/**
 * Cuestionario del proyecto y columnas de la hoja. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest questionnaire.integration
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from './testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { Survey } from '../surveys/survey.entity';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { RecruitmentQuestionnaireColumn } from './entities/recruitment-questionnaire-column.entity';
import { QuestionnaireService } from './questionnaire.service';
import { appendTextQuestions } from './questionnaire-flow';

const suite = testDbEnabled ? describe : describe.skip;

suite('Cuestionario del proyecto (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let svc: QuestionnaireService;
  let R: Tenant;
  let sheet: { letter: string; header: string }[];
  const sync: any = { globalEnabled: true };
  const google: any = { enabled: true, headers: async () => sheet };

  const letters = async () => (await svc.get(R.id)).columns.map((c) => `${c.letter}:${c.header}`);
  const addQuestion = async (name: string, header: string) => {
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    const s = await ds.getRepository(Survey).findOneByOrFail({ id: p.questionnaireSurveyId! });
    await ds.getRepository(Survey).update({ id: s.id }, { flowJson: appendTextQuestions(s.flowJson!, [{ name, header }]) });
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    svc = new QuestionnaireService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentQuestionnaireColumn), ds.getRepository(Survey), ds, sync, google);
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Pork', slug: 'pork', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_questionnaire_columns', 'recruitment_project', 'surveys']) await ds.query(`DELETE FROM ${table}`);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Pork', driveId: 'abc', sheetIndex: 'Respuestas' } as any);
    sheet = [];
  });

  it('crea el cuestionario con las columnas fijas y lo oculta de Encuestas', async () => {
    const q = await svc.create(R.id);
    expect(q.columns.map((c) => [c.letter, c.kind, c.fixed])).toEqual([
      ['A', 'response_id', true],
      ['B', 'started_at', true],
      ['F', 'surveyor', true],
      ['M', 'question', true],
    ]);
    expect(q.columns.find((c) => c.letter === 'F')).toMatchObject({ header: 'Cédula del encuestador:', fieldName: null, orphan: false });
    expect(q.columns.find((c) => c.letter === 'M')).toMatchObject({ fieldName: null, orphan: false });
    expect(q.warnings.some((w) => w.includes('municipio'))).toBe(true);
    const survey = await ds.getRepository(Survey).findOneByOrFail({ id: q.survey!.id });
    expect(survey.recruitmentProjectId).toBeTruthy();
    await expect(svc.create(R.id)).rejects.toThrow('ya tiene');
  });

  it('las preguntas nuevas toman la siguiente letra libre, saltando F y M, y las letras no cambian', async () => {
    await svc.create(R.id);
    for (const [i, n] of ['C', 'D', 'E', 'G', 'H', 'I', 'J', 'K', 'L', 'N'].entries()) await addQuestion(`q${i}`, `Pregunta ${n}`);
    const cols = await letters();
    expect(cols).toEqual(['A:ID de respuesta', 'B:Respuesta iniciada', 'C:Pregunta C', 'D:Pregunta D', 'E:Pregunta E', 'F:Cédula del encuestador:', 'G:Pregunta G', 'H:Pregunta H', 'I:Pregunta I', 'J:Pregunta J', 'K:Pregunta K', 'L:Pregunta L', 'M:1.1. Municipio donde es realizada la Encuesta:', 'N:Pregunta N']);
  });

  it('borrar una pregunta deja su columna como «sin pregunta» y no se reutiliza la letra', async () => {
    await svc.create(R.id);
    await addQuestion('q1', 'Uno');
    await svc.get(R.id);
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    const s = await ds.getRepository(Survey).findOneByOrFail({ id: p.questionnaireSurveyId! });
    const flow = JSON.parse(JSON.stringify(s.flowJson));
    const form = flow.screens[0].layout.children[0];
    form.children = form.children.filter((c: any) => c.name !== 'q1' && c.text !== 'Uno');
    await ds.getRepository(Survey).update({ id: s.id }, { flowJson: flow });
    await addQuestion('q2', 'Dos');
    const q = await svc.get(R.id);
    expect(q.columns.find((c) => c.letter === 'C')).toMatchObject({ header: 'Uno', orphan: true });
    expect(q.columns.find((c) => c.letter === 'D')).toMatchObject({ header: 'Dos', orphan: false });
  });

  it('la revisión no es parte del cuestionario: el bloque de control va al final y se corre con las preguntas', async () => {
    await svc.create(R.id);
    let q = await svc.get(R.id);
    expect(q.columns.some((c) => (c.kind as string) === 'review')).toBe(false);
    expect(q.control).toEqual([{ letter: 'N', header: 'Estado Final' }]);
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { reviewCriteria: ['contenido'] });
    q = await svc.get(R.id);
    expect(q.control.map((c) => `${c.letter}:${c.header}`)).toEqual(['N:Contenido', 'O:Estado Contenido', 'P:Estado Final']);
    for (let i = 1; i <= 10; i++) await addQuestion(`q${i}`, `Pregunta ${i}`);
    q = await svc.get(R.id);
    expect(q.columns.at(-1)?.letter).toBe('N'); // la décima pregunta toma la N
    expect(q.control.map((c) => c.letter)).toEqual(['O', 'P', 'Q']);
  });
  it('cabeceras: las fijas no se editan, las demás sí y no se repiten', async () => {
    await svc.create(R.id);
    await addQuestion('q1', 'Uno');
    await addQuestion('q2', 'Dos');
    await svc.get(R.id);
    await expect(svc.updateColumn(R.id, 'F', { header: 'Otra' })).rejects.toThrow('fija');
    await expect(svc.updateColumn(R.id, 'C', { header: 'Dos' })).rejects.toThrow('ya tiene');
    const q = await svc.updateColumn(R.id, 'c', { header: '2. ¿Cuántas veces?' });
    expect(q.columns.find((c) => c.letter === 'C')!.header).toBe('2. ¿Cuántas veces?');
  });

  it('compara con la hoja y adopta su estructura: crea preguntas y la revisión queda como criterios del proyecto', async () => {
    await svc.create(R.id);
    sheet = [
      { letter: 'A', header: 'ID de respuesta' },
      { letter: 'B', header: 'Respuesta iniciada' },
      { letter: 'C', header: 'Respuesta finalizada' },
      { letter: 'D', header: '¿Compra carne de cerdo?' },
      { letter: 'E', header: 'Estrato' },
      { letter: 'F', header: 'Cédula del encuestador:' },
      { letter: 'G', header: 'Edad' },
      { letter: 'H', header: 'Género' },
      { letter: 'I', header: 'Barrio' },
      { letter: 'J', header: 'Teléfono' },
      { letter: 'K', header: 'Dirección' },
      { letter: 'L', header: 'Departamento' },
      { letter: 'M', header: '1.1. Municipio donde es realizada la Encuesta:' },
      { letter: 'N', header: 'Contenido' },
      { letter: 'O', header: 'Estado Contenido' },
      { letter: 'P', header: 'Estado Final' },
    ];
    const cmp = await svc.compareWithSheet(R.id);
    expect(cmp.rows.filter((r) => r.status === 'only_sheet').map((r) => r.letter)).toEqual(['C', 'D', 'E', 'G', 'H', 'I', 'J', 'K', 'L']);
    expect(cmp.rows.filter((r) => r.status === 'control').map((r) => r.letter)).toEqual(['N', 'O', 'P']);
    const q = await svc.adoptSheet(R.id);
    expect(q.columns.map((c) => `${c.letter}:${c.header}`)).toEqual(sheet.slice(0, 13).map((h) => `${h.letter}:${h.header}`));
    expect(q.reviewCriteria).toEqual(['contenido']);
    expect(q.control.map((c) => `${c.letter}:${c.header}`)).toEqual(['N:Contenido', 'O:Estado Contenido', 'P:Estado Final']);
    expect(q.columns.find((c) => c.letter === 'E')).toMatchObject({ kind: 'question', fieldName: 'col_e', orphan: false });
    expect(q.columns.find((c) => c.letter === 'M')).toMatchObject({ kind: 'question', fieldName: 'municipio', header: '1.1. Municipio donde es realizada la Encuesta:' });
    expect(q.columns.find((c) => c.letter === 'F')).toMatchObject({ kind: 'surveyor', fieldName: null });
    expect(q.warnings.some((w) => w.includes('municipio'))).toBe(false);
    expect((await svc.compareWithSheet(R.id)).rows.every((r) => r.status === 'match' || r.status === 'control')).toBe(true);
    // Una pregunta nueva toma la siguiente letra y el bloque de control se corre al final.
    await addQuestion('nueva', 'Nueva pregunta');
    expect((await letters()).at(-1)).toBe('N:Nueva pregunta');
    expect((await svc.get(R.id)).control.map((c) => c.letter)).toEqual(['O', 'P', 'Q']);
  });

  it('no adopta una hoja con las columnas fijas mal nombradas ni pisa preguntas de Smarter', async () => {
    await svc.create(R.id);
    sheet = [
      { letter: 'A', header: 'ID' },
      { letter: 'B', header: 'Respuesta iniciada' },
      { letter: 'F', header: 'Cédula del encuestador:' },
      { letter: 'M', header: '1.1. Municipio donde es realizada la Encuesta:' },
    ];
    await expect(svc.adoptSheet(R.id)).rejects.toThrow('A dice «ID»');
    sheet[0].header = 'ID de respuesta';
    await addQuestion('mia', 'Mi pregunta');
    await svc.get(R.id); // toma la C
    sheet.push({ letter: 'C', header: 'Otra cosa' });
    await expect(svc.adoptSheet(R.id)).rejects.toThrow('C (hoja: «Otra cosa»)');
  });
  it('columnas de revisión del modelo anterior y de la hoja: se quitan del cuestionario y se comparan por cabecera', async () => {
    const q0 = await svc.create(R.id);
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    await ds.getRepository(RecruitmentQuestionnaireColumn).insert({ projectId: p.id, letter: 'C', header: 'Estado Final', kind: 'review', fieldName: null });
    expect((await svc.get(R.id)).columns.map((c) => c.letter)).toEqual(q0.columns.map((c) => c.letter));
    await addQuestion('q1', 'Uno');
    sheet = [
      { letter: 'A', header: 'ID de respuesta' },
      { letter: 'B', header: 'Respuesta iniciada' },
      { letter: 'C', header: 'Uno' },
      { letter: 'F', header: 'Cédula del encuestador:' },
      { letter: 'M', header: '1.1. Municipio donde es realizada la Encuesta:' },
      { letter: 'D', header: 'Estado Final' },
    ];
    const cmp = await svc.compareWithSheet(R.id);
    expect(cmp.rows.find((r) => r.sheetHeader === 'Estado Final')?.status).toBe('control');
    expect(cmp.rows.filter((r) => r.status === 'mismatch' || r.status === 'only_sheet')).toEqual([]);
    const adopted = await svc.adoptSheet(R.id);
    expect(adopted.columns.some((c) => c.header === 'Estado Final')).toBe(false);
    await expect(svc.updateColumn(R.id, 'C', { header: 'Contenido' })).rejects.toThrow('columna de revisión');
  });
  it('quitar la columna de una pregunta viva la mueve a la siguiente letra libre; las fijas no se quitan', async () => {
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { driveId: null, sheetIndex: null });
    await svc.create(R.id);
    await addQuestion('q1', 'Uno');
    await addQuestion('q2', 'Dos');
    await svc.get(R.id);
    await expect(svc.removeColumns(R.id, ['F'])).rejects.toThrow('fijas');
    const q = await svc.removeColumns(R.id, ['C']);
    expect(q.columns.find((c) => c.fieldName === 'q1')!.letter).toBe('C'); // vuelve a tomar la primera libre
    await svc.removeColumns(R.id, ['D']);
    expect((await svc.get(R.id)).columns.find((c) => c.fieldName === 'q2')!.letter).toBe('D');
  });

  it('no deja quitar columnas que ya están en la hoja ni con respuestas', async () => {
    await svc.create(R.id);
    await addQuestion('q1', 'Uno');
    await svc.get(R.id);
    sheet = [{ letter: 'A', header: 'ID de respuesta' }, { letter: 'C', header: 'Uno' }];
    await expect(svc.removeColumns(R.id, ['C'])).rejects.toThrow('La hoja ya tiene las columnas C');
    sheet = [{ letter: 'A', header: 'ID de respuesta' }];
    const p = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    await ds.getRepository(Survey).update({ id: p.questionnaireSurveyId! }, { responseCount: 3 });
    expect((await svc.get(R.id)).columns.every((c) => !c.removable)).toBe(true);
    await expect(svc.removeColumns(R.id, ['C'])).rejects.toThrow('ya tiene respuestas');
  });

  it('elegir la pregunta del municipio la pasa a la M y libera su letra', async () => {
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { driveId: null, sheetIndex: null });
    await svc.create(R.id);
    await addQuestion('ciudad', '¿En qué municipio se hizo la encuesta?');
    await addQuestion('edad', 'Edad');
    expect((await letters()).slice(2, 4)).toEqual(['C:¿En qué municipio se hizo la encuesta?', 'D:Edad']);
    let q = await svc.setMunicipality(R.id, 'ciudad');
    expect(q.columns.find((c) => c.letter === 'M')).toMatchObject({ fieldName: 'ciudad', header: '1.1. Municipio donde es realizada la Encuesta:' });
    expect(q.columns.some((c) => c.letter === 'C')).toBe(false);
    await expect(svc.setMunicipality(R.id, 'no_existe')).rejects.toThrow('no está');
    await addQuestion('genero', 'Género');
    q = await svc.get(R.id);
    expect(q.columns.find((c) => c.fieldName === 'genero')!.letter).toBe('C');
  });
});
