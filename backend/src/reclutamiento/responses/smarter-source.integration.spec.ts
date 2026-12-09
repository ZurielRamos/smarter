/**
 * Fuentes de encuestas: el cuestionario de Smarter junto a la hoja, con la calidad evaluando cada encuesta con la
 * asignación de datos de su fuente. Requiere base de pruebas (TEST_DATABASE_URL).
 */
// La fuente cuestionario está apagada por defecto; estas pruebas la cubren.
process.env.SMARTER_QUESTIONNAIRE_SOURCE = 'true';
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { Survey } from '../../surveys/survey.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentSheetSync } from '../sheet/sheet-sync-state.entity';
import { RecruitmentQualityConfig, RecruitmentQualityCriterion } from '../quality/quality.entity';
import { QualityService } from '../quality/quality.service';
import { questionnaireStarter } from '../questionnaire-flow';
import { SmarterSourceService } from './smarter-source.service';
import { RecruitmentSmarterSync } from './smarter-sync.entity';

const suite = testDbEnabled ? describe : describe.skip;
/** Bogotá, estrato 3 al 100 %. */
const fakeGeo = {
  lookup: async (points: { lat: number }[]) =>
    points.map(() => ({ matchTipo: 'exacto', distanciaM: 0, manzana: { codigo: 'A', municipio: '11001', municipioNombre: 'BOGOTÁ, D.C.' }, estrato: { predominante: 3, pctPredominante: 100, viviendas: { '3': 10 } }, vivienda: { viviendas: 10, hogares: 40 } })),
};

