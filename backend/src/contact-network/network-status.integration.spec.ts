/**
 * Estados de las personas en la base central (organizaciones Research). Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { RecruitmentProject } from '../reclutamiento/entities/recruitment-project.entity';
import { NetworkStatusService } from './network-status.service';

const suite = testDbEnabled ? describe : describe.skip;
suite('Estados de la red (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let st: NetworkStatusService;
  let ORG: Tenant;
  let P1: Tenant;
  let projectId: string;
  const person = async (name: string, extra: Record<string, unknown> = {}) => {
    const [r] = await ds.query(`INSERT INTO clients (tenant_id, full_name, document_number, custom_data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`, [
      ORG.id,
      name,
      (extra.doc as string) ?? null,
      JSON.stringify(extra.custom ?? {}),
    ]);
    return r.id as string;
  };
  const member = (masterId: string, status: string, acceptedAt?: string) =>
    ds.query(`INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status, contract_accepted_at) VALUES ($1, $2, $3, $4, $5)`, [
      ORG.id,
      masterId,
      P1.id,
      status,
      acceptedAt ?? null,
    ]);
  const survey = (doc: string, daysAgo: number, n: number) =>
    ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash, surveyor_doc, submitted_at) VALUES ($1, 'hoja', $2, '{}'::jsonb, 'h', $3, now() - make_interval(days => $4))`, [
      projectId,
      `U${n}`,
      doc,
      daysAgo,
    ]);
  const keyOf = async (id: string) => (await ds.query(`SELECT custom_data FROM clients WHERE id = $1`, [id]))[0].custom_data;

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    st = new NetworkStatusService(ds);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc-status', isOrganization: true, features: { research: true } } as any) as unknown as Tenant);
    P1 = await t.save(t.create({ name: 'Frescas', slug: 'p1-status' } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: P1.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: P1.id })).id;
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['network_status_history', 'network_status_overrides', 'network_statuses', 'recruitment_responses', 'project_members', 'survey_contact_links', 'clients']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.query(`DELETE FROM custom_fields WHERE tenant_id = $1`, [ORG.id]);
  });

  it('calcula el estado automático y la calificación de Survey; lo deja en la persona con su historial', async () => {
    const nuevo = await person('Nuevo');
    const invitado = await person('Invitado');
    await member(invitado, 'invited');
    const registrado = await person('Registrado', { custom: { survey: { userId: 9, recomendado: 2 } } });
    const contrato = await person('Contrato reciente');
    await member(contrato, 'contract_signed', new Date().toISOString());
    const activo = await person('Activa', { doc: '51.916.636' });
    await member(activo, 'contract_signed', '2025-01-01');
    await survey('51916636', 5, 1);
    const inactivo = await person('Inactiva', { doc: '43113228', custom: { survey: { userId: 3, recomendado: 0 } } });
    await survey('43113228', 90, 2);
    const viejoContrato = await person('Contrato viejo');
    await member(viejoContrato, 'contract_signed', '2025-01-01');

    await st.ensureDefaults(ORG.id);
    expect(await st.recompute(ORG.id)).toBe(7);
    expect((await keyOf(nuevo)).estado_red_clave).toBe('nuevo');
    expect((await keyOf(invitado)).estado_red).toBe('Invitado');
    expect(await keyOf(registrado)).toMatchObject({ estado_red_clave: 'registrado', calificacion_survey: 'Recomendado', red_bloquea: false });
    expect((await keyOf(contrato)).estado_red_clave).toBe('con_contrato');
    expect((await keyOf(activo)).estado_red_clave).toBe('activo');
    expect(await keyOf(inactivo)).toMatchObject({ estado_red_clave: 'inactivo', calificacion_survey: 'Malo' });
    expect((await keyOf(viejoContrato)).estado_red_clave).toBe('inactivo');
    // Sin cambios no se reescribe nada.
    expect(await st.recompute(ORG.id)).toBe(0);
    const p = await st.person(ORG.id, activo);
    expect(p).toMatchObject({ status: { key: 'activo' }, auto: { key: 'activo' }, override: null, surveys: { count: 1 } });
    expect(p.history).toHaveLength(1);
    // Campos para filtrar en la organización.
    const fields = await ds.query(`SELECT field_key, options FROM custom_fields WHERE tenant_id = $1 ORDER BY sort_order`, [ORG.id]);
    expect(fields.map((f: any) => f.field_key)).toEqual(['estado_red', 'calificacion_survey']);
    expect(fields[0].options).toContain('Bloqueado');
  });

  it('el estado manual prevalece y bloquea; al quitarlo vuelve al automático; «No contactar» de Survey también bloquea', async () => {
    const a = await person('Ana', { doc: '111' });
    const b = await person('Beto', { custom: { survey: { userId: 5, recomendado: 3 } } });
    await st.ensureDefaults(ORG.id);
    await st.recompute(ORG.id);
    const out = await st.setOverride(ORG.id, a, { statusKey: 'bloqueado', reason: 'Encuestas con coordenadas repetidas' }, { name: 'Victor' });
    expect(out).toMatchObject({ status: { key: 'bloqueado' }, auto: { key: 'nuevo' }, blocks: true, override: { reason: 'Encuestas con coordenadas repetidas', by: 'Victor' } });
    expect(out.history[0]).toMatchObject({ fromKey: 'nuevo', toKey: 'bloqueado', source: 'manual', byName: 'Victor' });
    expect(await keyOf(b)).toMatchObject({ estado_red_clave: 'registrado', red_bloquea: true, calificacion_survey: 'No contactar' });
    await expect(st.setOverride(ORG.id, a, { statusKey: 'activo' }, {})).rejects.toThrow('estado manual');
    const back = await st.setOverride(ORG.id, a, { statusKey: null }, { name: 'Victor' });
    expect(back).toMatchObject({ status: { key: 'nuevo' }, blocks: false, override: null });
  });

  it('la organización define sus estados: renombra, agrega manuales y quita los suyos', async () => {
    const a = await person('Ana');
    let l = await st.list(ORG.id);
    expect(l.statuses.map((s) => s.key)).toEqual(['nuevo', 'invitado', 'registrado', 'con_contrato', 'activo', 'inactivo', 'no_contactar', 'bloqueado']);
    const nuevo = l.statuses.find((s) => s.key === 'nuevo')!;
    await expect(st.update(ORG.id, nuevo.id, { blocks: true })).rejects.toThrow('automáticos no bloquean');
    await expect(st.remove(ORG.id, nuevo.id)).rejects.toThrow('no se quitan');
    await st.recompute(ORG.id);
    l = await st.update(ORG.id, nuevo.id, { label: 'Prospecto', color: 'blue' });
    expect((await keyOf(a)).estado_red).toBe('Prospecto');
    l = await st.create(ORG.id, { label: 'Vetado por el cliente', color: 'red', blocks: true });
    const vetado = l.statuses.find((s) => s.label === 'Vetado por el cliente')!;
    expect(vetado).toMatchObject({ key: 'vetado_por_el_cliente', kind: 'manual', blocks: true });
    await expect(st.create(ORG.id, { label: 'vetado por el cliente' })).rejects.toThrow('Ya hay');
    await st.setOverride(ORG.id, a, { statusKey: vetado.key }, {});
    expect((await st.list(ORG.id)).statuses.find((s) => s.key === vetado.key)!.people).toBe(1);
    await st.remove(ORG.id, vetado.id);
    expect((await keyOf(a)).estado_red_clave).toBe('nuevo');
  });
});
