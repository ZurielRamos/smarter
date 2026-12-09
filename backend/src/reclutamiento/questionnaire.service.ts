import { GoogleSheetsService } from '../google-sheets/google-sheets.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { Survey } from '../surveys/survey.entity';
import { SurveySyncService } from '../survey-sync/survey-sync.service';
import { RecruitmentProject } from './entities/recruitment-project.entity';
import { RecruitmentQuestionnaireColumn } from './entities/recruitment-questionnaire-column.entity';
import {
  FIXED_COLUMNS,
  RESERVED_LETTERS,
  appendTextQuestions,
  columnLetter,
  columnNumber,
  listQuestions,
  questionnaireStarter,
} from './questionnaire-flow';
import { REVIEW_CRITERIA, REVIEW_CRITERION_KEYS, controlHeaders, isControlHeader, parseCriteria, type ReviewCriterion } from './review/review.constants';
import { controlColumns } from './review/survey-sheet';

export interface QuestionnaireColumnView {
  letter: string;
  header: string;
  kind: RecruitmentQuestionnaireColumn['kind'];
  fieldName: string | null;
  questionLabel: string | null;
  questionType: string | null;
  /** La cabecera la fija Survey y no se puede cambiar. */
  fixed: boolean;
  /** La pregunta vinculada ya no está en el cuestionario: la columna se conserva. */
  orphan: boolean;
  /** Se puede quitar: no es fija y el cuestionario aún no tiene respuestas. Al quitarla se confirma contra la hoja. */
  removable: boolean;
}

export interface QuestionnaireView {
  survey: { id: string; name: string; status: string; flowJson: Record<string, any> | null; responseCount: number } | null;
  columns: QuestionnaireColumnView[];
  warnings: string[];
  sheet: { driveId: string | null; sheetIndex: string | null };
  /** Con respuestas, las columnas ya no se pueden quitar. */
  hasResponses: boolean;
  /** Criterios de revisión del proyecto (la revisión vive aparte de la encuesta). */
  reviewCriteria: ReviewCriterion[];
  /** Bloque de control que se agrega al final de la hoja: criterios activos y «Estado Final» (siempre la última). */
  control: { letter: string; header: string }[];
}

export interface SheetComparisonRow {
  letter: string;
  sheetHeader: string | null;
  smarterHeader: string | null;
  /** `control`: columna de revisión de la hoja; Survey la reconoce por su cabecera, no por su letra. */
  status: 'match' | 'mismatch' | 'only_sheet' | 'only_smarter' | 'control';
}

const LETTER_RE = /^[A-Z]{1,3}$/;

/**
 * Cuestionario del proyecto: una encuesta de Smarter, de diseño libre, y su adaptador al formato de
 * Survey (columnas de la hoja). Reglas del adaptador (ver .kiro/specs/survey-sync/questionnaire-sheet.md):
 * - A y B salen de la respuesta, F de la cédula del contacto encuestador y M de la pregunta que se
 *   elija como municipio. Sus cabeceras son las exactas que exige Survey.
 * - Cada pregunta nueva toma la siguiente letra libre; una letra no cambia una vez que hay respuestas.
 * - Con respuestas, las columnas no se borran: si se borra la pregunta, la columna queda «sin pregunta».
 * - La revisión no está aquí (la encuesta queda pura): el bloque de control (criterios y «Estado Final») se
 *   genera al final de la hoja a partir de la revisión de cada respuesta (ver review/survey-sheet.ts).
 */
@Injectable()
export class QuestionnaireService {
  constructor(
    @InjectRepository(RecruitmentProject) private readonly projects: Repository<RecruitmentProject>,
    @InjectRepository(RecruitmentQuestionnaireColumn) private readonly columns: Repository<RecruitmentQuestionnaireColumn>,
    @InjectRepository(Survey) private readonly surveys: Repository<Survey>,
    private readonly ds: DataSource,
    @Optional() private readonly surveySync?: SurveySyncService,
    @Optional() private readonly google?: GoogleSheetsService,
  ) {}

  async get(tenantId: string): Promise<QuestionnaireView> {
    const project = await this.projects.findOne({ where: { tenantId } });
    const survey = project?.questionnaireSurveyId ? await this.surveys.findOne({ where: { id: project.questionnaireSurveyId } }) : null;
    if (!project || !survey) {
      const criteria = parseCriteria(project?.reviewCriteria);
      return {
        survey: null,
        columns: [],
        warnings: [],
        sheet: { driveId: project?.driveId ?? null, sheetIndex: project?.sheetIndex ?? null },
        hasResponses: false,
        reviewCriteria: criteria,
        control: controlHeaders(criteria).map((header) => ({ letter: '', header })),
      };
    }
    await this.syncColumns(project, survey);
    return this.view(project, survey);
  }

