export type NavSection =
  | 'dashboard'
  | 'studio'
  | 'proceedings'
  | 'templates'
  | 'documents'
  | 'knowledge'
  | 'vault';

export type DraftLanguage = 'English' | 'Hindi';

export type DraftingStyle =
  | 'Formal High Court Pleadings'
  | 'Concise Trial / Sessions Court'
  | 'Elaborate Constitutional / Writ'
  | 'Diplomatic & Deferential Bail';

export type StatutoryRegime =
  | 'BNS / BNSS / BSA (New Criminal Laws, w.e.f. 01.07.2024)'
  | 'IPC / CrPC / Indian Evidence Act (Pre-01.07.2024 / Savings Sec. 531 BNSS)'
  | 'Constitutional & Statutory Special Acts'
  | 'CPC / Civil & Family Laws'
  | 'Motor Vehicles Act, 1988';

export type DraftApprovalStatus = 'Working Draft' | 'AI Assisted (Unapproved)' | 'Advocate Approved';

export interface AnnexureItem {
  id: string;
  label: string;
  description: string;
  date?: string;
  pages: string;
  attachmentFileName?: string;
  attachmentMimeType?: string;
  attachmentBase64?: string;
  attachmentPageCount?: number;
  includeSeparatorSheet?: boolean;
}

export interface PartyMember {
  id: string;
  name: string;
  relationType?: 'S/o' | 'D/o' | 'W/o' | 'C/o' | 'Through' | '';
  relationName?: string;
  age?: string;
  occupation?: string;
  address?: string;
  isInstitutional?: boolean;
  designation?: string;
  custodyOrStatus?: string;
}

export interface ChronologyEventItem {
  id: string;
  date: string;
  particulars: string;
}

export type PartySidePetitionerLabel =
  | 'PETITIONER'
  | 'APPLICANT'
  | 'APPELLANT'
  | 'REVISIONIST';

export type PartySideRespondentLabel = 'RESPONDENT' | 'NON-APPLICANT';

export type StudioDraftingMode =
  | 'new_case'
  | 'pending_application'
  | 'standalone_affidavit';

export interface RoughFactOrGroundItem {
  id: string;
  text: string;
  note?: string;
  included: boolean;
}

export interface PendingApplicationConfig {
  iaNumber: string;
  applicationTitle: string;
  applicationProvision: string;
  applicantOnSide: 'petitioner' | 'respondent';
  includeIndex: boolean;
}

export interface StandaloneAffidavitConfig {
  affidavitTitle: string;
  deponentSide: 'petitioner' | 'respondent' | 'custom';
  deponentIndex: number;
  customDeponent?: PartyMember;
  includeCourtHeading: boolean;
  personalKnowledgeParas: string;
  recordKnowledgeParas: string;
  legalAdviceParas: string;
  paragraphs: string[];
}

