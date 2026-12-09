/**
 * Score de los encuestadores (proyecto y red). Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { ScoringService } from './scoring.service';
import { levelOf, parseWeights } from './scoring.constants';

const suite = testDbEnabled ? describe : describe.skip;

describe('niveles del encuestador', () => {
  it('bandas del score general con tope por integridad y muestra mínima', () => {
    expect(levelOf(95, 95, 20)).toBe('A · Excelente');
    expect(levelOf(85, 95, 20)).toBe('B · Bueno');
    expect(levelOf(72, 95, 20)).toBe('C · Aceptable');
    expect(levelOf(61, 95, 20)).toBe('D · En mejora');
    expect(levelOf(40, 95, 20)).toBe('E · Crítico');
    expect(levelOf(95, 65, 20)).toBe('D · En mejora'); // integridad < 70: máximo D
    expect(levelOf(95, 45, 20)).toBe('E · Crítico'); // integridad < 50: E
    expect(levelOf(95, 95, 9)).toBe('Datos insuficientes');
    expect(() => parseWeights({ calidad: 50, integridad: 30, productividad: 15, cuotas: 15 })).toThrow('sumar 100');
  });
});

suite('Score de los encuestadores (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let sc: ScoringService;
  let ORG: Tenant;
  let P: Tenant;
  let projectId: string;
  let fraudId: string;
  let n = 0;
  const survey = async (doc: string, dayIso: string, o: { suggestion: string; fraud?: 'falla' | 'alerta'; cuenta?: boolean; review?: string }) => {
    const [r] = await ds.query(
      `INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash, surveyor_doc, submitted_at) VALUES ($1, 'hoja', $2, '{}'::jsonb, 'h', $3, $4) RETURNING id`,
      [projectId, `U${++n}`, doc, dayIso],
    );
    await ds.query(`INSERT INTO recruitment_quality_results (row_id, project_id, outcomes, suggestion, fallas, alertas, quotas, evaluated_at) VALUES ($1, $2, $3::jsonb, $4, 0, 0, $5::jsonb, now())`, [
      r.id,
      projectId,
      JSON.stringify(o.fraud ? { [fraudId]: { outcome: o.fraud, detail: '' } } : { [fraudId]: { outcome: 'pasa', detail: '' } }),
      o.suggestion,
      JSON.stringify(o.cuenta ? { q1: 'cuenta' } : {}),
    ]);
    if (o.review) await ds.query(`INSERT INTO recruitment_response_reviews (row_id, project_id, estado, reviewed_at) VALUES ($1, $2, $3, now())`, [r.id, projectId, o.review]);
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    sc = new ScoringService(ds);
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc-score', isOrganization: true } as any) as unknown as Tenant);
    P = await t.save(t.create({ name: 'Frescas', slug: 'p-score', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_surveyor_score_history', 'recruitment_surveyor_scores', 'recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_responses', 'recruitment_quotas', 'recruitment_quality_criteria', 'recruitment_quality_config', 'recruitment_project', 'clients']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.getRepository(RecruitmentProject).insert({ tenantId: P.id, name: 'Frescas', organizationTenantId: ORG.id } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: P.id })).id;
    [{ id: fraudId }] = await ds.query(`INSERT INTO recruitment_quality_criteria (project_id, type, params, severity, enabled, sort_order) VALUES ($1, 'geo_duplicada', '{}', 'alerta', true, 0) RETURNING id`, [projectId]);
    await ds.query(`INSERT INTO recruitment_quotas (project_id, name, goal, rule, sort_order) VALUES ($1, 'Todo', 100, '{"match":"all","conditions":[]}', 0)`, [projectId]);
  });

  it('calcula las dimensiones con ajuste por muestra pequeña, el general ponderado y el nivel; llena los campos del contacto y de la red', async () => {
    // A: 12 aprobadas, sin fraude, todas cuentan, en 2 días.
    for (let i = 0; i < 12; i++) await survey('111', i < 6 ? '2026-11-28T15:00:00Z' : '2026-11-29T15:00:00Z', { suggestion: 'aprobada', cuenta: true });
    // B: 6 aprobadas y 6 anuladas con coordenadas repetidas (fraude), ninguna cuenta, en 2 días.
    for (let i = 0; i < 12; i++) await survey('222', i < 6 ? '2026-11-28T15:00:00Z' : '2026-11-29T15:00:00Z', i < 6 ? { suggestion: 'aprobada' } : { suggestion: 'anulada', fraud: 'falla' });
    // C: 3 encuestas: datos insuficientes.
    for (let i = 0; i < 3; i++) await survey('333', '2026-11-28T15:00:00Z', { suggestion: 'aprobada', cuenta: true });
    const [{ id: contactA }] = await ds.query(`INSERT INTO clients (tenant_id, full_name, document_number) VALUES ($1, 'Ana', '1.11') RETURNING id`, [P.id]);
    const [{ id: masterB }] = await ds.query(`INSERT INTO clients (tenant_id, full_name, document_number) VALUES ($1, 'Beto', '222') RETURNING id`, [ORG.id]);
    await ds.query(`INSERT INTO clients (tenant_id, full_name, master_record_id) VALUES ($1, 'Beto local', $2)`, [P.id, masterB]);

    expect(await sc.computeProject(projectId)).toBe(3);
    const r = await sc.ranking(P.id);
    const by = Object.fromEntries(r.rows.map((x: any) => [x.cedula, x]));
    expect(by['111']).toMatchObject({ name: 'Ana', total: 12, valid: 12, days: 2, productividad: 100, level: 'A · Excelente' });
    expect(by['111'].calidad).toBeCloseTo(89.9, 0);
    expect(by['111'].cuotas).toBeCloseTo(87.0, 0);
    expect(by['111'].general).toBeCloseTo(91.0, 0);
    expect(by['222']).toMatchObject({ name: 'Beto local', valid: 6, productividad: 75, level: 'D · En mejora' });
    expect(by['222'].integridad).toBeCloseTo(62.6, 0);
    expect(by['222'].cuotas).toBeCloseTo(44.6, 0);
    expect(by['333'].level).toBe('Datos insuficientes');
    expect(r.rows.map((x: any) => x.cedula)).toEqual(['111', '222', '333']);
    // Campos del contacto del proyecto.
    const [a] = await ds.query(`SELECT custom_data FROM clients WHERE id = $1`, [contactA]);
    expect(a.custom_data).toMatchObject({ nivel_encuestador: 'A · Excelente', encuestas_total: 12, encuestas_validas: 12, score_productividad: 100 });
    // Red: en la persona central.
    const [b] = await ds.query(`SELECT custom_data FROM clients WHERE id = $1`, [masterB]);
    expect(b.custom_data).toMatchObject({ nivel_red: 'D · En mejora', encuestas_red: 12, proyectos_con_encuestas: 1 });
    expect((await sc.network(ORG.id, masterB)).projects).toHaveLength(1);
    const c = await sc.contact(P.id, contactA);
    expect(c).toMatchObject({ cedula: '111', score: { level: 'A · Excelente' } });
    expect(c.history).toHaveLength(1);
  });

  it('la revisión manda sobre la sugerencia; los pesos se configuran (y deben sumar 100)', async () => {
    for (let i = 0; i < 10; i++) await survey('111', '2026-11-28T15:00:00Z', { suggestion: 'aprobada', review: i < 5 ? 'anulada' : undefined });
    await sc.computeProject(projectId);
    let row = (await sc.ranking(P.id)).rows[0];
    expect(row.valid).toBe(5);
    expect(row.calidad).toBeCloseTo(50, 0); // único encuestador: el promedio del proyecto es el suyo
    await expect(sc.setWeights(P.id, { calidad: 50, integridad: 50, productividad: 0, cuotas: 1 })).rejects.toThrow('sumar 100');
    const out = await sc.setWeights(P.id, { calidad: 100, integridad: 0, productividad: 0, cuotas: 0 });
    row = out.rows[0];
    expect(out.weights).toEqual({ calidad: 100, integridad: 0, productividad: 0, cuotas: 0 });
    expect(row.general).toBeCloseTo(row.calidad, 1);
  });
});
