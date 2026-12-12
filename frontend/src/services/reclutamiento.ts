import { api } from "./api";

/** Campos del proyecto que también tiene Survey (tabla `proyectos`). */
export interface ProjectSurveyFields {
  clientOrganizationId: string | null;
  sample: number | null;
  fieldClosed: boolean;
  hasCoordination: boolean | null;
  coordinationValue: string;
  coordinationDescription: string;
  /** Versión del paz y salvo: 1 Strategee LLC, 2 Research Control. */
  settlementConfigId: number | null;
  contractIndependent: string;
  contractCoordinated: string;
  contractCoordinator: string;
  welcomeEmail: string;
  pricesIndependent: string;
  pricesCoordinated: string;
  bonuses: string;
  driveId: string;
  sheetIndex: string;
  whatsappCountry: string | null;
  whatsappNumber: string;
}

/** Ficha pública del estudio (portal de estudios). La muestra viene de Survey y las ciudades, de los segmentos. */
export interface PortalInfo {
  visible: boolean;
  status: "abierto" | "proximamente" | "cerrado";
  title: string;
  summary: string;
  sector: string;
  modality: "presencial" | "telefonica" | "virtual" | "mixta" | null;
  durationMinutes: number | null;
  startDate: string | null;
  endDate: string | null;
  about: string;
  audience: string;
  tasks: string[];
  requirements: string[];
}
export interface ProjectSettings extends ProjectSurveyFields {
  portal: PortalInfo;
  name: string;
  description: string;
  surveyId: number | null;
  organizationTenantId: string | null;
  organizationName: string | null;
  clientName: string | null;
  /** Solo lectura: la calcula Survey al liquidar. */
  sampleRemaining: number | null;
  fieldClosedAt: string | null;
  /** Estado en Survey: 0 inhabilitado, 1 habilitado, 2 sin segmentos. */
  surveyStatus: number;
  contractVersion: number | null;
  surveyVersion: number | null;
  surveySync: { active: boolean; organizationFlag: boolean; serverEnabled: boolean; syncedAt: string | null };
}

/** Lo que se envía al guardar. `organizationTenantId` solo lo acepta el backend de un superadmin. */
export interface ProjectSettingsInput extends Partial<ProjectSurveyFields> {
  name?: string;
  description?: string;
  surveyId?: number | null;
  organizationTenantId?: string | null;
  enabled?: boolean;
  portal?: PortalInfo;
}

export interface ProjectClientOption {
  id: string;
  name: string;
  inSurvey: boolean;
  /** Id del cliente en Survey (null si aún no está allá). */
  surveyId?: number | null;
}

export interface SurveyProjectOption {
  id: number;
  nombre: string;
  cliente: string | null;
  clienteId?: number | null;
  estado: number;
  linkedTenantId: string | null;
  linkedTenantName: string | null;
}

/** 0 todos, 1 coordinador, 2 encuestador coordinado, 3 encuestador independiente. */
export type SegmentContractType = 0 | 1 | 2 | 3;

export interface SegmentFields {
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
}

export interface Segment extends SegmentFields {
  id: string;
  surveyId: number | null;
  syncState: "synced" | "pending" | "local";
}

export interface SegmentList {
  segments: Segment[];
  syncing: boolean;
  projectInSurvey: boolean;
}

export interface SurveyQuestion {
  id: number;
  nombre: string;
  letter: string | null;
  active: boolean;
}

export interface SurveyAnswer {
  id: number;
  nombre: string;
}

export type QuestionnaireColumnKind = "response_id" | "started_at" | "surveyor" | "question" | "review" | "other";

export interface QuestionnaireColumn {
  letter: string;
  header: string;
  kind: QuestionnaireColumnKind;
  fieldName: string | null;
  questionLabel: string | null;
  questionType: string | null;
  fixed: boolean;
  orphan: boolean;
  removable: boolean;
}

