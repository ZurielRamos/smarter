/**
 * Sincronización de segmentos con un Survey simulado. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest survey-segment-sync
 */
// Estas pruebas cubren la sincronización de segmentos, apagada por defecto.
process.env.SURVEY_SEGMENTS_SYNC = 'true';
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { RecruitmentSegment } from '../reclutamiento/entities/recruitment-segment.entity';
import { SegmentsService } from '../reclutamiento/segments.service';
import { SurveySyncService, SurveyResponse } from './survey-sync.service';
import { SegmentSyncSubscriber } from './segment-sync.subscriber';
import { ProjectSyncSubscriber } from './project-sync.subscriber';
import { SurveySyncConflict } from './entities/survey-sync-conflict.entity';

const suite = testDbEnabled ? describe : describe.skip;

class FakeSurvey {
  segmentos: any[] = [];
  /** Si es true, responde la lectura conjunta (como el PHP actual); si no, como un Survey sin esa acción. */
  batch = false;
  calls: string[] = [];
  used = new Set<number>();
  clock = Date.parse('2026-03-01T10:00:00Z');
  nextId = 500;
  stamp() {
    this.clock += 1000;
    return new Date(this.clock).toISOString().slice(0, 19).replace('T', ' ');
  }
  add(p: Record<string, unknown>) {
    const row = { id: this.nextId++, proyecto_id: 77, nombre: 'S', valor: 1000, descripcion: null, pregunta_id: null, respuesta_id: null, pregunta_id_add: null, respuesta_id_add: null, afectar_muestra: 1, tipo_contrato: null, pregunta: null, respuesta: null, pregunta_add: null, respuesta_add: null, ...p, modified: this.stamp() };
    this.segmentos.push(row);
    return row;
  }
  post = async (path: string, payload: any): Promise<SurveyResponse> => {
    this.calls.push(path);
    if (path === '/smarter_sync/batch_changes' && this.batch) {
      const empty = { items: [], has_more: false };
      const segments = this.segmentos.filter((s) => payload.segment_projects.includes(s.proyecto_id)).map((s) => ({ ...s }));
      return { status: 200, body: { ok: true, entities: { organization: empty, user: empty, project: empty, membership: empty }, segments } };
    }
    if (path === '/smarter_sync/changes') return { status: 200, body: { ok: true, items: [], has_more: false } };
    if (path === '/smarter_sync/segments') return { status: 200, body: { ok: true, items: this.segmentos.filter((s) => payload.proyecto_ids.includes(s.proyecto_id)).map((s) => ({ ...s })) } };
    if (path === '/smarter_sync/questions') return { status: 200, body: { ok: true, items: [{ id: 9, nombre: 'Estrato', letter: 'C', state: 1 }] } };
    if (path === '/smarter_sync/answers') return { status: 200, body: { ok: true, items: [{ id: 31, nombre: '3' }] } };
    if (payload.event === 'segment.deleted') {
      const i = this.segmentos.findIndex((s) => s.id === payload.data.survey_id);
      if (i < 0) return { status: 404, body: { ok: false } };
      if (this.used.has(payload.data.survey_id)) return { status: 409, body: { ok: false, code: 'SEGMENT_IN_USE', message: 'El segmento ya se usó en liquidaciones' } };
      this.segmentos.splice(i, 1);
      return { status: 200, body: { ok: true } };
    }
    if (payload.event === 'segment.upserted') {
      const d = payload.data;
      let row = d.survey_id ? this.segmentos.find((s) => s.id === d.survey_id) : undefined;
      if (d.survey_id && !row) return { status: 404, body: { ok: false } };
      if (!row) row = this.add({ proyecto_id: d.proyecto_id });
      const { smarter_id: _s, survey_id: _i, ...fields } = d;
      Object.assign(row, fields, { pregunta: d.pregunta_id ? 'Estrato' : null, respuesta: d.respuesta_id ? '3' : null, modified: this.stamp() });
      return { status: 200, body: { ok: true, survey_id: row.id, segmento: { ...row } } };
    }
    return { status: 500, body: null };
  };
}

