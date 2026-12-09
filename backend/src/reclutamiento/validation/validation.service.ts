import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ChatsService } from '../../chats/chats.service';
import { RecruitmentProject } from '../entities/recruitment-project.entity';
import { RECRUITMENT_FIELDS, RESPONDENT_STATUS_LABEL } from '../recruitment-contact-fields';
import { QualityService, cedulaKey, type WorklistFilter } from '../quality/quality.service';
import type { QualitySuggestion } from '../quality/quality.constants';
import { RecruitmentValidation, RecruitmentValidationConfig, RecruitmentValidationEvent } from './validation.entity';
import {
  DEFAULT_EFFECTS,
  DEFAULT_SCHEDULE,
  RESPONDENT_FLAG,
  SELECTION_MODES,
  SETTABLE_STATUSES,
  VALIDATION_CHANNELS,
  VALIDATION_LABELS,
  VALIDATION_RESULTS,
  VALIDATION_VARIABLES,
  isValidationResult,
  whatsappPhone,
  type ValidationStatus,
} from './validation.constants';

const SUGGESTIONS: QualitySuggestion[] = ['aprobada', 'revisar', 'anulada'];
const UUID = /^[0-9a-f-]{36}$/i;
/** Envíos de WhatsApp por proyecto en cada vuelta del worker (cada minuto). */
const SEND_BATCH = 20;
const HOUR_MS = 3_600_000;

interface Actor {
  id?: string;
  name?: string;
}

/**
 * Validación telefónica de las encuestas. Cola por encuesta: se envía la plantilla de WhatsApp (que dispara el flujo
 * configurado al responder); el flujo marca el resultado con sus acciones; sin respuesta en el tiempo configurado se
 * reintenta o pasa a «Por llamar», donde un agente llama y registra el resultado. El resultado, si la configuración
 * le da efecto, cambia la sugerencia de la encuesta (solo se reevalúa esa encuesta).
 */