export interface Questionnaire {
  survey: { id: string; name: string; status: string; flowJson: Record<string, any> | null; responseCount: number } | null;
  columns: QuestionnaireColumn[];
  warnings: string[];
  sheet: { driveId: string | null; sheetIndex: string | null };
  hasResponses: boolean;
  /** Criterios de revisión del proyecto (la revisión vive aparte de la encuesta). */
  reviewCriteria: ReviewCriterion[];
  /** Bloque de control al final de la hoja: criterios activos y «Estado Final» (siempre la última). */
  control: { letter: string; header: string }[];
}
export type ReviewCriterion = "contenido" | "telefonico" | "localizacion";
export const REVIEW_CRITERIA: { key: ReviewCriterion; label: string }[] = [
  { key: "contenido", label: "Contenido" },
  { key: "telefonico", label: "Telefónico" },
  { key: "localizacion", label: "Localización" },
];

export interface SheetComparisonRow {
  letter: string;
  sheetHeader: string | null;
  smarterHeader: string | null;
  /** `control`: columna de revisión de la hoja; Survey la reconoce por su cabecera, no por su letra. */
  status: "match" | "mismatch" | "only_sheet" | "only_smarter" | "control";
}

export type QualitySeverity = "bloqueante" | "alerta" | "informativo";
export type QualityOutcome = "pasa" | "alerta" | "falla" | "no_aplica";
export type QualitySuggestion = "aprobada" | "revisar" | "anulada";
export interface QualityCriterionDef {
  type: string;
  label: string;
  description: string;
  group: "geolocalizacion" | "encuestador" | "tiempo" | "personalizado";
  needs: string[];
  defaultSeverity: QualitySeverity;
  params: { key: string; label: string; unit?: string; default: number; min: number; max: number }[];
}
export interface QualityRuleCondition {
  column: string;
  op: string;
  value?: string;
  /** Otra columna o dato del DANE con el que se compara (en lugar de value). */
  ref?: string;
}
export interface QualityRule {
  match: "all" | "any";
  conditions: QualityRuleCondition[];
}
export interface QualityCriterion {
  id: string;
  type: string;
  name: string | null;
  label: string;
  rule: QualityRule | null;
  params: Record<string, number>;
  severity: QualitySeverity;
  enabled: boolean;
  def: QualityCriterionDef | null;
  /** Datos que le faltan en cada fuente. */
  missing: Partial<Record<ResponseSource, string[]>>;
}
export type ResponseSource = "hoja" | "smarter";
export const SOURCE_LABELS: Record<ResponseSource, string> = { hoja: "Hoja de Google", smarter: "Cuestionario Smarter" };
export interface ResponseField {
  key: string;
  label: string;
  source: ResponseSource;
}
export interface ResponseSourceInfo {
  source: ResponseSource;
  label: string;
  detail: string;
  rows: number;
  syncedAt: string | null;
  status: string;
  error: string | null;
}
export type QualityMappings = Partial<Record<ResponseSource, Record<string, string | null | undefined>>>;
export interface QualityConfig {
  sources: ResponseSourceInfo[];
  fields: ResponseField[];
  mapping: QualityMappings;
  suggestedMapping: QualityMappings;
  mappingFields: { key: string; label: string }[];
  catalog: QualityCriterionDef[];
  templates: { key: string; label: string; description: string; types: string[]; added: number }[];
  operators: { op: string; label: string; needsValue: boolean; allowsRef: boolean }[];
  daneFields: { key: string; label: string }[];
  /** Datos comunes a todas las fuentes («dato:estrato»…), leídos con la asignación de cada una. */
  dataFields: { key: string; label: string }[];
  criteria: QualityCriterion[];
  summary: Partial<Record<QualitySuggestion, number>>;
  evaluatedAt: string | null;
  running: boolean;
}
export type ReviewEstado = "aprobada" | "anulada";
export interface WorklistFilter {
  suggestion?: string;
  criterionId?: string;
  outcome?: string;
  review?: string;
  source?: string;
  quotaId?: string;
  quotaState?: string;
  cedula?: string;
  q?: string;
  /** Estado de la validación telefónica, o «ninguna». */
  validation?: string;
}
export interface WorklistRow {
  id: string;
  source: ResponseSource;
  sourceKey: string;
  rowNumber: number | null;
  values: Record<string, string>;
  fecha: string | null;
  encuestador: string | null;
  municipio: string | null;
  estrato: string | null;
  lat: string | null;
  lng: string | null;
  /** Ubicación reasignada a mano (lat/lng ya son las nuevas); null si son las de la fuente. */
  /** Validación telefónica de la encuesta (null si no tiene). */
  validation?: RowValidation | null;
  relocated?: { originalLat: string | null; originalLng: string | null; reference: string | null; by: string | null; at: string } | null;
  geo: { match: string; distanciaM: number | null; municipio: string | null; comuna: string | null; estrato: number | null; estratoPct: number | null; manzana: string | null; hogares: number | null } | null;
  outcomes: Record<string, { outcome: QualityOutcome; detail: string }>;
  suggestion: QualitySuggestion | null;
  fallas: number;
  alertas: number;
  review: { estado: ReviewEstado; note: string | null; by: string | null; at: string } | null;
  /** Encuestador según su cédula: contacto del proyecto, de la base central o no registrado. */
  surveyor: { cedula: string; where: "proyecto" | "central" | "no_registrado"; contactId: string | null; nombre: string | null; estado: string | null; tipoContrato: string | null } | null;
  /** Por segmento (id): estado de la encuesta en él. */
  quotas: Record<string, QuotaState>;
}
export interface Worklist {
  sources: ResponseSourceInfo[];
  fields: ResponseField[];
  criteria: { id: string; type: string; label: string; severity: QualitySeverity }[];
  counts: { suggestion: Record<QualitySuggestion, number>; review: { pendiente: number; aprobada: number; anulada: number }; source: Record<ResponseSource, number>; validation?: Record<string, number> };
  /** Cifras de las encuestas que cumplen el filtro. */
  filtered: { suggestion: Record<QualitySuggestion, number>; review: { pendiente: number; aprobada: number; anulada: number } };
  evaluatedAt: string | null;
  running: boolean;
  total: number;
  page: number;
  pageSize: number;
  rows: WorklistRow[];
}
export interface ContactResponses {
  cedula: string | null;
  total: number;
  filtered: Worklist["filtered"] | null;
  criteria: Worklist["criteria"];
  quotas: { id: string; name: string }[];
  rows: WorklistRow[];
}
export type QuotaState = "cuenta" | "sobrecuota" | "revision" | "no_valida";
export type QuotaCountMode = "valida" | "revisor";
export interface Quota {
  id: string;
  name: string;
  goal: number;
  rule: QualityRule;
  tariff: number | null;
  groupKey: string | null;
  groupName: string | null;
  cell: { row: string; col: string } | null;
  dims: { name: string; value: string }[] | null;
  progress: Record<QuotaState, number> & { faltan: number };
}
export interface QuotaList {
  countMode: QuotaCountMode;
  evaluatedAt: string | null;
  quotas: Quota[];
  totals: { goal: number; cuenta: number; sobrecuota: number; revision: number };
}
export interface QuotaGridDimension {
  field: string;
  items: { label: string; values: string }[];
}
export type DimensionMode = "igual" | "rango";
export interface QuotaImportPreview {
  fileName: string | null;
  headers: string[];
  rows: string[][];
  suggestion: {
    nameColumn: number | null;
    goalColumn: number | null;
    tariffColumn: number | null;
    dimensions: { column: number; name: string; field: string; mode: DimensionMode; values: { label: string; value: string; count: number }[] }[];
  };
}
export interface QuotaImportBody {
  name: string;
  replaceGroup?: string;
  goalColumn: number;
  tariffColumn: number | null;
  nameColumn: number | null;
  dimensions: { column: number; name: string; field: string; mode: DimensionMode; map: Record<string, string> }[];
  rows: string[][];
}
export type ScoreDimension = "calidad" | "integridad" | "productividad" | "cuotas";
export type ScoreWeights = Record<ScoreDimension, number>;
export interface SurveyorScore {
  cedula: string;
  recordId: string | null;
  name: string | null;
  total: number;
  valid: number;
  days: number;
  calidad: number | null;
  integridad: number | null;
  productividad: number | null;
  cuotas: number | null;
  general: number | null;
  level: string;
  lastAt: string | null;
  computedAt: string;
  /** Score general de hace una semana (para la tendencia). */
  weekAgo: number | null;
}
export interface ScoreRanking {
  weights: ScoreWeights;
  levels: string[];
  rows: SurveyorScore[];
}
export interface ContactScore {
  cedula: string | null;
  score: (Omit<SurveyorScore, "cedula" | "recordId" | "name" | "weekAgo">) | null;
  history: { day: string; general: number | null; calidad: number | null; integridad: number | null; productividad: number | null; cuotas: number | null; total: number; level: string }[];
  weights: ScoreWeights;
}
export interface NetworkScore {
  cedula: string | null;
  score: { general: number | null; level: string | null; calidad: number | null; integridad: number | null; productividad: number | null; cuotas: number | null; total: number; projects: number } | null;
  projects: { projectName: string; projectSlug: string; total: number; valid: number; calidad: number | null; integridad: number | null; productividad: number | null; cuotas: number | null; general: number | null; level: string; lastAt: string | null }[];
}
export const SCORE_LABELS: Record<ScoreDimension, string> = { calidad: "Calidad", integridad: "Integridad", productividad: "Productividad", cuotas: "Aporte a cuotas" };
export const scoringApi = {
  ranking: async (tenantId: string) => (await api.get<ScoreRanking>(`/reclutamiento/${tenantId}/scores`)).data,
  recompute: async (tenantId: string) => (await api.post<ScoreRanking>(`/reclutamiento/${tenantId}/scores/recompute`)).data,
  setWeights: async (tenantId: string, weights: ScoreWeights) => (await api.put<ScoreRanking>(`/reclutamiento/${tenantId}/scores/weights`, { weights })).data,
  contact: async (tenantId: string, recordId: string) => (await api.get<ContactScore>(`/reclutamiento/${tenantId}/scores/by-contact/${recordId}`)).data,
  network: async (tenantId: string, recordId: string) => (await api.get<NetworkScore>(`/contact-network/${tenantId}/people/${recordId}/score`)).data,
};
export const quotasApi = {
  template: async (tenantId: string) => (await api.get<Blob>(`/reclutamiento/${tenantId}/quotas/import/template`, { responseType: "blob" })).data,
  importPreview: async (tenantId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return (await api.post<QuotaImportPreview>(`/reclutamiento/${tenantId}/quotas/import/preview`, form)).data;
  },
  importRows: async (tenantId: string, body: QuotaImportBody) => (await api.post<QuotaList & { imported: number }>(`/reclutamiento/${tenantId}/quotas/import`, body)).data,
  list: async (tenantId: string) => (await api.get<QuotaList>(`/reclutamiento/${tenantId}/quotas`)).data,
  create: async (tenantId: string, body: { name: string; goal: number; tariff: number | null; rule: QualityRule }) => (await api.post<QuotaList>(`/reclutamiento/${tenantId}/quotas`, body)).data,
  update: async (tenantId: string, id: string, body: Partial<{ name: string; goal: number; tariff: number | null; rule: QualityRule }>) =>
    (await api.put<QuotaList>(`/reclutamiento/${tenantId}/quotas/${id}`, body)).data,
  remove: async (tenantId: string, id: string) => (await api.delete<QuotaList>(`/reclutamiento/${tenantId}/quotas/${id}`)).data,
  removeGroup: async (tenantId: string, groupKey: string) => (await api.delete<QuotaList>(`/reclutamiento/${tenantId}/quotas/group/${groupKey}`)).data,
  grid: async (tenantId: string, body: { name: string; goal: number; tariff: number | null; rows: QuotaGridDimension; cols: QuotaGridDimension }) =>
    (await api.post<QuotaList>(`/reclutamiento/${tenantId}/quotas/grid`, body)).data,
  setCountMode: async (tenantId: string, countMode: QuotaCountMode) => (await api.put<QuotaList>(`/reclutamiento/${tenantId}/quotas/settings`, { countMode })).data,
};
export const qualityApi = {
  config: async (tenantId: string) => (await api.get<QualityConfig>(`/reclutamiento/${tenantId}/quality`)).data,
  saveMapping: async (tenantId: string, source: ResponseSource, mapping: Record<string, string | null>) =>
    (await api.put<QualityConfig>(`/reclutamiento/${tenantId}/quality/mapping`, { source, mapping })).data,
  addCriterion: async (tenantId: string, body: { type: string; name?: string; rule?: QualityRule; severity?: QualitySeverity }) =>
    (await api.post<QualityConfig>(`/reclutamiento/${tenantId}/quality/criteria`, body)).data,
  applyTemplate: async (tenantId: string, key: string) => (await api.post<QualityConfig>(`/reclutamiento/${tenantId}/quality/templates/${key}`)).data,
  updateCriterion: async (tenantId: string, id: string, body: { params?: Record<string, number>; severity?: QualitySeverity; enabled?: boolean; name?: string; rule?: QualityRule }) =>
    (await api.put<QualityConfig>(`/reclutamiento/${tenantId}/quality/criteria/${id}`, body)).data,
  removeCriterion: async (tenantId: string, id: string) => (await api.delete<QualityConfig>(`/reclutamiento/${tenantId}/quality/criteria/${id}`)).data,
  evaluate: async (tenantId: string) => (await api.post<{ evaluated: number }>(`/reclutamiento/${tenantId}/quality/evaluate`)).data,
  rows: async (tenantId: string, params: WorklistFilter & { page?: number; pageSize?: number }) => (await api.get<Worklist>(`/reclutamiento/${tenantId}/responses`, { params })).data,
  byContact: async (tenantId: string, recordId: string) => (await api.get<ContactResponses>(`/reclutamiento/${tenantId}/responses/by-contact/${recordId}`)).data,
  syncSources: async (tenantId: string) => (await api.post<{ smarterChanged: number }>(`/reclutamiento/${tenantId}/responses/sync`)).data,
  review: async (tenantId: string, body: { rowIds?: string[]; filter?: WorklistFilter; estado: ReviewEstado | null; note?: string }) =>
    (await api.post<{ updated: number }>(`/reclutamiento/${tenantId}/responses/review`, body)).data,
  setLocation: async (tenantId: string, rowId: string, body: { lat: number; lng: number; reference?: string }) =>
    (await api.put<{ ok: boolean; lat: number; lng: number; evaluation: { suggestion: QualitySuggestion; fallas: number; alertas: number } | null }>(`/reclutamiento/${tenantId}/responses/${rowId}/location`, body)).data,
  clearLocation: async (tenantId: string, rowId: string) => (await api.delete<{ ok: boolean }>(`/reclutamiento/${tenantId}/responses/${rowId}/location`)).data,
  locationContext: async (tenantId: string, rowId: string, field: string) =>
    (
      await api.get<{ value: string; municipio: string | null; others: { id: string; rowNumber: number | null; lat: number; lng: number; relocated: boolean }[] }>(
        `/reclutamiento/${tenantId}/responses/${rowId}/location/context`,
        { params: { field } },
      )
    ).data,
  bySurveyor: async (tenantId: string) =>
    (await api.get<{ column: string | null; rows: { encuestador: string; encuestas: number; anuladas: number; revisar: number; aprobadas: number }[] }>(`/reclutamiento/${tenantId}/quality/by-surveyor`)).data,
};
export interface SheetTabs {
  sheetId: string;
  title: string;
  tabs: { title: string; index: number; rows: number | null; projects: { id: number; nombre: string }[] }[];
  knownSheets: { sheetId: string; projects: number }[];
}
export interface FaqItem {
  question: string;
  answer: string;
}

