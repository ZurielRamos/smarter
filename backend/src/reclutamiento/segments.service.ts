import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { SurveySyncService } from '../survey-sync/survey-sync.service';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { RecruitmentSegment, SEGMENT_CONTRACT_TYPES, SegmentContractType } from './entities/recruitment-segment.entity';

export class SegmentInput {
  name?: unknown;
  value?: unknown;
  description?: unknown;
  questionId?: unknown;
  questionLabel?: unknown;
  answerId?: unknown;
  answerLabel?: unknown;
  questionIdAdd?: unknown;
  questionAddLabel?: unknown;
  answerIdAdd?: unknown;
  answerAddLabel?: unknown;
  affectsSample?: unknown;
  contractType?: unknown;
}

export interface SegmentView {
  id: string;
  name: string;
  value: number;
  description: string;
  questionId: number | null;
  questionLabel: string | null;
  answerId: number | null;
  answerLabel: string | null;
  questionIdAdd: number | null;
  questionAddLabel: string | null;
  answerIdAdd: number | null;
  answerAddLabel: string | null;
  affectsSample: boolean | null;
  contractType: SegmentContractType | null;
  surveyId: number | null;
  /** «synced»: igual en Survey; «pending»: se está enviando; «local»: la organización no sincroniza. */
  syncState: 'synced' | 'pending' | 'local';
}

const TEXT_BYTES = 65535;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Segmentos (tarifas de liquidación) del proyecto de una cuenta reclutadora. */
@Injectable()
export class SegmentsService {
  constructor(
    @InjectRepository(RecruitmentSegment) private readonly repo: Repository<RecruitmentSegment>,
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    private readonly ds: DataSource,
    @Optional() private readonly surveySync?: SurveySyncService,
  ) {}

  private async context(tenantId: string) {
    const project = await this.projects.findOne({ where: { tenantId } });
    const syncing = !!project && !!this.surveySync && !!(await this.surveySync.projects.syncedOrgFor(project));
    return { project, syncing };
  }

  async list(tenantId: string): Promise<{ segments: SegmentView[]; syncing: boolean; projectInSurvey: boolean }> {
    const { project, syncing } = await this.context(tenantId);
    if (!project) return { segments: [], syncing: false, projectInSurvey: false };
    const rows = await this.repo.find({ where: { projectId: project.id }, order: { createdAt: 'ASC' } });
    const pending = new Set<string>(
      syncing && rows.length
        ? (
            await this.ds.query(`SELECT entity_id FROM survey_sync_outbox WHERE entity = 'segment' AND status IN ('pending', 'failed') AND entity_id = ANY($1)`, [rows.map((r) => r.id)])
          ).map((r: { entity_id: string }) => r.entity_id)
        : [],
    );
    return {
      segments: rows.map((s) => this.view(s, !syncing ? 'local' : s.surveyId == null || pending.has(s.id) ? 'pending' : 'synced')),
      syncing,
      projectInSurvey: project.surveyId != null,
    };
  }

  async create(tenantId: string, input: SegmentInput): Promise<SegmentView> {
    const { project, syncing } = await this.context(tenantId);
    if (!project) throw new BadRequestException('Guarda primero la ficha general del proyecto');
    const seg = this.repo.create({ tenantId, projectId: project.id });
    this.apply(seg, input, true, syncing);
    const saved = await this.repo.save(seg);
    return this.view(saved, syncing ? 'pending' : 'local');
  }

  async update(tenantId: string, id: string, input: SegmentInput): Promise<SegmentView> {
    const { project, syncing } = await this.context(tenantId);
    const seg = project ? await this.repo.findOne({ where: { id, projectId: project.id } }) : null;
    if (!seg) throw new NotFoundException('Segmento no encontrado');
    this.apply(seg, input, false, syncing);
    const saved = await this.repo.save(seg);
    return this.view(saved, syncing ? 'pending' : 'local');
  }

  async remove(tenantId: string, id: string): Promise<{ ok: true }> {
    const { project } = await this.context(tenantId);
    const seg = project ? await this.repo.findOne({ where: { id, projectId: project.id } }) : null;
    if (!seg) throw new NotFoundException('Segmento no encontrado');
    await this.ds.transaction(async (em) => {
      await em.getRepository(RecruitmentSegment).softDelete({ id: seg.id });
      await this.surveySync?.segments.enqueueSegmentDeleted(em, seg);
    });
    return { ok: true };
  }

  /** Preguntas del cuestionario del proyecto en Survey, para armar el criterio. */
  async questions(tenantId: string) {
    const project = await this.requireLinked(tenantId);
    return this.surveySync!.segments.questions(project.surveyId!);
  }

  async answers(tenantId: string, rawQuestionId: unknown) {
    await this.requireLinked(tenantId);
    const questionId = Number(rawQuestionId);
    if (!Number.isInteger(questionId) || questionId <= 0) throw new BadRequestException('Pregunta no válida');
    return this.surveySync!.segments.answers(questionId);
  }

