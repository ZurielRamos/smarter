import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import type { QualityRule } from '../quality/quality.constants';
import { RecruitmentQualityConfig } from '../quality/quality.entity';
import { QualityService } from '../quality/quality.service';
import { QUOTA_STATES, RecruitmentQuota, type QuotaCountMode, type QuotaState } from './quota.entity';
import { dimensionConditions, parseQuotaFile, suggestImport, type DimensionMode } from './quota-import';

export interface ImportBody {
  name?: unknown;
  /** Reemplaza los segmentos de una importación anterior (su groupKey). */
  replaceGroup?: unknown;
  goalColumn?: unknown;
  tariffColumn?: unknown;
  nameColumn?: unknown;
  dimensions?: { column?: unknown; name?: unknown; field?: unknown; mode?: unknown; map?: Record<string, unknown> }[];
  rows?: unknown;
}

const MAX_GOAL = 1_000_000;
const MAX_CELLS = 400;

export interface QuotaInput {
  name?: unknown;
  goal?: unknown;
  tariff?: unknown;
  rule?: unknown;
}
/** Una dimensión de la cuota cruzada: un campo y sus valores (cada uno, una lista separada por comas). */
export interface GridDimension {
  field?: unknown;
  items?: { label?: unknown; values?: unknown }[];
}