export type LandingSectionId = "hero" | "about" | "benefits" | "steps" | "requirements" | "faq" | "cta";
export type LandingImageSlot = "logo" | "hero" | "background" | "about";
export type HeroBackgroundType = "none" | "image" | "preset";

export interface HeroBackground {
  type: HeroBackgroundType;
  imageUrl: string;
  preset: string;
  /** Oscurecimiento de la imagen, de 0 a 80 %. */
  overlay: number;
}
export type LandingAppearance = "light" | "dark" | "auto";

export interface LandingItem {
  title: string;
  text: string;
  /** Identificador del icono (p. ej. «clock»); vacío usa el predeterminado. */
  icon: string;
}

/** Landing del proyecto: secciones fijas que la cuenta activa, ordena y edita. `{{empresa}}` y `{{proyecto}}` se reemplazan al mostrarla. */
export interface LandingConfig {
  brand: { primaryColor: string; font: "sans" | "serif"; appearance: LandingAppearance; logoUrl: string; showName: boolean };
  sections: Array<{ id: LandingSectionId; enabled: boolean }>;
  content: {
    hero: { title: string; subtitle: string; ctaLabel: string; imageUrl: string; background: HeroBackground };
    about: { title: string; body: string; imageUrl: string };
    benefits: { title: string; items: LandingItem[] };
    steps: { title: string; items: LandingItem[] };
    requirements: { title: string; items: string[] };
    faq: { title: string };
    cta: { title: string; text: string; buttonLabel: string };
    footer: { text: string; email: string; phone: string; links: Array<{ label: string; url: string }> };
  };
}

