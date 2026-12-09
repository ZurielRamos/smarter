/**
 * Segmentos de la muestra (cuotas): condiciones con datos comunes y del DANE, meta, sobrecuota, validez según el
 * revisor y cuotas cruzadas. Requiere base de pruebas (TEST_DATABASE_URL).
 */
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentSheetSync } from '../sheet/sheet-sync-state.entity';
import { RecruitmentQualityConfig, RecruitmentQualityCriterion } from '../quality/quality.entity';
import { QualityService } from '../quality/quality.service';
import { RecruitmentQuota } from './quota.entity';
import { QuotasService } from './quotas.service';

const suite = testDbEnabled ? describe : describe.skip;
/** El estrato DANE sale de la latitud: 4.61 → 1, 4.62 → 2, 4.63 → 3… */
const fakeGeo = {
  lookup: async (points: { lat: number }[]) =>
    points.map((p) => {
      const e = Math.round((p.lat - 4.6) * 100);
      return { matchTipo: 'exacto', distanciaM: 0, manzana: { codigo: `M${e}`, municipio: '11001', municipioNombre: 'BOGOTÁ, D.C.' }, estrato: { predominante: e, pctPredominante: 100, viviendas: { [e]: 10 } }, vivienda: { viviendas: 10, hogares: 100 } };
    }),
};

