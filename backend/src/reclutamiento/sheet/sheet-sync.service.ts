import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, IsNull, Repository } from 'typeorm';
import { GoogleSheetsService } from '../../google-sheets/google-sheets.service';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RecruitmentResponse } from '../responses/response.entity';
import { RecruitmentSheetSync } from './sheet-sync-state.entity';
import { QualityService } from '../quality/quality.service';

const PAGE = 500;
/** Cabeceras que identifican cada fila (la de Survey y la de los formularios que exportan a la hoja). */
const KEY_HEADERS = ['id de respuesta', 'unique id'];

/**
 * Fuente «hoja» de las encuestas del proyecto: copia la pestaña de Google en las encuestas de Smarter (hoja →
 * Smarter), tal como se ve. Smarter la lee directamente con la cuenta de servicio de Google, por partes. Se identifica cada fila por su id («ID de respuesta» o «Unique ID»); si la
 * hoja no tiene, por el número de fila. Solo lectura: Smarter no escribe en la hoja.
 */
@Injectable()
export class SheetSyncService {
  private readonly logger = new Logger(SheetSyncService.name);
  private readonly running = new Set<string>();

  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentResponse) private readonly rows: Repository<RecruitmentResponse>,
    @InjectRepository(RecruitmentSheetSync) private readonly states: Repository<RecruitmentSheetSync>,
    private readonly ds: DataSource,
    @Optional() private readonly google?: GoogleSheetsService,
    /** Después de cada copia se evalúa la calidad de las encuestas. */
    @Optional() private readonly quality?: QualityService,
  ) {}

  /** Lanza la sincronización sin esperarla (al guardar la ficha, o desde el botón). */
  syncInBackground(tenantId: string): void {
    this.sync(tenantId).catch((err) => this.logger.warn(`Hoja del proyecto ${tenantId}: ${(err as Error)?.message || err}`));
  }

  /** Copia la hoja del proyecto. Devuelve cuántas filas tiene. */
  async sync(tenantId: string): Promise<number> {
    const project = await this.projects.findOne({ where: { tenantId } });
    if (!project) throw new NotFoundException('La cuenta no tiene proyecto');
    const sheetId = project.driveId?.trim();
    const sheet = project.sheetIndex?.trim();
    if (!sheetId || !sheet) throw new BadRequestException('Indica en la ficha General el id de la hoja y la pestaña');
    if (!this.google?.enabled) throw new BadRequestException('Smarter no tiene configurado el acceso a Google Sheets (GOOGLE_SERVICE_ACCOUNT_JSON)');
    if (this.running.has(project.id)) return (await this.states.findOne({ where: { projectId: project.id } }))?.rows ?? 0;
    this.running.add(project.id);
    try {
      let state = await this.states.findOne({ where: { projectId: project.id } });
      const changed = !!state && (state.sheetId !== sheetId || state.sheet !== sheet);
      if (changed) {
        // Otra hoja u otra pestaña: las encuestas de la hoja anterior no sirven (las de otras fuentes no se tocan).
        await this.rows.delete({ projectId: project.id, source: 'hoja' });
      }
      state = this.states.create({
        ...(state && !changed ? state : { headers: [], keyColumn: null, rows: 0, syncedAt: null }),
        projectId: project.id,
        sheetId,
        sheet,
        status: 'running',
        startedAt: new Date(),
        error: null,
      });
      await this.states.save(state);
      try {
        const { total, changed: rowsChanged } = await this.copy(project.id, sheetId, sheet, state);
        await this.states.update({ projectId: project.id }, { status: 'ok', rows: total, syncedAt: new Date(), error: null });
        // Solo se evalúa si llegaron encuestas nuevas, editadas o quitadas (o es otra hoja/pestaña); si la hoja no
        // cambió, los resultados guardados siguen valiendo. «Evaluar ahora» evalúa siempre.
        if (rowsChanged > 0 || changed) this.quality?.evaluateInBackground(tenantId);
        return total;
      } catch (err) {
        const message = ((err as Error)?.message || String(err)).slice(0, 1000);
        await this.states.update({ projectId: project.id }, { status: 'error', error: message });
        throw err;
      }
    } finally {
      this.running.delete(project.id);
    }
  }

  /** Proyectos con hoja cuya copia tiene más de `maxAgeMin` minutos (los habilitados en Survey o sin Survey). */
  async dueProjects(maxAgeMin: number): Promise<string[]> {
    const rows: { tenant_id: string }[] = await this.ds.query(
      `SELECT p.tenant_id FROM recruitment_project p
         LEFT JOIN recruitment_sheet_sync s ON s.project_id = p.id
        WHERE coalesce(p.drive_id, '') <> '' AND coalesce(p.sheet_index, '') <> '' AND coalesce(p.survey_status, 1) <> 0
          AND (s.synced_at IS NULL OR s.synced_at < now() - make_interval(mins => $1)
               OR s.sheet_id IS DISTINCT FROM p.drive_id OR s.sheet IS DISTINCT FROM p.sheet_index)
          AND coalesce(s.status, 'idle') <> 'running'
        ORDER BY s.synced_at NULLS FIRST`,
      [maxAgeMin],
    );
    return rows.map((r) => r.tenant_id);
  }

  // ── Internos ──

  /** Copia la hoja; devuelve cuántas filas tiene y cuántas encuestas cambiaron (nuevas, editadas o quitadas). */
  private async copy(projectId: string, sheetId: string, sheet: string, state: RecruitmentSheetSync): Promise<{ total: number; changed: number }> {
    let changedRows = 0;
    const seen = new Set<string>();
    let from = 2;
    let headers: { letter: string; header: string }[] | null = null;
    let keyColumn: string | null = null;
    for (let guard = 0; guard < 400; guard++) {
      const res = await this.google!.rows(sheetId, sheet, from, PAGE);
      if (!headers) {
        headers = res.headers;
        keyColumn = headers!.find((h) => KEY_HEADERS.includes(h.header.trim().toLowerCase()))?.letter ?? null;
        await this.states.update({ projectId }, { headers: headers!, keyColumn });
        if (state.keyColumn !== undefined && state.keyColumn !== keyColumn && state.syncedAt) {
          // Cambió la columna que identifica las filas: se rehace la copia.
          await this.rows.delete({ projectId, source: 'hoja' });
        }
      }
      const page = res.rows.map((r) => {
        const id = keyColumn ? String(r.values?.[keyColumn] ?? '').trim() : '';
        let key = (id || `fila:${r.row}`).slice(0, 200);
        if (seen.has(key)) key = `${key}#${r.row}`.slice(0, 200); // id repetido en la hoja: se distingue por la fila
        seen.add(key);
        const values = r.values ?? {};
        return { key, row: Number(r.row), values, hash: createHash('sha256').update(JSON.stringify(values)).digest('hex') };
      });
      if (page.length) {
        // (con CTE: el INSERT … RETURNING de TypeORM no siempre devuelve solo las filas).
        const [{ n }] = await this.ds.query(
          `WITH up AS (INSERT INTO recruitment_responses (project_id, source, source_key, row_number, "values", hash)
           SELECT $1, 'hoja', v.key, v.row, v.values, v.hash FROM jsonb_to_recordset($2::jsonb) AS v(key text, row int, values jsonb, hash text)
           ON CONFLICT (project_id, source, source_key) DO UPDATE SET row_number = EXCLUDED.row_number, "values" = EXCLUDED."values", hash = EXCLUDED.hash,
             removed_at = NULL, updated_at = now()
           WHERE recruitment_responses.hash <> EXCLUDED.hash OR recruitment_responses.row_number IS DISTINCT FROM EXCLUDED.row_number
              OR recruitment_responses.removed_at IS NOT NULL
           RETURNING 1) SELECT count(*)::int AS n FROM up`,
          [projectId, JSON.stringify(page)],
        );
        changedRows += n;
      }
      if (!res.hasMore) break;
      from += PAGE;
    }
    // Lo que ya no está en la hoja queda como quitado (no se borra).
    const [{ n: removed }] = await this.ds.query(
      `WITH gone AS (UPDATE recruitment_responses SET removed_at = now() WHERE project_id = $1 AND source = 'hoja' AND removed_at IS NULL AND NOT (source_key = ANY($2::text[])) RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [projectId, [...seen]],
    );
    return { total: seen.size, changed: changedRows + removed };
  }

  /** Encuestas vivas de la hoja en un proyecto. */
  async count(projectId: string): Promise<number> {
    return this.rows.count({ where: { projectId, source: 'hoja', removedAt: IsNull() } });
  }
  /** Estado de la fuente hoja del proyecto (null si no tiene). */
  async state(projectId: string) {
    const s = await this.states.findOne({ where: { projectId } });
    return s
      ? { sheetId: s.sheetId, sheet: s.sheet, status: this.running.has(projectId) ? ('running' as const) : s.status, error: s.error, rows: s.rows, syncedAt: s.syncedAt, keyColumn: s.keyColumn, headers: s.headers }
      : null;
  }
}
