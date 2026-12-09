/**
 * Validación telefónica de las encuestas. Requiere base de pruebas (TEST_DATABASE_URL).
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
import { RecruitmentValidation, RecruitmentValidationConfig, RecruitmentValidationEvent } from './validation.entity';
import { ValidationService } from './validation.service';
import { whatsappPhone } from './validation.constants';

const suite = testDbEnabled ? describe : describe.skip;
const noGeo = { lookup: async (pts: unknown[]) => pts.map(() => ({ matchTipo: 'sin_cobertura', distanciaM: null, manzana: null, estrato: null, vivienda: null })) };

describe('whatsappPhone', () => {
  it('normaliza celulares de Colombia y descarta fijos', () => {
    expect(whatsappPhone('300 123 4567')).toBe('573001234567');
    expect(whatsappPhone('+57 300-123-4567')).toBe('573001234567');
    expect(whatsappPhone('6012345678')).toBeNull();
    expect(whatsappPhone('')).toBeNull();
    expect(whatsappPhone('+1 415 555 0100')).toBe('14155550100');
  });
});

suite('Validación telefónica (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let q: QualityService;
  let v: ValidationService;
  let R: Tenant;
  let projectId: string;
  let inboxId: string;
  const sends: any[] = [];
  const chats = {
    validationEffectsHandler: null as any,
    sendValidationTemplate: async (o: any) => {
      sends.push(o);
      return { conversationId: '00000000-0000-0000-0000-00000000c0c0', recordId: '00000000-0000-0000-0000-00000000aaaa', messageId: 'm' };
    },
  };
  const headers = [
    { letter: 'A', header: 'Added Time' },
    { letter: 'B', header: 'Unique ID' },
    { letter: 'C', header: 'Cédula de encuestador' },
    { letter: 'D', header: '1.1. Municipio donde es realizada la Encuesta:' },
    { letter: 'F', header: 'Submitters Latitude' },
    { letter: 'G', header: 'Submitters Longitude' },
    { letter: 'J', header: 'Nombre del encuestado' },
    { letter: 'K', header: 'Teléfono del encuestado' },
  ];
  const addRow = async (n: number, vals: Record<string, string>) =>
    (await ds.query(`INSERT INTO recruitment_responses (project_id, source, source_key, row_number, "values", hash) VALUES ($1, 'hoja', $2, $3, $4::jsonb, 'h') RETURNING id`, [projectId, `U${n}`, n, JSON.stringify({ B: `U${n}`, ...vals })]))[0].id as string;
  const row = async (n: number) => (await q.worklist(R.id, { q: `U${n}"` })).rows.find((r) => r.rowNumber === n)!;
  const status = async (id: string) => (await ds.getRepository(RecruitmentValidation).findOneByOrFail({ rowId: id })).status;

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    q = new QualityService(ds.getRepository(RecruitmentProject), ds.getRepository(RecruitmentSheetSync), ds.getRepository(RecruitmentQualityConfig), ds.getRepository(RecruitmentQualityCriterion), ds, noGeo as any);
    v = new ValidationService(
      ds.getRepository(RecruitmentProject),
      ds.getRepository(RecruitmentValidationConfig),
      ds.getRepository(RecruitmentValidation),
      ds.getRepository(RecruitmentValidationEvent),
      ds,
      q,
      chats as any,
    );
    v.onModuleInit();
    const t = ds.getRepository(Tenant);
    R = await t.save(t.create({ name: 'Frescas', slug: 'frescas-val', features: { reclutamiento: true } } as any) as unknown as Tenant);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['recruitment_validation_events', 'recruitment_validations', 'recruitment_validation_config', 'recruitment_response_reviews', 'recruitment_quality_results', 'recruitment_response_geo', 'recruitment_quality_criteria', 'recruitment_quality_config', 'recruitment_responses', 'recruitment_sheet_sync', 'recruitment_project']) {
      await ds.query(`DELETE FROM ${table}`);
    }
    await ds.query(`DELETE FROM inboxes WHERE tenant_id = $1`, [R.id]);
    sends.length = 0;
    await ds.getRepository(RecruitmentProject).insert({ tenantId: R.id, name: 'Frescas', driveId: 'abc', sheetIndex: 'Frescas-26' } as any);
    projectId = (await ds.getRepository(RecruitmentProject).findOneByOrFail({ tenantId: R.id })).id;
    await ds.getRepository(RecruitmentSheetSync).insert({ projectId, sheetId: 'abc', sheet: 'Frescas-26', headers, status: 'ok', rows: 0 } as any);
    await q.config(R.id);
    [{ id: inboxId }] = await ds.query(`INSERT INTO inboxes (tenant_id, name, channel) VALUES ($1, 'WA', 'whatsapp') RETURNING id`, [R.id]);
  });

  const configure = (extra: Record<string, unknown> = {}) =>
    v.saveConfig(R.id, {
      enabled: true,
      phoneField: { hoja: 'K' },
      nameField: { hoja: 'J' },
      channels: 'whatsapp_llamada',
      inboxId,
      template: { name: 'validacion', language: 'es' },
      templateVariables: { body_1: '{{encuestado_nombre}}', body_2: '{{campo:D}}' },
      waitHours: 2,
      maxAttempts: 1,
      schedule: { from: '00:00', to: '23:59', days: [0, 1, 2, 3, 4, 5, 6] },
      effects: { confirmada: 'aprobada', negada: 'anulada' },
      ...extra,
    });

  it('envía la plantilla, pasa a llamada los fijos, marca los que no traen teléfono y aplica el resultado del flujo', async () => {
    await q.addCriterion(R.id, { type: 'geo_presente' }); // sin coordenadas: todas quedan anuladas
    const a = await addRow(2, { C: '111', D: 'Bogotá', J: 'Ana Pérez', K: '300 123 4567' });
    const b = await addRow(3, { C: '111', D: 'Bogotá', J: 'Luis', K: '601 234 5678' });
    const c = await addRow(4, { C: '111', D: 'Bogotá', J: 'Sin teléfono' });
    await q.evaluate(R.id);
    expect((await row(2)).suggestion).toBe('anulada');
    await expect(v.enqueue(R.id, { rowIds: [a] })).rejects.toThrow('apagada');
    await configure();
    expect(await v.enqueue(R.id, { rowIds: [a, b, c] }, { name: 'Revisor' })).toEqual({ queued: 3, skipped: 0 });
    expect(await v.enqueue(R.id, { rowIds: [a] })).toEqual({ queued: 0, skipped: 1 }); // ya está en cola
    await v.tick(new Date());
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ inboxId, phone: '573001234567', name: 'Ana Pérez', values: { body_1: 'Ana Pérez', body_2: 'Bogotá' }, variables: { validacion_id: a, validacion_fila: '2', encuesta_municipio: 'Bogotá' }, flags: { validacion_encuestado: true } });
    expect(await status(a)).toBe('enviada');
    expect(await status(b)).toBe('por_llamar');
    expect(await status(c)).toBe('numero_invalido');
    expect((await row(2)).validation).toMatchObject({ status: 'enviada', attempts: 1, channel: 'whatsapp' });

    // El flujo guarda una respuesta y confirma: la encuesta pasa a sugerida aprobada.
    await chats.validationEffectsHandler(R.id, '00000000-0000-0000-0000-00000000c0c0', [
      { validationId: a, kind: 'answer', key: 'edad', value: '30' },
      { validationId: a, kind: 'result', key: 'confirmada', value: 'Confirmó por WhatsApp' },
    ]);
    const va = await ds.getRepository(RecruitmentValidation).findOneByOrFail({ rowId: a });
    expect(va).toMatchObject({ status: 'confirmada', answers: { edad: '30' }, resultSource: 'flujo', note: 'Confirmó por WhatsApp' });
    expect((await row(2)).suggestion).toBe('aprobada');

    // Un agente llama al fijo: lo niega. Sin efecto configurado para «negada»: la sugerencia no cambia.
    await configure({ effects: { confirmada: 'aprobada', negada: null } });
    await v.setResult(R.id, b, { status: 'negada', note: 'No conoce al encuestador' }, { name: 'Agente' });
    expect(await status(b)).toBe('negada');
    expect((await row(3)).suggestion).toBe('anulada');
    expect((await q.worklist(R.id, { validation: 'por_llamar' })).total).toBe(0);
    expect((await q.worklist(R.id, { validation: 'confirmada' })).rows.map((r) => r.rowNumber)).toEqual([2]);
    const { events } = await v.detail(R.id, a);
    expect(events.map((e) => e.type)).toEqual(['resultado', 'respuesta', 'enviada', 'encolada']);
  });

  it('sin respuesta a tiempo: reintenta hasta el máximo y luego pasa a llamada (o queda sin respuesta)', async () => {
    const a = await addRow(2, { C: '111', J: 'Ana', K: '3001234567' });
    await configure({ maxAttempts: 2 });
    await v.enqueue(R.id, { rowIds: [a] });
    const t0 = new Date();
    await v.tick(t0);
    expect(sends).toHaveLength(1);
    const later = new Date(t0.getTime() + 3 * 3_600_000);
    await v.tick(later); // vence → vuelve a la cola y se reenvía
    expect(sends).toHaveLength(2);
    expect((await ds.getRepository(RecruitmentValidation).findOneByOrFail({ rowId: a })).attempts).toBe(2);
    await v.tick(new Date(later.getTime() + 3 * 3_600_000)); // segundo vencimiento → llamada
    expect(await status(a)).toBe('por_llamar');
    // Solo WhatsApp: al vencer queda «sin respuesta».
    await v.remove(R.id, a);
    await configure({ channels: 'whatsapp', maxAttempts: 1 });
    await v.enqueue(R.id, { rowIds: [a] });
    await v.tick(t0);
    await v.tick(later);
    expect(await status(a)).toBe('sin_respuesta');
  });

  it('selección automática por muestra: solo encuestas nuevas, el porcentaje de cada encuestador', async () => {
    await addRow(2, { C: '111', K: '3001234567' }); // anterior a la configuración: no entra
    await configure({ selection: { mode: 'muestra', pct: 50 }, schedule: { from: '00:00', to: '00:01', days: [] } });
    for (let n = 3; n <= 6; n++) await addRow(n, { C: '111', K: `30012345${60 + n}` });
    for (let n = 7; n <= 8; n++) await addRow(n, { C: '222', K: `30012345${60 + n}` });
    await v.tick(new Date());
    const queued: { row_number: number; status: string }[] = await ds.query(
      `SELECT s.row_number, va.status FROM recruitment_validations va JOIN recruitment_responses s ON s.id = va.row_id ORDER BY 1`,
    );
    expect(queued).toHaveLength(3); // 2 de 4 del primero y 1 de 2 del segundo
    expect(queued.every((x) => x.row_number >= 3 && x.status === 'pendiente')).toBe(true); // fuera de horario: no se envían
    expect(sends).toHaveLength(0);
  });

  it('horario de envío en hora de Colombia', () => {
    const cfg = { schedule: { from: '08:00', to: '19:00', days: [1, 2, 3, 4, 5] } };
    expect(v.inSchedule(cfg, new Date('2026-12-14T14:00:00Z'))).toBe(true); // lunes 9:00
    expect(v.inSchedule(cfg, new Date('2026-12-14T12:30:00Z'))).toBe(false); // lunes 7:30
    expect(v.inSchedule(cfg, new Date('2026-12-13T15:00:00Z'))).toBe(false); // domingo
  });
});
