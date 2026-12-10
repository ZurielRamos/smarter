/**
 * Pruebas de integración de la sincronización con Survey sobre PostgreSQL real, con un
 * Survey simulado en memoria que cumple el contrato del controlador SmarterSyncController.
 * Se omiten si no hay base de pruebas:
 *
 *   docker run -d --rm --name smarter-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=smarter_test -p 127.0.0.1:55432:5432 postgres
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest survey-sync.integration
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { Organization } from '../companies/entities/organization.entity';
import { ContactOrganization } from '../companies/entities/contact-organization.entity';
import { ClientRecord } from '../records/record.entity';
import { TenantAuditLog } from '../audit/tenant-audit-log.entity';
import { TenantAuditService } from '../audit/tenant-audit.service';
import { CompaniesService } from '../companies/companies.service';
import { SurveySyncService, SurveyResponse } from './survey-sync.service';
import { OrganizationSyncSubscriber } from './organization-sync.subscriber';
import { SurveySyncConflict } from './entities/survey-sync-conflict.entity';
import { SurveySyncCursor } from './entities/survey-sync-cursor.entity';

const suite = testDbEnabled ? describe : describe.skip;
const actor = { id: '00000000-0000-0000-0000-0000000000a1', email: 'ana@cuenta.test' };

interface Row { id: number; nombre: string; telefono: string | null; correo: string | null; direccion: string | null; nit: string | null; observaciones: string | null; state: number; modified: string }

/** Survey simulado: mismas reglas que SmarterSyncController (nombre único, emparejar por NIT, cursor por modified e id). */
class FakeSurvey {
  rows: Row[] = [];
  nextId = 1;
  clock = Date.parse('2026-03-01T10:00:00Z');
  down = false;
  calls: any[] = [];
  private stamp() {
    this.clock += 1000;
    return new Date(this.clock).toISOString().slice(0, 19).replace('T', ' ');
  }
  /** Edición directa en Survey (por su interfaz). */
  edit(id: number, patch: Partial<Row>) {
    const row = this.rows.find((r) => r.id === id)!;
    Object.assign(row, patch, { modified: this.stamp() });
  }
  add(r: Partial<Row>) {
    const row: Row = { id: this.nextId++, nombre: '', telefono: null, correo: null, direccion: null, nit: null, observaciones: null, state: 1, ...r, modified: this.stamp() };
    this.rows.push(row);
    return row;
  }
  post = async (path: string, payload: any): Promise<SurveyResponse> => {
    this.calls.push({ path, payload });
    if (this.down) throw new Error('connect ECONNREFUSED');
    if (path === '/smarter_sync/changes') {
      if (payload.entity === 'project' || payload.entity === 'user' || payload.entity === 'membership' || payload.entity === 'liquidation') return { status: 200, body: { ok: true, items: [], has_more: false } };
      const items = this.rows
        .filter((r) => r.modified > payload.since || (r.modified === payload.since && r.id > payload.after_id))
        .sort((a, b) => (a.modified === b.modified ? a.id - b.id : a.modified < b.modified ? -1 : 1));
      const page = items.slice(0, payload.limit);
      return { status: 200, body: { ok: true, items: page, has_more: items.length > page.length } };
    }
    const d = payload.data;
    const existing = d.survey_id ? this.rows.find((r) => r.id === d.survey_id) : undefined;
    if (d.survey_id && !existing) return { status: 404, body: { ok: false, code: 'NOT_FOUND', message: 'Cliente no existe' } };
    const clash = this.rows.find((r) => r.nombre === d.nombre && r.id !== existing?.id);
    let target = existing;
    if (!target) {
      target = d.nit ? this.rows.find((r) => r.nit === d.nit) : this.rows.find((r) => r.nombre === d.nombre && !r.nit);
      if (!target && clash) return { status: 409, body: { ok: false, code: 'DUPLICATE_NAME', message: 'Nombre repetido' } };
    } else if (clash) {
      return { status: 409, body: { ok: false, code: 'DUPLICATE_NAME', message: 'Nombre repetido' } };
    }
    if (!target) target = this.add({});
    const fields = { nombre: d.nombre, telefono: d.telefono, correo: d.correo, direccion: d.direccion, nit: d.nit, observaciones: d.observaciones, state: d.state };
    Object.assign(target, fields, { modified: this.stamp() });
    return { status: 200, body: { ok: true, survey_id: target.id, cliente: { ...target } } };
  };
}