export const reclutamientoApi = {
  getProject: async (tenantId: string) => (await api.get<ProjectSettings>(`/reclutamiento/${tenantId}/project`)).data,
  saveProject: async (tenantId: string, input: ProjectSettingsInput) =>
    (await api.put<ProjectSettings>(`/reclutamiento/${tenantId}/project`, input)).data,
  getProjectClients: async (tenantId: string, organizationTenantId?: string) =>
    (await api.get<ProjectClientOption[]>(`/reclutamiento/${tenantId}/project/clients`, { params: organizationTenantId ? { organizationTenantId } : {} })).data,
  /** Pestañas de una hoja de Google (las lee Survey). Sin sheetId: la hoja que ya usan los proyectos de Survey. */
  getSheetTabs: async (tenantId: string, sheetId?: string) =>
    (await api.get<SheetTabs>(`/reclutamiento/${tenantId}/project/sheet-tabs`, { params: sheetId ? { sheetId } : {} })).data,
  /** Copia de la hoja de Google en Smarter (tal como se ve en la hoja). */
  getSurveyProjects: async (tenantId: string) =>
    (await api.get<SurveyProjectOption[]>(`/reclutamiento/${tenantId}/project/survey-projects`)).data,
  linkSurveyProject: async (tenantId: string, surveyId: number) =>
    (await api.post<ProjectSettings>(`/reclutamiento/${tenantId}/project/survey-link`, { surveyId })).data,
  getSegments: async (tenantId: string) => (await api.get<SegmentList>(`/reclutamiento/${tenantId}/project/segments`)).data,
  createSegment: async (tenantId: string, input: Partial<SegmentFields>) =>
    (await api.post<Segment>(`/reclutamiento/${tenantId}/project/segments`, input)).data,
  updateSegment: async (tenantId: string, id: string, input: Partial<SegmentFields>) =>
    (await api.put<Segment>(`/reclutamiento/${tenantId}/project/segments/${id}`, input)).data,
  deleteSegment: async (tenantId: string, id: string) => {
    await api.delete(`/reclutamiento/${tenantId}/project/segments/${id}`);
  },
  getSurveyQuestions: async (tenantId: string) =>
    (await api.get<SurveyQuestion[]>(`/reclutamiento/${tenantId}/project/survey-questions`)).data,
  getSurveyAnswers: async (tenantId: string, questionId: number) =>
    (await api.get<SurveyAnswer[]>(`/reclutamiento/${tenantId}/project/survey-answers`, { params: { questionId } })).data,
  getQuestionnaire: async (tenantId: string) => (await api.get<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire`)).data,
  createQuestionnaire: async (tenantId: string) => (await api.post<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire`)).data,
  updateQuestionnaireColumn: async (tenantId: string, letter: string, header: string) =>
    (await api.put<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire/columns/${letter}`, { header })).data,
  setQuestionnaireMunicipality: async (tenantId: string, fieldName: string | null) =>
    (await api.put<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire/municipality`, { fieldName })).data,
  removeQuestionnaireColumn: async (tenantId: string, letter: string) =>
    (await api.delete<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire/columns/${letter}`)).data,
  setReviewCriteria: async (tenantId: string, criteria: ReviewCriterion[]) =>
    (await api.put<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire/review-criteria`, { criteria })).data,
  /** Hoja para Survey (CSV): preguntas con las correcciones de los revisores y el bloque de control al final. */
  downloadSurveySheet: async (tenantId: string) =>
    (await api.get<Blob>(`/reclutamiento/${tenantId}/project/questionnaire/survey-sheet.csv`, { responseType: "blob" })).data,
  compareQuestionnaireSheet: async (tenantId: string) =>
    (await api.get<{ rows: SheetComparisonRow[]; sheetName: string }>(`/reclutamiento/${tenantId}/project/questionnaire/sheet`)).data,
  adoptQuestionnaireSheet: async (tenantId: string) => (await api.post<Questionnaire>(`/reclutamiento/${tenantId}/project/questionnaire/sheet/adopt`)).data,
  getFaq: async (tenantId: string) => (await api.get<{ items: FaqItem[] }>(`/reclutamiento/${tenantId}/project/faq`)).data.items,
  saveFaq: async (tenantId: string, items: FaqItem[]) =>
    (await api.put<{ items: FaqItem[] }>(`/reclutamiento/${tenantId}/project/faq`, { items })).data.items,
  getLanding: async (tenantId: string) => (await api.get<{ landing: LandingConfig }>(`/reclutamiento/${tenantId}/project/landing`)).data.landing,
  saveLanding: async (tenantId: string, landing: LandingConfig) =>
    (await api.put<{ landing: LandingConfig }>(`/reclutamiento/${tenantId}/project/landing`, landing)).data.landing,
  uploadLandingImage: async (tenantId: string, slot: LandingImageSlot, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return (await api.post<{ url: string }>(`/reclutamiento/${tenantId}/project/landing/images/${slot}`, form)).data.url;
  },
};

