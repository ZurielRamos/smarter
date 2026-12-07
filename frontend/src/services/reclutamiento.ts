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

export interface ProjectSettings extends ProjectSurveyFields {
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
  name: string;
  description: string;
  surveyId?: number | null;
  organizationTenantId?: string | null;
  enabled?: boolean;
}

export interface ProjectClientOption {
  id: string;
  name: string;
  inSurvey: boolean;
}

export interface SurveyProjectOption {
  id: number;
  nombre: string;
  cliente: string | null;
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
  getProjectClients: async (tenantId: string) =>
    (await api.get<ProjectClientOption[]>(`/reclutamiento/${tenantId}/project/clients`)).data,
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
