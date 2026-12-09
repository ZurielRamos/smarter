// Estas pruebas cubren la sincronización de segmentos, apagada por defecto.
process.env.SURVEY_SEGMENTS_SYNC = 'true';
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { execSync } from 'child_process';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { ContactOrganization } from '../companies/entities/contact-organization.entity';
import { ClientRecord } from '../records/record.entity';
import { TenantAuditLog } from '../audit/tenant-audit-log.entity';
import { TenantAuditService } from '../audit/tenant-audit.service';
import { CompaniesService } from '../companies/companies.service';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ProjectService } from '../reclutamiento/project.service';
import { SurveySyncService } from './survey-sync.service';
import { OrganizationSyncSubscriber } from './organization-sync.subscriber';
import { ProjectSyncSubscriber } from './project-sync.subscriber';
import { SegmentSyncSubscriber } from './segment-sync.subscriber';
import { SegmentsService } from '../reclutamiento/segments.service';
import { RecruitmentSegment } from '../reclutamiento/entities/recruitment-segment.entity';

/**
 * Prueba de punta a punta contra un Survey real (por ejemplo, el de ddev) con el
 * SmarterSyncController instalado. Se omite si faltan las variables:
 *
 *   SURVEY_E2E_URL=http://survey.ddev.site \
 *   SURVEY_E2E_SECRET=<constante SECRET del controlador> \
 *   SURVEY_E2E_DIR=/ruta/a/survey-paying-controller \
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test \
 *   npx jest survey-sync.e2e --runInBand
 *
 * Usa `ddev mysql` para editar Survey directamente y borra antes los registros «E2E…».
 */
const BASE = process.env.SURVEY_E2E_URL ?? '';
const SECRET = process.env.SURVEY_E2E_SECRET ?? '';
const SURVEY_DIR = process.env.SURVEY_E2E_DIR ?? '';
const enabled = !!BASE && !!SECRET && !!SURVEY_DIR && testDbEnabled;
const sql = (q: string) => execSync(`ddev mysql -N -B -e "${q.replace(/"/g, '\\"')}"`, { cwd: SURVEY_DIR }).toString().trim();
const actor = { id: '00000000-0000-0000-0000-0000000000a1', email: 'e2e@test' };
jest.setTimeout(120000);