  /** Crea el cuestionario con las preguntas que Survey exige y sus columnas fijas. */
  async create(tenantId: string): Promise<QuestionnaireView> {
    const project = await this.projects.findOne({ where: { tenantId } });
    if (!project) throw new BadRequestException('Guarda primero la ficha general del proyecto');
    if (project.questionnaireSurveyId) throw new ConflictException('El proyecto ya tiene cuestionario');
    await this.ds.transaction(async (em) => {
      const name = `${project.name || 'Proyecto'} · Cuestionario`.slice(0, 200);
      const survey = await em.getRepository(Survey).save(
        em.getRepository(Survey).create({
          tenantId,
          name,
          status: 'draft',
          flowJson: questionnaireStarter(project.name || 'Cuestionario'),
          responseCount: 0,
          recruitmentProjectId: project.id,
        }),
      );
      await em.getRepository(RecruitmentProject).update({ id: project.id }, { questionnaireSurveyId: survey.id });
      const repo = em.getRepository(RecruitmentQuestionnaireColumn);
      await repo.insert(
        Object.entries(FIXED_COLUMNS).map(([letter, c]) => ({ projectId: project.id, letter, header: c.header, kind: c.kind, fieldName: null })),
      );
    });
    return this.get(tenantId);
  }

  /** Cambia la cabecera de una columna (debe coincidir exactamente con la de la hoja). */
  async updateColumn(tenantId: string, letter: string, body: { header?: unknown }): Promise<QuestionnaireView> {
    const { project } = await this.require(tenantId);
    const col = await this.columns.findOne({ where: { projectId: project.id, letter: this.letter(letter) } });
    if (!col) throw new NotFoundException('Columna no encontrada');
    if (col.letter in FIXED_COLUMNS) throw new BadRequestException(`La columna ${col.letter} es fija: Survey exige «${col.header}»`);
    const header = typeof body.header === 'string' ? body.header.trim() : '';
    if (!header) throw new BadRequestException('La cabecera no puede quedar vacía');
    if (header.length > 1000) throw new BadRequestException('La cabecera es demasiado larga');
    await this.assertHeaderFree(project.id, header, col.letter);
    col.header = header;
    if (isControlHeader(header)) throw new BadRequestException(`«${header}» es una columna de revisión: se agrega sola al final de la hoja`);
    if (col.kind !== 'question') col.kind = 'other';
    await this.columns.save(col);
    return this.get(tenantId);
  }

  /**
   * Elige qué pregunta del cuestionario es el municipio (columna M). Si esa pregunta ya tenía otra
   * columna, esa columna se libera (solo sin respuestas). `null` deja la M sin pregunta.
   */
  async setMunicipality(tenantId: string, rawField: unknown): Promise<QuestionnaireView> {
    const { project, survey } = await this.require(tenantId);
    const field = rawField === null || rawField === '' ? null : String(rawField);
    if (field !== null && !listQuestions(survey.flowJson).some((q) => q.name === field)) {
      throw new BadRequestException('Esa pregunta no está en el cuestionario');
    }
    const cols = await this.columns.find({ where: { projectId: project.id } });
    const m = cols.find((c) => c.letter === 'M');
    if (m?.fieldName === field) return this.get(tenantId);
    if (survey.responseCount > 0) throw new ConflictException('El cuestionario ya tiene respuestas: el municipio ya no se puede cambiar');
    await this.ds.transaction(async (em) => {
      const repo = em.getRepository(RecruitmentQuestionnaireColumn);
      if (field) await repo.delete({ projectId: project.id, fieldName: field });
      if (m) await repo.update({ id: m.id }, { fieldName: field });
      else await repo.insert({ projectId: project.id, letter: 'M', header: FIXED_COLUMNS.M.header, kind: 'question', fieldName: field });
    });
    return this.get(tenantId);
  }