suite('Sincronización de segmentos con Survey (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let sync: SurveySyncService;
  let segments: SegmentsService;
  let survey: FakeSurvey;
  let ORG: Tenant;
  let R: Tenant;
  let project: RecruitmentProject;

  const repo = () => ds.getRepository(RecruitmentSegment);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await ds.query(`UPDATE survey_sync_outbox SET available_at = now() WHERE status = 'pending'`);
      if ((await sync.processOutbox(100)) === 0) break;
    }
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const config = { get: (k: string) => ({ SURVEY_SYNC_ENABLED: 'true', SURVEY_SYNC_BASE_URL: 'http://survey.test', SURVEY_SYNC_SECRET: 's' })[k] };
    sync = new SurveySyncService(ds, config as any);
    new ProjectSyncSubscriber(ds, sync);
    new SegmentSyncSubscriber(ds, sync);
    segments = new SegmentsService(repo(), ds.getRepository(RecruitmentProject), ds, sync);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true, features: { companies: true, surveySync: true } } as any) as unknown as Tenant);
    R = await t.save(t.create({ name: 'Pork', slug: 'pork', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    survey = new FakeSurvey();
    jest.spyOn(sync, 'post').mockImplementation(survey.post);
    sync.invalidateCache();
    for (const table of ['survey_sync_outbox', 'survey_sync_conflicts', 'survey_sync_cursors', 'recruitment_segments', 'recruitment_project', 'organizations']) await ds.query(`DELETE FROM ${table}`);
    // Proyecto ya vinculado (#77) y sincronizado: la escritura directa no pasa por el subscriber.
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Pork', organizationTenantId: ORG.id, surveyId: 77, surveySyncHash: 'x' } as any);
    project = await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id });
    await ds.query('DELETE FROM survey_sync_outbox');
  });
  afterEach(() => jest.restoreAllMocks());

  it('un segmento creado en Smarter se crea en Survey con su criterio', async () => {
    const s = await segments.create(R.id, { name: 'Estrato 3', value: 12000, affectsSample: true, contractType: 3, questionId: 9, questionLabel: 'Estrato', answerId: 31, answerLabel: '3' });
    expect(s.syncState).toBe('pending');
    await flush();
    expect(survey.segmentos).toHaveLength(1);
    expect(survey.segmentos[0]).toMatchObject({ proyecto_id: 77, nombre: 'Estrato 3', valor: 12000, pregunta_id: 9, respuesta_id: 31, afectar_muestra: 1, tipo_contrato: 3 });
    const list = await segments.list(R.id);
    expect(list.segments[0]).toMatchObject({ syncState: 'synced', surveyId: survey.segmentos[0].id });
  });

  it('con la lectura conjunta, una consulta completa hace una sola llamada a Survey', async () => {
    survey.batch = true;
    survey.add({ nombre: 'Bono calidad', valor: 50000 });
    await sync.pullTenant(ORG.id);
    expect(survey.calls).toEqual(['/smarter_sync/batch_changes']);
    expect((await segments.list(R.id)).segments.map((s) => s.name)).toEqual(['Bono calidad']);
  });
  it('un proyecto que no venía en la lectura conjunta se pide aparte y no pierde sus segmentos', async () => {
    survey.add({ nombre: 'Bono calidad', valor: 50000 });
    await sync.pullTenant(ORG.id);
    survey.calls = [];
    await sync.segments.pull(ORG.id, { projectIds: [], items: [] });
    expect(survey.calls).toEqual(['/smarter_sync/segments']);
    expect((await segments.list(R.id)).segments).toHaveLength(1);
  });
  it('trae los segmentos de Survey, sus cambios y sus borrados', async () => {
    const a = survey.add({ nombre: 'Bono calidad', valor: 50000, afectar_muestra: 0 });
    survey.add({ nombre: 'Efectiva', valor: 10000, pregunta_id: 9, respuesta_id: 31, pregunta: 'Estrato', respuesta: '3' });
    await sync.pullTenant(ORG.id);
    let list = (await segments.list(R.id)).segments;
    expect(list.map((s) => s.name).sort()).toEqual(['Bono calidad', 'Efectiva']);
    expect(list.find((s) => s.name === 'Efectiva')).toMatchObject({ questionLabel: 'Estrato', answerLabel: '3', syncState: 'synced' });

    a.valor = 60000;
    a.modified = survey.stamp();
    await sync.pullTenant(ORG.id);
    expect((await repo().findOneByOrFail({ surveyId: a.id })).value).toBe(60000);

    survey.segmentos = survey.segmentos.filter((s) => s.id !== a.id);
    await sync.pullTenant(ORG.id);
    list = (await segments.list(R.id)).segments;
    expect(list.map((s) => s.name)).toEqual(['Efectiva']);
    expect(await ds.query(`SELECT 1 FROM survey_sync_outbox WHERE status = 'pending'`)).toHaveLength(0);
  });

  it('borrar en Smarter lo borra en Survey', async () => {
    const s = await segments.create(R.id, { name: 'Temporal', value: 1 });
    await flush();
    await segments.remove(R.id, s.id);
    await flush();
    expect(survey.segmentos).toHaveLength(0);
    await sync.pullTenant(ORG.id); // no se resucita
    expect((await segments.list(R.id)).segments).toHaveLength(0);
  });

  it('si Survey no deja borrarlo (en uso), se restaura en Smarter con un conflicto', async () => {
    const s = await segments.create(R.id, { name: 'Usado', value: 1 });
    await flush();
    survey.used.add(survey.segmentos[0].id);
    await segments.remove(R.id, s.id);
    await flush();
    expect((await segments.list(R.id)).segments.map((x) => x.name)).toEqual(['Usado']);
    const [c] = await ds.getRepository(SurveySyncConflict).find({ where: { entity: 'segment' } });
    expect(c.message).toContain('Se restauró');
  });

  it('un cambio en Smarter no vuelve como eco y no se reenvía', async () => {
    const s = await segments.create(R.id, { name: 'A', value: 100 });
    await flush();
    await segments.update(R.id, s.id, { value: 150 });
    await flush();
    await sync.pullTenant(ORG.id);
    await flush();
    expect(survey.segmentos[0].valor).toBe(150);
    expect((await repo().findOneByOrFail({ id: s.id })).value).toBe(150);
    expect(await ds.getRepository(SurveySyncConflict).count()).toBe(0);
  });

  it('el segmento espera si el proyecto aún no está en Survey', async () => {
    await ds.getRepository(RecruitmentProject).update({ id: project.id }, { surveyId: null });
    await segments.create(R.id, { name: 'Espera', value: 5 });
    await sync.processOutbox(10);
    const [row] = await ds.query(`SELECT status, last_error FROM survey_sync_outbox WHERE entity = 'segment'`);
    expect(row.status).toBe('pending');
    expect(row.last_error).toContain('aún no está en Survey');
  });

  it('sin sincronización no se pueden usar criterios y nada se envía', async () => {
    await ds.getRepository(RecruitmentProject).update({ id: project.id }, { organizationTenantId: null });
    await expect(segments.create(R.id, { name: 'X', value: 1, questionId: 9, answerId: 31 })).rejects.toThrow('criterios');
    const s = await segments.create(R.id, { name: 'Local', value: 1 });
    expect(s.syncState).toBe('local');
    await flush();
    expect(survey.segmentos).toHaveLength(0);
  });

  it('valida el criterio: respuesta obligatoria y segunda pregunta distinta', async () => {
    await expect(segments.create(R.id, { name: 'X', value: 1, questionId: 9 })).rejects.toThrow('respuesta');
    await expect(segments.create(R.id, { name: 'X', value: 1, questionId: 9, answerId: 31, questionIdAdd: 9, answerIdAdd: 31 })).rejects.toThrow('otra pregunta');
    await expect(segments.create(R.id, { name: 'X', value: -1 })).rejects.toThrow('valor');
  });
});