(enabled ? describe : describe.skip)('E2E contra Survey real (ddev)', () => {
  let db: TestDb; let sync: SurveySyncService; let companies: CompaniesService; let projects: ProjectService; let segments: SegmentsService;
  let ORG: Tenant; let R1: Tenant; let R2: Tenant;
  const ds = () => db.ds;
  const flush = async () => { for (let i = 0; i < 6; i++) { await ds().query("UPDATE survey_sync_outbox SET available_at = now() WHERE status='pending'"); if ((await sync.processOutbox(100)) === 0) break; } };
  beforeAll(async () => {
    sql("DELETE FROM items WHERE data LIKE '%E2E%'; DELETE FROM detalle_encuestas WHERE segmento_id IN (SELECT id FROM segmentos WHERE nombre LIKE 'E2E%'); DELETE FROM segmentos WHERE nombre LIKE 'E2E%'; DELETE FROM respuestas WHERE nombre LIKE 'E2E%'; DELETE FROM preguntas WHERE nombre LIKE 'E2E%'; DELETE FROM proyectos WHERE nombre LIKE 'E2E%'; DELETE FROM clientes WHERE nombre LIKE 'E2E%'");
    db = await openTestDb();
    const config = { get: (k: string) => ({ SURVEY_SYNC_ENABLED: 'true', SURVEY_SYNC_BASE_URL: BASE, SURVEY_SYNC_SECRET: SECRET } as any)[k] };
    sync = new SurveySyncService(ds(), config as any);
    new OrganizationSyncSubscriber(ds(), sync); new ProjectSyncSubscriber(ds(), sync); new SegmentSyncSubscriber(ds(), sync);
    segments = new SegmentsService(ds().getRepository(RecruitmentSegment), ds().getRepository(RecruitmentProject), ds(), sync);
    companies = new CompaniesService(ds().getRepository(Organization), ds().getRepository(ContactOrganization), ds().getRepository(ClientRecord), ds(), new TenantAuditService(ds().getRepository(TenantAuditLog)), sync);
    projects = new ProjectService(ds().getRepository(RecruitmentProject), ds().getRepository(Tenant), ds().getRepository(Organization), {} as any, sync);
    const t = ds().getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true, features: { companies: true, surveySync: true } } as any) as unknown as Tenant);
    R1 = await t.save(t.create({ name: 'Pork Frescas', slug: 'pork', features: { reclutamiento: true } } as any) as unknown as Tenant);
    R2 = await t.save(t.create({ name: 'Otro proyecto', slug: 'otro', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => { await db?.close(); });

  it('1. primera carga: trae los 19 clientes de Survey', async () => {
    await sync.pullTenant(ORG.id);
    expect(await ds().getRepository(Organization).count({ where: { tenantId: ORG.id } })).toBe(Number(sql('SELECT count(*) FROM clientes')));
    expect(await ds().query("SELECT 1 FROM survey_sync_outbox")).toHaveLength(0);
  });

  it('2. cliente creado en Smarter llega a Survey', async () => {
    const o = await companies.create(ORG.id, actor, { name: 'E2E Cliente Ñandú', type: 'client', documentNumber: '900999', documentType: 'NIT', email: 'e2e@x.co', notes: 'x'.repeat(600) });
    await flush();
    const row = sql("SELECT id, nombre, nit, correo, LENGTH(observaciones), state FROM clientes WHERE nit='900999'");
    expect(row).toContain('E2E Cliente Ñandú');
    expect(row).toContain('600');
    expect((await ds().getRepository(Organization).findOneByOrFail({ id: o.id })).surveyId).toBe(Number(row.split('\t')[0]));
  });

  it('3. proyecto creado en Smarter llega a Survey con todos los campos', async () => {
    const client = await ds().getRepository(Organization).findOneByOrFail({ tenantId: ORG.id, documentNumber: '900999' });
    await projects.save(R1.id, {
      name: 'E2E Porkcolombia | Frescas', description: '<p>Estudio de frescas</p>', organizationTenantId: ORG.id, clientOrganizationId: client.id,
      sample: 350, fieldClosed: false, enabled: true, hasCoordination: true, coordinationValue: '5000', coordinationDescription: 'Coord',
      settlementConfigId: 2, contractIndependent: '<p>Contrato I</p>', contractCoordinated: '<p>Contrato C</p>', contractCoordinator: '<p>Contrato K</p>',
      welcomeEmail: '<p>Hola</p>', pricesIndependent: '10000', pricesCoordinated: '8000', bonuses: 'Bono', driveId: 'drive-e2e', sheetIndex: '2',
      whatsappCountry: 'CO', whatsappNumber: '3001112222',
    }, true);
    await flush();
    const out = await ds().query("SELECT status, last_error FROM survey_sync_outbox WHERE entity='project'");
    const row = sql("SELECT id, nombre, cliente_id, muestra, muestra_restante, tiene_coordinacion, valor_coordinacion, configuracion_id, id_drive, sheet_index, whatsapp_pais, whatsapp_indicativo, whatsapp_numero, estado, id_smarter, bonos FROM proyectos WHERE nombre LIKE 'E2E Pork%'");
    const cols = row.split('\t');
    expect(cols[1]).toBe('E2E Porkcolombia | Frescas');
    expect(cols[3]).toBe('350'); expect(cols[4]).toBe('350');
    expect(cols[11]).toBe('57');
    expect(cols[14]).toBe(R1.id);
    const p = await ds().getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R1.id });
    expect(p.surveyId).toBe(Number(cols[0]));
  });

  it('4. cambios hechos en Survey llegan a Smarter (incluida muestra restante y cierre de campo)', async () => {
    await sync.pullTenant(ORG.id);
    await new Promise((r) => setTimeout(r, 1100));
    sql("UPDATE proyectos SET muestra_restante = 120, bonos = 'Bono editado en Survey', campo_cerrado = 1, fecha_cierre_campo = NOW(), modified = NOW() WHERE nombre LIKE 'E2E Pork%'");
    sql("UPDATE clientes SET correo = 'nuevo@survey.co', modified = NOW() WHERE nit = '900999'");
    await sync.pullTenant(ORG.id);
    const p = await ds().getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R1.id });
    expect(p).toMatchObject({ sampleRemaining: 120, bonuses: 'Bono editado en Survey', fieldClosed: true });
    const c = await ds().getRepository(Organization).findOneByOrFail({ tenantId: ORG.id, documentNumber: '900999' });
    expect(c.email).toBe('nuevo@survey.co');
    await flush();
    expect(await ds().query("SELECT 1 FROM survey_sync_outbox WHERE status <> 'sent'")).toHaveLength(0);
    const conf = await ds().query("SELECT code, message FROM survey_sync_conflicts");
  });

  it('5. vincular un proyecto existente de Survey', async () => {
    const cid = sql("SELECT id FROM clientes WHERE nit='900999'");
    sql(`INSERT INTO proyectos (nombre, cliente_id, muestra, muestra_restante, estado, bonos, tiene_coordinacion, created, modified) VALUES ('E2E Existente', ${cid}, 800, 640, 1, 'Bono viejo', 0, NOW(), NOW())`);
    const sid = Number(sql("SELECT id FROM proyectos WHERE nombre='E2E Existente'"));
    await projects.save(R2.id, { name: 'Temporal', description: '', sample: 1, hasCoordination: false, organizationTenantId: ORG.id, clientOrganizationId: (await ds().getRepository(Organization).findOneByOrFail({ tenantId: ORG.id, documentNumber: '900999' })).id }, true);
    const list = await projects.surveyProjects(R2.id);
    expect(list.find((x) => x.id === sid)).toBeTruthy();
    expect(list.find((x) => x.nombre === 'E2E Porkcolombia | Frescas')?.linkedTenantId).toBe(R1.id);
    const settings = await projects.linkSurveyProject(R2.id, sid);
    expect(settings).toMatchObject({ name: 'E2E Existente', sample: 800, sampleRemaining: 640, bonuses: 'Bono viejo', surveyId: sid });
    await flush();
    expect(sql(`SELECT id_smarter FROM proyectos WHERE id=${sid}`)).toBe(R2.id);
    expect(Number(sql("SELECT count(*) FROM proyectos WHERE nombre LIKE 'E2E%' OR nombre='Temporal'"))).toBe(2);
  });

  it('7. segmentos: alta con criterio, cambio en Survey, borrado y segmento en uso', async () => {
    const pid = Number(sql("SELECT id FROM proyectos WHERE nombre LIKE 'E2E Pork%'"));
    sql(`UPDATE proyectos SET estado = 2 WHERE id = ${pid}`);
    sql(`INSERT INTO preguntas (nombre, letter, ord, proyecto_id, state, created, modified) VALUES ('E2E Estrato', 'C', 1, ${pid}, 1, NOW(), NOW())`);
    const qid = Number(sql(`SELECT id FROM preguntas WHERE nombre = 'E2E Estrato'`));
    // Proyecto versión 1: las respuestas son las filas de `items` (valor en la columna de la pregunta).
    expect(sql(`SELECT version FROM proyectos WHERE id = ${pid}`)).toBe('1');
    sql(`INSERT INTO items (proyecto_id, data, liquidar, created, modified) VALUES (${pid}, '{"A":"1","C":"E2E 3"}', 1, NOW(), NOW()), (${pid}, '{"A":"2","C":"E2E 3"}', 1, NOW(), NOW()), (${pid}, '{"A":"3","C":"E2E 4"}', 1, NOW(), NOW())`);
    const questions = await segments.questions(R1.id);
    expect(questions.find((q) => q.id === qid)).toBeTruthy();
    const answers = await segments.answers(R1.id, qid);
    expect(answers.map((a) => a.nombre)).toEqual(['E2E 3', 'E2E 4']);
    const a3 = answers[0];

    const seg = await segments.create(R1.id, { name: 'E2E Estrato 3', value: 12000, affectsSample: true, contractType: 3, questionId: qid, questionLabel: 'E2E Estrato', answerId: a3.id, answerLabel: a3.nombre });
    const bono = await segments.create(R1.id, { name: 'E2E Bono', value: 50000, affectsSample: false });
    await flush();
    const row = sql("SELECT id, proyecto_id, valor, pregunta_id, respuesta_id, afectar_muestra, tipo_contrato FROM segmentos WHERE nombre = 'E2E Estrato 3'").split('\t');
    expect(row.slice(1)).toEqual([String(pid), '12000', String(qid), String(a3.id), '1', '3']);
    expect(sql(`SELECT estado FROM proyectos WHERE id = ${pid}`)).toBe('1');
    const list = await segments.list(R1.id);
    expect(list.segments.every((s) => s.syncState === 'synced')).toBe(true);
    expect(list.segments.find((s) => s.name === 'E2E Estrato 3')).toMatchObject({ questionLabel: 'E2E Estrato', answerLabel: 'E2E 3' });
    // Un id de respuesta que no es de esa pregunta se rechaza en Survey.
    const bad = await segments.create(R1.id, { name: 'E2E Malo', value: 1, questionId: qid, questionLabel: 'x', answerId: 999999, answerLabel: 'x' });
    await flush();
    expect(sql("SELECT count(*) FROM segmentos WHERE nombre = 'E2E Malo'")).toBe('0');
    expect((await ds().query(`SELECT status FROM survey_sync_outbox WHERE entity_id = $1`, [bad.id]))[0].status).toBe('failed');
    await segments.remove(R1.id, bad.id);

    await new Promise((r) => setTimeout(r, 1100));
    sql("UPDATE segmentos SET valor = 13000, modified = NOW() WHERE nombre = 'E2E Estrato 3'");
    await sync.pullTenant(ORG.id);
    expect((await ds().getRepository(RecruitmentSegment).findOneByOrFail({ id: seg.id })).value).toBe(13000);

    // En uso en una liquidación: Survey no lo deja borrar y vuelve a Smarter.
    const bonoSid = (await ds().getRepository(RecruitmentSegment).findOneByOrFail({ id: bono.id })).surveyId;
    sql(`INSERT INTO detalle_encuestas (segmento_id, unidades, created, modified) VALUES (${bonoSid}, 1, NOW(), NOW())`);
    await segments.remove(R1.id, bono.id);
    await segments.remove(R1.id, seg.id);
    await flush();
    expect(sql("SELECT count(*) FROM segmentos WHERE nombre = 'E2E Estrato 3'")).toBe('0');
    expect(sql("SELECT count(*) FROM segmentos WHERE nombre = 'E2E Bono'")).toBe('1');
    expect((await segments.list(R1.id)).segments.map((s) => s.name)).toEqual(['E2E Bono']);
    await flush();
    await sync.pullTenant(ORG.id);
    expect((await segments.list(R1.id)).segments.map((s) => s.name)).toEqual(['E2E Bono']);
  });

  it('6. firma o interruptor: Survey responde 401 a una firma errónea', async () => {
    const res = await fetch(`${BASE}/smarter_sync/projects`, { method: 'POST', body: '{}', headers: { 'X-Sync-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-Sync-Signature': 'x' } });
    expect(res.status).toBe(401);
  });
});