// ── Validación telefónica ──
export type ValidationStatus = "pendiente" | "enviada" | "por_llamar" | "confirmada" | "negada" | "sin_respuesta" | "numero_invalido" | "error";
export type ValidationResult = "confirmada" | "negada" | "sin_respuesta" | "numero_invalido";
export type ValidationChannels = "whatsapp_llamada" | "whatsapp" | "llamada";
export type ValidationSelectionMode = "manual" | "todas" | "muestra" | "filtro";
export interface RowValidation {
  status: ValidationStatus;
  channel: string | null;
  attempts: number;
  sentAt: string | null;
  answeredAt: string | null;
  by: string | null;
  source: string | null;
  note: string | null;
  phone: string | null;
  conversationId: string | null;
}
export interface ValidationConfig {
  projectId: string;
  enabled: boolean;
  phoneField: Partial<Record<ResponseSource, string>>;
  nameField: Partial<Record<ResponseSource, string>>;
  channels: ValidationChannels;
  inboxId: string | null;
  template: { name: string; language: string; category?: string; components?: any[] } | null;
  templateVariables: Record<string, string>;
  flowId: string | null;
  selection: { mode: ValidationSelectionMode; pct?: number; filter?: WorklistFilter; since?: string };
  waitHours: number;
  maxAttempts: number;
  schedule: { from: string; to: string; days: number[] };
  effects: Partial<Record<ValidationResult, QualitySuggestion | null>>;
  lastError: string | null;
  variables: { key: string; label: string }[];
}
export interface ValidationDetail {
  validation: (RowValidation & { rowId: string; answers: Record<string, string>; resultSource: string | null; resultByName: string | null; createdAt: string }) | null;
  events: { id: string; type: string; detail: string | null; byName: string | null; at: string }[];
}
export const validationApi = {
  config: async (tenantId: string) => (await api.get<ValidationConfig>(`/reclutamiento/${tenantId}/validation/config`)).data,
  saveConfig: async (tenantId: string, body: Partial<ValidationConfig>) => (await api.put<ValidationConfig>(`/reclutamiento/${tenantId}/validation/config`, body)).data,
  enqueue: async (tenantId: string, body: { rowIds?: string[]; filter?: WorklistFilter; retry?: boolean }) =>
    (await api.post<{ queued: number; skipped: number }>(`/reclutamiento/${tenantId}/validation/enqueue`, body)).data,
  detail: async (tenantId: string, rowId: string) => (await api.get<ValidationDetail>(`/reclutamiento/${tenantId}/validation/${rowId}`)).data,
  setResult: async (tenantId: string, rowId: string, body: { status: ValidationStatus; note?: string; channel?: "llamada" | "whatsapp" }) =>
    (await api.post<{ ok: boolean; status: ValidationStatus; evaluation: { suggestion: QualitySuggestion } | null }>(`/reclutamiento/${tenantId}/validation/${rowId}/result`, body)).data,
  remove: async (tenantId: string, rowId: string) => (await api.delete<{ ok: boolean }>(`/reclutamiento/${tenantId}/validation/${rowId}`)).data,
};