  /**
   * Quita columnas mientras no haya nada que romper: el cuestionario no tiene respuestas y la hoja
   * (si está configurada) no tiene esas columnas. Las fijas nunca se quitan. Si la columna era de
   * una pregunta que sigue en el cuestionario, la pregunta toma la siguiente letra libre.
   */
  async removeColumns(tenantId: string, rawLetters: string[]): Promise<QuestionnaireView> {
    const { project, survey } = await this.require(tenantId);
    const letters = [...new Set(rawLetters.map((l) => this.letter(l)))];
    if (!letters.length) return this.get(tenantId);
    const fixed = letters.filter((l) => l in FIXED_COLUMNS);
    if (fixed.length) throw new BadRequestException(`Las columnas ${fixed.join(', ')} son fijas: Survey las exige`);
    if (survey.responseCount > 0) {
      throw new ConflictException('El cuestionario ya tiene respuestas: sus columnas ya no se pueden quitar sin desordenar la hoja');
    }
    if (project.driveId && project.sheetIndex) {
      // La hoja manda: si ya tiene esas columnas, quitarlas aquí correría las letras.
      const sheet = await this.readSheetHeaders(project);
      const inSheet = letters.filter((l) => sheet.headers.some((h) => h.letter === l));
      if (inSheet.length) {
        throw new ConflictException(`La hoja ya tiene las columnas ${inSheet.join(', ')}: no se pueden quitar sin correr las demás. Quítalas primero de la hoja si no tiene respuestas.`);
      }
    }
    await this.columns.delete({ projectId: project.id, letter: In(letters) });
    return this.get(tenantId);
  }

  /** Compara las columnas del cuestionario con la cabecera de la hoja de Drive del proyecto. */
  async compareWithSheet(tenantId: string): Promise<{ rows: SheetComparisonRow[]; sheetName: string }> {
    const { project } = await this.require(tenantId);
    const sheet = await this.readSheetHeaders(project);
    const cols = await this.columns.find({ where: { projectId: project.id } });
    const byLetter = new Map(cols.map((c) => [c.letter, c]));
    // Las de revisión se reconocen por cabecera (como hace Survey): no cuentan como diferencia de letra.
    const sheetQuestions = sheet.headers.filter((h) => !isControlHeader(h.header));
    const letters = new Set([...sheetQuestions.map((h) => h.letter), ...cols.map((c) => c.letter)]);
    const rows: SheetComparisonRow[] = [...letters]
      .sort((a, b) => columnNumber(a) - columnNumber(b))
      .map((letter) => {
        const sh = sheetQuestions.find((h) => h.letter === letter)?.header ?? null;
        const sm = byLetter.get(letter)?.header ?? null;
        const status: SheetComparisonRow['status'] = sh === null ? 'only_smarter' : sm === null ? 'only_sheet' : sh.trim() === sm.trim() ? 'match' : 'mismatch';
        return { letter, sheetHeader: sh, smarterHeader: sm, status };
      });
    for (const h of sheet.headers.filter((x) => isControlHeader(x.header))) {
      rows.push({ letter: h.letter, sheetHeader: h.header, smarterHeader: h.header.trim(), status: 'control' });
    }
    return { rows, sheetName: sheet.sheet };
  }

