/**
 * Invitar desde la base central. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest network-invite
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource, IsNull } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { Note } from '../records/note.entity';
import { Activity } from '../records/activity.entity';
import { CustomField } from '../records/custom-field.entity';
import { EmailUnsubscribe } from '../providers/email-unsubscribe.entity';
import { RecordsService } from '../records/records.service';
import { CustomFieldsService } from '../records/custom-fields.service';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { ContactNetworkService } from './contact-network.service';
import { NetworkInviteService } from './network-invite.service';
import { Campaign } from '../campaigns/campaign.entity';
const suite = testDbEnabled ? describe : describe.skip;
suite('Invitar desde la base central (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let invites: NetworkInviteService;
  let campaigns: { assertMetaTemplate: jest.Mock; create: jest.Mock };
  let ORG: Tenant;
  let P: Tenant;
  let OTHER: Tenant;
  let LOOSE: Tenant;
  const records = () => ds.getRepository(ClientRecord);
  const mk = (tenant: Tenant, data: Partial<ClientRecord>) => records().save(records().create({ tenantId: tenant.id, ...data } as any) as unknown as ClientRecord);
  const alive = (t: Tenant) => records().find({ where: { tenantId: t.id, deletedAt: IsNull() } as any });
  const drain = async () => {
    for (let i = 0; i < 10 && (await net.processQueue()) > 0; i++);
  };
  let ana: ClientRecord;
  let luis: ClientRecord;
  let eva: ClientRecord;
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    await ds.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_clients_tenant_phone ON clients (tenant_id, LOWER(TRIM(phone))) WHERE phone IS NOT NULL AND phone <> ''`);
    const recordsService = new RecordsService(records(), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe), {} as any, {} as any, {} as any, ds);
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any, recordsService);
    await net.installTrigger();
    campaigns = {
      assertMetaTemplate: jest.fn(async () => ({ category: 'MARKETING' })),
      create: jest.fn(async (d: any) => ds.getRepository(Campaign).save(ds.getRepository(Campaign).create({ ...d, inboxId: null }) as any)),
    };
    invites = new NetworkInviteService(ds, recordsService, new CustomFieldsService(ds.getRepository(CustomField) as any, ds.getRepository(ClientRecord) as any), net, campaigns as any);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc-inv', isOrganization: true } as any) as unknown as Tenant);
    P = await t.save(t.create({ name: 'Frescas', slug: 'p-inv' } as any) as unknown as Tenant);
    OTHER = await t.save(t.create({ name: 'Sillines', slug: 'o-inv' } as any) as unknown as Tenant);
    LOOSE = await t.save(t.create({ name: 'Suelta', slug: 'l-inv' } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert([
      { tenantId: P.id, name: 'Frescas', organizationTenantId: ORG.id },
      { tenantId: OTHER.id, name: 'Sillines', organizationTenantId: ORG.id },
    ] as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM survey_contact_links');
    await ds.query('DELETE FROM project_members');
    await ds.query('DELETE FROM campaigns');
    await ds.query('DELETE FROM record_lists');
    await ds.query('DELETE FROM clients');
    await ds.query('DELETE FROM contact_sync_queue');
    ana = await mk(ORG, { firstName: 'Ana', fullName: 'Ana Gómez', documentNumber: '1032', phone: '3001112222', city: 'Medellín', customData: { survey: { estadoLabel: 'Activo' } } } as any);
    luis = await mk(ORG, { firstName: 'Luis', fullName: 'Luis Pérez', documentNumber: '2044', phone: '3005556666', city: 'Bogotá', customData: { survey: { estadoLabel: 'Inactivo' } } } as any);
    eva = await mk(ORG, { firstName: 'Eva', fullName: 'Eva Ruiz', documentNumber: '3055', city: 'Medellín' } as any);
    await drain();
    // Luis estuvo en Sillines con contrato firmado; Ana en un proyecto viejo de Survey.
    await ds.query(
      `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'contract_signed');
       `.trim(),
      [ORG.id, luis.id, OTHER.id],
    );
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, survey_project_id, survey_project_name, status) VALUES ($1, $2, 31, 'Frescas - 2024', 'registered')`, [ORG.id, ana.id]);
  });
  it('filtra por campos de los contactos y de la red', async () => {
    expect((await invites.preview(P.id, [{ field: 'city', operator: 'equals', value: 'medellín' }])).total).toBe(2);
    expect((await invites.preview(P.id, [{ field: 'network.project', operator: 'equals', value: 'Sillines' }])).sample.map((s) => s.fullName)).toEqual(['Luis Pérez']);
    expect((await invites.preview(P.id, [{ field: 'network.project', operator: 'contains', value: 'frescas' }])).total).toBe(1);
    expect((await invites.preview(P.id, [{ field: 'network.status', operator: 'equals', value: 'Contrato firmado' }])).total).toBe(1);
    expect((await invites.preview(P.id, [{ field: 'network.project', operator: 'is_empty', value: '' }])).sample.map((s) => s.fullName)).toEqual(['Eva Ruiz']);
    expect((await invites.preview(P.id, [{ field: 'network.surveyState', operator: 'equals', value: 'activo' }])).total).toBe(1);
  });
  it('filtra por el tipo del último contrato y por el más frecuente', async () => {
    // Ana: Coordinador (2024), Coordinador (2025), Independiente (2026) → último: Independiente, más frecuente: Coordinador.
    const contract = (type: number, at: string, survey: number) =>
      ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, survey_project_id, survey_project_name, status, contract_type, contract_accepted_at) VALUES ($1, $2, $3, $4, 'active', $5, $6)`, [ORG.id, ana.id, survey, `P${survey}`, type, at]);
    await contract(1, '2024-03-01T00:00:00Z', 41);
    await contract(1, '2025-03-01T00:00:00Z', 42);
    await contract(3, '2026-03-01T00:00:00Z', 43);
    const names = async (field: string, operator: string, value: string) => (await invites.preview(P.id, [{ field, operator, value }])).sample.map((r) => r.fullName);
    expect(await names('network.lastContractType', 'equals', 'Encuestador independiente')).toEqual(['Ana Gómez']);
    expect(await names('network.lastContractType', 'equals', 'Coordinador')).toEqual([]);
    expect(await names('network.mostContractType', 'equals', 'Coordinador')).toEqual(['Ana Gómez']);
    expect(await names('network.mostContractType', 'is_empty', '')).toEqual(['Eva Ruiz', 'Luis Pérez']);
    expect(await names('network.mostContractType', 'not_equals', 'Coordinador')).toEqual(['Eva Ruiz', 'Luis Pérez']);
  });
  it('no invita a quien está bloqueado en la red o como «No contactar» en Survey', async () => {
    const all = await invites.preview(P.id, []);
    const [one, two] = await ds.query(`SELECT id FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 2`, [ORG.id]);
    await ds.query(`UPDATE clients SET custom_data = coalesce(custom_data, '{}'::jsonb) || '{"red_bloquea": true}'::jsonb WHERE id = $1`, [one.id]);
    await ds.query(`UPDATE clients SET custom_data = coalesce(custom_data, '{}'::jsonb) || '{"survey": {"userId": 1, "recomendado": 3}}'::jsonb WHERE id = $1`, [two.id]);
    const p = await invites.preview(P.id, []);
    expect(p).toMatchObject({ total: all.total - 2, blocked: 2 });
    expect(p.sample.map((s) => s.id)).not.toContain(one.id);
  });
  it('invita: crea los contactos en la cuenta ligados a la central, membresía «Invitado» y una lista para la campaña', async () => {
    const own = await mk(P, { firstName: 'Anita WA', phone: '573001112222' } as any); // Ana ya escribía por WhatsApp
    await drain(); // se liga a Ana por teléfono
    await ds.query('DELETE FROM project_members WHERE project_tenant_id = $1', [P.id]); // simula que aún no era miembro
    const r = await invites.invite(P.id, [{ field: 'city', operator: 'equals', value: 'Medellín' }], 'Medellín diciembre');
    expect(r).toMatchObject({ matched: 2, invited: 2, alreadyInProject: 0, contacts: 2, listName: 'Medellín diciembre' });
    const locals = await alive(P);
    expect(locals).toHaveLength(2);
    expect(locals.find((c) => c.id === own.id)).toMatchObject({ masterRecordId: ana.id, fullName: 'Ana Gómez' });
    expect(locals.find((c) => c.masterRecordId === eva.id)).toMatchObject({ fullName: 'Eva Ruiz', city: 'Medellín' });
    const members = await ds.query('SELECT status, project_record_id FROM project_members WHERE project_tenant_id = $1', [P.id]);
    expect(members.map((m: any) => m.status)).toEqual(['invited', 'invited']);
    expect(locals.every((c) => (c.customData as any)?.estado_proyecto === 'Invitado')).toBe(true);
    const [list] = await ds.query('SELECT tenant_id, type, record_ids FROM record_lists WHERE id = $1', [r.listId]);
    expect(list).toMatchObject({ tenant_id: P.id, type: 'static' });
    expect([...list.record_ids].sort()).toEqual(locals.map((c) => c.id).sort());
    // Invitar de nuevo no duplica contactos ni cambia el estado; cuenta los que ya estaban.
    const again = await invites.invite(P.id, [{ field: 'city', operator: 'equals', value: 'Medellín' }]);
    expect(again).toMatchObject({ matched: 2, invited: 0, alreadyInProject: 2, contacts: 2 });
    expect(await alive(P)).toHaveLength(2);
    expect((await invites.preview(P.id, [{ field: 'network.inProject', operator: 'equals', value: 'false' }])).sample.map((s) => s.fullName)).toEqual(['Luis Pérez']);
  });
  it('un miembro con estado más avanzado conserva su estado al invitarlo', async () => {
    await ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status) VALUES ($1, $2, $3, 'contract_signed')`, [ORG.id, luis.id, P.id]);
    const r = await invites.invite(P.id, [{ field: 'fullName', operator: 'contains', value: 'luis' }]);
    expect(r).toMatchObject({ invited: 0, alreadyInProject: 1, contacts: 1 });
    const [m] = await ds.query('SELECT status FROM project_members WHERE project_tenant_id = $1', [P.id]);
    expect(m.status).toBe('contract_signed');
  });
  it('rechaza cuentas sin organización y filtros de la red desconocidos', async () => {
    await expect(invites.preview(LOOSE.id, [])).rejects.toThrow('no es un proyecto');
    await expect(invites.preview(P.id, [{ field: 'network.otro', operator: 'equals', value: 'x' }])).rejects.toThrow('no válido');
    await expect(invites.invite(P.id, [{ field: 'city', operator: 'equals', value: 'Cali' }])).rejects.toThrow('Ninguna persona');
  });
  it('lista los campos de la organización más los de la red, con los proyectos como opciones', async () => {
    const { fields, organization } = await invites.fields(P.id);
    expect(organization.name).toBe('Research Central');
    expect(fields.find((f) => f.fieldKey === 'network.project')?.options).toEqual(expect.arrayContaining(['Sillines', 'Frescas - 2024']));
  });
  it('la campaña de la invitación sale por WhatsApp con la plantilla de Meta validada y queda marcada', async () => {
    const r = await invites.invite(P.id, [{ field: 'city', operator: 'equals', value: 'Medellín' }], 'Medellín');
    const { id } = await invites.createCampaign(P.id, { listId: r.listId, inboxId: 'inbox-1', templateName: 'invitacion', templateLanguage: 'es', variableMapping: { '1': 'firstName', x: 'mal' } });
    expect(campaigns.assertMetaTemplate).toHaveBeenCalledWith(P.id, 'inbox-1', 'invitacion', 'es', { '1': 'firstName' });
    const c = await ds.getRepository(Campaign).findOneByOrFail({ id });
    expect(c).toMatchObject({ purpose: 'network_invite', channel: 'whatsapp', listId: r.listId, whatsappTemplateName: 'invitacion', whatsappTemplateLanguage: 'es', whatsappTemplateCategory: 'MARKETING', whatsappVariableMapping: { '1': 'firstName' } });
    const [other] = await ds.query(`INSERT INTO record_lists (tenant_id, name, type) VALUES ($1, 'ajena', 'static') RETURNING id`, [OTHER.id]);
    await expect(invites.createCampaign(P.id, { listId: other.id, inboxId: 'inbox-1', templateName: 'invitacion' })).rejects.toThrow('no es de esta cuenta');
    campaigns.assertMetaTemplate.mockRejectedValueOnce(new Error('Elige un canal de WhatsApp de esta cuenta conectado con Meta'));
    await expect(invites.createCampaign(P.id, { listId: r.listId, inboxId: 'qr', templateName: 'invitacion' })).rejects.toThrow('Meta');
  });
  it('quien ya tiene usuario en Survey llega como registrado; los demás como invitados', async () => {
    await ds.query(`INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, 77, $2)`, [ORG.id, eva.id]);
    await invites.invite(P.id, [{ field: 'city', operator: 'equals', value: 'Medellín' }]);
    const rows = await ds.query(`SELECT master_record_id, status FROM project_members WHERE project_tenant_id = $1 ORDER BY status`, [P.id]);
    expect(rows).toEqual([
      { master_record_id: ana.id, status: 'invited' },
      { master_record_id: eva.id, status: 'registered' },
    ]);
    // Si después Ana queda ligada a un usuario de Survey, pasa a registrada.
    await ds.query(`INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, 78, $2)`, [ORG.id, ana.id]);
    const [a] = await ds.query(`SELECT status FROM project_members WHERE project_tenant_id = $1 AND master_record_id = $2`, [P.id, ana.id]);
    expect(a.status).toBe('registered');
    const local = (await alive(P)).find((c) => c.masterRecordId === ana.id);
    expect((local?.customData as any)?.estado_proyecto).toBe('Registrado');
  });
});