@Injectable()
export class ValidationService implements OnModuleInit {
  private readonly logger = new Logger(ValidationService.name);
  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentValidationConfig) private readonly configs: Repository<RecruitmentValidationConfig>,
    @InjectRepository(RecruitmentValidation) private readonly validations: Repository<RecruitmentValidation>,
    @InjectRepository(RecruitmentValidationEvent) private readonly events: Repository<RecruitmentValidationEvent>,
    private readonly ds: DataSource,
    private readonly quality: QualityService,
    @Optional() private readonly chats?: ChatsService,
  ) {}

  onModuleInit() {
    // Las acciones de validación de los flujos llegan por aquí.
    if (this.chats) this.chats.validationEffectsHandler = (tenantId, conversationId, items) => this.onFlowEffects(tenantId, conversationId, items);
  }

  // ── Configuración ──

  async config(tenantId: string) {
    const project = await this.project(tenantId);
    const cfg = await this.ensureConfig(project.id);
    return { ...cfg, variables: VALIDATION_VARIABLES, labels: VALIDATION_LABELS };
  }

  async saveConfig(tenantId: string, body: Record<string, any>) {
    const project = await this.project(tenantId);
    const cfg = await this.ensureConfig(project.id);
    const fieldMap = (v: unknown) =>
      v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, x]) => ['hoja', 'smarter'].includes(k) && typeof x === 'string' && x).map(([k, x]) => [k, String(x).slice(0, 200)])) : {};
    const hours = (v: unknown, d: number, max: number) => (Number.isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), 1), max) : d);
    if (body.enabled !== undefined) cfg.enabled = body.enabled === true;
    if (body.phoneField !== undefined) cfg.phoneField = fieldMap(body.phoneField);
    if (body.nameField !== undefined) cfg.nameField = fieldMap(body.nameField);
    if (body.channels !== undefined) {
      if (!VALIDATION_CHANNELS.includes(body.channels)) throw new BadRequestException('Canales no válidos');
      cfg.channels = body.channels;
    }
    if (body.inboxId !== undefined) {
      if (body.inboxId === null || body.inboxId === '') cfg.inboxId = null;
      else {
        const [inbox] = await this.ds.query(`SELECT id FROM inboxes WHERE id = $1 AND tenant_id = $2 AND channel = 'whatsapp'`, [String(body.inboxId), tenantId]);
        if (!inbox) throw new BadRequestException('El canal de WhatsApp no es de esta cuenta');
        cfg.inboxId = inbox.id;
      }
    }
    if (body.template !== undefined) {
      const t = body.template;
      cfg.template =
        t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim()
          ? { name: t.name.trim().slice(0, 512), language: String(t.language || 'es').slice(0, 20), ...(t.category ? { category: String(t.category).slice(0, 30) } : {}), ...(Array.isArray(t.components) ? { components: t.components } : {}) }
          : null;
    }
    if (body.templateVariables !== undefined) {
      const tv = body.templateVariables && typeof body.templateVariables === 'object' ? body.templateVariables : {};
      cfg.templateVariables = Object.fromEntries(Object.entries(tv).filter(([k]) => /^[a-z_0-9]{1,40}$/i.test(k)).map(([k, v]) => [k, String(v ?? '').slice(0, 1000)]));
    }
    if (body.flowId !== undefined) {
      if (!body.flowId) cfg.flowId = null;
      else {
        const [flow] = await this.ds.query(`SELECT id FROM conversation_flows WHERE id = $1 AND tenant_id = $2`, [String(body.flowId), tenantId]);
        if (!flow) throw new BadRequestException('El flujo no es de esta cuenta');
        cfg.flowId = flow.id;
      }
    }
    if (body.selection !== undefined) {
      const sel = body.selection ?? {};
      if (!SELECTION_MODES.includes(sel.mode)) throw new BadRequestException('Selección no válida');
      const pct = Math.min(Math.max(Math.round(Number(sel.pct) || 20), 1), 100);
      // Al cambiar el modo, lo automático aplica a las encuestas que lleguen desde ahora (las anteriores, a mano).
      // Hora de la base (la misma de `created_at` de las encuestas).
      const since = sel.mode !== cfg.selection?.mode || !cfg.selection?.since ? new Date((await this.ds.query(`SELECT now() AS t`))[0].t).toISOString() : cfg.selection.since;
      cfg.selection = { mode: sel.mode, ...(sel.mode === 'muestra' ? { pct } : {}), ...(sel.mode === 'filtro' ? { filter: this.cleanFilter(sel.filter) } : {}), since };
    }
    if (body.waitHours !== undefined) cfg.waitHours = hours(body.waitHours, 24, 24 * 14);
    if (body.maxAttempts !== undefined) cfg.maxAttempts = hours(body.maxAttempts, 1, 5);
    if (body.schedule !== undefined) {
      const sc = body.schedule ?? {};
      const hhmm = (v: unknown, d: string) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
      const days = Array.isArray(sc.days) ? [...new Set(sc.days.map(Number).filter((d: number) => d >= 0 && d <= 6))] : DEFAULT_SCHEDULE.days;
      cfg.schedule = { from: hhmm(sc.from, DEFAULT_SCHEDULE.from), to: hhmm(sc.to, DEFAULT_SCHEDULE.to), days: days as number[] };
    }
    const effectsChanged = body.effects !== undefined || body.enabled !== undefined;
    if (body.effects !== undefined) {
      const e = body.effects ?? {};
      cfg.effects = Object.fromEntries(VALIDATION_RESULTS.map((k) => [k, SUGGESTIONS.includes(e[k]) ? e[k] : null]));
    }
    cfg.lastError = null;
    await this.configs.save(cfg);
    // El efecto de los resultados ya dados cambia con la configuración: la calidad se vuelve a evaluar.
    if (effectsChanged) this.quality.evaluateInBackground(tenantId);
    return this.config(tenantId);
  }

  // ── Cola ──

  /** Envía a validación las encuestas indicadas (o las del filtro). Las que ya tienen resultado no se tocan, salvo `retry`. */
  async enqueue(tenantId: string, body: { rowIds?: unknown; filter?: WorklistFilter; retry?: unknown }, actor: Actor = {}) {
    const project = await this.project(tenantId);
    const cfg = await this.ensureConfig(project.id);
    this.assertReady(cfg);
    let ids: string[];
    if (Array.isArray(body.rowIds)) {
      ids = body.rowIds.map(String).filter((x) => UUID.test(x)).slice(0, 5000);
      if (!ids.length) throw new BadRequestException('Indica las encuestas');
      const ok: { id: string }[] = await this.ds.query(`SELECT id FROM recruitment_responses WHERE project_id = $1 AND removed_at IS NULL AND id = ANY($2::uuid[])`, [project.id, ids]);
      ids = ok.map((r) => r.id);
    } else if (body.filter && typeof body.filter === 'object') {
      ids = await this.quality.filteredRowIds(project.id, this.cleanFilter(body.filter));
    } else throw new BadRequestException('Indica las encuestas o un filtro');
    const added = await this.queue(project.id, ids, body.retry === true, actor.name ?? null);
    return { queued: added, skipped: ids.length - added };
  }

  /** Pone en cola (o vuelve a poner, con `retry`, las que terminaron sin confirmar ni negar). Devuelve cuántas. */
  private async queue(projectId: string, ids: string[], retry: boolean, byName: string | null): Promise<number> {
    if (!ids.length) return 0;
    const rows: { row_id: string }[] = await this.ds.query(
      `INSERT INTO recruitment_validations (row_id, project_id, status, attempts, answers, created_at, updated_at)
       SELECT unnest($2::uuid[]), $1, 'pendiente', 0, '{}', now(), now()
       ON CONFLICT (row_id) DO UPDATE SET status = 'pendiente', attempts = 0, next_at = NULL, note = NULL, result_source = NULL, result_by_name = NULL, answered_at = NULL, updated_at = now()
         WHERE $3 AND recruitment_validations.status IN ('sin_respuesta', 'numero_invalido', 'error')
       RETURNING row_id`,
      [projectId, ids, retry],
    );
    if (rows.length) await this.log(projectId, rows.map((r) => r.row_id), 'encolada', null, byName);
    return rows.length;
  }

  /** Quita la validación de una encuesta (y su historial). Si tenía resultado con efecto, la encuesta se reevalúa. */
  async remove(tenantId: string, rowId: string) {
    const project = await this.project(tenantId);
    const v = await this.validations.findOne({ where: { projectId: project.id, rowId } });
    if (!v) throw new NotFoundException('La encuesta no tiene validación');
    await this.ds.query(`DELETE FROM recruitment_validation_events WHERE row_id = $1`, [rowId]);
    await this.validations.delete({ rowId });
    if (isValidationResult(v.status)) await this.quality.evaluateOne(tenantId, rowId);
    return { ok: true };
  }

  /** Validación de una encuesta con su historial. */
  async detail(tenantId: string, rowId: string) {
    const project = await this.project(tenantId);
    const v = await this.validations.findOne({ where: { projectId: project.id, rowId } });
    if (!v) return { validation: null, events: [] };
    const events = await this.events.find({ where: { rowId }, order: { at: 'DESC' }, take: 50 });
    return { validation: v, events };
  }

  // ── Resultados ──

  /** Resultado que registra un agente (llamada o revisión de la conversación). */
  async setResult(tenantId: string, rowId: string, body: { status?: unknown; note?: unknown; channel?: unknown }, actor: Actor = {}) {
    const project = await this.project(tenantId);
    const status = String(body.status ?? '') as ValidationStatus;
    if (!SETTABLE_STATUSES.includes(status)) throw new BadRequestException('Resultado no válido');
    const [row] = await this.ds.query(`SELECT id FROM recruitment_responses WHERE project_id = $1 AND id = $2 AND removed_at IS NULL`, [project.id, rowId]);
    if (!row) throw new NotFoundException('Encuesta no encontrada');
    // Un agente puede registrar una llamada aunque la encuesta no estuviera en cola.
    await this.ds.query(
      `INSERT INTO recruitment_validations (row_id, project_id, status, attempts, answers, created_at, updated_at) VALUES ($1, $2, 'por_llamar', 0, '{}', now(), now())
       ON CONFLICT (row_id) DO NOTHING`,
      [rowId, project.id],
    );
    const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'llamada';
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 2000) : null;
    return this.applyResult(tenantId, project.id, rowId, status, { source: 'agente', byName: actor.name ?? null, note, channel });
  }

  /** Acciones de validación de un flujo ({{validacion_id}} es la encuesta). */
  async onFlowEffects(tenantId: string, conversationId: string, items: { validationId: string; kind: 'result' | 'answer'; key: string; value: string }[]) {
    const project = await this.projects.findOne({ where: { tenantId } });
    if (!project) return;
    for (const it of items) {
      if (!UUID.test(it.validationId)) continue;
      const v = await this.validations.findOne({ where: { projectId: project.id, rowId: it.validationId } });
      if (!v) continue;
      if (it.kind === 'answer') {
        const key = it.key.replace(/[^\w]/g, '').slice(0, 60);
        if (!key) continue;
        await this.ds.query(`UPDATE recruitment_validations SET answers = answers || jsonb_build_object($2::text, $3::text), updated_at = now() WHERE row_id = $1`, [v.rowId, key, it.value.slice(0, 1000)]);
        await this.log(project.id, [v.rowId], 'respuesta', `${key}: ${it.value.slice(0, 300)}`, 'Flujo');
      } else if (SETTABLE_STATUSES.includes(it.key as ValidationStatus)) {
        await this.applyResult(tenantId, project.id, v.rowId, it.key as ValidationStatus, { source: 'flujo', byName: 'Flujo', note: it.value || null, channel: 'whatsapp', conversationId });
      }
    }
  }

  private async applyResult(
    tenantId: string,
    projectId: string,
    rowId: string,
    status: ValidationStatus,
    o: { source: 'flujo' | 'agente'; byName: string | null; note: string | null; channel: string; conversationId?: string },
  ) {
    const final = isValidationResult(status);
    await this.ds.query(
      `UPDATE recruitment_validations SET status = $2, channel = $3, note = coalesce($4, note), result_source = $5, result_by_name = $6,
              answered_at = CASE WHEN $7 THEN now() ELSE answered_at END, next_at = NULL,
              conversation_id = coalesce($8, conversation_id), updated_at = now()
        WHERE row_id = $1`,
      [rowId, status, o.channel, o.note, final ? o.source : null, final ? o.byName : null, final, o.conversationId ?? null],
    );
    await this.log(projectId, [rowId], o.channel === 'llamada' ? 'llamada' : 'resultado', `${VALIDATION_LABELS[status]}${o.note ? ` · ${o.note}` : ''}`, o.byName);
    // Solo esta encuesta: su sugerencia puede cambiar con el resultado.
    const evaluation = await this.quality.evaluateOne(tenantId, rowId).catch(() => null);
    return { ok: true, status, evaluation };
  }

  // ── Worker ──

  /** Una vuelta: selección automática, envíos (en horario) y escalamiento de las que no respondieron. */
  async tick(now = new Date()) {
    const cfgs = await this.configs.find({ where: { enabled: true } });
    for (const cfg of cfgs) {
      const project = await this.projects.findOne({ where: { id: cfg.projectId } });
      if (!project) continue;
      try {
        await this.autoSelect(project, cfg);
        await this.escalate(project, cfg, now);
        if (this.inSchedule(cfg, now)) await this.sendPending(project, cfg, now);
      } catch (err) {
        this.logger.warn(`Validación del proyecto ${project.id}: ${(err as Error)?.message || err}`);
      }
    }
  }

  /** Selección automática de las encuestas nuevas (desde `since`). */
  private async autoSelect(project: RecruitmentProject, cfg: RecruitmentValidationConfig) {
    const sel = cfg.selection ?? { mode: 'manual' };
    if (sel.mode === 'manual') return 0;
    const since = sel.since ?? cfg.updatedAt.toISOString();
    let ids: string[] = [];
    if (sel.mode === 'todas') {
      ids = (
        await this.ds.query(
          `SELECT s.id FROM recruitment_responses s WHERE s.project_id = $1 AND s.removed_at IS NULL AND s.created_at >= $2
             AND NOT EXISTS (SELECT 1 FROM recruitment_validations va WHERE va.row_id = s.id) LIMIT 500`,
          [project.id, since],
        )
      ).map((r: any) => r.id);
    } else if (sel.mode === 'muestra') {
      // Muestra por encuestador: de sus encuestas nuevas, el porcentaje configurado (orden estable por id). La cédula
      // sale de la evaluación o, si aún no se evaluó, del campo del encuestador.
      const [qc] = await this.ds.query(`SELECT mapping FROM recruitment_quality_config WHERE project_id = $1`, [project.id]);
      const m = this.quality.mappings(qc?.mapping);
      ids = (
        await this.ds.query(
          `WITH s AS (
             SELECT s.id, d.doc, row_number() OVER (PARTITION BY d.doc ORDER BY md5(s.id::text)) AS k, count(*) OVER (PARTITION BY d.doc) AS n
               FROM recruitment_responses s
               CROSS JOIN LATERAL (SELECT coalesce(s.surveyor_doc, regexp_replace(coalesce(CASE s.source WHEN 'hoja' THEN s."values" ->> $4 ELSE s."values" ->> $5 END, ''), '\\D', '', 'g')) AS doc) d
              WHERE s.project_id = $1 AND s.removed_at IS NULL AND s.created_at >= $2)
           SELECT s.id FROM s WHERE s.k <= ceil(s.n * $3::numeric / 100)
             AND NOT EXISTS (SELECT 1 FROM recruitment_validations va WHERE va.row_id = s.id) LIMIT 500`,
          [project.id, since, sel.pct ?? 20, m.hoja?.encuestador ?? '', m.smarter?.encuestador ?? ''],
        )
      ).map((r: any) => r.id);
    } else if (sel.mode === 'filtro') {
      const matching = await this.quality.filteredRowIds(project.id, sel.filter ?? {});
      if (matching.length) {
        ids = (
          await this.ds.query(
            `SELECT s.id FROM recruitment_responses s WHERE s.id = ANY($1::uuid[]) AND s.created_at >= $2
               AND NOT EXISTS (SELECT 1 FROM recruitment_validations va WHERE va.row_id = s.id) LIMIT 500`,
            [matching, since],
          )
        ).map((r: any) => r.id);
      }
    }
    return this.queue(project.id, ids, false, 'Automática');
  }

  /** Sin respuesta en el tiempo configurado: reintento, llamada o sin respuesta. */
  private async escalate(project: RecruitmentProject, cfg: RecruitmentValidationConfig, now: Date) {
    const due: RecruitmentValidation[] = await this.ds
      .getRepository(RecruitmentValidation)
      .createQueryBuilder('v')
      .where('v.project_id = :p AND v.status = :s AND v.next_at <= :now', { p: project.id, s: 'enviada', now })
      .limit(200)
      .getMany();
    for (const v of due) {
      if (v.attempts < cfg.maxAttempts && cfg.channels !== 'llamada') {
        await this.ds.query(`UPDATE recruitment_validations SET status = 'pendiente', next_at = NULL, updated_at = now() WHERE row_id = $1`, [v.rowId]);
        await this.log(project.id, [v.rowId], 'reintento', `Sin respuesta en ${cfg.waitHours} h: se reenvía`, 'Automática');
      } else if (cfg.channels === 'whatsapp_llamada') {
        await this.ds.query(`UPDATE recruitment_validations SET status = 'por_llamar', next_at = NULL, updated_at = now() WHERE row_id = $1`, [v.rowId]);
        await this.log(project.id, [v.rowId], 'escalada', `Sin respuesta por WhatsApp: pasa a llamada`, 'Automática');
      } else {
        await this.applyResult(project.tenantId, project.id, v.rowId, 'sin_respuesta', { source: 'flujo', byName: 'Automática', note: null, channel: 'whatsapp' });
      }
    }
  }

  /** Envía la plantilla a las que están en cola (un lote por vuelta). */
  private async sendPending(project: RecruitmentProject, cfg: RecruitmentValidationConfig, now: Date) {
    const pending = await this.validations.find({ where: { projectId: project.id, status: 'pendiente' }, order: { createdAt: 'ASC' }, take: SEND_BATCH });
    if (!pending.length) return 0;
    // Solo llamada: pasan directo a la lista de llamadas.
    if (cfg.channels === 'llamada') {
      await this.ds.query(`UPDATE recruitment_validations SET status = 'por_llamar', channel = 'llamada', updated_at = now() WHERE row_id = ANY($1::uuid[])`, [pending.map((p) => p.rowId)]);
      for (const p of pending) await this.fillPhone(project, cfg, p.rowId);
      return pending.length;
    }
    if (!this.chats || !cfg.inboxId || !cfg.template) {
      await this.configs.update({ projectId: project.id }, { lastError: 'Falta el canal de WhatsApp o la plantilla de la validación' });
      return 0;
    }
    const quality = await this.ds.query(`SELECT mapping FROM recruitment_quality_config WHERE project_id = $1`, [project.id]);
    const mappings = this.quality.mappings(quality[0]?.mapping);
    const rows: any[] = await this.ds.query(`SELECT id, source, row_number, source_key, "values", surveyor_doc FROM recruitment_responses WHERE id = ANY($1::uuid[])`, [pending.map((p) => p.rowId)]);
    const surveyors = await this.quality.surveyors(project, rows.map((r) => r.surveyor_doc));
    let sent = 0;
    for (const p of pending) {
      const r = rows.find((x) => x.id === p.rowId);
      if (!r) continue;
      const values: Record<string, string> = r.values ?? {};
      const rawPhone = cfg.phoneField?.[r.source] ? (values[cfg.phoneField[r.source]] ?? '') : '';
      const phone = whatsappPhone(rawPhone);
      const m = mappings[r.source as 'hoja' | 'smarter'] ?? {};
      const doc = cedulaKey(r.surveyor_doc ?? (m.encuestador ? values[m.encuestador] : ''));
      const vars: Record<string, string> = {
        validacion_id: r.id,
        validacion_fila: r.row_number != null ? String(r.row_number) : String(r.source_key).slice(0, 8),
        encuestado_nombre: cfg.nameField?.[r.source] ? (values[cfg.nameField[r.source]] ?? '').trim() : '',
        encuestado_telefono: String(rawPhone).trim(),
        encuesta_fecha: m.fecha ? (values[m.fecha] ?? '') : '',
        encuesta_municipio: m.municipio ? (values[m.municipio] ?? '') : '',
        encuestador_nombre: surveyors.get(doc)?.nombre ?? '',
        encuestador_cedula: doc,
        proyecto: project.name ?? '',
      };
      if (!phone) {
        // Fijo o inválido para WhatsApp: si hay llamada, la hace un agente.
        if (cfg.channels === 'whatsapp_llamada' && String(rawPhone).replace(/\D/g, '').length >= 7) {
          await this.ds.query(`UPDATE recruitment_validations SET status = 'por_llamar', phone = $2, updated_at = now() WHERE row_id = $1`, [p.rowId, String(rawPhone).slice(0, 40)]);
          await this.log(project.id, [p.rowId], 'escalada', 'El teléfono no sirve para WhatsApp: pasa a llamada', 'Automática');
        } else {
          await this.ds.query(`UPDATE recruitment_validations SET phone = $2 WHERE row_id = $1`, [p.rowId, String(rawPhone).slice(0, 40) || null]);
          await this.applyResult(project.tenantId, project.id, p.rowId, 'numero_invalido', { source: 'flujo', byName: 'Automática', note: rawPhone ? null : 'La encuesta no trae teléfono', channel: 'whatsapp' });
        }
        continue;
      }
      try {
        const tv = Object.fromEntries(Object.entries(cfg.templateVariables ?? {}).map(([k, t]) => [k, this.render(t, vars, values)]));
        const out = await this.chats.sendValidationTemplate({
          tenantId: project.tenantId,
          inboxId: cfg.inboxId,
          phone,
          name: vars.encuestado_nombre || null,
          flowId: cfg.flowId,
          template: cfg.template,
          values: tv,
          variables: vars,
          // Estado propio de los encuestados: no son personas del proyecto ni de la red.
          flags: { [RESPONDENT_FLAG]: true, [RECRUITMENT_FIELDS.status]: RESPONDENT_STATUS_LABEL },
        });
        await this.ds.query(
          `UPDATE recruitment_validations SET status = 'enviada', phone = $2, record_id = $3, conversation_id = $4, attempts = attempts + 1, channel = 'whatsapp',
                  sent_at = $5, next_at = $6, updated_at = now() WHERE row_id = $1`,
          [p.rowId, String(rawPhone).slice(0, 40), out.recordId, out.conversationId, now, new Date(now.getTime() + cfg.waitHours * HOUR_MS)],
        );
        await this.log(project.id, [p.rowId], 'enviada', `Plantilla «${cfg.template.name}» a ${phone}${p.attempts ? ` (intento ${p.attempts + 1})` : ''}`, 'Automática');
        sent++;
      } catch (err) {
        const msg = (err as Error)?.message || 'error';
        await this.ds.query(`UPDATE recruitment_validations SET status = 'error', phone = $2, note = $3, updated_at = now() WHERE row_id = $1`, [p.rowId, String(rawPhone).slice(0, 40), msg.slice(0, 500)]);
        await this.log(project.id, [p.rowId], 'error', msg.slice(0, 500), 'Automática');
      }
    }
    return sent;
  }

  /** Teléfono de la encuesta en la validación (para la lista de llamadas). */
  private async fillPhone(project: RecruitmentProject, cfg: RecruitmentValidationConfig, rowId: string) {
    const [r] = await this.ds.query(`SELECT source, "values" FROM recruitment_responses WHERE id = $1`, [rowId]);
    const key = r ? cfg.phoneField?.[r.source] : null;
    if (key) await this.ds.query(`UPDATE recruitment_validations SET phone = $2 WHERE row_id = $1 AND phone IS NULL`, [rowId, String(r.values?.[key] ?? '').slice(0, 40) || null]);
    await this.log(project.id, [rowId], 'escalada', 'Validación por llamada', 'Automática');
  }

  /** {{variable}} de la validación o {{campo:CLAVE}} de la encuesta. */
  private render(tpl: string, vars: Record<string, string>, values: Record<string, string>) {
    return String(tpl ?? '')
      .replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, k: string) => (k.startsWith('campo:') ? (values[k.slice(6)] ?? '') : (vars[k] ?? '')))
      .trim();
  }

  /** ¿Está en el horario de envío (hora de Colombia)? */
  inSchedule(cfg: Pick<RecruitmentValidationConfig, 'schedule'>, now: Date) {
    const sc = cfg.schedule ?? DEFAULT_SCHEDULE;
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now).map((p) => [p.type, p.value]),
    );
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
    const hm = `${String(Number(parts.hour) % 24).padStart(2, '0')}:${parts.minute}`;
    return (sc.days ?? []).includes(day) && hm >= sc.from && hm < sc.to;
  }

  // ── Auxiliares ──

  private assertReady(cfg: RecruitmentValidationConfig) {
    if (!cfg.enabled) throw new BadRequestException('La validación telefónica está apagada. Actívala en su configuración.');
    if (!Object.keys(cfg.phoneField ?? {}).length) throw new BadRequestException('Asigna el campo del teléfono del encuestado en la configuración');
    if (cfg.channels !== 'llamada' && (!cfg.inboxId || !cfg.template)) throw new BadRequestException('Elige el canal de WhatsApp y la plantilla de la validación');
  }

  private cleanFilter(f: unknown): WorklistFilter {
    if (!f || typeof f !== 'object') return {};
    const keys = ['suggestion', 'criterionId', 'outcome', 'review', 'source', 'quotaId', 'quotaState', 'cedula', 'q', 'validation'] as const;
    return Object.fromEntries(keys.filter((k) => typeof (f as any)[k] === 'string' && (f as any)[k]).map((k) => [k, String((f as any)[k]).slice(0, 200)]));
  }

  private async log(projectId: string, rowIds: string[], type: string, detail: string | null, byName: string | null) {
    if (!rowIds.length) return;
    await this.ds.query(
      `INSERT INTO recruitment_validation_events (row_id, project_id, type, detail, by_name, at) SELECT unnest($1::uuid[]), $2, $3, $4, $5, now()`,
      [rowIds, projectId, type, detail, byName?.slice(0, 200) ?? null],
    );
  }

  private async ensureConfig(projectId: string) {
    let cfg = await this.configs.findOne({ where: { projectId } });
    if (!cfg) {
      await this.configs.insert({ projectId, effects: DEFAULT_EFFECTS, schedule: DEFAULT_SCHEDULE } as any);
      cfg = (await this.configs.findOne({ where: { projectId } }))!;
    }
    return cfg;
  }

  private async project(tenantId: string) {
    const p = await this.projects.findOne({ where: { tenantId } });
    if (!p) throw new NotFoundException('La cuenta no tiene proyecto');
    return p;
  }
}