  /**
   * Adopta la estructura de la hoja: cada columna de la hoja queda en el cuestionario con su letra
   * y su cabecera exacta. Las columnas de preguntas que Smarter no tiene se crean como preguntas
   * de texto. Las fijas deben coincidir; si no, no se cambia nada.
   */
  async adoptSheet(tenantId: string): Promise<QuestionnaireView> {
    const { project, survey } = await this.require(tenantId);
    const sheet = await this.readSheetHeaders(project);
    const wrongFixed = sheet.headers.filter((h) => h.letter in FIXED_COLUMNS && h.header.trim() !== FIXED_COLUMNS[h.letter as keyof typeof FIXED_COLUMNS].header);
    const missingFixed = Object.keys(FIXED_COLUMNS).filter((l) => !sheet.headers.some((h) => h.letter === l));
    if (wrongFixed.length || missingFixed.length) {
      const detail = [
        ...wrongFixed.map((h) => `${h.letter} dice «${h.header}» y Survey exige «${FIXED_COLUMNS[h.letter as keyof typeof FIXED_COLUMNS].header}»`),
        ...missingFixed.map((l) => `falta la columna ${l}`),
      ].join('; ');
      throw new BadRequestException(`La hoja no tiene las columnas fijas que exige Survey: ${detail}.`);
    }
    // Una pregunta de Smarter que ocupa una letra donde la hoja tiene otra pregunta no se puede mover.
    const current = await this.columns.find({ where: { projectId: project.id } });
    const clashes = sheet.headers.filter((h) => {
      const col = current.find((c) => c.letter === h.letter);
      return col && !(col.letter in FIXED_COLUMNS) && col.kind === 'question' && col.header.trim() !== h.header.trim() && !isControlHeader(h.header);
    });
    if (clashes.length) {
      throw new BadRequestException(
        `Estas columnas del cuestionario no coinciden con la hoja: ${clashes.map((h) => `${h.letter} (hoja: «${h.header}»)`).join(', ')}. ` +
          'Si es la misma pregunta, escribe en Smarter la cabecera exacta de la hoja y vuelve a intentarlo.',
      );
    }
    // Los criterios de revisión que trae la hoja quedan activos en el proyecto.
    const sheetHeaders = new Set(sheet.headers.map((h) => h.header.trim()));
    const criteria = REVIEW_CRITERION_KEYS.filter((k) => sheetHeaders.has(REVIEW_CRITERIA[k].header) || sheetHeaders.has(REVIEW_CRITERIA[k].stateHeader));
    await this.ds.transaction(async (em) => {
      if (criteria.length) {
        await em.getRepository(RecruitmentProject).update({ id: project.id }, { reviewCriteria: [...new Set([...parseCriteria(project.reviewCriteria), ...criteria])] });
      }
      const repo = em.getRepository(RecruitmentQuestionnaireColumn);
      const cols = await repo.find({ where: { projectId: project.id } });
      const byLetter = new Map(cols.map((c) => [c.letter, c]));
      const toCreate: { name: string; header: string; letter: string }[] = [];
      const takenNames = new Set(listQuestions(survey.flowJson).map((q) => q.name));
      for (const { letter, header } of sheet.headers) {
        if (letter === 'M' && !byLetter.get('M')?.fieldName) {
          // El municipio de la hoja pasa a ser una pregunta del cuestionario.
          let name = 'municipio';
          while (takenNames.has(name)) name = `${name}_`;
          takenNames.add(name);
          toCreate.push({ name, header: header.trim(), letter: 'M' });
          continue;
        }
        if (letter in FIXED_COLUMNS) continue;
        const h = header.trim();
        const col = byLetter.get(letter);
        // Revisión de la hoja: la genera la revisión al final, no es parte del cuestionario.
        if (isControlHeader(h)) continue;
        if (col) {
          // La columna ya existe: toma la cabecera exacta de la hoja y conserva su pregunta.
          await repo.update({ id: col.id }, { header: h });
          continue;
        }
        let name = `col_${letter.toLowerCase()}`;
        while (takenNames.has(name)) name = `${name}_`;
        takenNames.add(name);
        toCreate.push({ name, header: h, letter });
      }
      if (toCreate.length) {
        const flowJson = appendTextQuestions(survey.flowJson ?? questionnaireStarter(project.name), toCreate.map(({ name, header }) => ({ name, header })));
        await em.getRepository(Survey).update({ id: survey.id }, { flowJson });
        for (const q of toCreate) {
          if (q.letter === 'M') await repo.update({ projectId: project.id, letter: 'M' }, { fieldName: q.name });
          else await repo.insert({ projectId: project.id, letter: q.letter, header: q.header, kind: 'question', fieldName: q.name });
        }
      }
    });
    return this.get(tenantId);
  }

  // ───────────────────────────── Internos ─────────────────────────────

  /**
   * Da letra a las preguntas nuevas del cuestionario. Una pregunta sin columna toma la siguiente
   * letra libre (saltando las fijas). Nunca cambia letras existentes ni borra columnas.
   */
  private async syncColumns(project: RecruitmentProject, survey: Survey) {
    const questions = listQuestions(survey.flowJson);
    // La revisión ya no vive en las columnas del cuestionario: se quitan las que quedaron del modelo anterior.
    await this.columns.delete({ projectId: project.id, kind: 'review' });
    let cols = await this.columns.find({ where: { projectId: project.id } });
    // Cuestionarios creados antes del adaptador: la F era una pregunta; ahora sale del contacto encuestador.
    const f = cols.find((c) => c.letter === 'F');
    if (f && f.kind !== 'surveyor') await this.columns.update({ id: f.id }, { kind: 'surveyor', fieldName: null });
    for (const [letter, c] of Object.entries(FIXED_COLUMNS)) {
      if (!cols.some((x) => x.letter === letter)) {
        await this.columns.createQueryBuilder().insert().values({ projectId: project.id, letter, header: c.header, kind: c.kind, fieldName: null }).orIgnore().execute();
      }
    }
    cols = await this.columns.find({ where: { projectId: project.id } });
    const mapped = new Set(cols.map((c) => c.fieldName).filter(Boolean));
    const used = new Set(cols.map((c) => c.letter));
    const headers = new Set(cols.map((c) => c.header.trim()));
    for (const q of questions) {
      if (mapped.has(q.name)) continue;
      const letter = this.nextLetter(used);
      used.add(letter);
      // La cabecera parte de la etiqueta; si choca con otra, se distingue con la letra.
      let header = q.statement.trim() || q.label.trim() || q.name;
      if (headers.has(header)) header = `${header} (${letter})`;
      headers.add(header);
      await this.columns
        .createQueryBuilder()
        .insert()
        .values({ projectId: project.id, letter, header, kind: 'question', fieldName: q.name })
        .orIgnore()
        .execute();
    }
  }

