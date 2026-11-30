export type NavSection =
  | 'dashboard'
  | 'studio'
  | 'mention_memo'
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
  isOriginal?: boolean;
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
  briefOfCase?: string;
  includeBriefOfCase?: boolean;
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
  origin?: 'existing' | 'new_remote' | 'copied';
  isProtectedExisting?: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  canEdit?: boolean;
  canDelete?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StructuredDraftContent {
  causeTitle: string;
  synopsisAndDates: string;
  briefOfCaseSection?: string;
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
  paragraphBeforePt?: number;
  paragraphAfterPt: number;
  wordSpacingPt?: number;
  letterSpacingPt?: number;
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
  origin?: 'existing' | 'new' | 'copied';
  isProtectedExisting?: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  copiedFromDraftId?: string;
  storageFolder?: string;
  canEdit?: boolean;
  canDelete?: boolean;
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
  | 'cause_title_repeat'
  | 'elaborate_petitioner'
  | 'elaborate_respondent'
  | 'particulars_of_cause'
  | 'chronology_heading'
  | 'chronology_row'
  | 'brief_heading'
  | 'brief_of_case'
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

export type TemplateSlotCategory = 'constant' | 'changeable' | 'replaceable';

export type TemplateStructuralClass =
  | 'layout_element'
  | 'reusable_structure'
  | 'proceeding_boilerplate'
  | 'case_variable'
  | 'optional_section'
  | 'affidavit_verification';

export type TemplateTablePurpose =
  | 'cause_title'
  | 'crime_particulars'
  | 'chronology'
  | 'index'
  | 'list_of_documents'
  | 'counsel_signoff'
  | 'generic';

export type TemplateProceedingFamily =
  | 'writ'
  | 'regular_bail'
  | 'anticipatory_bail'
  | 'criminal_appeal'
  | 'criminal_revision'
  | 'mcrc_quashing'
  | 'interlocutory_application'
  | 'condonation_of_delay'
  | 'suspension_of_sentence'
  | 'civil'
  | 'mact'
  | 'family'
  | 'other';

export interface TemplateProceedingSignalReport {
  detectedFamily: TemplateProceedingFamily;
  confidence: 'high' | 'medium' | 'low';
  matchedKeywords: string[];
  hasArticle226Boilerplate: boolean;
  hasBailDeclarations: boolean;
}

export interface TemplateIndentProfile {
  leftPt?: number;
  rightPt?: number;
  firstLinePt?: number;
  hangingPt?: number;
  tabStopsPt?: number[];
}

export interface TemplateSpacingProfile {
  lineSpacing?: number;
  beforePt?: number;
  afterPt?: number;
  wordSpacingPt?: number;
  letterSpacingPt?: number;
}

export interface TemplateBlockFormatting {
  align?: 'left' | 'center' | 'right' | 'justify';
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontFamily?: string;
  fontSizePt?: number;
}

export interface TemplateBlueprintNode {
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  text: string;
  cells?: string[];
  cellHasNumPr?: boolean[];
  styleName?: string;
  isListItem?: boolean;
  numberingPrefix?: string;
  numberingSeparator?: '\t' | ' ';
  role: TemplateSlotRole;
  category?: TemplateSlotCategory;
  structuralClass?: TemplateStructuralClass;
  tablePurpose?: TemplateTablePurpose;
  isLeadInIntro?: boolean;
  lockMode: TemplateNodeLockMode;
  detectedTokens?: string[];
  spacing?: TemplateSpacingProfile;
  formatting?: TemplateBlockFormatting;
  indent?: TemplateIndentProfile;
}

export interface TemplateFormattingDetailProfile {
  paperSize: CourtPaperSize;
  orientation: 'portrait' | 'landscape';
  pageWidthIn: number;
  pageHeightIn: number;
  marginsIn: PageMarginsInches;
  fontFamily: string;
  fontSizePt: number;
  lineSpacing?: number;
  paragraphBeforePt?: number;
  paragraphAfterPt?: number;
  letterSpacingPt?: number;
  hasHeader: boolean;
  hasFooter: boolean;
  hasPageNumbering: boolean;
  hasNumberingXml: boolean;
}

export interface TemplateBlueprint {
  schemaVersion?: number;
  archiveFormat: TemplateArchiveFormat;
  inspectedAt: string;
  inspectionSource: 'Deterministic Offline' | 'AI + Structural';
  defaultSpacing?: TemplateSpacingProfile;
  defaultTypography?: {
    fontFamily?: string;
    fontSizePt?: number;
    marginsIn?: PageMarginsInches;
    paperSize?: CourtPaperSize;
  };
  formattingProfile?: TemplateFormattingDetailProfile;
  proceedingSignals?: TemplateProceedingSignalReport;
  sectionSequence?: string[];
  headingHierarchy?: Array<{
    nodeId: string;
    text: string;
    level: number;
    role: TemplateSlotRole;
  }>;
  repeatedGroups?: Array<{
    role: TemplateSlotRole;
    count: number;
    prototypeNodeId: string;
    hasLeadInIntro: boolean;
    numberingSample?: string;
    isNativeList: boolean;
  }>;
  numberingRules?: {
    factsStyle?: string;
    groundsStyle?: string;
    prayerStyle?: string;
    usesNativeWordNumbering: boolean;
  };
  partyStructure?: {
    layout: 'table' | 'tabbed_paragraphs' | 'stacked_paragraphs' | 'mixed';
    hasStandardCauseTitle: boolean;
    hasElaborateCauseTitle: boolean;
    petitionerSlotCount: number;
    respondentSlotCount: number;
    hasInstitutionalRespondent: boolean;
  };
  tablesMeta?: Array<{
    tableKey: string;
    purpose: TemplateTablePurpose;
    rowCount: number;
    colCount: number;
    headerCells?: string[];
    hasBorders?: boolean;
  }>;
  optionalSections?: string[];
  requiredSections?: string[];
  affidavitStructure?: {
    present: boolean;
    hasHeading: boolean;
    hasDeponentLine: boolean;
    hasVerification: boolean;
    paragraphCount: number;
  };
  nodes: TemplateBlueprintNode[];
  summary: {
    totalNodes: number;
    factsCount: number;
    groundsCount: number;
    chronologyRowsCount: number;
    annexureRowsCount: number;
    hasTokens: boolean;
    constantCount?: number;
    changeableCount?: number;
    replaceableCount?: number;
  };
}

export type CloneOperationAction = 'keep' | 'replace' | 'clone_repeat' | 'delete' | 'insert_before';

export interface CloneEditOperation {
  id: string;
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  role: TemplateSlotRole;
  action: CloneOperationAction;
  originalText: string;
  newText?: string;
  insertHeadingText?: string;
  styleReferenceNodeId?: string;
  repeatedItems?: string[];
  repeatedRows?: string[][];
  surplusNodeIdsToDelete?: string[];
  numberingMode?: 'keep_native_list' | 'manual_number' | 'manual_alpha' | 'none';
}

export interface AIFitChangeItem {
  section: 'brief' | 'facts' | 'grounds' | 'interim' | 'prayer' | 'parties' | 'other';
  label: string;
  beforeText: string;
  afterText: string;
  warnings: string[];
}

export interface AIFitComparisonReport {
  generatedAt: string;
  mode: 'ai_fit' | 'ai_selective_plan';
  changedCount: number;
  preservedRedactionTokens: string[];
  missingRedactionTokens: string[];
  materialWarnings: string[];
  diffs: AIFitChangeItem[];
}

export interface TemplateClonePlan {
  templateId: string;
  templateName: string;
  archiveFormat: TemplateArchiveFormat;
  matterId: string;
  generatedAt: string;
  fittedWithAI: boolean;
  aiComparison?: AIFitComparisonReport;
  operations: CloneEditOperation[];
}

export interface ValidationCheckResult {
  id: string;
  number: number;
  label: string;
  status: 'pass' | 'warning' | 'fail';
  blocking: boolean;
  detail: string;
}

export interface PreExportValidationReport {
  checkedAt: string;
  passed: boolean;
  blockingErrors: ValidationCheckResult[];
  warnings: ValidationCheckResult[];
  checks: ValidationCheckResult[];
}

export interface TemplateFormattingMetadata {
  pageSize: string;
  margins: string;
  primaryFont: string;
  fontSize: string;
  lineSpacing: string;
  defaultSpacing?: TemplateSpacingProfile;
  detectedPlaceholders: string[];
  paragraphCount: number;
}

export interface MasterTemplate {
  id: string;
  name: string;
  proceedingCategoryId?: string;
  proceedingTypeId: string;
  proceedingName: string;
  compatibleProceedingIds?: string[];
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
  version?: number;
  uploadedAt: string;
  updatedAt?: string;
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
  origin?: 'existing' | 'new' | 'copied';
  isProtectedExisting?: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  canEdit?: boolean;
  canDelete?: boolean;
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

export type AuditLogCategory =
  | 'Case'
  | 'Draft'
  | 'Document'
  | 'Template'
  | 'Cloud AI'
  | 'Security'
  | 'Auth'
  | 'Device'
  | 'Server'
  | 'Permission';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action: string;
  category: AuditLogCategory;
  details: string;
  actorUserId?: string;
  actorUsername?: string;
  deviceId?: string;
  ipAddress?: string;
  resourceType?: string;
  resourceId?: string;
  outcome?: 'success' | 'denied' | 'error';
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
  theme?: 'light' | 'amoled';
  uiCompactDensity?: boolean;
  customGeminiApiKey?: string;
}

export type UserRole = 'admin' | 'advocate' | 'clerk';

export interface ChamberUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  totpEnabled: boolean;
  isActive: boolean;
  failedAttempts?: number;
  lockedUntil?: string | null;
  lastLoginAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type DeviceApprovalStatus = 'pending' | 'approved' | 'rejected' | 'suspended' | 'revoked';

export interface RegisteredDevice {
  id: string;
  deviceName: string;
  deviceType: string;
  browserInfo: string;
  ipAddress: string;
  requestedUsername?: string | null;
  assignedUserId?: string | null;
  assignedUsername?: string | null;
  assignedDisplayName?: string | null;
  approvalStatus: DeviceApprovalStatus;
  isLocalHost: boolean;
  registeredAt: string;
  approvedAt?: string | null;
  approvedBy?: string | null;
  lastLoginAt?: string | null;
  lastSeenAt?: string | null;
  notes?: string | null;
}

export interface DeviceInvitation {
  id: string;
  codeHint: string;
  label: string;
  assignedUserId?: string | null;
  maxUses: number;
  usesCount: number;
  expiresAt: string;
  isRevoked: boolean;
  createdBy: string;
  createdAt: string;
}

export interface ActiveSessionInfo {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  role: UserRole;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  ipAddress: string;
  expiresAt: string;
  lastActivityAt: string;
  createdAt: string;
  isCurrent?: boolean;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  kind: 'lan' | 'tailscale' | 'other';
  url: string;
}

export interface TailscaleStatusInfo {
  installed: boolean;
  running: boolean;
  ipv4?: string;
  magicDnsName?: string;
  tailnetName?: string;
  accessUrl?: string;
  note?: string;
}

export interface StorageDirectoryStat {
  folder: string;
  path: string;
  fileCount: number;
  totalBytes: number;
}

export interface ServerConfigState {
  networkHostingEnabled: boolean;
  port: number;
  bindAddress: '0.0.0.0' | '127.0.0.1';
  remoteAccessEnabled: boolean;
  tailscaleHttpsUrl?: string;
  sessionTtlMinutes: number;
  maxFailedLoginAttempts: number;
  lockoutMinutes: number;
  requireTwoFactorForRemote: boolean;
  requireAuthOnLocalhost: boolean;
  autoStartOnBoot: boolean;
  keepRunningInBackground: boolean;
  firewallConfigured: boolean;
}

export interface ServerStatusSnapshot {
  running: boolean;
  mode: 'standalone' | 'server';
  hostingEnabled: boolean;
  boundHost: string;
  port: number;
  pid: number;
  startedAt: string;
  uptimeSeconds: number;
  localUrl: string;
  primaryLanUrl: string | null;
  lanUrls: string[];
  interfaces: NetworkInterfaceInfo[];
  tailscale: TailscaleStatusInfo;
  activeSocketCount: number;
  activeSessionCount: number;
  registeredDeviceCount: number;
  pendingApprovalCount: number;
  storageRoot: string;
  storageStats: StorageDirectoryStat[];
  config: ServerConfigState;
  lastError?: string | null;
}

export interface AuthSessionState {
  authenticated: boolean;
  authRequired: boolean;
  standaloneLocalMode: boolean;
  needsInitialAdminSetup: boolean;
  networkHostingEnabled: boolean;
  isLoopbackRequest: boolean;
  csrfToken?: string;
  currentUser?: ChamberUser | null;
  currentDevice?: {
    id: string;
    deviceName: string;
    deviceType: string;
    approvalStatus: DeviceApprovalStatus;
    isLocalHost: boolean;
  } | null;
  deviceStatus?: DeviceApprovalStatus | 'unregistered';
  deviceReason?: string;
}

export interface DraftVersionEntry {
  id: string;
  draftId: string;
  version: number;
  editedByUserId: string;
  editedByUsername: string;
  changeSummary: string;
  createdAt: string;
}

export interface RedactionReport {
  redactedPayload: {
    caseNumber: string;
    applicantDetails: string;
    respondentDetails: string;
    policeStationCrimeNo: string;
    relevantDates: string;
    briefOfCase?: string;
    facts: string;
    grounds: string;
    prayer: string;
    annexuresText: string;
  };
  tokenMap: Array<{ token: string; original: string; fieldLabel: string }>;
}

export type MentionMemoFieldKey =
  | 'court_bench'
  | 'proceeding_type'
  | 'institution_no'
  | 'case_number'
  | 'petitioner_name'
  | 'respondent_name'
  | 'cause_title'
  | 'office_defaults'
  | 'reason_for_posting'
  | 'urgency_reason'
  | 'prayed_posting_date'
  | 'bench_court_no'
  | 'list_item_no'
  | 'mention_date'
  | 'counsel_name'
  | 'counsel_side'
  | 'counsel_block'
  | 'counsel_contact'
  | 'place'
  | 'custom';

export type MentionMemoPartyRepresented =
  | 'Petitioner'
  | 'Applicant'
  | 'Appellant'
  | 'Revisionist'
  | 'Respondent'
  | 'Non-Applicant';

export interface MentionMemoTableCellMapping {
  cellIndex: number;
  fieldKey: MentionMemoFieldKey;
  prefixLabel?: string;
}

export interface MentionMemoSlotMapping {
  nodeId: string;
  xmlPart: string;
  kind: 'paragraph' | 'heading' | 'table_row';
  originalText: string;
  cells?: string[];
  action: 'keep' | 'replace';
  fieldKey?: MentionMemoFieldKey;
  targetCellIndex?: number;
  cellMappings?: MentionMemoTableCellMapping[];
  prefixLabel?: string;
  customLabel?: string;
  staticReplacement?: string;
}

export interface MentionMemoFormat {
  id: string;
  name: string;
  fileName: string;
  archiveFormat: TemplateArchiveFormat;
  fileSizeBytes: number;
  archiveBase64: string;
  extractedPreviewText: string;
  blueprint: TemplateBlueprint;
  slotMappings: MentionMemoSlotMapping[];
  uploadedAt: string;
  updatedAt: string;
}

export interface MentionMemoRecord {
  id: string;
  matterId?: string;
  court: string;
  proceedingType: string;
  institutionNo: string;
  caseNumber: string;
  petitionerName: string;
  respondentName: string;
  officeDefaults: string;
  reasonForPosting: string;
  urgencyReason: string;
  prayedPostingDate: string;
  benchOrCourtRoom: string;
  listTypeAndItemNo: string;
  mentionDate: string;
  counselName: string;
  partyRepresented: MentionMemoPartyRepresented;
  counselSide: string;
  counselContact: string;
  place: string;
  customFieldValues?: Record<string, string>;
  renderedHtml: string;
  renderedText: string;
  outputArchiveBase64?: string;
  outputArchiveFormat?: TemplateArchiveFormat;
  outputFileName?: string;
  isProtectedExisting?: boolean;
  ownerUserId?: string;
  canEdit?: boolean;
  canDelete?: boolean;
  createdAt: string;
  updatedAt: string;
}