/** Segmentos de la muestra (cuotas) del proyecto: metas, condiciones, tarifa informativa y avance. */
@Injectable()
export class QuotasService {
  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentQuota) private readonly quotas: Repository<RecruitmentQuota>,
    @InjectRepository(RecruitmentQualityConfig) private readonly configs: Repository<RecruitmentQualityConfig>,
    private readonly quality: QualityService,
    private readonly ds: DataSource,
  ) {}

  /** Segmentos con su avance: cuántas cuentan, sobrecuota, en revisión, no válidas y cuántas faltan. */
  async list(tenantId: string) {
    const project = await this.project(tenantId);
    const cfg = await this.configs.findOne({ where: { projectId: project.id } });
    const list = await this.quotas.find({ where: { projectId: project.id }, order: { sortOrder: 'ASC', createdAt: 'ASC' } });
    const counts: { id: string; state: QuotaState; n: number }[] = await this.ds.query(
      `SELECT q.key AS id, q.value AS state, count(*)::int AS n
         FROM recruitment_quality_results r
         JOIN recruitment_responses s ON s.id = r.row_id AND s.removed_at IS NULL
         CROSS JOIN LATERAL jsonb_each_text(r.quotas) q
        WHERE r.project_id = $1 GROUP BY 1, 2`,
      [project.id],
    );
    const quotas = list.map((q) => {
      const progress = Object.fromEntries(QUOTA_STATES.map((st) => [st, counts.find((c) => c.id === q.id && c.state === st)?.n ?? 0])) as Record<QuotaState, number>;
      return { ...q, tariff: q.tariff === null ? null : Number(q.tariff), progress: { ...progress, faltan: Math.max(0, q.goal - progress.cuenta) } };
    });
    const sum = (k: QuotaState | 'goal') => quotas.reduce((a, q) => a + (k === 'goal' ? q.goal : q.progress[k]), 0);
    return {
      countMode: (cfg?.quotaCount ?? 'valida') as QuotaCountMode,
      evaluatedAt: cfg?.evaluatedAt ?? null,
      quotas,
      totals: { goal: sum('goal'), cuenta: sum('cuenta'), sobrecuota: sum('sobrecuota'), revision: sum('revision') },
    };
  }

  async create(tenantId: string, body: QuotaInput) {
    const project = await this.project(tenantId);
    const q = await this.valid(project.id, body, true);
    await this.quotas.insert({ ...q, projectId: project.id, sortOrder: await this.nextOrder(project.id) } as RecruitmentQuota);
    return this.changed(tenantId);
  }

  async update(tenantId: string, id: string, body: QuotaInput) {
    const project = await this.project(tenantId);
    const cur = await this.quotas.findOne({ where: { id, projectId: project.id } });
    if (!cur) throw new NotFoundException('Segmento no encontrado');
    await this.quotas.update({ id }, await this.valid(project.id, body, false));
    return this.changed(tenantId);
  }

  async remove(tenantId: string, id: string) {
    const project = await this.project(tenantId);
    await this.quotas.delete({ id, projectId: project.id });
    return this.changed(tenantId);
  }

  async removeGroup(tenantId: string, groupKey: string) {
    const project = await this.project(tenantId);
    await this.quotas.delete({ groupKey, projectId: project.id });
    return this.changed(tenantId);
  }

  /**
   * Cuota cruzada: una celda por cada combinación de valores de las dos dimensiones (p. ej. municipio × estrato
   * DANE), cada una con la meta indicada (luego se ajusta celda por celda).
   */
  async createGrid(tenantId: string, body: { name?: unknown; goal?: unknown; tariff?: unknown; rows?: GridDimension; cols?: GridDimension }) {
    const project = await this.project(tenantId);
    const groupName = this.name(body.name);
    const goal = this.goal(body.goal);
    const tariff = this.tariff(body.tariff);
    const dim = (d: GridDimension | undefined, which: string) => {
      const field = String(d?.field ?? '').trim();
      const items = (Array.isArray(d?.items) ? d!.items : [])
        .map((x) => ({ label: String(x?.label ?? '').trim().slice(0, 60), values: String(x?.values ?? '').trim().slice(0, 500) }))
        .filter((x) => x.values);
      if (!field) throw new BadRequestException(`Elige el campo de las ${which}`);
      if (!items.length) throw new BadRequestException(`Agrega al menos un valor en las ${which}`);
      return { field, items: items.map((x) => ({ ...x, label: x.label || x.values })) };
    };
    const rows = dim(body.rows, 'filas');
    const cols = dim(body.cols, 'columnas');
    if (rows.items.length * cols.items.length > MAX_CELLS) throw new BadRequestException(`Máximo ${MAX_CELLS} celdas`);
    const groupKey = randomUUID();
    let order = await this.nextOrder(project.id);
    const cells: Partial<RecruitmentQuota>[] = [];
    for (const r of rows.items) {
      for (const c of cols.items) {
        const rule = await this.quality.validRule(project.id, {
          match: 'all',
          conditions: [
            { column: rows.field, op: 'en_lista', value: r.values },
            { column: cols.field, op: 'en_lista', value: c.values },
          ],
        });
        cells.push({ projectId: project.id, name: `${r.label} · ${c.label}`.slice(0, 160), goal, tariff, rule, groupKey, groupName, cell: { row: r.label, col: c.label }, sortOrder: order++ });
      }
    }
    await this.quotas.insert(cells as RecruitmentQuota[]);
    return this.changed(tenantId);
  }

  /** Lee el archivo y propone qué es cada columna; las filas vuelven para la importación. */
  async importPreview(tenantId: string, file: { buffer?: Buffer; originalname?: string } | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException('Sube el archivo');
    const parsed = parseQuotaFile(file.buffer);
    const cfg = await this.quality.config(tenantId);
    const fields = [...cfg.dataFields, ...cfg.daneFields.map((d) => ({ key: d.key, label: d.label })), ...cfg.fields];
    return { fileName: file.originalname ?? null, ...parsed, suggestion: suggestImport(parsed, fields) };
  }

  /**
   * Crea un segmento por fila: condiciones de cada dimensión (igualdad con equivalencias o rango), meta, tarifa y
   * nombre. Todo o nada: si una fila tiene un error, no se importa ninguna y se devuelven los errores.
   */
  async importRows(tenantId: string, body: ImportBody) {
    const project = await this.project(tenantId);
    const groupName = this.name(body.name);
    const rows = Array.isArray(body.rows) ? (body.rows as unknown[]).map((r) => (Array.isArray(r) ? r.map((v) => String(v ?? '').trim()) : [])) : [];
    if (!rows.length) throw new BadRequestException('No hay filas para importar');
    if (rows.length > 2000) throw new BadRequestException('Máximo 2000 segmentos por archivo');
    const col = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : NaN);
    const goalColumn = col(body.goalColumn);
    const tariffColumn = col(body.tariffColumn);
    const nameColumn = col(body.nameColumn);
    if (goalColumn === null || Number.isNaN(goalColumn)) throw new BadRequestException('Elige la columna de la meta');
    const dims = (Array.isArray(body.dimensions) ? body.dimensions : []).map((d, i) => {
      const column = col(d?.column);
      const field = String(d?.field ?? '').trim();
      const mode = (d?.mode === 'rango' ? 'rango' : 'igual') as DimensionMode;
      if (column === null || Number.isNaN(column)) throw new BadRequestException(`Dimensión ${i + 1}: columna no válida`);
      if (!field) throw new BadRequestException(`Elige con qué dato se compara «${String(d?.name ?? column)}»`);
      const map = new Map(Object.entries(d?.map ?? {}).map(([k, v]) => [k, String(v ?? '').trim()]));
      return { column, name: String(d?.name ?? '').trim().slice(0, 60) || `Columna ${column + 1}`, field, mode, map };
    });
    if (!dims.length) throw new BadRequestException('El archivo necesita al menos una columna de dimensión');
    // Los campos se validan una vez (existen y no mezclan fuentes).
    await this.quality.validRule(project.id, { match: 'all', conditions: dims.map((d) => ({ column: d.field, op: 'no_vacio' })) });
    const errors: string[] = [];
    const cells: Partial<RecruitmentQuota>[] = [];
    const groupKey = randomUUID();
    let order = await this.nextOrder(project.id);
    rows.forEach((r, i) => {
      const line = i + 2;
      try {
        const goal = Number(String(r[goalColumn] ?? '').replace(/[^\d.-]/g, ''));
        if (!Number.isInteger(goal) || goal < 1) throw new BadRequestException(`la meta «${r[goalColumn] ?? ''}» no es un número entero mayor que 0`);
        const rawTariff = tariffColumn === null || Number.isNaN(tariffColumn) ? '' : String(r[tariffColumn] ?? '').replace(/[^\d.,-]/g, '').replace(/\.(?=\d{3}(?!\d))/g, '').replace(',', '.');
        const tariff = rawTariff ? this.tariff(rawTariff) : null;
        const conditions = dims.flatMap((d) => {
          const label = r[d.column] ?? '';
          if (!label) throw new BadRequestException(`falta el valor de «${d.name}»`);
          const value = d.map.get(label) || label;
          return dimensionConditions(d.field, d.mode, value);
        });
        const labels = dims.map((d) => ({ name: d.name, value: r[d.column] }));
        const name = (nameColumn !== null && !Number.isNaN(nameColumn) && r[nameColumn]) || labels.map((l) => l.value).join(' · ');
        cells.push({ projectId: project.id, name: name.slice(0, 160), goal, tariff, rule: { match: 'all', conditions }, groupKey, groupName, dims: labels, sortOrder: order++ });
      } catch (err) {
        if (errors.length < 20) errors.push(`Fila ${line}: ${(err as Error).message}`);
        else if (errors.length === 20) errors.push('…');
      }
    });
    if (errors.length) throw new BadRequestException({ message: 'Corrige el archivo y vuelve a importarlo', errors });
    await this.ds.transaction(async (em) => {
      if (typeof body.replaceGroup === 'string' && /^[0-9a-f-]{36}$/i.test(body.replaceGroup)) await em.delete(RecruitmentQuota, { projectId: project.id, groupKey: body.replaceGroup });
      for (let i = 0; i < cells.length; i += 500) await em.insert(RecruitmentQuota, cells.slice(i, i + 500) as RecruitmentQuota[]);
    });
    return { imported: cells.length, ...(await this.changed(tenantId)) };
  }

  async setCountMode(tenantId: string, mode: unknown) {
    const project = await this.project(tenantId);
    if (mode !== 'valida' && mode !== 'revisor') throw new BadRequestException('Modo no válido: valida o revisor');
    await this.quality.config(tenantId); // crea la configuración si no existe
    await this.configs.update({ projectId: project.id }, { quotaCount: mode });
    return this.changed(tenantId);
  }

  // ── Internos ──

  private async changed(tenantId: string) {
    this.quality.evaluateInBackground(tenantId);
    return this.list(tenantId);
  }

  private async project(tenantId: string) {
    const p = await this.projects.findOne({ where: { tenantId } });
    if (!p) throw new NotFoundException('La cuenta no tiene proyecto');
    return p;
  }

  private async nextOrder(projectId: string) {
    const [{ max }] = await this.ds.query(`SELECT coalesce(max(sort_order), -1) AS max FROM recruitment_quotas WHERE project_id = $1`, [projectId]);
    return Number(max) + 1;
  }

  private async valid(projectId: string, body: QuotaInput, full: boolean): Promise<Partial<RecruitmentQuota>> {
    const out: Partial<RecruitmentQuota> = {};
    if (full || body.name !== undefined) out.name = this.name(body.name);
    if (full || body.goal !== undefined) out.goal = this.goal(body.goal);
    if (full || body.tariff !== undefined) out.tariff = this.tariff(body.tariff);
    if (full || body.rule !== undefined) out.rule = (await this.quality.validRule(projectId, body.rule)) as QualityRule;
    return out;
  }

  private name(v: unknown) {
    const s = typeof v === 'string' ? v.trim().slice(0, 160) : '';
    if (!s) throw new BadRequestException('El segmento necesita un nombre');
    return s;
  }

  private goal(v: unknown) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > MAX_GOAL) throw new BadRequestException('La meta debe ser un número entero mayor que 0');
    return n;
  }

  private tariff(v: unknown): string | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new BadRequestException('La tarifa debe ser un valor mayor o igual a 0');
    return n.toFixed(2);
  }
}
