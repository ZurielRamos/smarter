/**
 * Sincronización de proyectos con un Survey simulado en memoria (mismas reglas que
 * SmarterSyncController). Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest survey-project-sync
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ProjectService } from '../reclutamiento/project.service';
import { SurveySyncService, SurveyResponse } from './survey-sync.service';
import { OrganizationSyncSubscriber } from './organization-sync.subscriber';
import { ProjectSyncSubscriber } from './project-sync.subscriber';
import { SurveySyncConflict } from './entities/survey-sync-conflict.entity';

const suite = testDbEnabled ? describe : describe.skip;

const EDITABLE = [
  'nombre', 'cliente_id', 'muestra', 'campo_cerrado', 'fecha_cierre_campo', 'descripcion', 'tiene_coordinacion', 'valor_coordinacion',
  'descripcion_coordinacion', 'configuracion_id', 'content_contract', 'content_contract_enc', 'content_contract_coor', 'email_welcome',
  'precios_enc_independiente', 'precios_enc_coordinado', 'bonos', 'id_drive', 'sheet_index', 'whatsapp_pais', 'whatsapp_numero', 'estado',
];

class FakeSurvey {
  clientes: any[] = [];
  proyectos: any[] = [];
  clock = Date.parse('2026-03-01T10:00:00Z');
  calls: { path: string; payload: any }[] = [];
  stamp() {
    this.clock += 1000;
    return new Date(this.clock).toISOString().slice(0, 19).replace('T', ' ');
  }
  addProject(p: Record<string, unknown>) {
    const row = {
      id: this.proyectos.length + 100,
      nombre: 'P', cliente_id: null, muestra: 100, muestra_restante: 100, campo_cerrado: 0, fecha_cierre_campo: null, descripcion: null,
      tiene_coordinacion: 0, valor_coordinacion: null, descripcion_coordinacion: null, configuracion_id: null, content_contract: null,
      content_contract_enc: null, content_contract_coor: null, email_welcome: null, precios_enc_independiente: null, precios_enc_coordinado: null,
      bonos: null, id_drive: null, sheet_index: null, whatsapp_pais: null, whatsapp_numero: null, estado: 1, contrato_version: 1, version: 1,
      id_smarter: null, ...p, modified: this.stamp(),
    };
    this.proyectos.push(row);
    return row;
  }
  edit(row: any, patch: Record<string, unknown>) {
    Object.assign(row, patch, { modified: this.stamp() });
  }
  private page(rows: any[], payload: any) {
    const items = rows
      .filter((r) => r.modified > payload.since || (r.modified === payload.since && r.id > payload.after_id))
      .sort((a, b) => (a.modified === b.modified ? a.id - b.id : a.modified < b.modified ? -1 : 1));
    const page = items.slice(0, payload.limit);
    return { status: 200, body: { ok: true, items: page.map((r) => ({ ...r })), has_more: items.length > page.length } };
  }
  post = async (path: string, payload: any): Promise<SurveyResponse> => {
    this.calls.push({ path, payload });
    if (path === '/smarter_sync/changes') return this.page(payload.entity === 'project' ? this.proyectos : payload.entity === 'user' ? [] : this.clientes, payload);
    if (path === '/smarter_sync/projects') return { status: 200, body: { ok: true, items: this.proyectos.map((p) => ({ id: p.id, nombre: p.nombre, cliente: null, estado: p.estado })) } };
    if (path === '/smarter_sync/project') {
      const p = this.proyectos.find((x) => x.id === payload.id);
      return p ? { status: 200, body: { ok: true, proyecto: { ...p } } } : { status: 404, body: { ok: false, code: 'NOT_FOUND' } };
    }
    const d = payload.data;
    if (payload.event.startsWith('organization')) {
      let c = d.survey_id ? this.clientes.find((x) => x.id === d.survey_id) : undefined;
      if (!c) {
        c = { id: this.clientes.length + 1 };
        this.clientes.push(c);
      }
      Object.assign(c, { nombre: d.nombre, telefono: d.telefono, correo: d.correo, direccion: d.direccion, nit: d.nit, observaciones: d.observaciones, state: d.state, modified: this.stamp() });
      return { status: 200, body: { ok: true, survey_id: c.id, cliente: { ...c } } };
    }
    if (!this.clientes.some((c) => c.id === d.cliente_id)) return { status: 422, body: { ok: false, code: 'CLIENT_NOT_FOUND', message: 'El cliente del proyecto no existe en Survey' } };
    let p = d.survey_id ? this.proyectos.find((x) => x.id === d.survey_id) : this.proyectos.find((x) => x.id_smarter === d.smarter_id);
    if (d.survey_id && !p) return { status: 404, body: { ok: false, code: 'NOT_FOUND' } };
    if (!p) p = this.addProject({ muestra_restante: d.muestra });
    const fields = Object.fromEntries(EDITABLE.map((k) => [k, d[k]]));
    this.edit(p, { ...fields, id_smarter: d.smarter_id });
    return { status: 200, body: { ok: true, survey_id: p.id, proyecto: { ...p } } };
  };
}

suite('Sincronización de proyectos con Survey (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let sync: SurveySyncService;
  let projects: ProjectService;
  let survey: FakeSurvey;
  let ORG: Tenant;
  let OTHER_ORG: Tenant;
  let R: Tenant; // cuenta reclutadora

  const repo = () => ds.getRepository(RecruitmentProject);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await ds.query(`UPDATE survey_sync_outbox SET available_at = now() WHERE status = 'pending'`);
      if ((await sync.processOutbox(100)) === 0) break;
    }
  };
  const outbox = () => ds.query(`SELECT * FROM survey_sync_outbox WHERE entity = 'project' ORDER BY created_at`);
  const conflicts = () => ds.getRepository(SurveySyncConflict).find({ where: { entity: 'project' }, order: { createdAt: 'ASC' } });
  const mkClient = async (name: string, tenant = ORG) => {
    const r = ds.getRepository(Organization);
    return r.save(r.create({ tenantId: tenant.id, name, type: 'client', status: 'active' }));
  };
  const base = (over: Record<string, unknown> = {}) => ({ name: 'Porkcolombia | Frescas', description: '', sample: 300, hasCoordination: false, ...over });

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const config = { get: (k: string) => ({ SURVEY_SYNC_ENABLED: 'true', SURVEY_SYNC_BASE_URL: 'http://survey.test', SURVEY_SYNC_SECRET: 's' })[k] };
    sync = new SurveySyncService(ds, config as any);
    new OrganizationSyncSubscriber(ds, sync);
    new ProjectSyncSubscriber(ds, sync);
    projects = new ProjectService(repo(), ds.getRepository(Tenant), ds.getRepository(Organization), {} as any, sync);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc', isOrganization: true, features: { companies: true, surveySync: true } } as any) as unknown as Tenant);
    OTHER_ORG = await t.save(t.create({ name: 'Otra org', slug: 'otra', isOrganization: true, features: { companies: true } } as any) as unknown as Tenant);
    R = await t.save(t.create({ name: 'Porkcolombia', slug: 'pork', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    survey = new FakeSurvey();
    jest.spyOn(sync, 'post').mockImplementation(survey.post);
    sync.invalidateCache();
    for (const table of ['survey_sync_outbox', 'survey_sync_conflicts', 'survey_sync_cursors', 'recruitment_project', 'organizations']) {
      await ds.query(`DELETE FROM ${table}`);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('crea el proyecto en Survey con su cliente y guarda el id', async () => {
    const client = await mkClient('Porkcolombia');
    await flush(); // el cliente llega primero a Survey
    const saved = await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id, driveId: 'abc', whatsappCountry: 'CO', whatsappNumber: '300 111 2222' }, true);
    expect(saved.surveySync.active).toBe(true);
    await flush();
    expect(survey.proyectos).toHaveLength(1);
    expect(survey.proyectos[0]).toMatchObject({ nombre: 'Porkcolombia | Frescas', cliente_id: 1, muestra: 300, muestra_restante: 300, id_drive: 'abc', whatsapp_numero: '3001112222', id_smarter: R.id });
    const p = await repo().findOneByOrFail({ tenantId: R.id });
    expect(p).toMatchObject({ surveyId: survey.proyectos[0].id, sampleRemaining: 300, surveyVersion: 1 });
  });

  it('espera a que el cliente esté en Survey antes de enviar el proyecto', async () => {
    const client = await mkClient('Nuevo');
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    // El cliente y el proyecto están en cola; el proyecto puede salir primero.
    await ds.query(`UPDATE survey_sync_outbox SET created_at = now() - interval '1 hour' WHERE entity = 'project'`);
    await sync.processOutbox(1);
    const [row] = await outbox();
    expect(row).toMatchObject({ status: 'pending', attempts: 1 });
    expect(row.last_error).toContain('aún no está en Survey');
    await flush();
    expect(survey.proyectos[0]?.cliente_id).toBe(1);
  });

  it('exige cliente y muestra cuando la organización sincroniza, pero no si no sincroniza', async () => {
    await expect(projects.save(R.id, { ...base({ organizationTenantId: ORG.id }) }, true)).rejects.toThrow('cliente');
    const client = await mkClient('C');
    await expect(projects.save(R.id, { ...base({ organizationTenantId: ORG.id, sample: null }), clientOrganizationId: client.id }, true)).rejects.toThrow('muestra');
    await expect(projects.save(R.id, { ...base({ organizationTenantId: ORG.id, hasCoordination: null }), clientOrganizationId: client.id }, true)).rejects.toThrow('coordinación');
    await projects.save(R.id, base({ organizationTenantId: OTHER_ORG.id, sample: null }), true);
    await flush();
    expect(survey.proyectos).toHaveLength(0);
  });

  it('el cliente debe ser una empresa cliente de la organización del proyecto', async () => {
    const foreign = await mkClient('Ajeno', OTHER_ORG);
    await expect(projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: foreign.id }, true)).rejects.toThrow('cliente');
  });

  it('guardar FAQ o landing no reenvía el proyecto', async () => {
    const client = await mkClient('C');
    await flush();
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await flush();
    const calls = survey.calls.filter((c) => c.payload.event === 'project.upserted').length;
    await projects.saveFaq(R.id, { items: [{ question: '¿Qué?', answer: 'Esto' }] });
    await flush();
    expect(survey.calls.filter((c) => c.payload.event === 'project.upserted').length).toBe(calls);
  });

  it('trae los cambios de Survey, incluida la muestra restante, sin eco', async () => {
    const client = await mkClient('C');
    await flush();
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await flush();
    await sync.pullTenant(ORG.id); // eco de lo enviado
    const sent = survey.calls.filter((c) => c.payload.event === 'project.upserted').length;
    survey.edit(survey.proyectos[0], { bonos: 'Bono por calidad', muestra_restante: 250, campo_cerrado: 1, fecha_cierre_campo: '2026-03-02 08:00:00' });
    await sync.pullTenant(ORG.id);
    const p = await repo().findOneByOrFail({ tenantId: R.id });
    expect(p).toMatchObject({ bonuses: 'Bono por calidad', sampleRemaining: 250, fieldClosed: true });
    expect(p.fieldClosedAt?.toISOString()).toBe('2026-03-02T08:00:00.000Z');
    await flush();
    expect(survey.calls.filter((c) => c.payload.event === 'project.upserted').length).toBe(sent);
    // Solo la muestra restante: se aplica sin conflicto ni envío.
    survey.edit(survey.proyectos[0], { muestra_restante: 200 });
    await sync.pullTenant(ORG.id);
    expect((await repo().findOneByOrFail({ tenantId: R.id })).sampleRemaining).toBe(200);
    expect(await conflicts()).toHaveLength(0);
  });

  it('los proyectos de Survey sin vincular no se tocan', async () => {
    survey.addProject({ nombre: 'Suelto' });
    await sync.pullTenant(ORG.id);
    expect(await repo().count()).toBe(0);
  });

  it('vincular trae los datos de Survey y escribe id_smarter allí', async () => {
    const client = await mkClient('Pork');
    await flush();
    const existing = survey.addProject({ nombre: 'Frescas 2026', cliente_id: 1, muestra: 500, muestra_restante: 120, bonos: 'B', id_drive: 'drive-1' });
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    // Antes de enviarlo, se vincula con el que ya existe: no se crea uno nuevo.
    await projects.linkSurveyProject(R.id, existing.id);
    await flush();
    expect(survey.proyectos).toHaveLength(1);
    expect(survey.proyectos[0]).toMatchObject({ nombre: 'Frescas 2026', muestra: 500, bonos: 'B', id_smarter: R.id });
    const p = await repo().findOneByOrFail({ tenantId: R.id });
    expect(p).toMatchObject({ surveyId: existing.id, name: 'Frescas 2026', sample: 500, sampleRemaining: 120, driveId: 'drive-1', clientOrganizationId: client.id });
  });

  it('no deja vincular un proyecto de Survey que ya está vinculado a otra cuenta', async () => {
    const client = await mkClient('Pork');
    await flush();
    const t = ds.getRepository(Tenant);
    const R2 = await t.save(t.create({ name: 'Otra', slug: 'otra-r', features: { reclutamiento: true } } as any) as unknown as Tenant);
    const existing = survey.addProject({ nombre: 'X', cliente_id: 1 });
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await projects.linkSurveyProject(R.id, existing.id);
    await projects.save(R2.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await expect(projects.linkSurveyProject(R2.id, existing.id)).rejects.toThrow('ya está vinculado');
  });

  it('un id survey escrito a mano antes de sincronizar se vincula, no se pisa', async () => {
    const client = await mkClient('Pork');
    const existing = survey.addProject({ nombre: 'Original', cliente_id: 1, muestra: 900, bonos: 'No tocar' });
    // Sin organización que sincronice: el id solo se guarda.
    await projects.save(R.id, { ...base({ surveyId: existing.id, organizationTenantId: OTHER_ORG.id }) }, true);
    await flush();
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await flush();
    expect(survey.proyectos).toHaveLength(1);
    expect(survey.proyectos[0]).toMatchObject({ nombre: 'Original', bonos: 'No tocar', muestra: 900 });
    expect((await repo().findOneByOrFail({ tenantId: R.id })).name).toBe('Original');
  });

  it('si ambos cambian, gana el más reciente', async () => {
    const client = await mkClient('C');
    await flush();
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    await flush();
    await sync.pullTenant(ORG.id);
    await projects.save(R.id, { ...base(), bonuses: 'local' }, true);
    survey.clock = Date.now() + 60_000;
    survey.edit(survey.proyectos[0], { bonos: 'remoto' });
    await sync.pullTenant(ORG.id);
    expect((await repo().findOneByOrFail({ tenantId: R.id })).bonuses).toBe('remoto');
    expect((await conflicts()).map((c) => c.code)).toEqual(['REMOTE_WINS']);
    await flush();
    expect(survey.proyectos[0].bonos).toBe('remoto');
  });

  it('reconcile encola los proyectos de la organización que Survey no tiene', async () => {
    const client = await mkClient('C');
    await flush();
    jest.spyOn(sync, 'globalEnabled', 'get').mockReturnValue(false);
    await projects.save(R.id, { ...base({ organizationTenantId: ORG.id }), clientOrganizationId: client.id }, true);
    jest.restoreAllMocks();
    jest.spyOn(sync, 'post').mockImplementation(survey.post);
    sync.invalidateCache();
    expect(await outbox()).toHaveLength(0);
    expect((await sync.reconcile(ORG.id)).enqueued).toBe(1);
    await flush();
    expect(survey.proyectos).toHaveLength(1);
    expect((await sync.reconcile(ORG.id)).enqueued).toBe(0);
  });
});