suite('Fuentes de encuestas: cuestionario Smarter + hoja (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let smarter: SmarterSourceService;
  let q: QualityService;
  let R: Tenant;
  let projectId: string;
  let surveyId: string;
  const respond = async (data: Record<string, unknown>, document: string | null) => {
    const [c] = document ? await ds.query(`INSERT INTO clients (tenant_id, first_name, document_number) VALUES ($1, 'Enc', $2) RETURNING id`, [R.id, document]) : [null];
    const [r] = await ds.query(`INSERT INTO survey_responses (tenant_id, survey_id, response_data, record_id, created_at) VALUES ($1, $2, $3::jsonb, $4, '2026-11-28 10:00:00') RETURNING id`, [
      R.id,
      surveyId,
      JSON.stringify(data),
      c?.id ?? null,
    ]);
    return r.id as string;
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    smarter = new SmarterSourceService(ds.getRepository(RecruitmentProject), ds.getRepository(Survey), ds.getRepository(RecruitmentSmarterSync), ds);
    q = new QualityService(
      ds.getRepository(RecruitmentProject),
      ds.getRepository(RecruitmentSheetSync),
      ds.getRepository(RecruitmentQualityConfig),
      ds.getRepository(RecruitmentQualityCriterion),
      ds,
      fakeGeo as any,
      smarter,
    );
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Frescas', slug: 'frescas-src', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_response_geo', 'recruitment_quality_criteria', 'recruitment_quality_config', 'recruitment_responses', 'recruitment_smarter_sync', 'recruitment_sheet_sync', 'recruitment_project', 'survey_responses', 'surveys', 'clients']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    const flow = questionnaireStarter('Frescas');
    const form = flow.screens[0].layout.children[0];
    form.children.splice(form.children.length - 1, 0,
      { type: 'TextBody', text: '41. Municipio' },
      { type: 'Dropdown', name: 'municipio', label: 'Municipio', 'data-source': [{ id: 'bog', title: 'Bogotá' }, { id: 'cal', title: 'Cali' }] },
      { type: 'TextBody', text: '42. Estrato socioeconómico' },
      { type: 'RadioButtonsGroup', name: 'estrato', label: 'Estrato', 'data-source': [{ id: '3', title: 'Estrato 3' }, { id: '5', title: 'Estrato 5' }] },
    );
    const survey = await ds.getRepository(Survey).save(ds.getRepository(Survey).create({ tenantId: R.id, name: 'Frescas', flowJson: flow } as any) as unknown as Survey);
    surveyId = survey.id;
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Frescas', driveId: 'abc', sheetIndex: 'Frescas-26', questionnaireSurveyId: surveyId } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    await ds.getRepository(RecruitmentSheetSync).insert({
      projectId,
      sheetId: 'abc',
      sheet: 'Frescas-26',
      status: 'ok',
      rows: 1,
      headers: [
        { letter: 'A', header: 'Unique ID' },
        { letter: 'B', header: 'Estrato' },
        { letter: 'C', header: 'Latitud' },
        { letter: 'D', header: 'Longitud' },
      ],
    } as any);
  });

  it('copia las respuestas del cuestionario como encuestas con sus campos (q: preguntas, sys: datos de la respuesta)', async () => {
    const id = await respond({ municipio: 'bog', estrato: '3', __location__: { lat: 4.6, lng: -74.06, accuracy: 12.4 } }, '111');
    await ds.query(`INSERT INTO survey_responses (tenant_id, survey_id, response_data, status) VALUES ($1, $2, '{}', 'partial')`, [R.id, surveyId]);
    expect(await smarter.dueProjects()).toEqual([R.id]);
    expect(await smarter.sync(R.id)).toBe(1);
    const [row] = await ds.query(`SELECT source, source_key, "values" FROM recruitment_responses WHERE source = 'smarter'`);
    expect(row).toEqual({
      source: 'smarter',
      source_key: id,
      values: { 'sys:id': id, 'sys:fecha': '2026-11-28 05:00:00', 'sys:encuestador': '111', 'sys:canal': 'web', 'sys:lat': '4.6', 'sys:lng': '-74.06', 'sys:accuracy': '12', 'q:municipio': 'Bogotá', 'q:estrato': 'Estrato 3' },
    });
    // (la base de pruebas está en UTC: las 10:00 UTC son las 05:00 en Colombia.) Sin cambios no se vuelve a copiar; una respuesta borrada queda como quitada.
    expect(await smarter.dueProjects()).toEqual([]);
    expect(await smarter.sync(R.id)).toBe(0);
    await ds.query(`DELETE FROM survey_responses WHERE id = $1`, [id]);
    expect(await smarter.dueProjects()).toEqual([R.id]);
    expect(await smarter.sync(R.id)).toBe(1);
    expect(await ds.query(`SELECT count(*)::int AS n FROM recruitment_responses WHERE removed_at IS NULL`)).toEqual([{ n: 0 }]);
  });

  it('la calidad evalúa cada encuesta con la asignación de su fuente; una regla es de una sola fuente', async () => {
    await respond({ municipio: 'bog', estrato: '5', __location__: { lat: 4.6, lng: -74.06 } }, '111'); // estrato 5 en manzana 3 → falla
    await respond({ municipio: 'bog', estrato: '3' }, null); // sin ubicación
    await smarter.sync(R.id);
    await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, row_number, "values", hash) VALUES ($1, 'hoja', 'U1', 2, $2::jsonb, 'h')`, [
      projectId,
      JSON.stringify({ A: 'U1', B: '3', C: '4.6', D: '-74.06' }),
    ]);
    const cfg = await q.config(R.id);
    expect(cfg.sources.map((s) => s.source)).toEqual(['hoja', 'smarter']);
    expect(cfg.mapping).toEqual({
      hoja: { lat: 'C', lng: 'D', estrato: 'B' },
      smarter: { lat: 'sys:lat', lng: 'sys:lng', accuracy: 'sys:accuracy', fecha: 'sys:fecha', encuestador: 'sys:encuestador', municipio: 'q:municipio', estrato: 'q:estrato' },
    });
    expect(cfg.fields.filter((f) => f.source === 'smarter').map((f) => f.key)).toEqual(expect.arrayContaining(['sys:lat', 'q:municipio', 'q:estrato']));
    let c = await q.addCriterion(R.id, { type: 'geo_estrato' });
    expect(c.criteria[0].missing).toEqual({ hoja: [], smarter: [] });
    await expect(q.addCriterion(R.id, { type: 'regla', name: 'Mezcla', rule: { conditions: [{ column: 'B', op: 'vacio' }, { column: 'q:estrato', op: 'vacio' }] } })).rejects.toThrow('no puede mezclar');
    c = await q.addCriterion(R.id, { type: 'regla', name: 'Sin estrato en el cuestionario', rule: { conditions: [{ column: 'q:estrato', op: 'vacio' }] } });
    const regla = c.criteria[1].id;
    const estrato = c.criteria[0].id;
    await q.evaluate(R.id);
    const w = await q.worklist(R.id, {});
    expect(w.counts.source).toEqual({ hoja: 1, smarter: 2 });
    const hoja = w.rows.find((r) => r.source === 'hoja')!;
    const conGps = w.rows.find((r) => r.source === 'smarter' && r.lat)!;
    const sinGps = w.rows.find((r) => r.source === 'smarter' && !r.lat)!;
    expect(hoja).toMatchObject({ suggestion: 'aprobada', rowNumber: 2, estrato: '3' });
    expect(hoja.outcomes[regla]).toMatchObject({ outcome: 'no_aplica', detail: 'Condiciones de la fuente Cuestionario Smarter' });
    expect(conGps).toMatchObject({ suggestion: 'anulada', encuestador: '111', municipio: 'Bogotá', rowNumber: null });
    expect(conGps.outcomes[estrato]).toMatchObject({ outcome: 'falla', detail: 'Declarado 5; manzana estrato 3 (100%)' });
    expect(conGps.outcomes[regla].outcome).toBe('pasa');
    expect(sinGps.outcomes[estrato].outcome).toBe('no_aplica');
    expect((await q.worklist(R.id, { source: 'hoja' })).total).toBe(1);
  });
});