  private async requireLinked(tenantId: string) {
    const { project, syncing } = await this.context(tenantId);
    if (!project || !syncing) throw new BadRequestException('La organización de este proyecto no sincroniza con Survey');
    if (project.surveyId == null) throw new BadRequestException('El proyecto aún no está en Survey: guarda la ficha general o vincúlalo primero');
    return project;
  }

  // ───────────────────────────── Validación ─────────────────────────────

  private apply(seg: RecruitmentSegment, input: SegmentInput, creating: boolean, syncing: boolean) {
    if (creating || has(input, 'name')) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw new BadRequestException('El nombre del segmento es obligatorio');
      if (name.length > 255) throw new BadRequestException('El nombre no puede superar 255 caracteres');
      seg.name = name;
    }
    if (creating || has(input, 'value')) {
      const n = typeof input.value === 'number' ? input.value : Number(String(input.value ?? '').replace(',', '.'));
      if (input.value === null || input.value === '' || !Number.isFinite(n) || n < 0 || n > 1e12) {
        throw new BadRequestException('El valor debe ser un número mayor o igual a cero');
      }
      seg.value = n;
    }
    if (has(input, 'description')) {
      const d = input.description == null ? '' : String(input.description).trim();
      if (Buffer.byteLength(d, 'utf8') > TEXT_BYTES) throw new BadRequestException('La descripción es demasiado larga');
      seg.description = d || null;
    }
    if (has(input, 'affectsSample')) {
      if (input.affectsSample !== null && typeof input.affectsSample !== 'boolean') throw new BadRequestException('«Afecta la muestra» debe ser sí, no o vacío');
      seg.affectsSample = input.affectsSample as boolean | null;
    }
    if (has(input, 'contractType')) {
      const v = input.contractType;
      if (v === null || v === '') seg.contractType = null;
      else {
        const n = Number(v);
        if (!SEGMENT_CONTRACT_TYPES.includes(n as SegmentContractType)) throw new BadRequestException('Tipo de contrato no válido');
        seg.contractType = n as SegmentContractType;
      }
    }
    const criteriaKeys = ['questionId', 'answerId', 'questionIdAdd', 'answerIdAdd'] as const;
    if (criteriaKeys.some((k) => has(input, k))) {
      // Las preguntas y respuestas son de Survey: sin sincronización no se pueden elegir.
      if (!syncing && criteriaKeys.some((k) => input[k] != null && input[k] !== '')) {
        throw new BadRequestException('Los criterios por respuesta solo se pueden usar cuando el proyecto se sincroniza con Survey');
      }
      seg.questionId = this.id(input.questionId, 'La pregunta');
      seg.answerId = seg.questionId === null ? null : this.id(input.answerId, 'La respuesta');
      seg.questionIdAdd = seg.questionId === null ? null : this.id(input.questionIdAdd, 'La segunda pregunta');
      seg.answerIdAdd = seg.questionIdAdd === null ? null : this.id(input.answerIdAdd, 'La segunda respuesta');
      if (seg.questionId !== null && seg.answerId === null) throw new BadRequestException('Elige la respuesta del criterio');
      if (seg.questionIdAdd !== null && seg.answerIdAdd === null) throw new BadRequestException('Elige la respuesta del segundo criterio');
      if (seg.questionIdAdd !== null && seg.questionIdAdd === seg.questionId) throw new BadRequestException('El segundo criterio debe usar otra pregunta');
      seg.questionLabel = seg.questionId === null ? null : this.label(input.questionLabel);
      seg.answerLabel = seg.answerId === null ? null : this.label(input.answerLabel);
      seg.questionAddLabel = seg.questionIdAdd === null ? null : this.label(input.questionAddLabel);
      seg.answerAddLabel = seg.answerIdAdd === null ? null : this.label(input.answerAddLabel);
    }
  }

  private id(raw: unknown, label: string): number | null {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} no es válida`);
    return n;
  }

  private label(raw: unknown): string | null {
    if (raw == null) return null;
    const v = String(raw).trim();
    return v ? v.slice(0, 2000) : null;
  }

  private view(s: RecruitmentSegment, syncState: SegmentView['syncState']): SegmentView {
    return {
      id: s.id,
      name: s.name,
      value: s.value,
      description: s.description ?? '',
      questionId: s.questionId ?? null,
      questionLabel: s.questionLabel ?? null,
      answerId: s.answerId ?? null,
      answerLabel: s.answerLabel ?? null,
      questionIdAdd: s.questionIdAdd ?? null,
      questionAddLabel: s.questionAddLabel ?? null,
      answerIdAdd: s.answerIdAdd ?? null,
      answerAddLabel: s.answerAddLabel ?? null,
      affectsSample: s.affectsSample ?? null,
      contractType: s.contractType ?? null,
      surveyId: s.surveyId ?? null,
      syncState,
    };
  }
}
