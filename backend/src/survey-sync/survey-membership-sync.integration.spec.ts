/**
 * Vinculaciones de Survey (`users_proyectos`) → membresías y contactos locales. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest survey-membership-sync
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource, IsNull } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ContactNetworkService } from '../contact-network/contact-network.service';
import { SurveySyncService } from './survey-sync.service';
import { RecordsService } from '../records/records.service';
import { Note } from '../records/note.entity';
import { Activity } from '../records/activity.entity';
import { EmailUnsubscribe } from '../providers/email-unsubscribe.entity';
import { ENSURE_RECRUITMENT_FIELDS_SQL, recruitmentFieldsParam } from '../reclutamiento/recruitment-contact-fields';
const suite = testDbEnabled ? describe : describe.skip;
suite('Vinculaciones de Survey → membresías (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let sync: SurveySyncService;
  let ORG: Tenant;
  let ACTIVE: Tenant; // proyecto Survey 100, habilitado
  let INACTIVE: Tenant; // proyecto Survey 200, inhabilitado
  const records = () => ds.getRepository(ClientRecord);
  const mk = (tenant: Tenant, data: Partial<ClientRecord>) => records().save(records().create({ tenantId: tenant.id, ...data } as any) as unknown as ClientRecord);
  const members = (): Promise<any[]> => ds.query('SELECT * FROM project_members ORDER BY survey_membership_id NULLS LAST');
  const locals = (t: Tenant) => records().find({ where: { tenantId: t.id } });
  const drain = async () => {
    for (let i = 0; i < 10 && (await net.processQueue()) > 0; i++);
  };
  const row = (over: Record<string, unknown> = {}) => ({ id: 1, user_id: 10, proyecto_id: 100, proyecto: 'Pork 2026', type_contract: 2, accept: 1, enviado_firma: 1, accept_date: '2026-03-01 10:00:00', ...over });
  let ana: ClientRecord;
  let luis: ClientRecord;
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const recordsService = new RecordsService(records(), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe), {} as any, {} as any, {} as any, ds);
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any, recordsService);
    await net.installTrigger();
    await ds.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_clients_tenant_phone ON clients (tenant_id, LOWER(TRIM(phone))) WHERE phone IS NOT NULL AND phone <> ''`);
    sync = new SurveySyncService(ds, { get: () => undefined } as any, net);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc-m', isOrganization: true } as any) as unknown as Tenant);
    ACTIVE = await t.save(t.create({ name: 'Activo', slug: 'act-m' } as any) as unknown as Tenant);
    INACTIVE = await t.save(t.create({ name: 'Inactivo', slug: 'inact-m' } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert([
      { tenantId: ACTIVE.id, name: 'Activo', organizationTenantId: ORG.id, surveyId: 100, surveyStatus: 2 },
      { tenantId: INACTIVE.id, name: 'Inactivo', organizationTenantId: ORG.id, surveyId: 200, surveyStatus: 0 },
    ] as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM project_members');
    await ds.query('DELETE FROM survey_contact_links');
    await ds.query('DELETE FROM clients');
    await ds.query('DELETE FROM contact_sync_queue');
    await ds.query('UPDATE recruitment_project SET survey_status = 2 WHERE survey_id = 100');
    ana = await mk(ORG, { firstName: 'Ana', fullName: 'Ana Gómez', documentNumber: '1032', phone: '3001112222', city: 'Medellín' } as any);
    luis = await mk(ORG, { firstName: 'Luis', fullName: 'Luis Pérez', documentNumber: '2044', phone: '3005556666' } as any);
    await ds.query('DELETE FROM contact_sync_queue');
    await ds.query(`INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, 10, $2), ($1, 11, $3)`, [ORG.id, ana.id, luis.id]);
  });
  it('última liquidación de Survey: se guarda por encuestador y pasa a su persona (también si se liga después)', async () => {
    await ds.query('DELETE FROM survey_user_liquidations');
    const n = await sync.contacts.applyLiquidations(ORG.id, [
      { id: 10, ultima_liquidacion: '2026-11-20', liquidaciones: 4, modified: '2026-11-21 10:00:00' },
      { id: 99, ultima_liquidacion: '2026-10-01', liquidaciones: 1, modified: '2026-11-21 10:00:00' }, // aún sin persona
      { id: 11, ultima_liquidacion: null, liquidaciones: 0, modified: '2026-11-21 10:00:00' },
    ]);
    expect(n).toBe(2);
    expect((await records().findOneByOrFail({ id: ana.id })).customData).toMatchObject({ ultima_liquidacion: '2026-11-20', liquidaciones_survey: 4 });
    expect((await records().findOneByOrFail({ id: luis.id })).customData).toMatchObject({ ultima_liquidacion: null, liquidaciones_survey: 0 });
    expect(await sync.contacts.refreshLiquidationFields(ORG.id)).toBe(0); // sin cambios, no reescribe
    const pedro = await mk(ORG, { firstName: 'Pedro', documentNumber: '3055' } as any);
    await ds.query(`INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, 99, $2)`, [ORG.id, pedro.id]);
    expect(await sync.contacts.refreshLiquidationFields(ORG.id)).toBe(1);
    expect((await records().findOneByOrFail({ id: pedro.id })).customData).toMatchObject({ ultima_liquidacion: '2026-10-01', liquidaciones_survey: 1 });
  });
  it('sincronización a demanda de un proyecto: trae todas sus vinculaciones de Survey y actualiza los contratos', async () => {
    jest.spyOn(sync, 'isSyncedTenant').mockResolvedValue(true);
    const post = jest.spyOn(sync, 'post').mockResolvedValue({ status: 200, body: { ok: true, users: [], memberships: [row({ accept: 0, enviado_firma: 1 }), row({ id: 2, user_id: 11, accept: 1 })] } } as any);
    expect(await sync.syncProjectMembers(ORG.id, 100)).toEqual({ users: 0, memberships: 2, skipped: 0 });
    expect(post).toHaveBeenCalledWith('/smarter_sync/project_members', { proyecto_id: 100 });
    const m = await members();
    expect(m.map((x) => [x.master_record_id, x.status, x.project_tenant_id])).toEqual([
      [ana.id, 'contract_sent', ACTIVE.id],
      [luis.id, 'contract_signed', ACTIVE.id],
    ]);
    post.mockResolvedValue({ status: 200, body: { ok: true, users: [], memberships: [row({ accept: 1 })] } } as any);
    await sync.syncProjectMembers(ORG.id, 100);
    expect((await members())[0].status).toBe('contract_signed');
    post.mockResolvedValue({ status: 500, body: { ok: false, message: 'caído' } } as any);
    await expect(sync.syncProjectMembers(ORG.id, 100)).rejects.toThrow('Survey respondió 500: caído');
    jest.restoreAllMocks();
  });
  it('proyecto sin cuenta en Smarter: queda solo como historial, sin contactos locales', async () => {
    const r = await sync.memberships.applyBatch(ORG.id, [row({ proyecto_id: 999, proyecto: 'Viejo' }), row({ id: 2, user_id: 11, proyecto_id: 999, accept: 0, enviado_firma: 0 })]);
    expect(r).toMatchObject({ upserted: 2, skipped: 0, projects: [] });
    const m = await members();
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ survey_project_id: 999, survey_project_name: 'Viejo', project_tenant_id: null, project_record_id: null, status: 'contract_signed', contract_type: 2 });
    expect(m[1]).toMatchObject({ status: 'registered' });
  });
  it('salta vinculaciones de usuarios que no están en la base central y filas inválidas', async () => {
    const r = await sync.memberships.applyBatch(ORG.id, [row({ user_id: 77 }), { id: 'x' } as any]);
    expect(r).toMatchObject({ upserted: 0, skipped: 2 });
    expect(await members()).toHaveLength(0);
  });
  it('proyecto vinculado y habilitado: la membresía se une a la cuenta y se crea el contacto local', async () => {
    const r = await sync.memberships.applyBatch(ORG.id, [row(), row({ id: 2, user_id: 11 })]);
    expect(r.projects).toEqual([ACTIVE.id]);
    const m = await members();
    expect(m.every((x) => x.project_tenant_id === ACTIVE.id && x.project_record_id)).toBe(true);
    const l = await locals(ACTIVE);
    expect(l).toHaveLength(2);
    expect(l.find((c) => c.documentNumber === '1032')).toMatchObject({ masterRecordId: ana.id, city: 'Medellín', phone: '3001112222' });
    // Repetir la página no duplica nada.
    await sync.memberships.applyBatch(ORG.id, [row(), row({ id: 2, user_id: 11 })]);
    expect(await members()).toHaveLength(2);
    expect(await locals(ACTIVE)).toHaveLength(2);
  });
  it('liga el contacto local que ya existía por teléfono: toma el nombre de la central y completa lo que le falta', async () => {
    const wa = await mk(ACTIVE, { firstName: 'Luis WhatsApp', phone: '573005556666' } as any); // teléfono de Luis, con el 57 dentro
    await sync.memberships.applyBatch(ORG.id, [row({ id: 2, user_id: 11 })]);
    const l = await locals(ACTIVE);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ id: wa.id, masterRecordId: luis.id, firstName: 'Luis', documentNumber: '2044', fullName: 'Luis Pérez', phone: '573005556666' });
    expect((await members())[0]).toMatchObject({ project_record_id: wa.id });
  });
  it('liga el contacto local que ya existía con la misma cédula y no repite un teléfono de otra persona', async () => {
    const existing = await mk(ACTIVE, { firstName: 'Ana local', documentNumber: '1.032' } as any);
    await mk(ACTIVE, { firstName: 'Otro', documentNumber: '9999', phone: '3005556666' } as any); // teléfono de Luis, otra cédula
    await drain();
    await sync.memberships.applyBatch(ORG.id, [row(), row({ id: 2, user_id: 11 })]);
    const l = await locals(ACTIVE);
    expect(l.find((c) => c.id === existing.id)).toMatchObject({ masterRecordId: ana.id, firstName: 'Ana', fullName: 'Ana Gómez' });
    expect(l.find((c) => c.masterRecordId === luis.id)).toMatchObject({ phone: null, fullName: 'Luis Pérez' });
    const m = (await members()).filter((x) => x.survey_project_id === 100);
    expect(m).toHaveLength(2);
    expect(m.find((x) => x.master_record_id === ana.id).project_record_id).toBe(existing.id);
  });
  it('la misma persona dos veces en un proyecto: una membresía, la más avanzada', async () => {
    await sync.memberships.applyBatch(ORG.id, [row({ id: 5, accept: 0, enviado_firma: 1 }), row({ id: 6, accept: 0, enviado_firma: 0 }), row({ id: 7 })]);
    const m = await members();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ survey_membership_id: 7, status: 'contract_signed' });
  });
  it('proyecto inhabilitado: membresía unida a la cuenta pero sin crear contactos', async () => {
    const r = await sync.memberships.applyBatch(ORG.id, [row({ proyecto_id: 200 })]);
    expect(r.projects).toEqual([]);
    expect(await members()).toEqual([expect.objectContaining({ project_tenant_id: INACTIVE.id, project_record_id: null })]);
    expect(await locals(INACTIVE)).toHaveLength(0);
    expect(await net.materializeProject(INACTIVE.id)).toBe(0);
  });
  it('al habilitar el proyecto, la tarea diaria crea los contactos del historial', async () => {
    await ds.query('UPDATE recruitment_project SET survey_status = 0 WHERE survey_id = 100');
    await sync.memberships.applyBatch(ORG.id, [row(), row({ id: 2, user_id: 11 })]);
    expect(await locals(ACTIVE)).toHaveLength(0);
    await ds.query('UPDATE recruitment_project SET survey_status = 1 WHERE survey_id = 100');
    const r = await net.dailyMaintenance();
    expect(r.materialized).toBe(2);
    expect(await locals(ACTIVE)).toHaveLength(2);
  });
  it('al vincular una cuenta que ya tenía a la persona, queda una sola membresía con los datos de Survey', async () => {
    await ds.query('UPDATE recruitment_project SET survey_id = NULL WHERE tenant_id = $1', [ACTIVE.id]);
    await sync.memberships.applyBatch(ORG.id, [row()]); // historial: #100 aún no es de ninguna cuenta
    const own = await mk(ACTIVE, { firstName: 'Anita', documentNumber: '1032' } as any);
    await drain(); // membresía propia de la cuenta
    expect(await members()).toHaveLength(2);
    await ds.query('UPDATE recruitment_project SET survey_id = 100 WHERE tenant_id = $1', [ACTIVE.id]);
    await net.materializeProject(ACTIVE.id);
    const m = await members();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ project_tenant_id: ACTIVE.id, project_record_id: own.id, survey_project_id: 100, survey_membership_id: 1, status: 'contract_signed' });
    // La siguiente lectura de Survey no choca con el índice único.
    await sync.memberships.applyBatch(ORG.id, [row({ accept: 0, enviado_firma: 1 })]);
    expect(await members()).toEqual([expect.objectContaining({ status: 'contract_sent' })]);
  });
  it('un contacto creado a mano en la cuenta toma la membresía del historial en vez de crear otra', async () => {
    await ds.query('UPDATE recruitment_project SET survey_status = 0 WHERE survey_id = 100');
    await sync.memberships.applyBatch(ORG.id, [row()]);
    await ds.query('UPDATE recruitment_project SET survey_status = 2 WHERE survey_id = 100');
    const local = await mk(ACTIVE, { firstName: 'Ana', documentNumber: '1032' } as any);
    await drain();
    const m = await members();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ survey_membership_id: 1, project_tenant_id: ACTIVE.id, project_record_id: local.id, status: 'contract_signed' });
  });
  it('cambios en la persona central no tocan proyectos inhabilitados al momento; la tarea diaria los pone al día', async () => {
    await sync.memberships.applyBatch(ORG.id, [row()]); // crea el local en ACTIVE
    const [local] = await locals(ACTIVE);
    // Contacto en el proyecto inhabilitado ligado a Ana.
    const old = await mk(INACTIVE, { firstName: 'Ana', documentNumber: '1032' } as any);
    await drain();
    expect((await records().findOneByOrFail({ id: old.id })).masterRecordId).toBe(ana.id);
    await ds.query('DELETE FROM contact_sync_queue');
    await records().update({ id: ana.id }, { city: 'Bogotá', email: 'ana@x.co' } as any);
    await drain();
    expect(await records().findOneByOrFail({ id: local.id })).toMatchObject({ city: 'Bogotá', email: 'ana@x.co' });
    const before = await records().findOneByOrFail({ id: old.id });
    expect(before.city).not.toBe('Bogotá');
    expect(await net.refreshInactiveProjects()).toBeGreaterThan(0);
    expect(await records().findOneByOrFail({ id: old.id })).toMatchObject({ city: 'Bogotá', email: 'ana@x.co', phone: '3001112222' });
  });
  describe('duplicados en la cuenta', () => {
    const alive = (t: Tenant) => records().find({ where: { tenantId: t.id, deletedAt: IsNull() } as any });
    it('al ponerle cédula a un contacto propio, se fusiona con el que se creó al vincular y conserva su historial', async () => {
      const own = await mk(ACTIVE, { firstName: 'Anita', phone: '3209990000' } as any);
      await ds.getRepository(Note).save({ tenantId: ACTIVE.id, recordId: own.id, content: 'Llamó ayer' } as any);
      await drain();
      await sync.memberships.applyBatch(ORG.id, [row()]); // no coincide: se crea un contacto nuevo para Ana
      expect(await alive(ACTIVE)).toHaveLength(2);
      await records().update({ id: own.id }, { documentNumber: '1032' } as any);
      await drain();
      const l = await alive(ACTIVE);
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ id: own.id, masterRecordId: ana.id, fullName: 'Ana Gómez', firstName: 'Ana', phone: '3209990000', city: 'Medellín' });
      expect(await ds.getRepository(Note).count({ where: { recordId: own.id } })).toBe(1);
      const m = await members();
      expect(m).toHaveLength(1);
      expect(m[0]).toMatchObject({ project_record_id: own.id, survey_membership_id: 1, status: 'contract_signed' });
      expect((await records().findOneByOrFail({ id: ana.id })).fullName).toBe('Ana Gómez');
    });
    it('cuando Survey agrega el teléfono, se liga el contacto propio con ese número y se fusiona', async () => {
      await records().update({ id: ana.id }, { phone: null, countryCode: null } as any);
      await ds.query('DELETE FROM contact_sync_queue');
      const own = await mk(ACTIVE, { firstName: 'Ana WhatsApp', phone: '573207778888' } as any);
      await drain();
      await sync.memberships.applyBatch(ORG.id, [row()]);
      expect(await alive(ACTIVE)).toHaveLength(2);
      await records().update({ id: ana.id }, { phone: '3207778888', countryCode: '+57' } as any); // llegó de Survey
      await drain();
      const l = await alive(ACTIVE);
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ id: own.id, masterRecordId: ana.id, fullName: 'Ana Gómez', documentNumber: '1032' });
      expect((await members())[0]).toMatchObject({ project_record_id: own.id });
    });
  });
  describe('campos de contrato firmado en la central', () => {
    const central = async (id: string) => (await records().findOneByOrFail({ id })).customData as any;
    it('se calculan solos desde las membresías y se pueden filtrar en Contactos', async () => {
      await sync.memberships.applyBatch(ORG.id, [row({ accept: 0, enviado_firma: 0 })]);
      expect((await central(ana.id)).ha_firmado_contrato).toBe(false);
      expect((await central(ana.id)).proyectos_contrato_firmado ?? null).toBeNull();
      await sync.memberships.applyBatch(ORG.id, [row(), row({ id: 3, proyecto_id: 999, proyecto: 'Sillines' })]);
      expect(await central(ana.id)).toMatchObject({ ha_firmado_contrato: true, proyectos_contrato_firmado: 'Pork 2026, Sillines' });
      expect(await central(luis.id)).toMatchObject({ ha_firmado_contrato: false }); // persona nueva: arranca en «no»
      expect(await net.refreshContractFields()).toBe(0); // ya está todo al día: no reescribe nada
      const recordsService = new RecordsService(records(), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe), {} as any, {} as any, {} as any, ds);
      const signed = await recordsService.filteredQuery(ORG.id, [{ field: 'ha_firmado_contrato', operator: 'equals', value: 'true' }]).getMany();
      expect(signed.map((c) => c.id)).toEqual([ana.id]);
      expect(await recordsService.filteredQuery(ORG.id, [{ field: 'ha_firmado_contrato', operator: 'equals', value: 'false' }]).getCount()).toBe(1);
      const inSillines = await recordsService.filteredQuery(ORG.id, [{ field: 'proyectos_contrato_firmado', operator: 'contains', value: 'sillines' }]).getCount();
      expect(inSillines).toBe(1);
      // Si se retira de todos, vuelve a «no».
      await ds.query(`UPDATE project_members SET status = 'withdrawn' WHERE master_record_id = $1`, [ana.id]);
      expect(await central(ana.id)).toMatchObject({ ha_firmado_contrato: false, proyectos_contrato_firmado: null });
    });
    it('una edición a mano se corrige con el recálculo y los campos se definen en la organización', async () => {
      await sync.memberships.applyBatch(ORG.id, [row()]);
      await records().update({ id: ana.id }, { customData: { ha_firmado_contrato: false, otra: 1 } } as any);
      expect(await net.refreshContractFields()).toBeGreaterThan(0);
      expect(await central(ana.id)).toMatchObject({ ha_firmado_contrato: true, proyectos_contrato_firmado: 'Pork 2026', otra: 1 });
      await net.ensureContractFields();
      await net.ensureContractFields();
      const defs = await ds.query(`SELECT field_key, field_type FROM custom_fields WHERE tenant_id = $1 ORDER BY sort_order`, [ORG.id]);
      expect(defs).toEqual([{ field_key: 'ha_firmado_contrato', field_type: 'boolean' }, { field_key: 'proyectos_contrato_firmado', field_type: 'text' }, { field_key: 'ultima_liquidacion', field_type: 'date' }, { field_key: 'liquidaciones_survey', field_type: 'number' }]);
    });
  });
  describe('campos de Reclutamiento en la cuenta proyecto', () => {
    const fieldsOf = async (t: Tenant) => {
      const [c] = await records().find({ where: { tenantId: t.id, deletedAt: IsNull() } as any });
      return c?.customData as any;
    };
    it('el contacto del proyecto muestra el estado, el tipo y la fecha de su contrato, y cambian con la membresía', async () => {
      await sync.memberships.applyBatch(ORG.id, [row()]);
      expect(await fieldsOf(ACTIVE)).toMatchObject({ estado_proyecto: 'Contrato firmado', tipo_contrato: 'Encuestador coordinado', fecha_aceptacion_contrato: '2026-03-01' });
      await sync.memberships.applyBatch(ORG.id, [row({ accept: 0, enviado_firma: 1, type_contract: 3, accept_date: null })]);
      expect(await fieldsOf(ACTIVE)).toMatchObject({ estado_proyecto: 'Contrato enviado', tipo_contrato: 'Encuestador independiente', fecha_aceptacion_contrato: null });
      // Recalcular no cambia nada si ya está al día; una edición a mano se corrige.
      expect(await net.refreshMemberFields()).toBe(0);
      const [c] = await records().find({ where: { tenantId: ACTIVE.id } });
      await records().update({ id: c.id }, { customData: { ...(c.customData as any), estado_proyecto: 'Retirado' } } as any);
      expect(await net.refreshMemberFields()).toBe(1);
      expect(await fieldsOf(ACTIVE)).toMatchObject({ estado_proyecto: 'Contrato enviado' });
    });
    it('los campos se crean en las cuentas con Reclutamiento activo, una sola vez', async () => {
      await ds.query(`UPDATE tenants SET features = '{"reclutamiento": true}'::jsonb WHERE id = $1`, [ACTIVE.id]);
      await ds.query(ENSURE_RECRUITMENT_FIELDS_SQL, [ACTIVE.id, recruitmentFieldsParam()]);
      await ds.query(ENSURE_RECRUITMENT_FIELDS_SQL, [null, recruitmentFieldsParam()]);
      const defs = await ds.query(`SELECT field_key, field_type, options FROM custom_fields WHERE tenant_id = $1 AND field_group = 'Reclutamiento' ORDER BY sort_order`, [ACTIVE.id]);
      expect(defs.map((d: any) => d.field_key)).toEqual(['estado_proyecto', 'tipo_contrato', 'fecha_aceptacion_contrato', 'survey_user_id']);
      const [sid] = await ds.query(`SELECT validations FROM custom_fields WHERE tenant_id = $1 AND field_key = 'survey_user_id'`, [ACTIVE.id]);
      expect(sid.validations.readOnly).toBeUndefined(); // lo escribe quien crea el usuario en Survey
      expect(defs[0].options).toEqual(['Invitado', 'Registrado', 'Contrato enviado', 'Contrato firmado', 'Activo', 'Retirado', 'Encuestado (validación)']);
      expect(await ds.query(`SELECT 1 FROM custom_fields WHERE tenant_id = $1 AND field_group = 'Reclutamiento'`, [INACTIVE.id])).toHaveLength(0);
    });
  });
  describe('«Invitado» por defecto en la cuenta reclutadora', () => {
    beforeEach(async () => {
      await ds.query(`UPDATE tenants SET features = '{"reclutamiento": true}'::jsonb WHERE id = $1`, [ACTIVE.id]);
    });
    afterEach(async () => {
      await ds.query(`UPDATE tenants SET features = NULL WHERE id = $1`, [ACTIVE.id]);
    });
    const estado = async (id: string) => ((await records().findOneByOrFail({ id })).customData as any)?.estado_proyecto;
    it('lead sin ligar e invitado sin usuario en Survey quedan invitados; con usuario en Survey, registrado', async () => {
      const lead = await mk(ACTIVE, { firstName: 'Lead', phone: '3110000000' } as any);
      const sinSurvey = await mk(ACTIVE, { firstName: 'Eva', documentNumber: '5566' } as any); // crea su persona central, sin usuario en Survey
      const conCedula = await mk(ACTIVE, { firstName: 'Ana', documentNumber: '1032' } as any); // Ana ya es el usuario 10 de Survey
      await drain();
      expect(await estado(lead.id)).toBe('Invitado');
      expect(await estado(sinSurvey.id)).toBe('Invitado');
      expect(await estado(conCedula.id)).toBe('Registrado');
      const [m] = await ds.query(`SELECT status FROM project_members WHERE project_record_id = $1`, [conCedula.id]);
      expect(m.status).toBe('registered');
      // Cuando llega de Survey, toma el estado de Survey.
      await sync.memberships.applyBatch(ORG.id, [row()]);
      expect(await estado(conCedula.id)).toBe('Contrato firmado');
    });
    it('los datos existentes: «Registrado» fuera de Survey pasa a invitado y los contactos sin estado se llenan', async () => {
      const old = await ds.transaction(async (em) => {
        await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
        const [r] = await em.query(`INSERT INTO clients (tenant_id, first_name) VALUES ($1, 'Viejo') RETURNING id`, [ACTIVE.id]);
        await em.query(`UPDATE clients SET custom_data = '{}'::jsonb WHERE id = $1`, [r.id]); // dato previo a la regla
        return r.id as string;
      });
      const eva = await mk(ORG, { firstName: 'Eva', documentNumber: '5566' } as any); // sin usuario en Survey
      await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'registered')`, [ORG.id, eva.id, ACTIVE.id]);
      await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'invited')`, [ORG.id, luis.id, ACTIVE.id]); // Luis sí es usuario de Survey
      await sync.memberships.applyBatch(ORG.id, [row()]); // de Survey: se queda con su estado
      const r = await net.applyInvitedDefault();
      expect(r).toEqual({ memberships: 2, contacts: 1 });
      expect(await estado(old)).toBe('Invitado');
      const rows = await ds.query(`SELECT master_record_id, status FROM project_members WHERE project_tenant_id = $1 ORDER BY status`, [ACTIVE.id]);
      expect(rows).toEqual([
        { master_record_id: ana.id, status: 'contract_signed' },
        { master_record_id: eva.id, status: 'invited' },
        { master_record_id: luis.id, status: 'registered' },
      ]);
      expect(await net.applyInvitedDefault()).toEqual({ memberships: 0, contacts: 0 });
    });
  });
  describe('contacto ligado a un usuario de Survey creado por fuera (survey_user_id)', () => {
    const alive = (t: Tenant) => records().find({ where: { tenantId: t.id, deletedAt: IsNull() } as any });
    it('usuario nuevo de Survey: crea la persona central, la liga y la vinculación de Survey llega al mismo contacto', async () => {
      const calls: number[] = [];
      net.onSurveyLink(() => calls.push(1));
      const c = await mk(ACTIVE, { firstName: 'Pedro', fullName: 'Pedro Ruiz', email: 'pedro@x.co' } as any);
      await records().update({ id: c.id }, { customData: { survey_user_id: 50 } } as any);
      await drain();
      const local = await records().findOneByOrFail({ id: c.id });
      expect(local.masterRecordId).toBeTruthy();
      const [link] = await ds.query(`SELECT record_id FROM survey_contact_links WHERE tenant_id = $1 AND survey_user_id = 50`, [ORG.id]);
      expect(link.record_id).toBe(local.masterRecordId);
      expect(calls.length).toBeGreaterThan(0);
      // La siguiente lectura trae la vinculación con el contrato enviado.
      await sync.memberships.applyBatch(ORG.id, [row({ id: 9, user_id: 50, accept: 0, enviado_firma: 1 })]);
      expect(await alive(ACTIVE)).toHaveLength(1);
      expect(((await records().findOneByOrFail({ id: c.id })).customData as any)).toMatchObject({ estado_proyecto: 'Contrato enviado', survey_user_id: 50 });
    });
    it('usuario de Survey que ya estaba en la central: se liga a esa persona, toma su nombre y se fusiona con su otro contacto', async () => {
      await sync.memberships.applyBatch(ORG.id, [row()]); // crea el contacto de Ana en la cuenta
      const c = await mk(ACTIVE, { firstName: 'Anita', phone: '3209990000' } as any);
      await ds.getRepository(Note).save({ tenantId: ACTIVE.id, recordId: c.id, content: 'nota' } as any);
      await drain();
      await records().update({ id: c.id }, { customData: { survey_user_id: 10 } } as any); // 10 = Ana en Survey
      await drain();
      const l = await alive(ACTIVE);
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ id: c.id, masterRecordId: ana.id, fullName: 'Ana Gómez', documentNumber: '1032' });
      expect((l[0].customData as any).estado_proyecto).toBe('Contrato firmado');
    });
    it('si el usuario de Survey es de otra cédula, no se liga', async () => {
      const c = await mk(ACTIVE, { firstName: 'Otro', documentNumber: '9999' } as any);
      await drain();
      await records().update({ id: c.id }, { customData: { survey_user_id: 10 } } as any);
      await drain();
      expect((await records().findOneByOrFail({ id: c.id })).masterRecordId).not.toBe(ana.id);
    });
  });
});
