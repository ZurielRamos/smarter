/**
 * Calidad de las encuestas de la hoja (geolocalización contra el DANE). Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest quality.integration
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
import { RecruitmentQualityConfig, RecruitmentQualityCriterion } from './quality.entity';
import { QualityService, parseSheetDate } from './quality.service';
const suite = testDbEnabled ? describe : describe.skip;

/** Manzanas simuladas: A (Bogotá, estrato 3 al 100 %), M (Bogotá, mixta 60 % estrato 3 / 40 % estrato 4), C (comercial, sin viviendas). */
const BLOCKS: Record<string, any> = {
  A: { matchTipo: 'exacto', distanciaM: 0, manzana: { codigo: 'A', municipio: '11001', municipioNombre: 'BOGOTÁ, D.C.' }, estrato: { predominante: 3, pctPredominante: 100, viviendas: { '3': 10 } }, vivienda: { viviendas: 10, hogares: 4 } },
  M: { matchTipo: 'cercano_50m', distanciaM: 8, manzana: { codigo: 'M', municipio: '11001', municipioNombre: 'BOGOTÁ, D.C.' }, estrato: { predominante: 3, pctPredominante: 60, viviendas: { '3': 6, '4': 4 } }, vivienda: { viviendas: 10, hogares: 10 } },
  C: { matchTipo: 'exacto', distanciaM: 0, manzana: { codigo: 'C', municipio: '05001', municipioNombre: 'MEDELLÍN' }, estrato: { predominante: null, pctPredominante: null, viviendas: {} }, vivienda: { viviendas: 0, hogares: 0 }, usoSuelo: { comercio: 5, servicios: 2, industria: 0 } },
};
/** La manzana sale de la latitud: 4.6xxx → A, 4.7xxx → M, 6.2xxx → C, otra → sin cobertura. */
const fakeGeo = {
  calls: 0,
  lookup: async (points: { lat: number; lng: number }[]) => {
    fakeGeo.calls += points.length;
    return points.map((p) => BLOCKS[p.lat < 4.7 && p.lat >= 4.6 ? 'A' : p.lat >= 4.7 && p.lat < 4.8 ? 'M' : p.lat >= 6.2 && p.lat < 6.3 ? 'C' : 'X'] ?? { matchTipo: 'sin_cobertura', distanciaM: null, manzana: null, estrato: null, vivienda: null });
  },
};