export interface CaseMatter {
  id: string;
  title: string;
  draftingMode?: StudioDraftingMode;
  pendingAppConfig?: PendingApplicationConfig;
  standaloneAffidavitConfig?: StandaloneAffidavitConfig;
  proceedingCategoryId: string;
  proceedingTypeId: string;
  proceedingName: string;
  court: string;
  caseNumber: string;
  applicantDetails: string;
  respondentDetails: string;
  petitioners?: PartyMember[];
  respondents?: PartyMember[];
  partySideLabelPetitioner?: PartySidePetitionerLabel;
  partySideLabelRespondent?: PartySideRespondentLabel;
  policeStationCrimeNo: string;
  statutoryRegime: StatutoryRegime;
  statutoryProvisions: string;
  relevantDates: string;
  includeChronology?: boolean;
  chronologyEvents?: ChronologyEventItem[];
  facts: string;
  grounds: string;
  interimRelief?: string;
  prayer: string;
  roughFacts?: RoughFactOrGroundItem[];
  roughGrounds?: RoughFactOrGroundItem[];
  roughDiscussionNotes?: string;
  roughRefinedFacts?: string;
  roughRefinedGrounds?: string;
  annexures: AnnexureItem[];
  includeAnnexureSeparators?: boolean;
  language: DraftLanguage;
  draftingStyle: DraftingStyle;
  advocateInstructions: string;
  selectedTemplateId?: string;
  status: 'Active' | 'Pending Filing' | 'Disposed' | 'Archived';
  isSample?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StructuredDraftContent {
  causeTitle: string;
  synopsisAndDates: string;
  factsSection: string;
  groundsSection: string;
  interimReliefSection?: string;
  prayerSection: string;
  verificationAndAffidavit: string;
}

export type CourtPaperSize = 'A4' | 'LEGAL';
export type CourtFontFamily =
  | 'Times New Roman'
  | 'Liberation Serif'
  | 'Georgia'
  | 'Arial'
  | 'Mangal';

export interface PageMarginsInches {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface CourtFormattingProfile {
  paperSize: CourtPaperSize;
  fontFamily: CourtFontFamily;
  bodyFontSizePt: number;
  headingFontSizePt: number;
  lineSpacing: number;
  paragraphAfterPt: number;
  margins: PageMarginsInches;
  includeRunningHeaderFooter: boolean;
}

export type CompilationPartRole =
  | 'index'
  | 'chronology'
  | 'memo'
  | 'affidavit'
  | 'list_of_documents'
  | 'annexures'
  | 'custom';

export interface TemplatePart {
  id: string;
  title: string;
  role: CompilationPartRole;
  isOptional: boolean;
  enabled: boolean;
  startOnNewPage: boolean;
  htmlContent: string;
}

export interface DraftPartOutput {
  id: string;
  title: string;
  role: CompilationPartRole;
  isOptional: boolean;
  enabled: boolean;
  startOnNewPage: boolean;
  htmlContent: string;
  startPage?: number;
  endPage?: number;
}

export interface CompiledIndexEntry {
  sNo: number;
  particulars: string;
  pageLabel: string;
  startPage: number;
  endPage: number;
  role: CompilationPartRole | 'annexure_item';
  annexureId?: string;
}

export interface CompiledAnnexurePageEntry {
  sNo: number;
  annexureId: string;
  annexureNo: string;
  description: string;
  date: string;
  pageLabel: string;
  startPage: number;
  endPage: number;
  hasAttachment: boolean;
  attachmentFileName?: string;
}

export interface CompilationPaginationManifest {
  totalPages: number;
  indexEntries: CompiledIndexEntry[];
  documentListEntries: CompiledAnnexurePageEntry[];
  generatedAt: string;
}

export interface LegalDraft {
  id: string;
  matterId: string;
  matterTitle: string;
  proceedingName: string;
  court: string;
  language: DraftLanguage;
  templateId?: string;
  templateName?: string;
  clonedArchiveBase64?: string;
  clonedArchiveFormat?: TemplateArchiveFormat;
  clonedFileName?: string;
  clonePlan?: TemplateClonePlan;
  formattingProfile?: CourtFormattingProfile;
  parts: DraftPartOutput[];
  paginationManifest?: CompilationPaginationManifest;
  content: StructuredDraftContent;
  renderedFullText: string;
  approvalStatus: DraftApprovalStatus;
  approvedBy?: string;
  approvedAt?: string;
  missingInformationChecklist: string[];
  unverifiedAuthoritiesAlert: string[];
  transitionalLawNote: string;
  generationSource:
    | 'Template Compiler (Offline)'
    | 'Cloud AI Assisted (Redacted)'
    | 'Cloud AI Assisted (Direct)'
    | 'Manual Edit';
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProceedingTypeItem {
  id: string;
  name: string;
  code: string;
  defaultCourt: string;
  defaultRegime: StatutoryRegime;
  defaultProvisions: string;
  description: string;
  isShortcut?: boolean;
}

export interface ProceedingCategory {
  id: string;
  name: string;
  description: string;
  isCustom?: boolean;
  items: ProceedingTypeItem[];
}

export type TemplateArchiveFormat = 'docx' | 'odt';

export type TemplateSlotRole =
  | 'court_heading'
  | 'case_number'
  | 'police_crime_particulars'
  | 'statutory_provisions'
  | 'standard_cause_title_petitioner'
  | 'standard_cause_title_respondent'
  | 'elaborate_petitioner'
  | 'elaborate_respondent'
  | 'chronology_heading'
  | 'chronology_row'
  | 'facts_heading'
  | 'fact_paragraph'
  | 'grounds_heading'
  | 'ground_paragraph'
  | 'interim_relief'
  | 'prayer'
  | 'counsel_signoff'
  | 'affidavit_heading'
  | 'affidavit_deponent'
  | 'affidavit_para'
  | 'affidavit_verification'
  | 'annexure_row'
  | 'placeholder_token'
  | 'keep_verbatim'
  | 'optional_deletable';

export type TemplateNodeLockMode = 'auto' | 'keep_verbatim' | 'delete_if_unused';

export interface TemplateBlueprintNode {
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  text: string;
  cells?: string[];
  styleName?: string;
  isListItem?: boolean;
  numberingPrefix?: string;
  role: TemplateSlotRole;
  lockMode: TemplateNodeLockMode;
  detectedTokens?: string[];
}

export interface TemplateBlueprint {
  archiveFormat: TemplateArchiveFormat;
  inspectedAt: string;
  inspectionSource: 'Deterministic Offline' | 'AI + Structural';
  nodes: TemplateBlueprintNode[];
  summary: {
    totalNodes: number;
    factsCount: number;
    groundsCount: number;
    chronologyRowsCount: number;
    annexureRowsCount: number;
    hasTokens: boolean;
  };
}

export type CloneOperationAction = 'keep' | 'replace' | 'clone_repeat' | 'delete';

export interface CloneEditOperation {
  id: string;
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  role: TemplateSlotRole;
  action: CloneOperationAction;
  originalText: string;
  newText?: string;
  repeatedItems?: string[];
  repeatedRows?: string[][];
  surplusNodeIdsToDelete?: string[];
  numberingMode?: 'keep_native_list' | 'manual_number' | 'manual_alpha' | 'none';
}

export interface TemplateClonePlan {
  templateId: string;
  templateName: string;
  archiveFormat: TemplateArchiveFormat;
  matterId: string;
  generatedAt: string;
  fittedWithAI: boolean;
  operations: CloneEditOperation[];
}

export interface TemplateFormattingMetadata {
  pageSize: string;
  margins: string;
  primaryFont: string;
  fontSize: string;
  lineSpacing: string;
  detectedPlaceholders: string[];
  paragraphCount: number;
}

export interface MasterTemplate {
  id: string;
  name: string;
  proceedingTypeId: string;
  proceedingName: string;
  court: string;
  language: DraftLanguage;
  statutoryRegime: StatutoryRegime;
  builderMode: 'libreoffice-parts' | 'uploaded-file';
  pageSetup: CourtFormattingProfile;
  parts: TemplatePart[];
  documentStructure: string;
  formattingInstructions: string;
  fileName: string;
  fileSizeBytes: number;
  docxBinaryBase64?: string;
  extractedPreviewText: string;
  formattingMeta: TemplateFormattingMetadata;
  blueprint?: TemplateBlueprint;
  isApprovedMaster: boolean;
  uploadedAt: string;
}

export interface GeneratedDocument {
  id: string;
  matterId: string;
  matterTitle: string;
  draftId: string;
  fileName: string;
  folderPath: string;
  format: 'DOCX' | 'ODT' | 'PDF';
  approvalStatus: DraftApprovalStatus;
  templateUsedName?: string;
  fileSizeBytes: number;
  binaryBase64: string;
  textPreview: string;
  htmlPreview?: string;
  createdAt: string;
  lastAccessedAt: string;
}

export type KnowledgeItemType =
  | 'Judgment'
  | 'Legal Proposition'
  | 'Statutory Provision'
  | 'Drafting Clause'
  | 'Frequently Used Ground'
  | 'Research Note'
  | 'Court Drafting Rule';

export interface KnowledgeNote {
  id: string;
  title: string;
  type: KnowledgeItemType;
  subject: string;
  proceedingTypeName: string;
  sourceReference: string;
  verificationStatus: 'Unverified Source' | 'Advocate Verified';
  content: string;
  obsidianTags: string[];
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security';
  details: string;
}

export interface SecuritySettings {
  advocateName: string;
  chamberLocation: string;
  enrollmentNo: string;
  lockEnabled: boolean;
  passcodeHash?: string;
  redactBeforeCloudAI: boolean;
  requireManualCloudConfirmation: boolean;
  lastBackupAt?: string;
}

export interface RedactionReport {
  redactedPayload: {
    caseNumber: string;
    applicantDetails: string;
    respondentDetails: string;
    policeStationCrimeNo: string;
    relevantDates: string;
    facts: string;
    grounds: string;
    prayer: string;
    annexuresText: string;
  };
  tokenMap: Array<{ token: string; original: string; fieldLabel: string }>;
}