suite('Sincronización con Survey (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let sync: SurveySyncService;
  let companies: CompaniesService;
  let survey: FakeSurvey;
  let T: Tenant; // organización que sincroniza
  let N: Tenant; // organización que no sincroniza

  const orgs = () => ds.getRepository(Organization);
  const outbox = (tenantId = T.id) => ds.query(`SELECT * FROM survey_sync_outbox WHERE tenant_id = $1 ORDER BY created_at`, [tenantId]);
  const conflicts = () => ds.getRepository(SurveySyncConflict).find({ order: { createdAt: 'ASC' } });
  const mk = (body: Record<string, unknown>, tenant = T) => companies.create(tenant.id, actor, { name: 'Acme', type: 'client', ...body });
  const flush = () => sync.processOutbox(100);
  const rejects = async (p: Promise<unknown>): Promise<any> => {
    try {
      await p;
      return null;
    } catch (e) {
      return e;
    }
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const config = { get: (k: string) => ({ SURVEY_SYNC_ENABLED: 'true', SURVEY_SYNC_BASE_URL: 'http://survey.test', SURVEY_SYNC_SECRET: 's3cret' })[k] };
    sync = new SurveySyncService(ds, config as any);
    new OrganizationSyncSubscriber(ds, sync);
    companies = new CompaniesService(
      orgs(),
      ds.getRepository(ContactOrganization),
      ds.getRepository(ClientRecord),
      ds,
      new TenantAuditService(ds.getRepository(TenantAuditLog)),
      sync,
    );
    const tenants = ds.getRepository(Tenant);
    T = await tenants.save(tenants.create({ name: 'Research Control', slug: 'rc', isOrganization: true, features: { companies: true, surveySync: true } } as any) as unknown as Tenant);
    N = await tenants.save(tenants.create({ name: 'Otra org', slug: 'otra', isOrganization: true, features: { companies: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    survey = new FakeSurvey();
    jest.spyOn(sync, 'post').mockImplementation(survey.post);
    sync.invalidateCache();
    await ds.query('DELETE FROM survey_sync_outbox');
    await ds.query('DELETE FROM survey_sync_conflicts');
    await ds.query('DELETE FROM survey_sync_cursors');
    await ds.query('DELETE FROM contact_organizations');
    await ds.query('DELETE FROM organizations');
  });
  afterEach(() => jest.restoreAllMocks());

  describe('Smarter → Survey', () => {
    it('al crear un cliente lo encola, lo envía y guarda el id de Survey', async () => {
      const o = await mk({ name: 'Acme', documentNumber: '900', documentType: 'NIT', email: 'a@acme.co', phones: [{ number: '3001112222' }] });
      const pending = await outbox();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ status: 'pending', op: 'upsert', entity_id: o.id });

      await flush();
      const saved = await orgs().findOneByOrFail({ id: o.id });
      expect(saved.surveyId).toBe(survey.rows[0].id);
      expect(saved.surveySyncHash).toBeTruthy();
      expect(survey.rows[0]).toMatchObject({ nombre: 'Acme', nit: '900', correo: 'a@acme.co', telefono: '3001112222', state: 1 });
      expect((await outbox())[0].status).toBe('sent');
      expect(survey.calls[0].payload.event).toBe('organization.upserted');
    });

    it('los cambios seguidos se funden en una sola fila y se envía el estado más reciente', async () => {
      const o = await mk({});
      await companies.update(T.id, actor, o.id, { notes: 'uno' });
      await companies.update(T.id, actor, o.id, { notes: 'dos' });
      expect(await outbox()).toHaveLength(1);
      await flush();
      expect(survey.rows[0].observaciones).toBe('dos');
      expect(survey.calls).toHaveLength(1);
    });

    it('no encola empresas que no son cliente ni cuentas que no sincronizan', async () => {
      await mk({ name: 'Sucursal', type: 'establishment' });
      await mk({ name: 'Otro cliente' }, N);
      expect(await outbox()).toHaveLength(0);
      expect(await outbox(N.id)).toHaveLength(0);
    });

    it('un cambio que no afecta a Survey no se envía', async () => {
      const o = await mk({});
      await flush();
      await companies.update(T.id, actor, o.id, { industry: 'Retail', tags: ['a'] });
      expect(await outbox()).toHaveLength(1); // solo la fila ya enviada
    });

    it('eliminar un cliente lo desactiva en Survey', async () => {
      const o = await mk({});
      await flush();
      await companies.remove(T.id, actor, o.id);
      await flush();
      expect(survey.rows[0].state).toBe(0);
      expect(survey.calls.at(-1).payload.event).toBe('organization.deleted');
    });

    it('un cliente eliminado antes de enviarse no llega a Survey', async () => {
      const o = await mk({});
      await companies.remove(T.id, actor, o.id);
      await flush();
      expect(survey.rows).toHaveLength(0);
    });

    it('si Survey no responde, reintenta con espera y no pierde el cambio', async () => {
      await mk({});
      survey.down = true;
      await flush();
      const [row] = await outbox();
      expect(row).toMatchObject({ status: 'pending', attempts: 1 });
      expect(new Date(row.available_at).getTime()).toBeGreaterThan(Date.now());
      expect(row.last_error).toContain('ECONNREFUSED');
      // Al volver Survey y vencer la espera, se envía.
      survey.down = false;
      await ds.query(`UPDATE survey_sync_outbox SET available_at = now()`);
      await flush();
      expect((await outbox())[0].status).toBe('sent');
      expect(survey.rows).toHaveLength(1);
    });

    it('un nombre repetido en Survey queda como fallo permanente con su conflicto', async () => {
      survey.add({ nombre: 'Acme', nit: '111' });
      await mk({ name: 'Acme', documentNumber: '222' });
      await flush();
      const [row] = await outbox();
      expect(row).toMatchObject({ status: 'failed', last_status_code: 409 });
      const [c] = await conflicts();
      expect(c.code).toBe('DUPLICATE_NAME');
      await flush();
      expect(survey.calls).toHaveLength(1); // no reintenta solo
    });

    it('no envía nada con el interruptor global apagado', async () => {
      await mk({});
      jest.spyOn(sync, 'globalEnabled', 'get').mockReturnValue(false);
      expect(await flush()).toBe(0);
      expect(survey.calls).toHaveLength(0);
      expect((await outbox())[0].status).toBe('pending');
    });
  });

  describe('regla de nombre único', () => {
    it('rechaza un cliente con nombre repetido (exacto) en una cuenta que sincroniza', async () => {
      await mk({ name: 'Acme' });
      const e = await rejects(mk({ name: 'Acme' }));
      expect(e?.getResponse?.().code).toBe('DUPLICATE_NAME');
      await mk({ name: 'ACME' }); // la comparación es exacta, como en Survey
    });

    it('cuenta a los clientes eliminados que ya existen en Survey, pero no a los que nunca se enviaron', async () => {
      const sent = await mk({ name: 'Enviado' });
      await flush();
      await companies.remove(T.id, actor, sent.id);
      expect((await rejects(mk({ name: 'Enviado' })))?.getResponse?.().code).toBe('DUPLICATE_NAME');

      const never = await mk({ name: 'Nunca enviado' });
      await companies.remove(T.id, actor, never.id);
      await mk({ name: 'Nunca enviado' });
    });

    it('aplica al editar y no afecta a otros tipos ni a cuentas que no sincronizan', async () => {
      await mk({ name: 'Uno' });
      const dos = await mk({ name: 'Dos' });
      expect((await rejects(companies.update(T.id, actor, dos.id, { name: 'Uno' })))?.getResponse?.().code).toBe('DUPLICATE_NAME');
      await companies.update(T.id, actor, dos.id, { name: 'Dos', notes: 'ok' });
      await mk({ name: 'Uno', type: 'establishment' });
      await mk({ name: 'Uno' }, N);
      await mk({ name: 'Uno' }, N);
    });
  });

  describe('Survey → Smarter', () => {
    it('crea los clientes que no existen en Smarter', async () => {
      survey.add({ nombre: 'Desde Survey', nit: '700', telefono: '311', state: 1 });
      expect(await sync.pullTenant(T.id)).toBe(1);
      const o = await orgs().findOneByOrFail({ tenantId: T.id, name: 'Desde Survey' });
      expect(o).toMatchObject({ type: 'client', documentNumber: '700', documentType: 'NIT', surveyId: survey.rows[0].id, status: 'active' });
      expect(o.phones).toEqual([{ number: '311' }]);
      expect(await outbox()).toHaveLength(0); // no vuelve como eco
    });

    it('vincula por NIT un cliente existente de Smarter en vez de duplicarlo', async () => {
      const mine = await mk({ name: 'Acme SAS', documentNumber: '900', documentType: 'NIT' });
      await ds.query('DELETE FROM survey_sync_outbox');
      survey.add({ nombre: 'Acme S.A.S.', nit: '900' });
      await sync.pullTenant(T.id);
      expect(await orgs().count({ where: { tenantId: T.id } })).toBe(1);
      const o = await orgs().findOneByOrFail({ id: mine.id });
      expect(o).toMatchObject({ surveyId: survey.rows[0].id, name: 'Acme S.A.S.' });
    });

    it('aplica los cambios de Survey y avanza el cursor sin repetirlos', async () => {
      const row = survey.add({ nombre: 'Uno' });
      await sync.pullTenant(T.id);
      survey.edit(row.id, { correo: 'nuevo@uno.co', state: 0 });
      expect(await sync.pullTenant(T.id)).toBe(1);
      const o = await orgs().findOneByOrFail({ tenantId: T.id, surveyId: row.id });
      expect(o).toMatchObject({ email: 'nuevo@uno.co', status: 'inactive' });
      expect(await sync.pullTenant(T.id)).toBe(0);
      expect(await outbox()).toHaveLength(0);
    });

    it('pagina cuando hay más de una página de cambios', async () => {
      for (let i = 0; i < 450; i++) survey.add({ nombre: `Cliente ${i}` });
      await sync.pullTenant(T.id);
      expect(await orgs().count({ where: { tenantId: T.id } })).toBe(450);
    });

    it('el eco de un cambio enviado por Smarter no se reaplica ni se reenvía', async () => {
      const o = await mk({ name: 'Acme', documentNumber: '900' });
      await flush();
      await sync.pullTenant(T.id); // Survey devuelve el cliente que Smarter acaba de enviar
      expect(await outbox()).toHaveLength(1);
      expect((await outbox())[0].status).toBe('sent');
      expect((await orgs().findOneByOrFail({ id: o.id })).name).toBe('Acme');
    });

    it('un cliente de Survey que no cabe en Smarter se registra y no frena a los demás', async () => {
      survey.add({ nombre: 'x'.repeat(201) });
      survey.add({ nombre: 'Bueno' });
      await sync.pullTenant(T.id);
      expect((await conflicts())[0].code).toBe('INVALID_DATA');
      expect(await orgs().count({ where: { tenantId: T.id, name: 'Bueno' } })).toBe(1);
    });

    it('un nombre que ya existe en Smarter con otro documento es un conflicto, no una fusión', async () => {
      await mk({ name: 'Acme', documentNumber: '111' });
      survey.add({ nombre: 'Acme', nit: '222' });
      await sync.pullTenant(T.id);
      expect(await orgs().count({ where: { tenantId: T.id } })).toBe(1);
      expect((await conflicts())[0].code).toBe('DUPLICATE_NAME');
    });
  });

  describe('edición en ambos lados', () => {
    const synced = async () => {
      const o = await mk({ name: 'Acme', documentNumber: '900' });
      await flush();
      await sync.pullTenant(T.id);
      return { o, row: survey.rows[0] };
    };

    it('cambios en campos distintos de Smarter y Survey en momentos distintos no chocan', async () => {
      const { o, row } = await synced();
      survey.edit(row.id, { direccion: 'Calle 9' });
      await sync.pullTenant(T.id);
      await companies.update(T.id, actor, o.id, { notes: 'desde smarter' });
      await flush();
      expect(survey.rows[0]).toMatchObject({ direccion: 'Calle 9', observaciones: 'desde smarter' });
      expect((await orgs().findOneByOrFail({ id: o.id })).address).toBe('Calle 9');
      expect(await conflicts()).toHaveLength(0);
    });

    it('si ambos cambian y Survey es más reciente, gana Survey y se cancela el envío', async () => {
      const { o, row } = await synced();
      await companies.update(T.id, actor, o.id, { notes: 'local' });
      survey.clock = Date.now() + 60_000; // Survey modifica después
      survey.edit(row.id, { observaciones: 'remoto' });
      await sync.pullTenant(T.id);
      expect((await orgs().findOneByOrFail({ id: o.id })).notes).toBe('remoto');
      expect((await conflicts()).map((c) => c.code)).toEqual(['REMOTE_WINS']);
      const pending = (await outbox()).filter((r: any) => r.status === 'pending');
      expect(pending).toHaveLength(0);
    });

    it('si ambos cambian y Smarter es más reciente, gana Smarter y Survey lo recibe', async () => {
      const { o, row } = await synced();
      survey.clock = Date.parse('2026-03-01T11:00:00Z');
      survey.edit(row.id, { observaciones: 'remoto' });
      await companies.update(T.id, actor, o.id, { notes: 'local' });
      await sync.pullTenant(T.id);
      expect((await conflicts()).map((c) => c.code)).toEqual(['LOCAL_WINS']);
      await flush();
      expect(survey.rows[0].observaciones).toBe('local');
      expect((await orgs().findOneByOrFail({ id: o.id })).notes).toBe('local');
    });

    it('un cliente eliminado en Smarter no se restaura si Survey lo reactiva', async () => {
      const { o, row } = await synced();
      await companies.remove(T.id, actor, o.id);
      await flush();
      await sync.pullTenant(T.id);
      survey.edit(row.id, { state: 1 });
      await sync.pullTenant(T.id);
      expect((await conflicts()).map((c) => c.code)).toContain('DELETED_LOCALLY');
      expect(await orgs().count({ where: { id: o.id } })).toBe(0);
    });
  });

  describe('reconciliación y primera carga', () => {
    it('reconcile encola lo que Survey no tiene, incluso lo creado con la sincronización apagada', async () => {
      jest.spyOn(sync, 'globalEnabled', 'get').mockReturnValue(false);
      await mk({ name: 'Creado apagado' });
      expect(await outbox()).toHaveLength(0);
      jest.restoreAllMocks();
      jest.spyOn(sync, 'post').mockImplementation(survey.post);
      sync.invalidateCache();
      expect(await sync.reconcile(T.id)).toEqual({ enqueued: 1 });
      await flush();
      expect(survey.rows.map((r) => r.nombre)).toEqual(['Creado apagado']);
      expect(await sync.reconcile(T.id)).toEqual({ enqueued: 0 });
    });

    it('la primera carga vincula por NIT, trae lo que falta y envía lo que Survey no tiene', async () => {
      const compartido = await mk({ name: 'Compartido', documentNumber: '900' });
      await ds.query('DELETE FROM survey_sync_outbox');
      await mk({ name: 'Solo Smarter', documentNumber: '901' });
      await ds.query('DELETE FROM survey_sync_outbox');
      survey.add({ nombre: 'Compartido', nit: '900' });
      survey.add({ nombre: 'Solo Survey', nit: '902' });
      sync.startBackfill(T.id);
      await new Promise<void>((resolve) => {
        const t = setInterval(() => {
          if (!sync.isBackfilling(T.id)) {
            clearInterval(t);
            resolve();
          }
        }, 20);
      });
      await flush();
      const names = (await orgs().find({ where: { tenantId: T.id } })).map((o) => o.name).sort();
      expect(names).toEqual(['Compartido', 'Solo Smarter', 'Solo Survey']);
      expect(survey.rows.map((r) => r.nombre).sort()).toEqual(['Compartido', 'Solo Smarter', 'Solo Survey']);
      expect((await orgs().findOneByOrFail({ id: compartido.id })).surveyId).toBe(survey.rows[0].id);
    });
  });

  it('guarda el cursor por cuenta', async () => {
    survey.add({ nombre: 'Uno' });
    await sync.pullTenant(T.id);
    const cursor = await ds.getRepository(SurveySyncCursor).findOneByOrFail({ tenantId: T.id, entity: 'organization' });
    expect(cursor.afterId).toBe(1);
    expect(cursor.lastError).toBeNull();
  });
});