suite('Calidad de las encuestas de la hoja (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let q: QualityService;
  let R: Tenant;
  let projectId: string;
  const headers = [
    { letter: 'A', header: 'Added Time' },
    { letter: 'B', header: 'Unique ID' },
    { letter: 'C', header: 'Cédula de encuestador' },
    { letter: 'D', header: '1.1. Municipio donde es realizada la Encuesta:' },
    { letter: 'E', header: 'Estrato' },
    { letter: 'F', header: 'Submitters Latitude' },
    { letter: 'G', header: 'Submitters Longitude' },
  ];
  const addRow = (n: number, v: Record<string, string>) =>
    ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, row_number, "values", hash) VALUES ($1, 'hoja', $2, $3, $4::jsonb, 'h')`, [projectId, `U${n}`, n, JSON.stringify(v)]);
  const resultOf = async (n: number) => (await q.worklist(R.id, { q: `U${n}"` })).rows.find((r) => r.rowNumber === n)!;
  const byType = async () => Object.fromEntries((await q.config(R.id)).criteria.map((c) => [c.type, c.id]));
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    q = new QualityService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentSheetSync), ds.getRepository(RecruitmentQualityConfig), ds.getRepository(RecruitmentQualityCriterion), ds, fakeGeo as any);
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Frescas', slug: 'frescas-q', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_response_locations', 'recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_response_geo', 'recruitment_quality_criteria', 'recruitment_quality_config', 'recruitment_responses', 'recruitment_sheet_sync', 'recruitment_project']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Frescas', driveId: 'abc', sheetIndex: 'Frescas-26' } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    await ds.getRepository(RecruitmentSheetSync).insert({ projectId, sheetId: 'abc', sheet: 'Frescas-26', headers, status: 'ok', rows: 0 } as any);
    fakeGeo.calls = 0;
  });

  it('propone el mapeo pero no crea criterios; la plantilla agrega los de geolocalización una sola vez', async () => {
    let c = await q.config(R.id);
    expect(c.mapping).toEqual({ hoja: { lat: 'F', lng: 'G', municipio: 'D', estrato: 'E', encuestador: 'C', fecha: 'A' } });
    expect(c.criteria).toEqual([]);
    await addRow(2, { B: 'U2', F: '4.6001', G: '-74.06' });
    await q.evaluate(R.id);
    expect((await resultOf(2)).suggestion).toBe('aprobada'); // sin criterios, nada se marca
    await q.addCriterion(R.id, { type: 'geo_presente' });
    await expect(q.addCriterion(R.id, { type: 'geo_presente' })).rejects.toThrow('ya está agregado');
    c = await q.applyTemplate(R.id, 'geo_dane');
    expect(c.templates[0].added).toBe(9);
    expect(c.criteria.map((x) => x.type)).toEqual(['geo_presente', 'geo_precision', 'geo_cobertura', 'geo_municipio', 'geo_estrato', 'geo_residencial', 'geo_saturacion', 'geo_duplicada', 'geo_velocidad']);
    expect(c.criteria.find((x) => x.type === 'geo_precision')?.missing).toEqual({ hoja: ['accuracy'] });
    expect((await q.applyTemplate(R.id, 'geo_dane')).criteria).toHaveLength(9);
    await expect(q.saveMapping(R.id, { lat: 'Z' })).rejects.toThrow('no está en la fuente Hoja de Google');
    // Una frase que menciona el estrato no es la pregunta del estrato.
    expect(q.suggestMapping([{ letter: 'CC', header: 'Percibo que es de mi mismo estrato socioeconómico.' }, { letter: 'GX', header: '42.  Estrato Socioeconómico.' }]).estrato).toBe('GX');
  });

  it('evalúa cada criterio y sugiere el estado: aprobada, revisar o anulada', async () => {
    await q.applyTemplate(R.id, 'geo_dane');
    // Varias filas caen en la manzana A (4 hogares): la saturación se prueba aparte.
    await q.updateCriterion(R.id, (await byType()).geo_saturacion, { enabled: false });
    await addRow(2, { A: '28-Nov-2026 10:00:00', B: 'U2', C: '111', D: 'Bogotá', E: '3', F: '4.6001', G: '-74.06' }); // todo bien
    await addRow(3, { A: '28-Nov-2026 11:00:00', B: 'U3', C: '222', D: 'Bogotá', E: 'Estrato 4', F: '4.7001', G: '-74.06' }); // mixta: 40 % estrato 4 → pasa
    await addRow(4, { A: '28-Nov-2026 12:00:00', B: 'U4', C: '333', D: 'Bogotá', E: '5', F: '4.6101', G: '-74.06' }); // estrato 5 en manzana 3 → falla bloqueante
    await addRow(5, { A: '28-Nov-2026 13:00:00', B: 'U5', C: '444', D: 'Cali', E: '3', F: '4.6201', G: '-74.06' }); // municipio distinto
    await addRow(6, { A: '28-Nov-2026 14:00:00', B: 'U6', C: '555', D: 'Medellín', E: '3', F: '6.2501', G: '-75.56' }); // manzana comercial
    await addRow(7, { A: '28-Nov-2026 15:00:00', B: 'U7', C: '666', D: 'Bogotá', E: '3', F: '', G: '' }); // sin ubicación
    expect(await q.evaluate(R.id)).toBe(6);
    const ids = await byType();
    const r2 = await resultOf(2);
    expect(r2).toMatchObject({ suggestion: 'aprobada', fallas: 0, geo: { municipio: 'BOGOTÁ, D.C.', estrato: 3 } });
    expect(r2.outcomes[ids.geo_precision].outcome).toBe('no_aplica');
    expect((await resultOf(3)).outcomes[ids.geo_estrato]).toMatchObject({ outcome: 'pasa', detail: expect.stringContaining('el 40% es estrato 4') });
    expect(await resultOf(4)).toMatchObject({ suggestion: 'anulada' });
    expect((await resultOf(4)).outcomes[ids.geo_estrato]).toMatchObject({ outcome: 'falla', detail: 'Declarado 5; manzana estrato 3 (100%)' });
    expect((await resultOf(5)).outcomes[ids.geo_municipio]).toMatchObject({ outcome: 'falla', detail: expect.stringContaining('el GPS está en BOGOTÁ, D.C.') });
    const r6 = await resultOf(6);
    expect(r6.outcomes[ids.geo_residencial]).toMatchObject({ outcome: 'falla', detail: expect.stringContaining('comercio 5') });
    expect(r6.outcomes[ids.geo_estrato].outcome).toBe('no_aplica');
    expect(r6.suggestion).toBe('revisar');
    expect(await resultOf(7)).toMatchObject({ suggestion: 'anulada' });
    const summary = (await q.config(R.id)).summary;
    expect(summary).toEqual({ aprobada: 2, anulada: 3, revisar: 1 });
  });

  it('estrato a un nivel en manzana mixta: alerta (revisar); saturación, repetidas y desplazamiento imposible', async () => {
    await q.applyTemplate(R.id, 'geo_dane');
    const ids = await byType();
    await q.updateCriterion(R.id, ids.geo_estrato, { params: { minPct: 50 } });
    await addRow(2, { A: '28-Nov-2026 10:00:00', B: 'U2', C: '111', D: 'Bogotá', E: '4', F: '4.7001', G: '-74.06' }); // 40 % < 50 % pero manzana mixta → alerta
    // Manzana A tiene 4 hogares: con 50 por cada 100 hogares admite 2 encuestas; aquí hay 3 (y dos en el mismo punto).
    await addRow(3, { A: '28-Nov-2026 10:00:00', B: 'U3', C: '222', D: 'Bogotá', E: '3', F: '4.6001', G: '-74.06' });
    await addRow(4, { A: '28-Nov-2026 10:30:00', B: 'U4', C: '333', D: 'Bogotá', E: '3', F: '4.60012', G: '-74.06' }); // ~2 m de la fila 3
    await addRow(5, { A: '28-Nov-2026 10:31:00', B: 'U5', C: '333', D: 'Bogotá', E: '3', F: '4.6501', G: '-74.06' }); // mismo encuestador: 5,5 km en 1 minuto
    await q.evaluate(R.id);
    expect((await resultOf(2)).outcomes[ids.geo_estrato].outcome).toBe('alerta');
    expect((await resultOf(2)).suggestion).toBe('revisar');
    expect((await resultOf(3)).outcomes[ids.geo_saturacion]).toMatchObject({ outcome: 'falla', detail: '3 encuestas en una manzana de 4 hogares (máximo 2)' });
    expect((await resultOf(3)).outcomes[ids.geo_duplicada]).toMatchObject({ outcome: 'falla', detail: 'Mismo punto que la fila 4' });
    expect((await resultOf(5)).outcomes[ids.geo_velocidad]).toMatchObject({ outcome: 'falla', detail: expect.stringContaining('desde la fila 4 en 1 min') });
    expect((await resultOf(5)).suggestion).toBe('anulada');
  });

  it('el cruce con el DANE se reutiliza si las coordenadas no cambian; criterios informativos no cambian la sugerencia', async () => {
    await q.applyTemplate(R.id, 'geo_dane');
    await addRow(2, { A: '28-Nov-2026 10:00:00', B: 'U2', C: '111', D: 'Bogotá', E: '5', F: '4.6001', G: '-74.06' });
    await q.evaluate(R.id);
    await q.evaluate(R.id);
    expect(fakeGeo.calls).toBe(1);
    const ids = await byType();
    await q.updateCriterion(R.id, ids.geo_estrato, { severity: 'informativo' });
    await q.evaluate(R.id);
    expect((await resultOf(2)).suggestion).toBe('aprobada');
    await expect(q.updateCriterion(R.id, ids.geo_estrato, { params: { minPct: 500 } })).rejects.toThrow('entre 1 y 100');
    const byS = await q.bySurveyor(R.id);
    expect(byS.rows).toEqual([{ encuestador: '111', encuestas: 1, anuladas: 0, revisar: 0, aprobadas: 1 }]);
  });

  it('reglas personalizadas: marcan la encuesta cuando se cumplen las condiciones (todas o alguna)', async () => {
    await expect(q.addCriterion(R.id, { type: 'regla', name: 'X', rule: { conditions: [{ column: 'Z', op: 'vacio' }] } })).rejects.toThrow('no está en las fuentes');
    await expect(q.addCriterion(R.id, { type: 'regla', rule: { conditions: [{ column: 'E', op: 'vacio' }] } })).rejects.toThrow('nombre');
    await expect(q.addCriterion(R.id, { type: 'regla', name: 'X', rule: { conditions: [{ column: 'E', op: 'mayor', value: 'abc' }] } })).rejects.toThrow('número');
    let c = await q.addCriterion(R.id, { type: 'regla', name: 'Estrato alto en Bogotá', severity: 'bloqueante', rule: { match: 'all', conditions: [{ column: 'E', op: 'mayor_igual', value: '5' }, { column: 'D', op: 'en_lista', value: 'Bogotá, Soacha' }] } });
    const strict = c.criteria[0].id;
    c = await q.addCriterion(R.id, { type: 'regla', name: 'Sin cédula o sin estrato', rule: { match: 'any', conditions: [{ column: 'C', op: 'vacio' }, { column: 'E', op: 'vacio' }] } });
    const loose = c.criteria[1].id;
    expect(c.criteria.map((x) => x.label)).toEqual(['Estrato alto en Bogotá', 'Sin cédula o sin estrato']);
    await addRow(2, { B: 'U2', C: '111', D: 'BOGOTA', E: '5' }); // cumple todas → bloqueante → anulada
    await addRow(3, { B: 'U3', C: '', D: 'Cali', E: '5' }); // sin cédula → alerta → revisar
    await addRow(4, { B: 'U4', C: '333', D: 'Bogotá', E: '3' }); // nada → aprobada
    await q.evaluate(R.id);
    expect(await resultOf(2)).toMatchObject({ suggestion: 'anulada' });
    expect((await resultOf(2)).outcomes[strict]).toMatchObject({ outcome: 'falla', detail: 'Se cumple: E = «5»; D = «BOGOTA»' });
    expect(await resultOf(3)).toMatchObject({ suggestion: 'revisar' });
    expect((await resultOf(3)).outcomes[loose].outcome).toBe('falla');
    expect(await resultOf(4)).toMatchObject({ suggestion: 'aprobada' });
    await q.updateCriterion(R.id, strict, { rule: { match: 'all', conditions: [{ column: 'E', op: 'igual', value: '3' }] } });
    await q.evaluate(R.id);
    expect((await resultOf(4)).suggestion).toBe('anulada');
    // Filtro por criterio que falla.
    expect((await q.worklist(R.id, { criterionId: loose })).rows.map((r) => r.rowNumber)).toEqual([3]);
  });
  it('reglas con datos del DANE: contra un valor o contra una columna de la hoja', async () => {
    await expect(q.addCriterion(R.id, { type: 'regla', name: 'X', rule: { conditions: [{ column: 'dane:nada', op: 'vacio' }] } })).rejects.toThrow('el dato dane:nada no existe');
    await expect(q.addCriterion(R.id, { type: 'regla', name: 'X', rule: { conditions: [{ column: 'E', op: 'en_lista', ref: 'dane:estrato' }] } })).rejects.toThrow('solo se compara con un valor');
    // Estrato declarado distinto del DANE en manzana homogénea (≥ 90 %).
    let c = await q.addCriterion(R.id, {
      type: 'regla',
      name: 'Estrato distinto en manzana homogénea',
      severity: 'bloqueante',
      rule: { match: 'all', conditions: [{ column: 'dane:estrato', op: 'distinto', ref: 'E' }, { column: 'dane:estrato_pct', op: 'mayor_igual', value: '90' }] },
    });
    const estrato = c.criteria[0].id;
    // Municipio declarado distinto del DANE (los nombres se comparan sin tildes ni «D.C.»).
    c = await q.addCriterion(R.id, { type: 'regla', name: 'Municipio distinto', rule: { conditions: [{ column: 'D', op: 'distinto', ref: 'dane:municipio' }] } });
    const municipio = c.criteria[1].id;
    c = await q.addCriterion(R.id, { type: 'regla', name: 'Manzana sin hogares', rule: { conditions: [{ column: 'dane:hogares', op: 'menor', value: '1' }] } });
    const hogares = c.criteria[2].id;
    await addRow(2, { B: 'U2', D: 'Bogotá', E: 'Estrato 3', F: '4.6001', G: '-74.06' }); // A: estrato 3 al 100 % → nada
    await addRow(3, { B: 'U3', D: 'Cali', E: '5', F: '4.6101', G: '-74.06' }); // A: estrato distinto y municipio distinto
    await addRow(4, { B: 'U4', D: 'Bogotá', E: '4', F: '4.7001', G: '-74.06' }); // M: distinto pero mixta (60 %) → pasa
    await addRow(5, { B: 'U5', D: 'Medellín', E: '3', F: '6.2501', G: '-75.56' }); // C: 0 hogares
    await addRow(6, { B: 'U6', D: 'Bogotá', E: '3', F: '', G: '' }); // sin ubicación → no aplica
    await q.evaluate(R.id);
    expect(await resultOf(2)).toMatchObject({ suggestion: 'aprobada' });
    expect((await resultOf(3)).outcomes[estrato]).toMatchObject({ outcome: 'falla', detail: expect.stringContaining('DANE estrato predominante = «3» y E = «5»') });
    expect((await resultOf(3)).outcomes[municipio].outcome).toBe('falla');
    expect((await resultOf(3)).suggestion).toBe('anulada');
    expect((await resultOf(4)).outcomes[estrato].outcome).toBe('pasa');
    expect((await resultOf(5)).outcomes[hogares].outcome).toBe('falla');
    expect((await resultOf(6)).outcomes[estrato]).toMatchObject({ outcome: 'no_aplica', detail: 'Sin ubicación para cruzar con el DANE' });
  });
  it('estado final del revisor: por filas o por filtro, y se filtra por pendiente / aprobada / anulada', async () => {
    await q.addCriterion(R.id, { type: 'regla', name: 'Sin cédula', rule: { conditions: [{ column: 'C', op: 'vacio' }] } });
    await addRow(2, { B: 'U2', C: '' });
    await addRow(3, { B: 'U3', C: '' });
    await addRow(4, { B: 'U4', C: '444' });
    await q.evaluate(R.id);
    let w = await q.worklist(R.id, {});
    expect(w.counts).toEqual({ suggestion: { aprobada: 1, revisar: 2, anulada: 0 }, review: { pendiente: 3, aprobada: 0, anulada: 0 }, source: { hoja: 3, smarter: 0 }, validation: {} });
    const id4 = w.rows.find((r) => r.rowNumber === 4)!.id;
    expect(await q.review(R.id, { rowIds: [id4], estado: 'aprobada', note: 'ok' }, { name: 'Ana' })).toEqual({ updated: 1 });
    expect(await q.review(R.id, { filter: { suggestion: 'revisar' }, estado: 'anulada' }, { name: 'Ana' })).toEqual({ updated: 2 });
    await expect(q.review(R.id, { rowIds: [id4], estado: 'pagada' })).rejects.toThrow('Estado no válido');
    w = await q.worklist(R.id, { review: 'anulada' });
    expect(w.rows.map((r) => r.rowNumber)).toEqual([2, 3]);
    expect((await resultOf(4)).review).toMatchObject({ estado: 'aprobada', note: 'ok', by: 'Ana' });
    await q.review(R.id, { rowIds: [id4], estado: null });
    expect((await q.worklist(R.id, { review: 'pendiente' })).rows.map((r) => r.rowNumber)).toEqual([4]);
  });
  it('encuestador registrado: cruza la cédula con los contactos del proyecto y la base central', async () => {
    const t = ds.getRepository(Tenant);
    const central = await t.save(t.create({ name: 'Central', slug: `central-q-${Date.now()}` } as any) as unknown as Tenant);
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { organizationTenantId: central.id } as any);
    await ds.query(`DELETE FROM clients WHERE tenant_id IN ($1, $2)`, [R.id, central.id]);
    const contact = (tenant: string, doc: string, name: string, estado?: string) =>
      ds.query(`INSERT INTO clients (tenant_id, full_name, document_number, custom_data) VALUES ($1, $2, $3, $4::jsonb)`, [tenant, name, doc, JSON.stringify(estado ? { estado_proyecto: estado } : {})]);
    await contact(R.id, '51.916.636', 'Sonia Herrera', 'Contrato firmado');
    await contact(R.id, '222', 'Pedro Pérez', 'Invitado');
    await contact(R.id, '333', 'Ana Ruiz', 'Retirado');
    await contact(central.id, '444', 'Luz Mazo');
    const c = await q.addCriterion(R.id, { type: 'encuestador_registrado' });
    const id = c.criteria[0].id;
    await addRow(2, { B: 'U2', C: '51916636' });
    await addRow(3, { B: 'U3', C: '222' });
    await addRow(4, { B: 'U4', C: '333' });
    await addRow(5, { B: 'U5', C: '444' });
    await addRow(6, { B: 'U6', C: '999' });
    await addRow(7, { B: 'U7', C: '' });
    await q.evaluate(R.id);
    const out = async (n: number) => (await resultOf(n)).outcomes[id];
    expect(await out(2)).toEqual({ outcome: 'pasa', detail: 'Sonia Herrera · Contrato firmado' });
    expect(await out(3)).toEqual({ outcome: 'alerta', detail: 'Pedro Pérez: Invitado (sin contrato firmado)' });
    expect(await out(4)).toMatchObject({ outcome: 'falla', detail: 'Ana Ruiz: retirado del proyecto' });
    expect(await out(5)).toMatchObject({ outcome: 'falla', detail: 'Luz Mazo está en la base central pero no en el proyecto' });
    expect(await out(6)).toMatchObject({ outcome: 'falla', detail: 'La cédula 999 no es de ningún contacto' });
    expect(await out(7)).toMatchObject({ outcome: 'falla', detail: 'Sin cédula del encuestador' });
    expect((await resultOf(2)).surveyor).toMatchObject({ where: 'proyecto', nombre: 'Sonia Herrera', estado: 'Contrato firmado' });
    expect((await resultOf(5)).surveyor).toMatchObject({ where: 'central', nombre: 'Luz Mazo' });
    // Encuestas de un contacto (detalle del contacto): por su cédula, solo dígitos.
    const [sonia] = await ds.query(`SELECT id FROM clients WHERE tenant_id = $1 AND full_name = 'Sonia Herrera'`, [R.id]);
    const mine = await q.contactResponses(R.id, sonia.id);
    expect(mine).toMatchObject({ cedula: '51916636', total: 1, filtered: { suggestion: { aprobada: 1, revisar: 0, anulada: 0 } } });
    expect(mine.rows.map((r) => r.rowNumber)).toEqual([2]);
    expect((await q.worklist(R.id, { cedula: '222' })).rows.map((r) => r.rowNumber)).toEqual([3]);
    const [luz] = await ds.query(`INSERT INTO clients (tenant_id, full_name) VALUES ($1, 'Sin cédula') RETURNING id`, [R.id]);
    expect(await q.contactResponses(R.id, luz.id)).toMatchObject({ cedula: null, rows: [] });
    // Sin exigir contrato, el invitado pasa.
    await q.updateCriterion(R.id, id, { params: { contrato: 0 } });
    await q.evaluate(R.id);
    expect((await out(3)).outcome).toBe('pasa');
  });
  it('tiempo entre encuestas: duración mínima más el desplazamiento entre los puntos (hora de finalización)', async () => {
    const c = await q.addCriterion(R.id, { type: 'tiempo_entre_encuestas' });
    const id = c.criteria[0].id;
    // Mínimo 15 min; 20 km/h; tolerancia 10 %.
    await addRow(2, { A: '28-Nov-2026 10:00:00', B: 'U2', C: '111', F: '4.6001', G: '-74.06' }); // primera
    await addRow(3, { A: '28-Nov-2026 10:20:00', B: 'U3', C: '111', F: '4.6002', G: '-74.06' }); // 20 min, ~11 m → pasa
    await addRow(4, { A: '28-Nov-2026 10:30:00', B: 'U4', C: '111', F: '4.6002', G: '-74.06' }); // 10 min → falla
    await addRow(5, { A: '28-Nov-2026 10:50:00', B: 'U5', C: '111', F: '4.6452', G: '-74.06' }); // 20 min pero 5 km (15 min de camino) → falla
    await addRow(6, { A: '28-Nov-2026 11:25:00', B: 'U6', C: '111', F: '4.6902', G: '-74.06' }); // 35 min, 5 km: 15 + 15 = 30 → pasa
    await addRow(7, { A: '28-Nov-2026 11:39:00', B: 'U7', C: '111', F: '', G: '' }); // sin ubicación: 14 min ≥ 15 × 0,9 → pasa
    await addRow(8, { A: '28-Nov-2026 10:05:00', B: 'U8', C: '222', F: '4.6001', G: '-74.06' }); // otro encuestador
    await addRow(9, { A: '', B: 'U9', C: '333' });
    await q.evaluate(R.id);
    const out = async (n: number) => (await resultOf(n)).outcomes[id];
    expect(await out(2)).toEqual({ outcome: 'pasa', detail: 'Primera encuesta del encuestador' });
    expect((await out(3)).outcome).toBe('pasa');
    expect(await out(4)).toEqual({ outcome: 'falla', detail: 'Terminó 10 min después de la fila 3 a 0 m; mínimo 15 min' });
    expect(await out(5)).toMatchObject({ outcome: 'falla', detail: expect.stringContaining('Terminó 20 min después de la fila 4 a 5.0 km; mínimo 15 min + 15 min de desplazamiento = 30 min') });
    expect((await out(6)).outcome).toBe('pasa');
    expect((await out(7)).outcome).toBe('pasa');
    expect((await out(8)).detail).toBe('Primera encuesta del encuestador');
    expect(await out(9)).toEqual({ outcome: 'no_aplica', detail: 'Sin fecha y hora' });
  });
  it('lee las fechas de la hoja en hora de Colombia', () => {
    expect(new Date(parseSheetDate('28-Nov-2026 11:04:31')!).toISOString()).toBe('2026-11-28T16:04:31.000Z');
    expect(new Date(parseSheetDate('28/11/2026 11:04')!).toISOString()).toBe('2026-11-28T16:04:00.000Z');
    expect(parseSheetDate('')).toBeNull();
  });
  it('reasigna a mano la ubicación: la calidad usa la nueva, la lista la marca y se puede volver a la original', async () => {
    await ds.query(`DELETE FROM recruitment_response_locations`);
    await addRow(2, { B: 'U2', D: 'Ibagué', F: '0', G: '0', H: 'las quintas ' });
    await addRow(3, { B: 'U3', D: 'IBAGUÉ', F: '4.6101', G: '-74.07', H: 'Las Quintas' });
    await addRow(4, { B: 'U4', D: 'Bogotá', F: '4.6102', G: '-74.07', H: 'Las Quintas' });
    await q.addCriterion(R.id, { type: 'geo_presente' });
    await q.evaluate(R.id);
    const id = (await resultOf(2)).id;
    expect((await resultOf(2)).suggestion).toBe('anulada');
    // Guía: otras encuestas del mismo barrio y municipio (sin importar mayúsculas ni espacios).
    const ctx = await q.locationContext(R.id, id, 'H');
    expect(ctx.value).toBe('las quintas');
    expect(ctx.others.map((o) => o.rowNumber)).toEqual([3]);
    await expect(q.setLocation(R.id, id, { lat: 40, lng: 3 })).rejects.toThrow('dentro de Colombia');
    const at = async () => Object.fromEntries((await ds.query(`SELECT row_id, evaluated_at FROM recruitment_quality_results`)).map((r: any) => [r.row_id, new Date(r.evaluated_at).getTime()]));
    const before = await at();
    await new Promise((r) => setTimeout(r, 20));
    const out = await q.setLocation(R.id, id, { lat: 4.6105, lng: -74.0705, reference: 'Barrio: las quintas' }, { name: 'Revisor' });
    expect(out.evaluation).toMatchObject({ suggestion: 'aprobada', fallas: 0 });
    // Solo se reevaluó esa encuesta.
    const after = await at();
    expect(Object.keys(after).filter((k) => after[k] !== before[k])).toEqual([id]);
    const moved = await resultOf(2);
    expect(moved).toMatchObject({ suggestion: 'aprobada', lat: '4.6105', lng: '-74.0705', relocated: { originalLat: '0', originalLng: '0', reference: 'Barrio: las quintas', by: 'Revisor' } });
    await q.clearLocation(R.id, id);
    const back = await resultOf(2);
    expect(back).toMatchObject({ suggestion: 'anulada', lat: '0', relocated: null });
  });
});