suite('Segmentos de la muestra (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let q: QualityService;
  let quotas: QuotasService;
  let R: Tenant;
  let projectId: string;
  const add = (n: number, municipio: string, estratoDane: number, hora: string) =>
    ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, row_number, "values", hash) VALUES ($1, 'hoja', $2, $3, $4::jsonb, 'h')`, [
      projectId,
      `U${n}`,
      n,
      JSON.stringify({ A: `U${n}`, B: `28/11/2026 ${hora}`, C: municipio, D: '9', E: String(4.6 + estratoDane / 100), F: '-74.06' }),
    ]);
  const states = async (quotaId: string) => {
    const w = await q.worklist(R.id, { quotaId, pageSize: 200 });
    return Object.fromEntries(w.rows.map((r) => [r.rowNumber, r.quotas[quotaId]]));
  };

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    q = new QualityService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentSheetSync), ds.getRepository(RecruitmentQualityConfig), ds.getRepository(RecruitmentQualityCriterion), ds, fakeGeo as any);
    // En las pruebas se evalúa a mano (sin carreras con la evaluación en segundo plano).
    q.evaluateInBackground = () => undefined;
    quotas = new QuotasService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentQuota), ds.getRepository(RecruitmentQualityConfig), q, ds);
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Frescas', slug: 'frescas-quotas', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_quotas', 'recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_response_geo', 'recruitment_quality_criteria', 'recruitment_quality_config', 'recruitment_responses', 'recruitment_sheet_sync', 'recruitment_project']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Frescas', driveId: 'abc', sheetIndex: 'Frescas-26' } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    await ds.getRepository(RecruitmentSheetSync).insert({
      projectId,
      sheetId: 'abc',
      sheet: 'Frescas-26',
      status: 'ok',
      rows: 0,
      headers: [
        { letter: 'A', header: 'Unique ID' },
        { letter: 'B', header: 'Fecha' },
        { letter: 'C', header: 'Municipio' },
        { letter: 'D', header: 'Estrato' },
        { letter: 'E', header: 'Latitud' },
        { letter: 'F', header: 'Longitud' },
      ],
    } as any);
    await q.config(R.id);
  });

  it('cuenta las válidas por orden de fecha hasta la meta; las siguientes son sobrecuota; el estrato es el del DANE', async () => {
    await expect(quotas.create(R.id, { name: '', goal: 2, rule: { conditions: [{ column: 'dato:municipio', op: 'no_vacio' }] } })).rejects.toThrow('nombre');
    await expect(quotas.create(R.id, { name: 'X', goal: 0, rule: { conditions: [{ column: 'dato:municipio', op: 'no_vacio' }] } })).rejects.toThrow('meta');
    const list = await quotas.create(R.id, {
      name: 'Bogotá estrato 1-2',
      goal: 2,
      tariff: 12000,
      rule: { match: 'all', conditions: [{ column: 'dato:municipio', op: 'en_lista', value: 'Bogotá' }, { column: 'dane:estrato', op: 'en_lista', value: '1, 2' }] },
    });
    const id = list.quotas[0].id;
    expect(list.quotas[0]).toMatchObject({ tariff: 12000, goal: 2 });
    await add(2, 'Bogotá', 1, '10:00');
    await add(3, 'Bogotá', 2, '09:00'); // la primera por fecha
    await add(4, 'Bogotá', 1, '11:00'); // sobrecuota
    await add(5, 'Bogotá', 3, '08:00'); // estrato DANE 3: no está en el segmento (el declarado es 9)
    await add(6, 'Cali', 1, '08:30'); // otro municipio
    await q.evaluate(R.id);
    expect(await states(id)).toEqual({ 2: 'cuenta', 3: 'cuenta', 4: 'sobrecuota' });
    expect((await quotas.list(R.id)).quotas[0].progress).toEqual({ cuenta: 2, sobrecuota: 1, revision: 0, no_valida: 0, faltan: 0 });
    expect((await q.worklist(R.id, { quotaState: 'sobrecuota' })).rows.map((r) => r.rowNumber)).toEqual([4]);
    // El revisor anula la primera: la de las 11:00 pasa a contar.
    const w = await q.worklist(R.id, {});
    await q.review(R.id, { rowIds: [w.rows.find((r) => r.rowNumber === 3)!.id], estado: 'anulada' });
    await q.evaluate(R.id);
    expect(await states(id)).toEqual({ 2: 'cuenta', 3: 'no_valida', 4: 'cuenta' });
    // Solo las aprobadas por el revisor: el resto queda en revisión.
    await quotas.setCountMode(R.id, 'revisor');
    await q.evaluate(R.id);
    expect(await states(id)).toEqual({ 2: 'revision', 3: 'no_valida', 4: 'revision' });
    expect((await quotas.list(R.id)).countMode).toBe('revisor');
  });

  it('una sugerencia «revisar» queda en revisión y una «anulada» no cuenta (modo válidas)', async () => {
    await q.addCriterion(R.id, { type: 'regla', name: 'Marca U2', rule: { conditions: [{ column: 'A', op: 'igual', value: 'U2' }] } }); // alerta → revisar
    await q.addCriterion(R.id, { type: 'regla', name: 'Anula U3', severity: 'bloqueante', rule: { conditions: [{ column: 'A', op: 'igual', value: 'U3' }] } });
    const { quotas: [seg] } = await quotas.create(R.id, { name: 'Todo', goal: 10, rule: { conditions: [{ column: 'dato:municipio', op: 'no_vacio' }] } });
    await add(2, 'Bogotá', 1, '10:00');
    await add(3, 'Bogotá', 1, '11:00');
    await add(4, 'Bogotá', 1, '12:00');
    await q.evaluate(R.id);
    expect(await states(seg.id)).toEqual({ 2: 'revision', 3: 'no_valida', 4: 'cuenta' });
    expect((await quotas.list(R.id)).totals).toEqual({ goal: 10, cuenta: 1, sobrecuota: 0, revision: 1 });
  });

  it('cuota cruzada: una celda por combinación (municipio × estrato DANE), con su meta', async () => {
    let list = await quotas.createGrid(R.id, {
      name: 'Ciudad × estrato',
      goal: 1,
      rows: { field: 'dato:municipio', items: [{ label: 'Bogotá', values: 'Bogotá' }, { label: 'Cali', values: 'Cali' }] },
      cols: { field: 'dane:estrato', items: [{ label: 'Bajo', values: '1, 2' }, { values: '3' }] },
    });
    expect(list.quotas.map((x) => [x.name, x.cell])).toEqual([
      ['Bogotá · Bajo', { row: 'Bogotá', col: 'Bajo' }],
      ['Bogotá · 3', { row: 'Bogotá', col: '3' }],
      ['Cali · Bajo', { row: 'Cali', col: 'Bajo' }],
      ['Cali · 3', { row: 'Cali', col: '3' }],
    ]);
    expect(new Set(list.quotas.map((x) => x.groupKey)).size).toBe(1);
    await expect(quotas.createGrid(R.id, { name: 'X', goal: 1, rows: { field: 'C', items: [{ values: 'a' }] }, cols: { field: 'dane:estrato', items: [] } })).rejects.toThrow('al menos un valor');
    await add(2, 'Bogotá', 2, '10:00');
    await add(3, 'Bogotá', 1, '11:00');
    await add(4, 'Cali', 3, '12:00');
    await q.evaluate(R.id);
    list = await quotas.list(R.id);
    expect(list.quotas.map((x) => [x.name, x.progress.cuenta, x.progress.sobrecuota])).toEqual([
      ['Bogotá · Bajo', 1, 1],
      ['Bogotá · 3', 0, 0],
      ['Cali · Bajo', 0, 0],
      ['Cali · 3', 1, 0],
    ]);
    await quotas.update(R.id, list.quotas[0].id, { goal: 5 });
    await q.evaluate(R.id);
    expect((await quotas.list(R.id)).quotas[0].progress).toMatchObject({ cuenta: 2, sobrecuota: 0, faltan: 3 });
    expect((await quotas.removeGroup(R.id, list.quotas[0].groupKey!)).quotas).toEqual([]);
  });

  it('importa un segmento por fila (igualdad con equivalencias, estrato DANE y rangos); todo o nada; puede reemplazar', async () => {
    const body = {
      name: 'RDI Frescas',
      goalColumn: 3,
      tariffColumn: 4,
      dimensions: [
        { column: 0, name: 'Ciudad', field: 'dato:municipio', mode: 'igual' },
        { column: 1, name: 'Estrato', field: 'dane:estrato', mode: 'igual', map: { 'ESE 1': '1', 'ESE 2': '2' } },
        { column: 2, name: 'Edad', field: 'D', mode: 'rango' },
      ],
      rows: [
        ['Bogotá', 'ESE 1', '18 a 25', '1', '12.000'],
        ['Bogotá', 'ESE 2', '26 a 35', '3', ''],
      ],
    };
    await expect(quotas.importRows(R.id, { ...body, rows: [...body.rows, ['Bogotá', 'ESE 1', 'joven', '0']] })).rejects.toMatchObject({
      response: { errors: ['Fila 4: la meta «0» no es un número entero mayor que 0'] },
    });
    expect((await quotas.list(R.id)).quotas).toEqual([]);
    const out = await quotas.importRows(R.id, body);
    expect(out.imported).toBe(2);
    expect(out.quotas.map((x) => [x.name, x.goal, x.tariff, x.groupName])).toEqual([
      ['Bogotá · ESE 1 · 18 a 25', 1, 12000, 'RDI Frescas'],
      ['Bogotá · ESE 2 · 26 a 35', 3, null, 'RDI Frescas'],
    ]);
    expect(out.quotas[0].dims).toEqual([
      { name: 'Ciudad', value: 'Bogotá' },
      { name: 'Estrato', value: 'ESE 1' },
      { name: 'Edad', value: '18 a 25' },
    ]);
    // La columna D (declarada «Estrato» en la hoja) se usa aquí como edad.
    await add(2, 'Bogotá', 1, '10:00'); // D = 9 → fuera del rango 18 a 25
    await ds.query(`UPDATE recruitment_responses SET "values" = "values" || '{"D":"22"}'::jsonb WHERE source_key = 'U2'`);
    await add(3, 'Bogotá', 1, '11:00');
    // La respuesta también puede ser el rango escrito («De 18 a 25»): cuenta si cae dentro del rango del segmento.
    await ds.query(`UPDATE recruitment_responses SET "values" = "values" || '{"D":"De 18 a 25"}'::jsonb WHERE source_key = 'U3'`);
    await add(4, 'Bogotá', 1, '12:00');
    await ds.query(`UPDATE recruitment_responses SET "values" = "values" || '{"D":"De 26 a 35"}'::jsonb WHERE source_key = 'U4'`); // fuera
    await q.evaluate(R.id);
    expect((await quotas.list(R.id)).quotas[0].progress).toMatchObject({ cuenta: 1, sobrecuota: 1 });
    const again = await quotas.importRows(R.id, { ...body, rows: [body.rows[0]], replaceGroup: out.quotas[0].groupKey });
    expect(again.quotas).toHaveLength(1);
  });
});