  private nextLetter(used: Set<string>): string {
    for (let n = 3; n < 18278; n++) {
      const l = columnLetter(n);
      if (!used.has(l) && !RESERVED_LETTERS.includes(l)) return l;
    }
    throw new BadRequestException('No quedan columnas libres');
  }

  private async view(project: RecruitmentProject, survey: Survey): Promise<QuestionnaireView> {
    const questions = new Map(listQuestions(survey.flowJson).map((q) => [q.name, q]));
    const cols = (await this.columns.find({ where: { projectId: project.id } })).sort((a, b) => columnNumber(a.letter) - columnNumber(b.letter));
    const columns: QuestionnaireColumnView[] = cols.map((c) => {
      const q = c.fieldName ? questions.get(c.fieldName) : undefined;
      return {
        letter: c.letter,
        header: c.header,
        kind: c.kind,
        fieldName: c.fieldName,
        questionLabel: q?.label ?? null,
        questionType: q?.type ?? null,
        fixed: c.letter in FIXED_COLUMNS,
        orphan: c.kind === 'question' && !!c.fieldName && !q,
        removable: !(c.letter in FIXED_COLUMNS) && survey.responseCount === 0,
      };
    });
    const warnings: string[] = [];
    const m = columns.find((x) => x.letter === 'M');
    if (m && (!m.fieldName || m.orphan)) {
      warnings.push('Elige qué pregunta del cuestionario es el municipio (columna M): Survey la necesita en cada encuesta.');
    }
    return {
      survey: { id: survey.id, name: survey.name, status: survey.status, flowJson: survey.flowJson, responseCount: survey.responseCount },
      columns,
      warnings,
      sheet: { driveId: project.driveId, sheetIndex: project.sheetIndex },
      hasResponses: survey.responseCount > 0,
      reviewCriteria: parseCriteria(project.reviewCriteria),
      control: controlColumns(cols, parseCriteria(project.reviewCriteria)).map(({ letter, header }) => ({ letter, header })),
    };
  }

  private async require(tenantId: string) {
    const project = await this.projects.findOne({ where: { tenantId } });
    const survey = project?.questionnaireSurveyId ? await this.surveys.findOne({ where: { id: project.questionnaireSurveyId } }) : null;
    if (!project || !survey) throw new BadRequestException('El proyecto aún no tiene cuestionario');
    await this.syncColumns(project, survey);
    return { project, survey: (await this.surveys.findOne({ where: { id: survey.id } }))! };
  }

  private async readSheetHeaders(project: RecruitmentProject) {
    if (!project.driveId || !project.sheetIndex) {
      throw new BadRequestException('Indica en la ficha General el id de la hoja de Drive y el nombre de la pestaña');
    }
    if (!this.google?.enabled) throw new ServiceUnavailableException('Smarter no tiene configurado el acceso a Google Sheets (GOOGLE_SERVICE_ACCOUNT_JSON)');
    return { sheet: project.sheetIndex, headers: await this.google.headers(project.driveId, project.sheetIndex) };
  }

  private async assertHeaderFree(projectId: string, header: string, selfLetter: string) {
    const other = await this.columns.findOne({ where: { projectId, header } });
    if (other && other.letter !== selfLetter) throw new BadRequestException(`La columna ${other.letter} ya tiene esa cabecera`);
  }

  private letter(raw: string): string {
    const l = String(raw ?? '').toUpperCase();
    if (!LETTER_RE.test(l)) throw new BadRequestException('Letra de columna no válida');
    return l;
  }
}
