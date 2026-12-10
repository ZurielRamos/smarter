/**
 * Historial de estados de las membresías y línea de tiempo. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest project-member-history
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ContactNetworkService } from './contact-network.service';

const suite = testDbEnabled ? describe : describe.skip;

suite('Historial de estados de las membresías (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let net: ContactNetworkService;
  let ORG: Tenant;
  let P: Tenant;
  let master: string;
  let local: string;
  let agentA: string;
  let agentB: string;

  const user = async (name: string) => {
    const [u] = await ds.query(`INSERT INTO users (email, name, password) VALUES ($1, $2, 'x') RETURNING id`, [`${name}-${Math.random()}@t.co`, name]);
    return u.id as string;
  };
  const history = () => ds.query(`SELECT * FROM project_member_status_history ORDER BY changed_at, id`);

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any, {} as any);
    await net.installTrigger();
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Central', slug: 'rc-hist', isOrganization: true } as any) as unknown as Tenant);
    P = await t.save(t.create({ name: 'Frescas', slug: 'p-hist' } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM project_member_status_history');
    await ds.query('DELETE FROM project_members');
    await ds.query('DELETE FROM activities');
    await ds.query('DELETE FROM clients');
    agentA = await user('Ana');
    agentB = await user('Beto');
    [{ id: master }] = await ds.query(`INSERT INTO clients (tenant_id, full_name, document_number) VALUES ($1, 'Luis Pérez', '1032') RETURNING id`, [ORG.id]);
    [{ id: local }] = await ds.query(`INSERT INTO clients (tenant_id, full_name, assigned_to) VALUES ($1, 'Luis Pérez', $2) RETURNING id`, [P.id, agentA]);
  });

  const member = async (status: string, extra = '') => {
    const [m] = await ds.query(
      `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, project_record_id, status${extra ? ', ' + extra.split('=')[0] : ''})
       VALUES ($1, $2, $3, $4, $5${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`,
      [ORG.id, master, P.id, local, status],
    );
    return m.id as string;
  };

  it('registra cada cambio de estado con el agente asignado en ese momento', async () => {
    const id = await member('invited');
    await ds.query(`UPDATE clients SET assigned_to = $2 WHERE id = $1`, [local, agentB]);
    await ds.query(`UPDATE project_members SET status = 'contract_sent' WHERE id = $1`, [id]);
    const rows = await history();
    expect(rows.map((r: any) => [r.from_status, r.to_status, r.assigned_to])).toEqual([
      [null, 'invited', agentA],
      ['invited', 'contract_sent', agentB],
    ]);
    expect(rows[0].source).toBe('invitation');
  });

  it('no registra nada si el estado no cambia', async () => {
    const id = await member('invited');
    await ds.query(`UPDATE project_members SET updated_at = now() WHERE id = $1`, [id]);
    await ds.query(`UPDATE project_members SET contract_type = 2 WHERE id = $1`, [id]);
    expect(await history()).toHaveLength(1);
  });

  it('el origen sale de smarter.change_source y la firma usa la fecha del contrato', async () => {
    const id = await member('invited');
    await ds.transaction(async (em) => {
      await em.query(`SELECT set_config('smarter.change_source', 'survey_sync', true)`);
      await em.query(`UPDATE project_members SET status = 'contract_signed', contract_type = 3, contract_accepted_at = '2026-03-01T15:00:00Z' WHERE id = $1`, [id]);
    });
    const [last] = (await history()).slice(-1);
    expect(last).toMatchObject({ to_status: 'contract_signed', source: 'survey_sync', contract_type: 3 });
    expect(new Date(last.event_at).toISOString()).toBe('2026-03-01T15:00:00.000Z');
    expect(new Date(last.changed_at).getTime()).toBeGreaterThan(new Date(last.event_at).getTime());
  });

  it('guarda el último agente que le escribió al contacto', async () => {
    const [inbox] = await ds.query(`INSERT INTO inboxes (tenant_id, name, channel) VALUES ($1, 'WA', 'whatsapp') RETURNING id`, [P.id]);
    const [c] = await ds.query(`INSERT INTO conversations (inbox_id, contact_id, record_id) VALUES ($1, '573001', $2) RETURNING id`, [inbox.id, local]);
    const id = await member('invited');
    await ds.query(`INSERT INTO messages (conversation_id, direction, message_type, content, sender_id) VALUES ($1, 'outbound', 'text', 'hola', $2)`, [c.id, agentB]);
    await ds.query(`UPDATE project_members SET status = 'registered' WHERE id = $1`, [id]);
    expect((await history()).slice(-1)[0].last_agent_id).toBe(agentB);
  });

  it('siembra las membresías que ya existían una sola vez', async () => {
    await member('contract_signed');
    await ds.query('DELETE FROM project_member_status_history');
    await net.installStatusHistory();
    await net.installStatusHistory();
    const rows = await history();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'seed', to_status: 'contract_signed', assigned_to: agentA });
  });

  it('la línea de tiempo calcula el agente a la fecha del hecho con el registro de asignaciones', async () => {
    const id = await member('invited');
    // Ana lo tenía; Beto lo toma por un flujo antes de la firma, aunque Survey lo reporta tarde.
    await ds.query(`INSERT INTO activities (tenant_id, record_id, type, metadata, created_at) VALUES ($1, $2, 'assigned', $3::jsonb, '2026-02-01T00:00:00Z')`, [P.id, local, JSON.stringify({ assignedTo: agentA })]);
    await ds.query(`INSERT INTO activities (tenant_id, record_id, type, metadata, actor_name, created_at) VALUES ($1, $2, 'assigned', $3::jsonb, 'Flujo: invitacion', '2026-02-20T00:00:00Z')`, [
      P.id,
      local,
      JSON.stringify({ assignedTo: agentB, previousAssignedTo: agentA, source: 'flow', sourceId: 'f1', sourceName: 'invitacion' }),
    ]);
    await ds.query(`UPDATE clients SET assigned_to = $2 WHERE id = $1`, [local, agentA]); // al sincronizar, el agente de hoy es otro
    await ds.query(`UPDATE project_members SET status = 'contract_signed', contract_accepted_at = '2026-03-01T00:00:00Z' WHERE id = $1`, [id]);
    const out: any = await net.memberTimeline(ORG.id, master);
    const signed = out.events.find((e: any) => e.toStatus === 'contract_signed');
    expect(signed.agentAtEvent).toMatchObject({ name: 'Beto', basis: 'assignment_log' });
    expect(signed.agentAtChange.name).toBe('Ana');
    expect(signed.viaFlow).toBe(false);
    const viaFlow = out.assignments.find((a: any) => a.viaFlow);
    expect(viaFlow).toMatchObject({ sourceName: 'invitacion', flowId: 'f1' });
    expect(viaFlow.to.name).toBe('Beto');
  });
});
