/**
 * Copia de la hoja de Google en Smarter. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest sheet-sync
 */
import 'reflect-metadata';
jest.mock('../../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../../etl/etl.service', () => ({ EtlService: class EtlService {} }));
jest.mock('../../media/media-storage.service', () => ({ MediaStorageService: class MediaStorageService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from '../testing/test-db';
import { Tenant } from '../../tenants/tenant.entity';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentResponse } from '../responses/response.entity';
import { RecruitmentSheetSync } from './sheet-sync-state.entity';
import { SheetSyncService } from './sheet-sync.service';
const suite = testDbEnabled ? describe : describe.skip;
suite('Copia de la hoja de Google (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let svc: SheetSyncService;
  let R: Tenant;
  let sheetRows: { row: number; values: Record<string, string> }[];
  let headers: { letter: string; header: string }[];
  const calls: any[] = [];
  const quality = { evaluations: 0, evaluateInBackground: () => quality.evaluations++ };
  const google: any = {
    enabled: true,
    rows: async (sheetId: string, sheet: string, from: number, limit: number) => {
      calls.push({ sheet_id: sheetId, sheet, from, limit });
      if (sheet === 'No existe') throw new Error('No existe la pestaña «No existe» en la hoja.');
      const page = sheetRows.filter((r) => r.row >= from && r.row < from + limit);
      return { headers, rows: page, hasMore: sheetRows.some((r) => r.row >= from + limit) };
    },
  };
  const live = async () => (await ds.query(`SELECT source_key AS row_key, row_number, "values" FROM recruitment_responses WHERE source = 'hoja' AND removed_at IS NULL ORDER BY row_number`)) as any[];
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    svc = new SheetSyncService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentResponse), ds.getRepository(RecruitmentSheetSync), ds, google, quality as any);
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Frescas', slug: 'frescas-sheet', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_responses', 'recruitment_sheet_sync', 'recruitment_project']) await ds.query(`DELETE FROM ${table}`);
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Frescas', driveId: 'abc', sheetIndex: 'Frescas-26' } as any);
    headers = [
      { letter: 'A', header: 'Added Time' },
      { letter: 'B', header: 'Unique ID' },
      { letter: 'C', header: 'Municipio' },
    ];
    sheetRows = Array.from({ length: 1203 }, (_, i) => ({ row: i + 2, values: { A: `28-Nov-2026 ${i}`, B: `U${i}`, C: i % 2 ? 'Medellín' : 'Bogotá' } }));
    calls.length = 0;
  });

  it('copia toda la hoja por partes, tal como se ve, identificando cada fila por «Unique ID»', async () => {
    expect(await svc.sync(R.id)).toBe(1203);
    expect(calls.map((c) => c.from)).toEqual([2, 502, 1002]);
    const rows = await live();
    expect(rows).toHaveLength(1203);
    expect(rows[0]).toEqual({ row_key: 'U0', row_number: 2, values: { A: '28-Nov-2026 0', B: 'U0', C: 'Bogotá' } });
    const projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    const st = await svc.state(projectId);
    expect(st).toMatchObject({ sheet: 'Frescas-26', status: 'ok', rows: 1203, keyColumn: 'B' });
    expect(st!.headers.map((h) => h.header)).toEqual(['Added Time', 'Unique ID', 'Municipio']);
  });

  it('una fila editada se actualiza, una que se mueve conserva su id y una borrada queda como quitada', async () => {
    await svc.sync(R.id);
    sheetRows = sheetRows.filter((r) => r.values.B !== 'U5').map((r) => (r.row > 7 ? { ...r, row: r.row - 1 } : r));
    sheetRows[0].values = { ...sheetRows[0].values, C: 'Cali' };
    await svc.sync(R.id);
    const rows = await live();
    expect(rows).toHaveLength(1202);
    expect(rows[0]).toMatchObject({ row_key: 'U0', values: { C: 'Cali' } });
    expect(rows.find((r) => r.row_key === 'U6').row_number).toBe(7);
    const [removed] = await ds.query(`SELECT removed_at FROM recruitment_responses WHERE source_key = 'U5'`);
    expect(removed.removed_at).not.toBeNull();
  });

  it('sin columna de id, cada fila se identifica por su número; ids repetidos no se pisan', async () => {
    headers = [{ letter: 'A', header: 'Nombre' }];
    sheetRows = [{ row: 2, values: { A: 'Ana' } }, { row: 3, values: { A: 'Luis' } }];
    await svc.sync(R.id);
    expect((await live()).map((r) => r.row_key)).toEqual(['fila:2', 'fila:3']);
    headers = [{ letter: 'A', header: 'ID de respuesta' }];
    sheetRows = [{ row: 2, values: { A: 'X' } }, { row: 3, values: { A: 'X' } }];
    await svc.sync(R.id);
    expect((await live()).map((r) => r.row_key)).toEqual(['X', 'X#3']);
  });

  it('solo vuelve a evaluar la calidad cuando la hoja cambió', async () => {
    quality.evaluations = 0;
    await svc.sync(R.id);
    expect(quality.evaluations).toBe(1); // primera copia
    await svc.sync(R.id);
    expect(quality.evaluations).toBe(1); // sin cambios: no se evalúa
    sheetRows[3] = { ...sheetRows[3], values: { ...sheetRows[3].values, C: 'Cali' } };
    await svc.sync(R.id);
    expect(quality.evaluations).toBe(2); // una fila editada
    sheetRows = sheetRows.slice(1);
    await svc.sync(R.id);
    expect(quality.evaluations).toBe(3); // una fila quitada
  });
  it('otra pestaña reemplaza la copia; un error queda registrado', async () => {
    await svc.sync(R.id);
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { sheetIndex: 'Otra' });
    sheetRows = [{ row: 2, values: { A: 'nuevo', B: 'N1' } }];
    const projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    // Las encuestas de otra fuente no se tocan al cambiar de pestaña.
    await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, "values", hash) VALUES ($1, 'smarter', 'r1', '{}'::jsonb, 'h')`, [projectId]);
    await svc.sync(R.id);
    expect((await live()).map((r) => r.row_key)).toEqual(['N1']);
    expect(await ds.query(`SELECT source, count(*)::int AS n FROM recruitment_responses GROUP BY 1 ORDER BY 1`)).toEqual([{ source: 'hoja', n: 1 }, { source: 'smarter', n: 1 }]);
    await ds.getRepository(RecruitmentProject).update({ tenantId: R.id }, { sheetIndex: 'No existe' });
    await expect(svc.sync(R.id)).rejects.toThrow('No existe la pestaña');
    expect(await svc.state(projectId)).toMatchObject({ status: 'error', error: expect.stringContaining('No existe la pestaña') });
    expect(await svc.dueProjects(15)).toEqual([R.id]);
  });
});
