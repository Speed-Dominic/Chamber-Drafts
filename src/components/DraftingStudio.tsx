import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  Download,
  Eye,
  FileCheck,
  FilePlus2,
  FileText,
  Italic,
  List,
  ListOrdered,
  Lock,
  Paperclip,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import {
  AnnexureItem,
  CaseMatter,
  ChamberUser,
  ChronologyEventItem,
  CompilationPaginationManifest,
  CourtFontFamily,
  CourtFormattingProfile,
  CourtPaperSize,
  DraftApprovalStatus,
  DraftingStyle,
  DraftLanguage,
  DraftPartOutput,
  GeneratedDocument,
  KnowledgeNote,
  LegalDraft,
  MasterTemplate,
  PartyMember,
  PartySidePetitionerLabel,
  PartySideRespondentLabel,
  PendingApplicationConfig,
  PreExportValidationReport,
  ProceedingCategory,
  SecuritySettings,
  StandaloneAffidavitConfig,
  StatutoryRegime,
  StructuredDraftContent,
  StudioDraftingMode,
  TemplateClonePlan,
  TemplatePart,
} from '../types/legal';
import { MADHYA_PRADESH_COURTS, PERMANENT_AI_DRAFTING_RULES } from '../data/seedData';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  compileCompleteCaseFile,
  compileMultiPartDraftFromMatter,
  createBlankMultiPartStructure,
  DEFAULT_PAGE_SETUP,
  detectAttachmentPageCount,
  generateDocxFromDraft,
  generatePdfFromDraft,
  htmlToPlainText,
  triggerDownloadBytes,
} from '../services/documentEngine';
import {
  buildAffidavitHtml,
  buildAnnexureSeparatorHtml,
  buildChronologyHtml,
  buildMemoOfPetitionHtml,
  buildPendingApplicationHtml,
  createStandardHighCourtStructure,
  defaultChronologyEnabledForProceeding,
  extractAnnexuresAndChronologyFromFacts,
  getNormalizedChronologyEvents,
  getNormalizedParties,
  inferSideLabels,
  parseDateTimestamp,
} from '../services/courtCompiler';
import { redactMatterForCloudAI, restoreRedactedDraft } from '../services/redaction';
import { buildAiRequestHeaders } from '../services/aiClient';
import {
  isTemplateCompatibleWithMatter,
  runPreExportValidation,
} from '../services/preExportValidator';
import {
  buildAISelectiveClonePlan,
  buildTemplateClonePlan,
  CURRENT_BLUEPRINT_VERSION,
  exportClonedTemplateFromServer,
  generateBriefOfCaseWithAI,
  inspectTemplateArchiveOnServer,
  renderClonedArchivePreviewHtml,
} from '../services/templateCloneClient';
import { RoughLabView } from './RoughLabView';
import { TemplateCloneMapperModal } from './TemplateCloneMapperModal';

interface DraftingStudioProps {
  cases: CaseMatter[];
  drafts: LegalDraft[];
  templates: MasterTemplate[];
  proceedings: ProceedingCategory[];
  knowledge: KnowledgeNote[];
  settings: SecuritySettings;
  isOnline: boolean;
  currentUser?: ChamberUser | null;
  initialMatterId?: string;
  initialDraftId?: string;
  initialProceedingId?: string;
  initialQuickOptions?: {
    court?: string;
    language?: DraftLanguage;
    title?: string;
    draftingMode?: StudioDraftingMode;
    openSubTab?: 'studio' | 'rough';
  };
  onSaveCase: (matter: CaseMatter) => Promise<void>;
  onSaveDraft: (draft: LegalDraft) => Promise<void>;
  onCopyDraft?: (draftId: string) => Promise<void>;
  onSaveDocument: (doc: GeneratedDocument) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const DRAFTING_STYLES: DraftingStyle[] = [
  'Formal High Court Pleadings',
  'Diplomatic & Deferential Bail',
  'Elaborate Constitutional / Writ',
  'Concise Trial / Sessions Court',
];

const STATUTORY_REGIMES: StatutoryRegime[] = [
  'BNS / BNSS / BSA (New Criminal Laws, w.e.f. 01.07.2024)',
  'IPC / CrPC / Indian Evidence Act (Pre-01.07.2024 / Savings Sec. 531 BNSS)',
  'Constitutional & Statutory Special Acts',
  'CPC / Civil & Family Laws',
  'Motor Vehicles Act, 1988',
];

const IA_TITLE_PRESETS = [
  'APPLICATION FOR URGENT HEARING',
  'APPLICATION FOR STAY / AD-INTERIM RELIEF',
  'APPLICATION FOR TAKING ADDITIONAL DOCUMENTS ON RECORD',
  'APPLICATION FOR AMENDMENT OF PETITION',
  'APPLICATION FOR SUSPENSION OF SENTENCE & GRANT OF BAIL',
  'APPLICATION FOR CONDONATION OF DELAY',
  'APPLICATION FOR VACATING / MODIFICATION OF INTERIM ORDER',
  'APPLICATION FOR EXEMPTION FROM FILING CERTIFIED COPY',
  'APPLICATION FOR EARLY HEARING',
  'APPLICATION FOR BRINGING LEGAL REPRESENTATIVES ON RECORD',
];

const AFFIDAVIT_TITLE_PRESETS = [
  'AFFIDAVIT',
  'COUNTER AFFIDAVIT / REPLY AFFIDAVIT',
  'REJOINDER AFFIDAVIT',
  'AFFIDAVIT OF COMPLIANCE',
  'AFFIDAVIT OF DASTI SERVICE',
  'AFFIDAVIT UNDER SECTION 63 BSA / SEC. 65B EVIDENCE ACT',
];

function defaultPendingAppConfig(): PendingApplicationConfig {
  return {
    iaNumber: '',
    applicationTitle: 'APPLICATION FOR URGENT HEARING',
    applicationProvision: 'UNDER CHAPTER X RULE 2 OF HIGH COURT OF MADHYA PRADESH RULES, 2008',
    applicantOnSide: 'petitioner',
    includeIndex: true,
  };
}

function defaultStandaloneAffidavitConfig(): StandaloneAffidavitConfig {
  return {
    affidavitTitle: 'AFFIDAVIT',
    deponentSide: 'petitioner',
    deponentIndex: 0,
    customDeponent: {
      id: 'dep-custom',
      name: '',
      relationType: 'S/o',
      relationName: '',
      age: '',
      occupation: '',
      address: '',
      isInstitutional: false,
    },
    includeCourtHeading: true,
    personalKnowledgeParas: '1 to 3',
    recordKnowledgeParas: '',
    legalAdviceParas: '',
    paragraphs: [],
  };
}

function hydrateStructuredMatter(m: CaseMatter): CaseMatter {
  const { petitioners, respondents } = getNormalizedParties(m);
  const chronologyEvents = getNormalizedChronologyEvents(m);
  const includeChronology =
    m.includeChronology ??
    defaultChronologyEnabledForProceeding(m.proceedingTypeId, m.proceedingName);
  return {
    ...m,
    draftingMode: m.draftingMode || 'new_case',
    pendingAppConfig: m.pendingAppConfig || defaultPendingAppConfig(),
    standaloneAffidavitConfig: m.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig(),
    roughFacts: m.roughFacts || [],
    roughGrounds: m.roughGrounds || [],
    roughDiscussionNotes: m.roughDiscussionNotes || '',
    roughRefinedFacts: m.roughRefinedFacts || '',
    roughRefinedGrounds: m.roughRefinedGrounds || '',
    petitioners,
    respondents,
    includeChronology,
    chronologyEvents,
    includeAnnexureSeparators: m.includeAnnexureSeparators ?? true,
  };
}

function buildBlankMatter(
  proceedings: ProceedingCategory[],
  proceedingId?: string,
  quick?: {
    court?: string;
    language?: DraftLanguage;
    title?: string;
    draftingMode?: StudioDraftingMode;
  }
): CaseMatter {
  const allItems = proceedings.flatMap((c) =>
    c.items.map((item) => ({ categoryId: c.id, item }))
  );
  const found =
    allItems.find((entry) => entry.item.id === proceedingId) || allItems[0];
  const now = new Date().toISOString();
  const mode: StudioDraftingMode = quick?.draftingMode || 'new_case';
  const includeChron =
    mode === 'new_case'
      ? defaultChronologyEnabledForProceeding(found.item.id, found.item.name)
      : false;
  const defaultTitle =
    quick?.title ||
    (mode === 'pending_application'
      ? 'Additional I.A. in Pending Case'
      : mode === 'standalone_affidavit'
        ? 'Standalone Affidavit'
        : `New ${found.item.name}`);

  return {
    id: `case-${Date.now()}`,
    title: defaultTitle,
    draftingMode: mode,
    pendingAppConfig: defaultPendingAppConfig(),
    standaloneAffidavitConfig: defaultStandaloneAffidavitConfig(),
    proceedingCategoryId: found.categoryId,
    proceedingTypeId: found.item.id,
    proceedingName: found.item.name,
    court: quick?.court || found.item.defaultCourt,
    caseNumber: '',
    applicantDetails: '',
    respondentDetails: 'State of Madhya Pradesh, Through Police Station ________, District ________ (M.P.)',
    petitioners: [
      {
        id: `pet-${Date.now()}`,
        name: '',
        relationType: 'S/o',
        relationName: '',
        age: '',
        occupation: '',
        address: '',
        isInstitutional: false,
      },
    ],
    respondents: [
      {
        id: `resp-${Date.now() + 1}`,
        name: 'State of Madhya Pradesh',
        isInstitutional: true,
        designation: 'Principal Secretary / Station House Officer',
        address: 'Madhya Pradesh',
      },
    ],
    policeStationCrimeNo: '',
    statutoryRegime: found.item.defaultRegime,
    statutoryProvisions: found.item.defaultProvisions,
    relevantDates: '',
    includeChronology: includeChron,
    chronologyEvents: [],
    briefOfCase: '',
    includeBriefOfCase: false,
    facts: '',
    grounds: '',
    interimRelief: '',
    prayer: '',
    roughFacts: [],
    roughGrounds: [],
    roughDiscussionNotes: '',
    roughRefinedFacts: '',
    roughRefinedGrounds: '',
    annexures: [],
    includeAnnexureSeparators: true,
    language: quick?.language || 'English',
    draftingStyle: found.item.name.toLowerCase().includes('bail')
      ? 'Diplomatic & Deferential Bail'
      : found.item.name.toLowerCase().includes('writ')
        ? 'Elaborate Constitutional / Writ'
        : 'Formal High Court Pleadings',
    advocateInstructions: '',
    status: 'Active',
    createdAt: now,
    updatedAt: now,
  };
}

function serializePartySummaryText(members: PartyMember[], side: 'petitioner' | 'respondent'): string {
  return members
    .map((m) => {
      if (!m.name.trim()) return '';
      if (m.isInstitutional) {
        return [m.name, m.designation ? `Through ${m.designation}` : '', m.address]
          .filter(Boolean)
          .join(', ');
      }
      return [
        m.name,
        m.relationName ? `${m.relationType || 'S/o'} ${m.relationName}` : '',
        m.age ? `aged ${m.age} yrs` : '',
        m.occupation ? `Occupation ${m.occupation}` : '',
        m.address ? `R/o ${m.address}` : '',
      ]
        .filter(Boolean)
        .join(', ');
    })
    .filter(Boolean)
    .join('\n') || (side === 'respondent' ? 'State of Madhya Pradesh' : '');
}

function slugifyFolder(title: string): string {
  const clean = title
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 32);
  return `/Matters/${clean || 'Untitled-Matter'}/`;
}

function partsToFullText(parts: DraftPartOutput[]): string {
  return parts
    .filter((p) => p.enabled)
    .map((p) => `=== ${p.title.toUpperCase()} ===\n\n${htmlToPlainText(p.htmlContent)}`)
    .join('\n\n----------------------------------------\n\n');
}

function formatInchesToMmLabel(inches: number): string {
  return `${Math.round(inches * 25.4)}mm`;
}

export const DraftingStudio: React.FC<DraftingStudioProps> = ({
  cases,
  drafts,
  templates,
  proceedings,
  knowledge,
  settings,
  isOnline,
  currentUser,
  initialMatterId,
  initialDraftId,
  initialProceedingId,
  initialQuickOptions,
  onSaveCase,
  onSaveDraft,
  onCopyDraft,
  onSaveDocument,
  onLogAudit,
}) => {
  const partEditorRef = useRef<HTMLDivElement | null>(null);
  const [isCopyingDraft, setIsCopyingDraft] = useState(false);

  const [matter, setMatter] = useState<CaseMatter>(() => {
    if (initialMatterId) {
      const existing = cases.find((c) => c.id === initialMatterId);
      if (existing) return hydrateStructuredMatter(existing);
    }
    return buildBlankMatter(proceedings, initialProceedingId, initialQuickOptions);
  });

  const [activeDraft, setActiveDraft] = useState<LegalDraft | null>(() => {
    if (initialDraftId) {
      return drafts.find((d) => d.id === initialDraftId) || null;
    }
    if (initialMatterId) {
      return drafts.find((d) => d.matterId === initialMatterId) || null;
    }
    return null;
  });

  const initialTemplate = templates.find((t) => t.id === matter.selectedTemplateId);

  const [draftParts, setDraftParts] = useState<DraftPartOutput[]>(() => {
    if (activeDraft?.parts && activeDraft.parts.length > 0) {
      return activeDraft.parts;
    }
    if (
      matter.draftingMode === 'pending_application' ||
      matter.draftingMode === 'standalone_affidavit'
    ) {
      return createStandardHighCourtStructure(matter, settings);
    }
    if (initialTemplate?.parts && initialTemplate.parts.length > 0) {
      return initialTemplate.parts;
    }
    return createBlankMultiPartStructure();
  });

  const [paginationManifest, setPaginationManifest] = useState<
    CompilationPaginationManifest | undefined
  >(() => activeDraft?.paginationManifest);

  const [activePartId, setActivePartId] = useState<string>(
    () => draftParts.find((p) => p.enabled)?.id || draftParts[0]?.id || 'part-index'
  );

  const [workspaceView, setWorkspaceView] = useState<'studio' | 'rough'>(
    () => initialQuickOptions?.openSubTab || 'studio'
  );

  const [formattingProfile, setFormattingProfile] = useState<CourtFormattingProfile>(() => {
    if (activeDraft?.formattingProfile) return activeDraft.formattingProfile;
    if (initialTemplate?.pageSetup) return initialTemplate.pageSetup;
    return DEFAULT_PAGE_SETUP;
  });

  const [studioNotice, setStudioNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showClausesDrawer, setShowClausesDrawer] = useState(false);
  const [showCourtPreview, setShowCourtPreview] = useState(false);
  const [previewMode, setPreviewMode] = useState<'complete' | 'section' | 'pdf'>('complete');
  const [previewSectionId, setPreviewSectionId] = useState<string>('part-index');
  const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);
  const [showCloudGuardModal, setShowCloudGuardModal] = useState(false);
  const [showFormatPanel, setShowFormatPanel] = useState(false);
  const [redactForCloud, setRedactForCloud] = useState<boolean>(settings.redactBeforeCloudAI);
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isRepaginating, setIsRepaginating] = useState(false);
  const [clonePlan, setClonePlan] = useState<TemplateClonePlan | null>(null);
  const [cloneModalTemplate, setCloneModalTemplate] = useState<MasterTemplate | null>(null);
  const [showCloneMapper, setShowCloneMapper] = useState(false);
  const [isFittingCloneAI, setIsFittingCloneAI] = useState(false);
  const [isGeneratingBriefAI, setIsGeneratingBriefAI] = useState(false);
  const [downloadAnyhowPrompt, setDownloadAnyhowPrompt] = useState<{
    report: PreExportValidationReport;
    overridePlan?: TemplateClonePlan;
    forceFreshFromMatter?: boolean;
    readyTpl?: MasterTemplate | null;
    effectivePlan?: TemplateClonePlan | null;
    docLabel: string;
  } | null>(null);

  const activePart = draftParts.find((p) => p.id === activePartId) || draftParts[0];
  const currentMode: StudioDraftingMode = matter.draftingMode || 'new_case';
  const isRemoteNonAdmin = Boolean(currentUser && currentUser.role !== 'admin');
  const isReadOnlyDraft = Boolean(
    isRemoteNonAdmin &&
      activeDraft &&
      (activeDraft.canEdit === false || activeDraft.isProtectedExisting)
  );
  const isProtectedMatter = Boolean(
    isRemoteNonAdmin &&
      matter.isProtectedExisting &&
      cases.some((c) => c.id === matter.id)
  );

  // Clean up object URL for PDF preview when modal closes or URL updates
  useEffect(() => {
    return () => {
      if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
    };
  }, [previewPdfUrl]);

  // Sync if parent switches matter/draft/shortcut
  useEffect(() => {
    if (initialDraftId) {
      const targetDraft = drafts.find((d) => d.id === initialDraftId);
      const targetMatter =
        (initialMatterId && cases.find((c) => c.id === initialMatterId)) ||
        (targetDraft && cases.find((c) => c.id === targetDraft.matterId));
      if (targetMatter) {
        setMatter(hydrateStructuredMatter(targetMatter));
      }
      if (targetDraft) {
        setActiveDraft(targetDraft);
        setPaginationManifest(targetDraft.paginationManifest);
        const tpl = templates.find(
          (t) => t.id === (targetDraft.templateId || targetMatter?.selectedTemplateId)
        );
        const nextParts =
          targetDraft.parts && targetDraft.parts.length > 0
            ? targetDraft.parts
            : tpl?.parts && tpl.parts.length > 0
              ? tpl.parts
              : createBlankMultiPartStructure();
        setDraftParts(nextParts);
        setActivePartId(nextParts.find((p) => p.enabled)?.id || nextParts[0]?.id || 'part-index');
        setFormattingProfile(
          targetDraft.formattingProfile || tpl?.pageSetup || DEFAULT_PAGE_SETUP
        );
        setStudioNotice(null);
        return;
      }
    }
    if (initialMatterId) {
      const existing = cases.find((c) => c.id === initialMatterId);
      if (existing) {
        const hydrated = hydrateStructuredMatter(existing);
        setMatter(hydrated);
        const matchDraft =
          (initialDraftId && drafts.find((d) => d.id === initialDraftId)) ||
          drafts.find((d) => d.matterId === existing.id) ||
          null;
        setActiveDraft(matchDraft);
        setPaginationManifest(matchDraft?.paginationManifest);
        const tpl = templates.find((t) => t.id === existing.selectedTemplateId);
        const nextParts =
          matchDraft?.parts && matchDraft.parts.length > 0
            ? matchDraft.parts
            : tpl?.parts && tpl.parts.length > 0
              ? tpl.parts
              : createBlankMultiPartStructure();
        setDraftParts(nextParts);
        setActivePartId(nextParts.find((p) => p.enabled)?.id || nextParts[0]?.id || 'part-index');
        setFormattingProfile(
          matchDraft?.formattingProfile || tpl?.pageSetup || DEFAULT_PAGE_SETUP
        );
        setStudioNotice(null);
      }
    } else if (initialProceedingId) {
      const fresh = buildBlankMatter(proceedings, initialProceedingId, initialQuickOptions);
      setMatter(fresh);
      setActiveDraft(null);
      setPaginationManifest(undefined);
      const nextParts =
        fresh.draftingMode && fresh.draftingMode !== 'new_case'
          ? createStandardHighCourtStructure(fresh, settings)
          : createBlankMultiPartStructure().map((p) =>
              p.role === 'chronology' ? { ...p, enabled: Boolean(fresh.includeChronology) } : p
            );
      setDraftParts(nextParts);
      setActivePartId(nextParts.find((p) => p.enabled)?.id || nextParts[0]?.id || 'part-index');
      setFormattingProfile(DEFAULT_PAGE_SETUP);
      setWorkspaceView(initialQuickOptions?.openSubTab || 'studio');
      setStudioNotice(null);
    }
  }, [initialMatterId, initialDraftId, initialProceedingId, initialQuickOptions]);

  // Keep contentEditable DOM synced
  useEffect(() => {
    if (partEditorRef.current && activePart) {
      if (partEditorRef.current.innerHTML !== activePart.htmlContent) {
        partEditorRef.current.innerHTML = activePart.htmlContent;
      }
    }
  }, [activePartId, activeDraft?.version, activePart?.enabled, activePart?.htmlContent]);

  const matchingTemplates = useMemo(() => {
    return templates.filter(
      (t) =>
        t.proceedingTypeId === matter.proceedingTypeId ||
        t.language === matter.language
    );
  }, [templates, matter.proceedingTypeId, matter.language]);

  const otherTemplates = useMemo(() => {
    const matchedIds = new Set(matchingTemplates.map((t) => t.id));
    return templates.filter((t) => !matchedIds.has(t.id));
  }, [templates, matchingTemplates]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === matter.selectedTemplateId),
    [templates, matter.selectedTemplateId]
  );

  const selectedTemplateIsBinaryArchive = Boolean(selectedTemplate?.docxBinaryBase64);

  const templateCompatibility = useMemo(
    () => (selectedTemplate ? isTemplateCompatibleWithMatter(selectedTemplate, matter) : null),
    [selectedTemplate, matter]
  );

  const cloneValidationReport: PreExportValidationReport | null = useMemo(() => {
    const tpl = cloneModalTemplate || selectedTemplate;
    if (!tpl && !clonePlan) return null;
    return runPreExportValidation({
      matter,
      template: tpl || null,
      plan: clonePlan || null,
      settings,
    });
  }, [cloneModalTemplate, selectedTemplate, clonePlan, matter, settings]);

  const redactionPreview = useMemo(() => redactMatterForCloudAI(matter), [matter]);

  const hasEnabledDraftContent = useMemo(
    () =>
      draftParts.some(
        (p) => p.enabled && htmlToPlainText(p.htmlContent).trim().length > 0
      ),
    [draftParts]
  );

  const causeTitleSummaryPreview = useMemo(() => {
    const { petitioners, respondents } = getNormalizedParties(matter);
    const labels = inferSideLabels(matter);
    const pFirst = (petitioners[0]?.name || '[PETITIONER]').trim().toUpperCase();
    const rFirst = (respondents[0]?.name || '[RESPONDENT]').trim().toUpperCase();
    const pStr =
      petitioners.length === 1
        ? pFirst
        : petitioners.length === 2
          ? `${pFirst} AND ANOTHER`
          : `${pFirst} AND OTHERS`;
    const rStr =
      respondents.length === 1
        ? rFirst
        : respondents.length === 2
          ? `${rFirst} AND ANOTHER`
          : `${rFirst} AND OTHERS`;
    const pDes = petitioners.length > 1 ? labels.petitionerPlural : labels.petitionerSingular;
    const rDes = respondents.length > 1 ? labels.respondentPlural : labels.respondentSingular;
    return `${pStr} (...${pDes})  v.  ${rStr} (...${rDes})`;
  }, [matter]);

  const syncCurrentEditorDomToParts = (): DraftPartOutput[] => {
    if (!partEditorRef.current) return draftParts;
    const currentHtml = partEditorRef.current.innerHTML;
    const updated = draftParts.map((p) =>
      p.id === activePartId ? { ...p, htmlContent: currentHtml } : p
    );
    setDraftParts(updated);
    return updated;
  };

  const updateActivePartHtml = (newHtml: string) => {
    setDraftParts((prev) =>
      prev.map((p) => (p.id === activePartId ? { ...p, htmlContent: newHtml } : p))
    );
  };

  const execEditorCommand = (command: string, value?: string) => {
    if (!partEditorRef.current) return;
    partEditorRef.current.focus();
    document.execCommand(command, false, value);
    updateActivePartHtml(partEditorRef.current.innerHTML);
  };

  // Party management helpers
  const updatePetitioners = (next: PartyMember[]) => {
    setMatter((prev) => ({
      ...prev,
      petitioners: next,
      applicantDetails: serializePartySummaryText(next, 'petitioner'),
    }));
  };

  const updateRespondents = (next: PartyMember[]) => {
    setMatter((prev) => ({
      ...prev,
      respondents: next,
      respondentDetails: serializePartySummaryText(next, 'respondent'),
    }));
  };

  const handleAddParty = (side: 'petitioner' | 'respondent') => {
    const newMember: PartyMember =
      side === 'petitioner'
        ? {
            id: `pet-${Date.now()}`,
            name: '',
            relationType: 'S/o',
            relationName: '',
            age: '',
            occupation: '',
            address: '',
            isInstitutional: false,
          }
        : {
            id: `resp-${Date.now()}`,
            name: '',
            relationType: 'S/o',
            relationName: '',
            age: '',
            occupation: '',
            address: '',
            isInstitutional: false,
          };
    if (side === 'petitioner') {
      updatePetitioners([...(matter.petitioners || []), newMember]);
    } else {
      updateRespondents([...(matter.respondents || []), newMember]);
    }
  };

  const handleRemoveParty = (side: 'petitioner' | 'respondent', id: string) => {
    if (side === 'petitioner') {
      const list = matter.petitioners || [];
      if (list.length <= 1) return;
      updatePetitioners(list.filter((p) => p.id !== id));
    } else {
      const list = matter.respondents || [];
      if (list.length <= 1) return;
      updateRespondents(list.filter((r) => r.id !== id));
    }
  };

  // Chronology event management
  const updateChronologyList = (nextEvents: ChronologyEventItem[]) => {
    const summaryStr = nextEvents
      .filter((e) => e.date.trim() || e.particulars.trim())
      .map((e) => `${e.date.trim() || 'Date'}: ${e.particulars.trim()}`)
      .join(' | ');
    setMatter((prev) => ({
      ...prev,
      chronologyEvents: nextEvents,
      relevantDates: summaryStr || prev.relevantDates,
    }));
  };

  const handleToggleChronologyEnabled = (nextEnabled: boolean) => {
    const updatedMatter = { ...matter, includeChronology: nextEnabled };
    setMatter(updatedMatter);
    setDraftParts((prev) => {
      const updated = prev.map((p) => {
        if (p.role !== 'chronology') return p;
        const shouldHydrate =
          nextEnabled && p.htmlContent.includes('[ENTER CHRONOLOGICAL EVENTS');
        return {
          ...p,
          enabled: nextEnabled,
          htmlContent: shouldHydrate ? buildChronologyHtml(updatedMatter) : p.htmlContent,
        };
      });
      if (!nextEnabled && activePart?.role === 'chronology') {
        const nextActive = updated.find((p) => p.enabled && p.id !== activePart.id);
        if (nextActive) setActivePartId(nextActive.id);
      }
      return updated;
    });
  };

  const handleSortChronology = () => {
    const sorted = [...(matter.chronologyEvents || [])].sort((a, b) => {
      const ta = parseDateTimestamp(a.date);
      const tb = parseDateTimestamp(b.date);
      if (ta !== null && tb !== null) return ta - tb;
      if (ta !== null) return -1;
      if (tb !== null) return 1;
      return 0;
    });
    updateChronologyList(sorted);
  };

  // Part Ordering & Page Break controls
  const handleMovePart = (partId: string, direction: -1 | 1) => {
    setDraftParts((prev) => {
      const idx = prev.findIndex((p) => p.id === partId);
      if (idx < 0) return prev;
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  };

  const handleTogglePartNewPage = (partId: string) => {
    setDraftParts((prev) =>
      prev.map((p) => (p.id === partId ? { ...p, startOnNewPage: !p.startOnNewPage } : p))
    );
  };

  const handleSelectExistingMatter = (matterId: string) => {
    if (matterId === '__NEW__') {
      const fresh = buildBlankMatter(proceedings, matter.proceedingTypeId);
      setMatter(fresh);
      setActiveDraft(null);
      setPaginationManifest(undefined);
      const blankParts = createBlankMultiPartStructure().map((p) =>
        p.role === 'chronology' ? { ...p, enabled: Boolean(fresh.includeChronology) } : p
      );
      setDraftParts(blankParts);
      setActivePartId(blankParts[0].id);
      setFormattingProfile(DEFAULT_PAGE_SETUP);
      setStudioNotice(null);
      return;
    }
    const found = cases.find((c) => c.id === matterId);
    if (found) {
      const hydrated = hydrateStructuredMatter(found);
      setMatter(hydrated);
      const foundDraft = drafts.find((d) => d.matterId === found.id) || null;
      setActiveDraft(foundDraft);
      setPaginationManifest(foundDraft?.paginationManifest);
      const tpl = templates.find((t) => t.id === found.selectedTemplateId);
      const nextParts =
        foundDraft?.parts && foundDraft.parts.length > 0
          ? foundDraft.parts
          : hydrated.draftingMode && hydrated.draftingMode !== 'new_case'
            ? createStandardHighCourtStructure(hydrated, settings)
            : tpl?.parts && tpl.parts.length > 0
              ? tpl.parts
              : createBlankMultiPartStructure();
      setDraftParts(nextParts);
      setActivePartId(nextParts.find((p) => p.enabled)?.id || nextParts[0]?.id || 'part-index');
      setFormattingProfile(
        foundDraft?.formattingProfile || tpl?.pageSetup || DEFAULT_PAGE_SETUP
      );
      setStudioNotice(null);
    }
  };

  const handleSwitchDraftingMode = (nextMode: StudioDraftingMode) => {
    if (nextMode === currentMode) return;
    const prevTitle = matter.title.trim();
    const isGenericTitle =
      !prevTitle ||
      prevTitle.startsWith('New ') ||
      prevTitle === 'Additional I.A. in Pending Case' ||
      prevTitle === 'Standalone Affidavit';
    const nextTitle = isGenericTitle
      ? nextMode === 'pending_application'
        ? matter.caseNumber.trim()
          ? `I.A. in ${matter.caseNumber.trim()}`
          : 'Additional I.A. in Pending Case'
        : nextMode === 'standalone_affidavit'
          ? matter.caseNumber.trim()
            ? `Affidavit in ${matter.caseNumber.trim()}`
            : 'Standalone Affidavit'
          : `New ${matter.proceedingName}`
      : matter.title;

    const nextMatter: CaseMatter = {
      ...matter,
      title: nextTitle,
      draftingMode: nextMode,
      pendingAppConfig: matter.pendingAppConfig || defaultPendingAppConfig(),
      standaloneAffidavitConfig:
        matter.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig(),
      includeChronology:
        nextMode === 'new_case'
          ? defaultChronologyEnabledForProceeding(
              matter.proceedingTypeId,
              matter.proceedingName
            )
          : false,
    };
    setMatter(nextMatter);
    setPaginationManifest(undefined);
    const nextParts = createStandardHighCourtStructure(nextMatter, settings);
    setDraftParts(nextParts);
    setActivePartId(
      nextMode === 'standalone_affidavit'
        ? 'part-affidavit'
        : nextParts.find((p) => p.enabled)?.id || nextParts[0]?.id || 'part-index'
    );
    setStudioNotice({
      type: 'success',
      message:
        nextMode === 'pending_application'
          ? 'Switched to Additional Application (I.A.) mode. Import parties from a saved pending case or fill I.A. particulars.'
          : nextMode === 'standalone_affidavit'
            ? 'Switched to Standalone Affidavit mode. Choose the Deponent and Affidavit paragraphs to compile a clean single-document Affidavit.'
            : 'Switched to Full New Case / Main Petition compilation mode.',
    });
  };

  const handleImportPartiesFromSavedCase = (sourceCaseId: string) => {
    const src = cases.find((c) => c.id === sourceCaseId);
    if (!src) return;
    const hydratedSrc = hydrateStructuredMatter(src);
    setMatter((prev) => ({
      ...prev,
      title:
        prev.draftingMode === 'pending_application'
          ? `${prev.pendingAppConfig?.iaNumber || 'I.A.'} in ${hydratedSrc.caseNumber || hydratedSrc.title}`
          : prev.draftingMode === 'standalone_affidavit'
            ? `${prev.standaloneAffidavitConfig?.affidavitTitle || 'Affidavit'} (${hydratedSrc.caseNumber || hydratedSrc.title})`
            : prev.title,
      proceedingCategoryId: hydratedSrc.proceedingCategoryId,
      proceedingTypeId: hydratedSrc.proceedingTypeId,
      proceedingName: hydratedSrc.proceedingName,
      court: hydratedSrc.court,
      caseNumber: hydratedSrc.caseNumber,
      petitioners: hydratedSrc.petitioners?.map((p) => ({ ...p })),
      respondents: hydratedSrc.respondents?.map((r) => ({ ...r })),
      applicantDetails: hydratedSrc.applicantDetails,
      respondentDetails: hydratedSrc.respondentDetails,
      partySideLabelPetitioner: hydratedSrc.partySideLabelPetitioner,
      partySideLabelRespondent: hydratedSrc.partySideLabelRespondent,
      statutoryRegime: hydratedSrc.statutoryRegime,
      statutoryProvisions: hydratedSrc.statutoryProvisions,
    }));
    setStudioNotice({
      type: 'success',
      message: `Imported Court, Case No. (${hydratedSrc.caseNumber || 'Unnumbered'}), and Cause Title Parties from "${hydratedSrc.title}". Your original case file remains unchanged.`,
    });
  };

  const handleApplyRoughToFinal = (
    target: 'facts' | 'grounds' | 'both',
    mode: 'replace' | 'append',
    factsText: string,
    groundsText: string,
    switchBackToStudio: boolean
  ) => {
    setMatter((prev) => {
      const nextFacts =
        target === 'grounds'
          ? prev.facts
          : mode === 'append' && prev.facts.trim()
            ? `${prev.facts.trim()}\n${factsText.trim()}`
            : factsText.trim();
      const nextGrounds =
        target === 'facts'
          ? prev.grounds
          : mode === 'append' && prev.grounds.trim()
            ? `${prev.grounds.trim()}\n${groundsText.trim()}`
            : groundsText.trim();

      let nextStandaloneCfg = prev.standaloneAffidavitConfig;
      if (prev.draftingMode === 'standalone_affidavit' && target !== 'grounds') {
        const paras = nextFacts
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        nextStandaloneCfg = {
          ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
          paragraphs: paras,
        };
      }

      return {
        ...prev,
        facts: nextFacts,
        grounds: nextGrounds,
        standaloneAffidavitConfig: nextStandaloneCfg,
      };
    });

    if (switchBackToStudio) {
      setWorkspaceView('studio');
    }
    setStudioNotice({
      type: 'success',
      message: `Transferred staged ${
        target === 'both' ? 'Facts & Grounds' : target === 'facts' ? 'Facts' : 'Grounds'
      } (${mode}) into Final Section${switchBackToStudio ? ' — click Compile Offline or AI-Assisted Draft to update the A4 pages.' : '.'}`,
    });
  };

  const handleSelectMasterTemplate = (tplId: string) => {
    const tpl = templates.find((t) => t.id === tplId);
    setMatter((prev) => ({
      ...prev,
      selectedTemplateId: tplId || undefined,
    }));
    if (tpl) {
      setFormattingProfile(tpl.pageSetup || DEFAULT_PAGE_SETUP);
      const compat = isTemplateCompatibleWithMatter(tpl, matter);
      if (!compat.compatible) {
        setStudioNotice({
          type: 'warning',
          message: `Template Mismatch Warning: ${compat.reason}`,
        });
        return;
      }
      if (tpl.docxBinaryBase64) {
        const ext = tpl.fileName.toLowerCase().endsWith('.odt') ? '.ODT' : '.DOCX';
        setStudioNotice({
          type: 'success',
          message: `Selected sample format "${tpl.name}" (${ext}). Click "Compile Standardized Petition (Offline)" or "AI-Assisted Draft" to duplicate this exact file and populate your case details.`,
        });
      } else {
        if (tpl.parts && tpl.parts.length > 0) {
          setDraftParts(tpl.parts);
          setActivePartId(tpl.parts[0].id);
        }
        setStudioNotice({
          type: 'success',
          message: `Loaded format "${tpl.name}". Click "Compile Standardized Petition (Offline)" to generate Index, Cause Titles, Affidavit & List of Documents.`,
        });
      }
    } else {
      setFormattingProfile(DEFAULT_PAGE_SETUP);
      const blank = createBlankMultiPartStructure();
      setDraftParts(blank);
      setActivePartId(blank[0].id);
    }
  };

  const handleProceedingChange = (procId: string) => {
    for (const cat of proceedings) {
      const item = cat.items.find((i) => i.id === procId);
      if (item) {
        const autoChron = defaultChronologyEnabledForProceeding(item.id, item.name);
        setMatter((prev) => ({
          ...prev,
          proceedingCategoryId: cat.id,
          proceedingTypeId: item.id,
          proceedingName: item.name,
          court: prev.caseNumber ? prev.court : item.defaultCourt,
          statutoryRegime: item.defaultRegime,
          statutoryProvisions: prev.statutoryProvisions.trim()
            ? prev.statutoryProvisions
            : item.defaultProvisions,
          includeChronology: autoChron,
        }));
        setDraftParts((prev) =>
          prev.map((p) => (p.role === 'chronology' ? { ...p, enabled: autoChron } : p))
        );
        break;
      }
    }
  };

  const syncAnnexuresAndEventsIntoMatter = (baseMatter: CaseMatter): CaseMatter => {
    if (!baseMatter.facts.trim()) return baseMatter;
    const extracted = extractAnnexuresAndChronologyFromFacts(
      baseMatter.facts,
      baseMatter.annexures || [],
      baseMatter.chronologyEvents || []
    );
    if (extracted.addedAnnexuresCount === 0 && extracted.addedEventsCount === 0) {
      return baseMatter;
    }
    return {
      ...baseMatter,
      annexures: extracted.annexures,
      chronologyEvents: extracted.chronologyEvents,
    };
  };

  const handleSyncFromFacts = () => {
    if (!matter.facts.trim()) {
      setStudioNotice({
        type: 'warning',
        message: 'Enter Facts of the Case first so annexure citations (e.g., Annexure P/1) and dates can be extracted.',
      });
      return;
    }
    const extracted = extractAnnexuresAndChronologyFromFacts(
      matter.facts,
      matter.annexures || [],
      matter.chronologyEvents || []
    );
    if (extracted.addedAnnexuresCount === 0 && extracted.addedEventsCount === 0) {
      setStudioNotice({
        type: 'warning',
        message: 'All Annexure citations and dated events from Facts are already listed.',
      });
      return;
    }
    setMatter((prev) => ({
      ...prev,
      annexures: extracted.annexures,
      chronologyEvents: extracted.chronologyEvents,
    }));
    setStudioNotice({
      type: 'success',
      message: `Extracted ${extracted.addedAnnexuresCount} annexure(s) and ${extracted.addedEventsCount} dated event(s) from Facts.`,
    });
  };

  // Annexures management (Add, Edit, Move, Remove, Attach PDF/Image)
  const handleAddAnnexure = () => {
    const nextIdx = matter.annexures.length + 1;
    const prefix = matter.proceedingName.toLowerCase().includes('writ') ? 'Annexure P/' : 'Annexure A/';
    const nextItem: AnnexureItem = {
      id: `anx-${Date.now()}`,
      label: `${prefix}${nextIdx}`,
      description: '',
      date: '',
      pages: '',
      isOriginal: false,
      includeSeparatorSheet: matter.includeAnnexureSeparators ?? true,
    };
    setMatter((prev) => ({ ...prev, annexures: [...prev.annexures, nextItem] }));
  };

  const handleUpdateAnnexure = (
    id: string,
    field: keyof AnnexureItem,
    value: string | boolean | number | undefined
  ) => {
    setMatter((prev) => ({
      ...prev,
      annexures: prev.annexures.map((a) => (a.id === id ? { ...a, [field]: value } : a)),
    }));
  };

  const handleMoveAnnexure = (id: string, dir: -1 | 1) => {
    setMatter((prev) => {
      const idx = prev.annexures.findIndex((a) => a.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.annexures.length) return prev;
      const copy = [...prev.annexures];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return { ...prev, annexures: copy };
    });
  };

  const handleRemoveAnnexure = (id: string) => {
    setMatter((prev) => ({
      ...prev,
      annexures: prev.annexures.filter((a) => a.id !== id),
    }));
  };

  const handleAttachAnnexureFile = async (anxId: string, file: File) => {
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const isImg = file.type.startsWith('image/');
    if (!isPdf && !isImg) {
      setStudioNotice({
        type: 'warning',
        message: 'Only PDF documents and PNG/JPG/WEBP images are supported for Annexure compilation.',
      });
      return;
    }

    const buf = await file.arrayBuffer();
    const b64 = arrayBufferToBase64(buf);
    const mimeType = isPdf ? 'application/pdf' : file.type || 'image/png';
    const pageCount = await detectAttachmentPageCount(b64, mimeType);

    setMatter((prev) => ({
      ...prev,
      annexures: prev.annexures.map((a) =>
        a.id === anxId
          ? {
              ...a,
              attachmentFileName: file.name,
              attachmentMimeType: mimeType,
              attachmentBase64: b64,
              attachmentPageCount: pageCount,
            }
          : a
      ),
    }));
    setStudioNotice({
      type: 'success',
      message: `Attached "${file.name}" (${pageCount} page${pageCount > 1 ? 's' : ''}). Click "Regenerate Index & Pagination" to update page numbers.`,
    });
  };

  const handleSaveCaseRecord = async () => {
    try {
      const now = new Date().toISOString();
      const createNewCopyForRemote = isProtectedMatter;
      const updatedMatter: CaseMatter = {
        ...matter,
        id: createNewCopyForRemote ? `matter-${Date.now()}` : matter.id,
        isProtectedExisting: createNewCopyForRemote ? false : matter.isProtectedExisting,
        canEdit: createNewCopyForRemote ? true : matter.canEdit,
        canDelete: createNewCopyForRemote ? true : matter.canDelete,
        title: createNewCopyForRemote
          ? `${(matter.title.trim() || matter.proceedingName)} (Copy)`
          : matter.title.trim() || `${matter.proceedingName} (${matter.caseNumber || 'Draft'})`,
        createdAt: createNewCopyForRemote ? now : matter.createdAt,
        updatedAt: now,
      };
      setMatter(updatedMatter);
      await onSaveCase(updatedMatter);
      await onLogAudit('Saved Matter Particulars', 'Case', `Saved case record: ${updatedMatter.title}`);
      setStudioNotice({
        type: 'success',
        message: createNewCopyForRemote
          ? `Saved as a new editable copy "${updatedMatter.title}" without modifying the existing protected case.`
          : 'Case record, parties, chronology, and annexures saved privately to Chamber Vault.',
      });
    } catch (err: unknown) {
      setStudioNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save case record.',
      });
    }
  };

  /**
   * Regenerates Index, List of Documents, and exact pagination dynamically from the advocate's
   * CURRENT parts (preserving independent edits made to Memo of Petition, Chronology, and Affidavit).
   */
  const handleRegenerateIndexAndPagination = async () => {
    if (isReadOnlyDraft) {
      setStudioNotice({
        type: 'warning',
        message: 'Existing chamber drafts are read-only for remote users. Click "Create New Draft from Existing Document" first.',
      });
      return;
    }
    setIsRepaginating(true);
    try {
      const synced = syncCurrentEditorDomToParts().map((p) =>
        p.role === 'chronology' ? { ...p, enabled: Boolean(matter.includeChronology) } : p
      );
      const compiledResult = await compileCompleteCaseFile(synced, matter, formattingProfile);

      setDraftParts(compiledResult.resolvedParts);
      setPaginationManifest(compiledResult.paginationManifest);

      const fullText = partsToFullText(compiledResult.resolvedParts);
      if (activeDraft) {
        const updatedDraft: LegalDraft = {
          ...activeDraft,
          formattingProfile,
          parts: compiledResult.resolvedParts,
          paginationManifest: compiledResult.paginationManifest,
          renderedFullText: fullText,
          updatedAt: new Date().toISOString(),
        };
        setActiveDraft(updatedDraft);
        await onSaveDraft(updatedDraft);
      }

      setStudioNotice({
        type: 'success',
        message: `Index & List of Documents recalculated dynamically across ${compiledResult.paginationManifest.totalPages} total A4 pages.`,
      });
    } catch (err: unknown) {
      setStudioNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to recalculate pagination.',
      });
    } finally {
      setIsRepaginating(false);
    }
  };

  const ensureTemplateWithBlueprint = async (tpl: MasterTemplate): Promise<MasterTemplate> => {
    if (
      tpl.blueprint &&
      tpl.blueprint.nodes.length > 0 &&
      (tpl.blueprint.schemaVersion || 1) >= CURRENT_BLUEPRINT_VERSION
    ) {
      return tpl;
    }
    if (!tpl.docxBinaryBase64) return tpl;
    const inspected = await inspectTemplateArchiveOnServer(
      tpl.docxBinaryBase64,
      tpl.fileName,
      isOnline
    );
    return {
      ...tpl,
      blueprint: inspected.blueprint,
    };
  };

  const buildPlanSummaryText = (plan: TemplateClonePlan): string =>
    plan.operations
      .filter((o) => o.action !== 'delete')
      .map((o) => {
        if (o.action === 'replace') return o.newText || o.repeatedRows?.[0]?.join(' | ') || o.originalText;
        if (o.action === 'clone_repeat') {
          if (o.repeatedItems) return o.repeatedItems.join('\n');
          if (o.repeatedRows) return o.repeatedRows.map((r) => r.join(' | ')).join('\n');
        }
        return o.originalText;
      })
      .join('\n\n');

  const compileIntoDuplicatedTemplateDraft = async (
    rawTemplate: MasterTemplate,
    updatedMatter: CaseMatter,
    planOverride: TemplateClonePlan | null,
    draftMeta: {
      content: StructuredDraftContent;
      approvalStatus: DraftApprovalStatus;
      missingInformationChecklist: string[];
      unverifiedAuthoritiesAlert: string[];
      transitionalLawNote: string;
      generationSource: LegalDraft['generationSource'];
      planOverrides?: {
        factsText?: string;
        groundsText?: string;
        interimReliefText?: string;
        prayerText?: string;
        fittedWithAI?: boolean;
      };
    }
  ) => {
    const readyTpl = await ensureTemplateWithBlueprint(rawTemplate);
    const activePlan =
      planOverride ||
      buildTemplateClonePlan(readyTpl, updatedMatter, settings, draftMeta.planOverrides);

    const result = await exportClonedTemplateFromServer(readyTpl, activePlan);
    const previewHtml = await renderClonedArchivePreviewHtml(result.bytes, readyTpl.fileName);
    const ext = result.archiveFormat;
    const docFormat: 'DOCX' | 'ODT' = ext === 'odt' ? 'ODT' : 'DOCX';
    const nextVersion = (activeDraft?.version || 0) + 1;
    const safeTitle = (updatedMatter.title || 'Petition')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 48);
    const clonedFileName = `${safeTitle}_Cloned_v${nextVersion}.${ext}`;
    const clonedBase64 = arrayBufferToBase64(result.bytes.slice().buffer);

    const previewPart: DraftPartOutput = {
      id: 'part-cloned-preview',
      title: `Duplicated ${docFormat} Draft (${readyTpl.name})`,
      role: 'memo',
      isOptional: false,
      enabled: true,
      startOnNewPage: false,
      htmlContent: previewHtml,
    };

    const now = new Date().toISOString();
    const newDraft: LegalDraft = {
      id: activeDraft?.id || `draft-${Date.now()}`,
      matterId: updatedMatter.id,
      matterTitle: updatedMatter.title,
      proceedingName: updatedMatter.proceedingName,
      court: updatedMatter.court,
      language: updatedMatter.language,
      templateId: readyTpl.id,
      templateName: readyTpl.name,
      clonedArchiveBase64: clonedBase64,
      clonedArchiveFormat: ext,
      clonedFileName,
      clonePlan: activePlan,
      formattingProfile,
      parts: [previewPart],
      paginationManifest: undefined,
      content: draftMeta.content,
      renderedFullText: buildPlanSummaryText(activePlan) || htmlToPlainText(previewHtml),
      approvalStatus: draftMeta.approvalStatus,
      missingInformationChecklist: draftMeta.missingInformationChecklist,
      unverifiedAuthoritiesAlert: draftMeta.unverifiedAuthoritiesAlert,
      transitionalLawNote: draftMeta.transitionalLawNote,
      generationSource: draftMeta.generationSource,
      version: nextVersion,
      createdAt: activeDraft?.createdAt || now,
      updatedAt: now,
    };

    setDraftParts([previewPart]);
    setPaginationManifest(undefined);
    setActivePartId(previewPart.id);
    setActiveDraft(newDraft);
    setCloneModalTemplate(readyTpl);
    setClonePlan(activePlan);
    await onSaveDraft(newDraft);

    const validationReport = runPreExportValidation({
      matter: updatedMatter,
      template: readyTpl,
      plan: activePlan,
      renderedText: buildPlanSummaryText(activePlan) || htmlToPlainText(previewHtml),
      settings,
    });

    return {
      readyTpl,
      activePlan,
      newDraft,
      bytes: result.bytes,
      mimeType: result.mimeType,
      docFormat,
      clonedFileName,
      previewHtml,
      stats: result.stats,
      validationReport,
    };
  };

  const handleCompileOffline = async () => {
    if (isReadOnlyDraft) {
      setStudioNotice({
        type: 'warning',
        message: 'Existing chamber drafts are read-only for remote users. Click "Create New Draft from Existing Document" to edit your own copy.',
      });
      return;
    }
    setIsRepaginating(true);
    try {
      const syncedMatter = syncAnnexuresAndEventsIntoMatter(matter);
      const updatedMatter: CaseMatter = {
        ...syncedMatter,
        title: syncedMatter.title.trim() || `${syncedMatter.proceedingName} (${syncedMatter.caseNumber || 'Draft'})`,
        updatedAt: new Date().toISOString(),
      };
      setMatter(updatedMatter);
      if (!isProtectedMatter) {
        await onSaveCase(updatedMatter);
      }

      if (selectedTemplate?.docxBinaryBase64) {
        const offlineBase = compileMultiPartDraftFromMatter(
          createBlankMultiPartStructure(),
          updatedMatter,
          settings,
          selectedTemplate
        );
        const compiled = await compileIntoDuplicatedTemplateDraft(selectedTemplate, updatedMatter, null, {
          content: offlineBase.content,
          approvalStatus: 'Working Draft',
          missingInformationChecklist: offlineBase.missingInformationChecklist,
          unverifiedAuthoritiesAlert: offlineBase.unverifiedAuthoritiesAlert,
          transitionalLawNote: offlineBase.transitionalLawNote,
          generationSource: 'Template Compiler (Offline)',
        });
        await onLogAudit(
          `Compiled Exact Duplicated ${compiled.docFormat} (Offline)`,
          'Draft',
          `Cloned v${compiled.newDraft.version} from "${compiled.readyTpl.name}" (Replaced ${compiled.stats.replacedCount}, Repeated ${compiled.stats.repeatedEmittedCount}, Deleted ${compiled.stats.deletedCount})`
        );
        if (compiled.validationReport.blockingErrors.length > 0) {
          setStudioNotice({
            type: 'warning',
            message: `Compiled preview from "${compiled.readyTpl.name}", but ${compiled.validationReport.blockingErrors.length} blocking validation check(s) triggered (${compiled.validationReport.blockingErrors[0].detail}). Open "Review & Fit Slots" before exporting.`,
          });
        } else {
          setStudioNotice({
            type: 'success',
            message: `Duplicated exact sample format "${compiled.readyTpl.name}" (${compiled.docFormat}) with your case inputs (Replaced ${compiled.stats.replacedCount}, Repeated ${compiled.stats.repeatedEmittedCount}, Deleted ${compiled.stats.deletedCount}). Inspect preview or download directly.`,
          });
        }
        return;
      }

      const baseParts: TemplatePart[] =
        selectedTemplate?.parts && selectedTemplate.parts.length > 0
          ? selectedTemplate.parts
          : draftParts;

      const compiled = compileMultiPartDraftFromMatter(
        baseParts,
        updatedMatter,
        settings,
        selectedTemplate
      );

      // Run multi-pass dynamic pagination right away so Index & List of Documents have exact page numbers
      const paginated = await compileCompleteCaseFile(
        compiled.compiledParts,
        updatedMatter,
        formattingProfile
      );

      const fullText = partsToFullText(paginated.resolvedParts);
      const now = new Date().toISOString();

      const newDraft: LegalDraft = {
        id: activeDraft?.id || `draft-${Date.now()}`,
        matterId: updatedMatter.id,
        matterTitle: updatedMatter.title,
        proceedingName: updatedMatter.proceedingName,
        court: updatedMatter.court,
        language: updatedMatter.language,
        templateId: selectedTemplate?.id,
        templateName: selectedTemplate?.name,
        formattingProfile,
        parts: paginated.resolvedParts,
        paginationManifest: paginated.paginationManifest,
        content: compiled.content,
        renderedFullText: fullText,
        approvalStatus: 'Working Draft',
        missingInformationChecklist: compiled.missingInformationChecklist,
        unverifiedAuthoritiesAlert: compiled.unverifiedAuthoritiesAlert,
        transitionalLawNote: compiled.transitionalLawNote,
        generationSource: 'Template Compiler (Offline)',
        version: (activeDraft?.version || 0) + 1,
        createdAt: activeDraft?.createdAt || now,
        updatedAt: now,
      };

      setDraftParts(paginated.resolvedParts);
      setPaginationManifest(paginated.paginationManifest);
      setActiveDraft(newDraft);
      if (!paginated.resolvedParts.some((p) => p.id === activePartId && p.enabled)) {
        const fallback = paginated.resolvedParts.find((p) => p.enabled);
        if (fallback) setActivePartId(fallback.id);
      }

      await onSaveDraft(newDraft);
      await onLogAudit(
        'Compiled Standardized High Court Compilation (Offline)',
        'Draft',
        `Compiled v${newDraft.version} (${paginated.paginationManifest.totalPages} A4 pages) for ${updatedMatter.title}`
      );
      setStudioNotice({
        type: 'success',
        message: `Standardized High Court compilation built (${paginated.paginationManifest.totalPages} A4 pages) with Standard & Elaborate Cause Titles, Affidavit, List of Documents, and dynamic Index.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to compile draft.';
      setStudioNotice({ type: 'error', message: msg });
    } finally {
      setIsRepaginating(false);
    }
  };

  const handleGenerateBriefWithAI = async () => {
    if (!isOnline) {
      setStudioNotice({
        type: 'warning',
        message:
          'You are currently offline. You can write or paste your Brief of the Case directly in the field below.',
      });
      return;
    }
    setIsGeneratingBriefAI(true);
    setStudioNotice(null);
    try {
      const res = await generateBriefOfCaseWithAI(matter, redactForCloud);
      setMatter((prev) => ({
        ...prev,
        briefOfCase: res.briefOfCase,
      }));
      await onLogAudit(
        redactForCloud ? 'Drafted Brief of the Case via AI (Redacted PII)' : 'Drafted Brief of the Case via AI',
        'Cloud AI',
        `${matter.title} (${matter.proceedingName})`
      );
      setStudioNotice({
        type: 'success',
        message:
          'Brief of the Case drafted for review. Check "Include Brief of the Case in Final Output" if you find it fit to appear in the final petition.',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to draft Brief of the Case via AI.';
      setStudioNotice({ type: 'error', message: msg });
    } finally {
      setIsGeneratingBriefAI(false);
    }
  };

  const handleExecuteCloudAIDraft = async () => {
    setShowCloudGuardModal(false);
    if (!isOnline) {
      setStudioNotice({
        type: 'warning',
        message: 'You are currently offline. Use "Compile Standardized Petition (Offline)" — no internet required.',
      });
      return;
    }

    if (isReadOnlyDraft) {
      setStudioNotice({
        type: 'warning',
        message: 'Existing chamber drafts are read-only for remote users. Click "Create New Draft from Existing Document" first.',
      });
      return;
    }
    setIsGeneratingAI(true);
    setStudioNotice(null);

    const syncedMatter = syncAnnexuresAndEventsIntoMatter(matter);
    const updatedMatter: CaseMatter = {
      ...syncedMatter,
      title: syncedMatter.title.trim() || `${syncedMatter.proceedingName} (${syncedMatter.caseNumber || 'Draft'})`,
      updatedAt: new Date().toISOString(),
    };
    setMatter(updatedMatter);
    if (!isProtectedMatter) {
      await onSaveCase(updatedMatter);
    }

    try {
      // Exact Uploaded Template Path: AI inspects template blocks, keeps basic format untouched,
      // and selectively picks & replaces ONLY blocks containing old-case matter!
      if (selectedTemplate?.docxBinaryBase64) {
        const readyTpl = await ensureTemplateWithBlueprint(selectedTemplate);
        const selectivePlan = await buildAISelectiveClonePlan(
          readyTpl,
          updatedMatter,
          settings,
          redactForCloud
        );

        const aiContent: StructuredDraftContent = {
          causeTitle: causeTitleSummaryPreview,
          synopsisAndDates: updatedMatter.relevantDates,
          briefOfCaseSection: updatedMatter.includeBriefOfCase
            ? updatedMatter.briefOfCase || ''
            : '',
          factsSection: updatedMatter.facts,
          groundsSection: updatedMatter.grounds,
          interimReliefSection: updatedMatter.interimRelief || '',
          prayerSection: updatedMatter.prayer,
          verificationAndAffidavit: '',
        };

        const compiled = await compileIntoDuplicatedTemplateDraft(
          readyTpl,
          updatedMatter,
          selectivePlan,
          {
            content: aiContent,
            approvalStatus: 'AI Assisted (Unapproved)',
            missingInformationChecklist: [],
            unverifiedAuthoritiesAlert: [],
            transitionalLawNote: '',
            generationSource: redactForCloud
              ? 'Cloud AI Assisted (Redacted)'
              : 'Cloud AI Assisted (Direct)',
          }
        );

        await onLogAudit(
          redactForCloud
            ? `AI Selective Content Pick in Exact ${compiled.docFormat} (Redacted PII)`
            : `AI Selective Content Pick in Exact ${compiled.docFormat}`,
          'Cloud AI',
          `Cloned "${compiled.readyTpl.name}" (Replaced ${compiled.stats.replacedCount}, Repeated ${compiled.stats.repeatedEmittedCount}, Deleted ${compiled.stats.deletedCount})`
        );
        setStudioNotice({
          type: 'warning',
          message: `AI kept your template's exact format untouched and selectively updated only case-matter slots in "${compiled.readyTpl.name}" (${compiled.docFormat}). Review slots or preview before approving.`,
        });
        return;
      }

      const cat = proceedings.find((c) => c.id === updatedMatter.proceedingCategoryId);
      const dataToSend = redactForCloud
        ? redactionPreview.redactedPayload
        : {
            caseNumber: updatedMatter.caseNumber,
            applicantDetails: updatedMatter.applicantDetails,
            respondentDetails: updatedMatter.respondentDetails,
            policeStationCrimeNo: updatedMatter.policeStationCrimeNo,
            relevantDates: updatedMatter.relevantDates,
            facts: updatedMatter.facts,
            grounds: updatedMatter.grounds,
            prayer: updatedMatter.prayer,
            annexuresText: updatedMatter.annexures
              .map((a) => `${a.label}: ${a.description} (${a.date || 'Date N/A'})`)
              .join('\n'),
          };

      const resp = await fetch('/api/ai/draft', {
        method: 'POST',
        headers: buildAiRequestHeaders(),
        body: JSON.stringify({
          draftingMode: updatedMatter.draftingMode || 'new_case',
          pendingAppConfig: updatedMatter.pendingAppConfig,
          proceedingCategory: cat?.name || 'Criminal Proceedings',
          proceedingName: updatedMatter.proceedingName,
          court: updatedMatter.court,
          language: updatedMatter.language,
          draftingStyle: updatedMatter.draftingStyle,
          statutoryRegime: updatedMatter.statutoryRegime,
          statutoryProvisions: updatedMatter.statutoryProvisions,
          templateInstructions: selectedTemplate
            ? `${selectedTemplate.documentStructure} | ${selectedTemplate.formattingInstructions}`
            : undefined,
          advocateInstructions: updatedMatter.advocateInstructions,
          ...dataToSend,
        }),
      });

      const json = await resp.json();
      if (!resp.ok) {
        throw new Error(json.error || 'Cloud AI service returned an error.');
      }

      const rawStructured: StructuredDraftContent = {
        causeTitle: json.draft.causeTitle || '',
        synopsisAndDates: json.draft.synopsisAndDates || '',
        briefOfCaseSection: updatedMatter.includeBriefOfCase
          ? updatedMatter.briefOfCase || ''
          : '',
        factsSection: json.draft.factsSection || '',
        groundsSection: json.draft.groundsSection || '',
        interimReliefSection: json.draft.interimReliefSection || '',
        prayerSection: json.draft.prayerSection || '',
        verificationAndAffidavit: json.draft.verificationAndAffidavit || '',
      };

      const restoredContent = redactForCloud
        ? restoreRedactedDraft(rawStructured, redactionPreview.tokenMap)
        : rawStructured;

      const baseParts =
        selectedTemplate?.parts && selectedTemplate.parts.length > 0
          ? selectedTemplate.parts
          : draftParts;

      const offlineBase = compileMultiPartDraftFromMatter(
        baseParts,
        updatedMatter,
        settings,
        selectedTemplate
      );

      // Keep Standardized Common Court Heading + Cause Title + AI-refined Facts/Grounds/Prayer inside Memo or Pending I.A.
      const aiBodySections = {
        briefOfCaseSection: restoredContent.briefOfCaseSection,
        factsSection: restoredContent.factsSection,
        groundsSection: restoredContent.groundsSection,
        interimReliefSection: restoredContent.interimReliefSection,
        prayerSection: restoredContent.prayerSection,
      };
      const memoHtmlWithAI =
        updatedMatter.draftingMode === 'pending_application'
          ? buildPendingApplicationHtml(updatedMatter, settings, aiBodySections)
          : buildMemoOfPetitionHtml(updatedMatter, settings, aiBodySections);

      const nextPartsRaw = offlineBase.compiledParts.map((part) => {
        if (part.role === 'memo') return { ...part, htmlContent: memoHtmlWithAI };
        if (part.role === 'chronology') return { ...part, htmlContent: buildChronologyHtml(updatedMatter) };
        if (part.role === 'affidavit') return { ...part, htmlContent: buildAffidavitHtml(updatedMatter, settings) };
        return part;
      });

      const paginated = await compileCompleteCaseFile(nextPartsRaw, updatedMatter, formattingProfile);
      const fullText = partsToFullText(paginated.resolvedParts);
      const now = new Date().toISOString();

      const aiDraft: LegalDraft = {
        id: activeDraft?.id || `draft-${Date.now()}`,
        matterId: updatedMatter.id,
        matterTitle: updatedMatter.title,
        proceedingName: updatedMatter.proceedingName,
        court: updatedMatter.court,
        language: updatedMatter.language,
        templateId: selectedTemplate?.id,
        templateName: selectedTemplate?.name,
        formattingProfile,
        parts: paginated.resolvedParts,
        paginationManifest: paginated.paginationManifest,
        content: restoredContent,
        renderedFullText: fullText,
        approvalStatus: 'AI Assisted (Unapproved)',
        missingInformationChecklist: json.draft.missingInformationChecklist || [],
        unverifiedAuthoritiesAlert: json.draft.unverifiedAuthoritiesAlert || [],
        transitionalLawNote: json.draft.transitionalLawNote || '',
        generationSource: redactForCloud
          ? 'Cloud AI Assisted (Redacted)'
          : 'Cloud AI Assisted (Direct)',
        version: (activeDraft?.version || 0) + 1,
        createdAt: activeDraft?.createdAt || now,
        updatedAt: now,
      };

      setDraftParts(paginated.resolvedParts);
      setPaginationManifest(paginated.paginationManifest);
      setActiveDraft(aiDraft);
      await onSaveDraft(aiDraft);
      await onLogAudit(
        redactForCloud ? 'Generated Cloud AI Draft (Redacted PII)' : 'Generated Cloud AI Draft',
        'Cloud AI',
        `Matter: ${updatedMatter.title} · Redacted tokens: ${
          redactForCloud ? redactionPreview.tokenMap.length : 0
        }`
      );
      setStudioNotice({
        type: 'warning',
        message:
          'AI-assisted High Court draft compiled under 13 Permanent Drafting Rules. Status is Unapproved — review each component and click Approve Draft before filing.',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cloud AI drafting failed.';
      setStudioNotice({
        type: 'error',
        message: `${msg} You may immediately use "Compile Standardized Petition (Offline)".`,
      });
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const handleSaveEditedDraft = async () => {
    if (isReadOnlyDraft) {
      setStudioNotice({
        type: 'warning',
        message: 'Existing chamber drafts cannot be modified by remote users. Use "Create New Draft from Existing Document" first.',
      });
      return;
    }
    setIsRepaginating(true);
    try {
      const syncedParts = syncCurrentEditorDomToParts();
      if (activeDraft?.clonedArchiveBase64) {
        const now = new Date().toISOString();
        const updatedMatter: CaseMatter = {
          ...matter,
          updatedAt: now,
        };
        if (!isProtectedMatter) {
          await onSaveCase(updatedMatter);
        }
        const nextDraft: LegalDraft = {
          ...activeDraft,
          parts: syncedParts,
          renderedFullText: partsToFullText(syncedParts),
          version: activeDraft.version + 1,
          updatedAt: now,
        };
        setDraftParts(syncedParts);
        setActiveDraft(nextDraft);
        await onSaveDraft(nextDraft);
        await onLogAudit(
          'Saved Cloned Draft Record',
          'Draft',
          `Saved v${nextDraft.version} of ${nextDraft.matterTitle}`
        );
        setStudioNotice({
          type: 'success',
          message: `Cloned draft v${nextDraft.version} saved to Chamber Vault.`,
        });
        return;
      }

      const paginated = await compileCompleteCaseFile(syncedParts, matter, formattingProfile);
      const fullText = partsToFullText(paginated.resolvedParts);
      if (!fullText.trim()) {
        setStudioNotice({
          type: 'warning',
          message: 'Compile or write draft content before saving.',
        });
        return;
      }

      const now = new Date().toISOString();
      const updatedMatter: CaseMatter = {
        ...matter,
        updatedAt: now,
      };
      if (!isProtectedMatter) {
        await onSaveCase(updatedMatter);
      }

      const baseContent = activeDraft?.content || {
        causeTitle: `${matter.court}\n${matter.proceedingName} ${matter.caseNumber}`,
        synopsisAndDates: matter.relevantDates,
        factsSection: matter.facts,
        groundsSection: matter.grounds,
        interimReliefSection: matter.interimRelief,
        prayerSection: matter.prayer,
        verificationAndAffidavit: '',
      };

      const nextDraft: LegalDraft = {
        id: activeDraft?.id || `draft-${Date.now()}`,
        matterId: updatedMatter.id,
        matterTitle: updatedMatter.title,
        proceedingName: updatedMatter.proceedingName,
        court: updatedMatter.court,
        language: updatedMatter.language,
        templateId: selectedTemplate?.id,
        templateName: selectedTemplate?.name,
        formattingProfile,
        parts: paginated.resolvedParts,
        paginationManifest: paginated.paginationManifest,
        content: baseContent,
        renderedFullText: fullText,
        approvalStatus: activeDraft?.approvalStatus || 'Working Draft',
        approvedBy: activeDraft?.approvedBy,
        approvedAt: activeDraft?.approvedAt,
        missingInformationChecklist: activeDraft?.missingInformationChecklist || [],
        unverifiedAuthoritiesAlert: activeDraft?.unverifiedAuthoritiesAlert || [],
        transitionalLawNote: activeDraft?.transitionalLawNote || '',
        generationSource: activeDraft?.generationSource || 'Manual Edit',
        version: (activeDraft?.version || 0) + 1,
        createdAt: activeDraft?.createdAt || now,
        updatedAt: now,
      };

      setDraftParts(paginated.resolvedParts);
      setPaginationManifest(paginated.paginationManifest);
      setActiveDraft(nextDraft);
      await onSaveDraft(nextDraft);
      await onLogAudit(
        'Saved Edited Compilation',
        'Draft',
        `Saved v${nextDraft.version} (${paginated.paginationManifest.totalPages} pages) of ${nextDraft.matterTitle}`
      );
      setStudioNotice({
        type: 'success',
        message: `Draft v${nextDraft.version} saved & paginated (${paginated.paginationManifest.totalPages} A4 pages).`,
      });
    } catch (err: unknown) {
      setStudioNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save edited draft.',
      });
    } finally {
      setIsRepaginating(false);
    }
  };

  const handleToggleAdvocateApproval = async () => {
    if (isReadOnlyDraft) {
      setStudioNotice({
        type: 'warning',
        message: 'Existing chamber drafts are read-only for remote users. Create a new draft copy to approve and edit.',
      });
      return;
    }
    const syncedParts = syncCurrentEditorDomToParts();
    const fullText = partsToFullText(syncedParts);
    if (!activeDraft && !fullText.trim()) return;

    const now = new Date().toISOString();
    const currentlyApproved = activeDraft?.approvalStatus === 'Advocate Approved';
    const nextStatus: DraftApprovalStatus = currentlyApproved
      ? 'Working Draft'
      : 'Advocate Approved';

    const updatedDraft: LegalDraft = {
      ...(activeDraft || {
        id: `draft-${Date.now()}`,
        matterId: matter.id,
        matterTitle: matter.title,
        proceedingName: matter.proceedingName,
        court: matter.court,
        language: matter.language,
        content: {
          causeTitle: '',
          synopsisAndDates: '',
          factsSection: matter.facts,
          groundsSection: matter.grounds,
          prayerSection: matter.prayer,
          verificationAndAffidavit: '',
        },
        missingInformationChecklist: [],
        unverifiedAuthoritiesAlert: [],
        transitionalLawNote: '',
        generationSource: 'Manual Edit',
        version: 1,
        createdAt: now,
      }),
      formattingProfile,
      parts: syncedParts,
      paginationManifest,
      renderedFullText: fullText,
      approvalStatus: nextStatus,
      approvedBy: nextStatus === 'Advocate Approved' ? settings.advocateName : undefined,
      approvedAt: nextStatus === 'Advocate Approved' ? now : undefined,
      updatedAt: now,
    };

    try {
      setActiveDraft(updatedDraft);
      await onSaveDraft(updatedDraft);
      await onLogAudit(
        nextStatus === 'Advocate Approved' ? 'Advocate Approved Draft' : 'Revoked Draft Approval',
        'Draft',
        `${updatedDraft.matterTitle} (v${updatedDraft.version})`
      );
      setStudioNotice({
        type: nextStatus === 'Advocate Approved' ? 'success' : 'warning',
        message:
          nextStatus === 'Advocate Approved'
            ? `Draft approved by ${settings.advocateName} and cleared for court-ready export.`
            : 'Approval removed; draft returned to Working Draft status.',
      });
    } catch (err: unknown) {
      setStudioNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to update approval status.',
      });
    }
  };

  const handleOpenPreviewModal = async () => {
    const syncedParts = syncCurrentEditorDomToParts();
    if (activeDraft?.clonedArchiveBase64) {
      const pdfBytes = await generatePdfFromDraft(activeDraft, formattingProfile, matter);
      if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
      const pdfBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      setPreviewPdfUrl(URL.createObjectURL(pdfBlob));
      setPreviewMode('complete');
      setPreviewSectionId(syncedParts[0]?.id || 'part-cloned-preview');
      setShowCourtPreview(true);
      return;
    }

    const paginated = await compileCompleteCaseFile(syncedParts, matter, formattingProfile);
    setDraftParts(paginated.resolvedParts);
    setPaginationManifest(paginated.paginationManifest);

    if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl);
    const pdfBlob = new Blob([new Uint8Array(paginated.pdfBytes)], { type: 'application/pdf' });
    setPreviewPdfUrl(URL.createObjectURL(pdfBlob));
    setPreviewSectionId(
      paginated.resolvedParts.find((p) => p.enabled)?.id || paginated.resolvedParts[0]?.id || 'part-index'
    );
    setShowCourtPreview(true);
  };

  const handleExportDocument = async (format: 'DOCX' | 'PDF') => {
    if (format === 'DOCX' && (selectedTemplateIsBinaryArchive || activeDraft?.clonedArchiveBase64)) {
      await handleExportClonedArchive();
      return;
    }

    const syncedParts = syncCurrentEditorDomToParts();
    const fullText = partsToFullText(syncedParts);
    if (!fullText.trim()) {
      setStudioNotice({
        type: 'warning',
        message: 'Please compile or enter content before exporting.',
      });
      return;
    }

    setIsExporting(true);
    try {
      const paginated = await compileCompleteCaseFile(syncedParts, matter, formattingProfile);
      setDraftParts(paginated.resolvedParts);
      setPaginationManifest(paginated.paginationManifest);

      const now = new Date().toISOString();
      const draftSnapshot: LegalDraft = {
        ...(activeDraft || {
          id: `draft-${Date.now()}`,
          matterId: matter.id,
          matterTitle: matter.title,
          proceedingName: matter.proceedingName,
          court: matter.court,
          language: matter.language,
          content: {
            causeTitle: '',
            synopsisAndDates: '',
            factsSection: matter.facts,
            groundsSection: matter.grounds,
            prayerSection: matter.prayer,
            verificationAndAffidavit: '',
          },
          approvalStatus: 'Working Draft',
          missingInformationChecklist: [],
          unverifiedAuthoritiesAlert: [],
          transitionalLawNote: '',
          generationSource: 'Manual Edit',
          version: 1,
          createdAt: now,
        }),
        parts: paginated.resolvedParts,
        paginationManifest: paginated.paginationManifest,
        renderedFullText: partsToFullText(paginated.resolvedParts),
        formattingProfile,
        updatedAt: now,
      };

      const safeTitle = matter.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
      const ext = format === 'DOCX' ? 'docx' : 'pdf';
      const fileName = `${safeTitle}_v${draftSnapshot.version}.${ext}`;
      const bytes =
        format === 'DOCX'
          ? await generateDocxFromDraft(draftSnapshot, selectedTemplate, matter, formattingProfile)
          : paginated.pdfBytes;

      const docRecord: GeneratedDocument = {
        id: `doc-${Date.now()}`,
        matterId: matter.id,
        matterTitle: matter.title,
        draftId: draftSnapshot.id,
        fileName,
        folderPath: slugifyFolder(matter.title),
        format,
        approvalStatus: draftSnapshot.approvalStatus,
        templateUsedName: selectedTemplate?.name,
        fileSizeBytes: bytes.byteLength,
        binaryBase64: arrayBufferToBase64(bytes.slice().buffer),
        textPreview: draftSnapshot.renderedFullText,
        htmlPreview: syncedParts[0]?.htmlContent,
        createdAt: now,
        lastAccessedAt: now,
      };

      await onSaveDocument(docRecord);
      await onLogAudit(
        `Generated Print-Ready ${format}`,
        'Document',
        `Saved ${fileName} (${paginated.paginationManifest.totalPages} A4 pages) to ${docRecord.folderPath}`
      );

      triggerDownloadBytes(
        bytes,
        fileName,
        format === 'DOCX'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf'
      );

      setStudioNotice({
        type: 'success',
        message: `${format} compiled (${paginated.paginationManifest.totalPages} A4 pages, dynamic Index & Annexures merged) and saved to ${docRecord.folderPath}`,
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleOpenCloneMapper = async () => {
    if (!selectedTemplate || !selectedTemplate.docxBinaryBase64) {
      setStudioNotice({
        type: 'warning',
        message: 'Select an uploaded .docx or .odt Master Template first to use exact archive cloning.',
      });
      return;
    }

    setIsExporting(true);
    try {
      const syncedMatter = syncAnnexuresAndEventsIntoMatter(matter);
      if (syncedMatter !== matter) {
        setMatter(syncedMatter);
      }
      const readyTpl = await ensureTemplateWithBlueprint(selectedTemplate);
      const isSchemaFresh = (selectedTemplate.blueprint?.schemaVersion || 1) >= CURRENT_BLUEPRINT_VERSION;
      const nextPlan =
        isSchemaFresh && activeDraft?.clonePlan && activeDraft.clonePlan.templateId === readyTpl.id
          ? activeDraft.clonePlan
          : buildTemplateClonePlan(readyTpl, syncedMatter, settings);
      setCloneModalTemplate(readyTpl);
      setClonePlan(nextPlan);
      setShowCloneMapper(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to inspect uploaded template.';
      setStudioNotice({ type: 'error', message: msg });
    } finally {
      setIsExporting(false);
    }
  };

  const handleResetClonePlan = () => {
    if (!cloneModalTemplate) return;
    setClonePlan(buildTemplateClonePlan(cloneModalTemplate, matter, settings));
  };

  const handleRunCloneAIFit = async (redact: boolean) => {
    if (!cloneModalTemplate) return;
    if (!isOnline) {
      setStudioNotice({
        type: 'warning',
        message: 'AI selective content picking requires internet connectivity. You can still edit slots manually or export offline.',
      });
      return;
    }
    setIsFittingCloneAI(true);
    try {
      const selectivePlan = await buildAISelectiveClonePlan(
        cloneModalTemplate,
        matter,
        settings,
        redact,
        activeDraft?.content
          ? {
              briefText: activeDraft.content.briefOfCaseSection ?? matter.briefOfCase ?? '',
              factsText: activeDraft.content.factsSection || matter.facts,
              groundsText: activeDraft.content.groundsSection || matter.grounds,
              interimReliefText:
                activeDraft.content.interimReliefSection || matter.interimRelief || '',
              prayerText: activeDraft.content.prayerSection || matter.prayer,
            }
          : undefined
      );
      setClonePlan(selectivePlan);
      await onLogAudit(
        redact
          ? 'AI Picked Needed Template Slots (PII Redacted)'
          : 'AI Picked Needed Template Slots',
        'Cloud AI',
        `${cloneModalTemplate.name} for ${matter.title}`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI selective picking failed.';
      setStudioNotice({ type: 'error', message: msg });
    } finally {
      setIsFittingCloneAI(false);
    }
  };

  const handleExportClonedArchive = async (
    overridePlan?: TemplateClonePlan,
    forceFreshFromMatter?: boolean,
    bypassValidationGate?: boolean
  ) => {
    const targetTpl =
      cloneModalTemplate ||
      selectedTemplate ||
      templates.find((t) => t.id === activeDraft?.templateId);

    // If user already has a compiled exact duplicate on activeDraft and hasn't asked to rebuild from scratch
    const isTplSchemaFresh =
      !targetTpl || (targetTpl.blueprint?.schemaVersion || 1) >= CURRENT_BLUEPRINT_VERSION;
    if (
      !overridePlan &&
      !forceFreshFromMatter &&
      isTplSchemaFresh &&
      activeDraft?.clonedArchiveBase64 &&
      (!targetTpl || activeDraft.templateId === targetTpl.id)
    ) {
      const cachedPlan = activeDraft.clonePlan || null;
      const gateReport = runPreExportValidation({
        matter,
        template: targetTpl || null,
        plan: cachedPlan,
        renderedText: activeDraft.renderedFullText,
        settings,
      });
      const ext = activeDraft.clonedArchiveFormat || 'docx';
      const docFormat = ext === 'odt' ? 'ODT' : 'DOCX';
      if (!bypassValidationGate && gateReport.blockingErrors.length > 0) {
        setDownloadAnyhowPrompt({
          report: gateReport,
          overridePlan,
          forceFreshFromMatter,
          readyTpl: targetTpl || null,
          effectivePlan: cachedPlan,
          docLabel: docFormat,
        });
        return;
      }

      setDownloadAnyhowPrompt(null);
      const bytes = base64ToUint8Array(activeDraft.clonedArchiveBase64);
      const mimeType =
        ext === 'odt'
          ? 'application/vnd.oasis.opendocument.text'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const fileName =
        activeDraft.clonedFileName ||
        `${(matter.title || 'Petition').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48)}_Cloned_v${activeDraft.version}.${ext}`;
      const now = new Date().toISOString();
      const docRecord: GeneratedDocument = {
        id: `doc-${Date.now()}`,
        matterId: matter.id,
        matterTitle: matter.title,
        draftId: activeDraft.id,
        fileName,
        folderPath: slugifyFolder(matter.title),
        format: docFormat,
        approvalStatus: activeDraft.approvalStatus,
        templateUsedName: activeDraft.templateName || targetTpl?.name,
        fileSizeBytes: bytes.byteLength,
        binaryBase64: activeDraft.clonedArchiveBase64,
        textPreview: activeDraft.renderedFullText,
        htmlPreview: activeDraft.parts[0]?.htmlContent,
        createdAt: now,
        lastAccessedAt: now,
      };
      await onSaveDocument(docRecord);
      await onLogAudit(
        `Exported Format-Exact Cloned ${docFormat}`,
        'Document',
        `${fileName} from "${docRecord.templateUsedName || 'Uploaded Sample'}"${bypassValidationGate && gateReport.blockingErrors.length > 0 ? ' (Downloaded Anyhow — Warnings Bypassed)' : ''}`
      );
      triggerDownloadBytes(bytes, fileName, mimeType);
      setStudioNotice({
        type: bypassValidationGate && gateReport.blockingErrors.length > 0 ? 'warning' : 'success',
        message: `Downloaded exact duplicated ${docFormat} ("${fileName}") and saved to ${docRecord.folderPath}`,
      });
      return;
    }

    if (!targetTpl || !targetTpl.docxBinaryBase64) return;

    setIsExporting(true);
    try {
      const syncedMatter = syncAnnexuresAndEventsIntoMatter(matter);
      const updatedMatter: CaseMatter = {
        ...syncedMatter,
        title: syncedMatter.title.trim() || `${syncedMatter.proceedingName} (${syncedMatter.caseNumber || 'Draft'})`,
        updatedAt: new Date().toISOString(),
      };
      if (syncedMatter !== matter) {
        setMatter(updatedMatter);
      }

      const readyTpl = await ensureTemplateWithBlueprint(targetTpl);
      const effectivePlan =
        overridePlan || buildTemplateClonePlan(readyTpl, updatedMatter, settings);
      const gateReport = runPreExportValidation({
        matter: updatedMatter,
        template: readyTpl,
        plan: effectivePlan,
        settings,
      });
      const docLabel = readyTpl.fileName.toLowerCase().endsWith('.odt') ? 'ODT' : 'DOCX';
      if (!bypassValidationGate && gateReport.blockingErrors.length > 0) {
        setDownloadAnyhowPrompt({
          report: gateReport,
          overridePlan: effectivePlan,
          forceFreshFromMatter,
          readyTpl,
          effectivePlan,
          docLabel,
        });
        return;
      }

      setDownloadAnyhowPrompt(null);

      const baseContent: StructuredDraftContent = activeDraft?.content || {
        causeTitle: '',
        synopsisAndDates: updatedMatter.relevantDates,
        factsSection: updatedMatter.facts,
        groundsSection: updatedMatter.grounds,
        interimReliefSection: updatedMatter.interimRelief,
        prayerSection: updatedMatter.prayer,
        verificationAndAffidavit: '',
      };

      const compiled = await compileIntoDuplicatedTemplateDraft(
        readyTpl,
        updatedMatter,
        effectivePlan,
        {
          content: baseContent,
          approvalStatus: activeDraft?.approvalStatus || 'Working Draft',
          missingInformationChecklist: activeDraft?.missingInformationChecklist || [],
          unverifiedAuthoritiesAlert: activeDraft?.unverifiedAuthoritiesAlert || [],
          transitionalLawNote: activeDraft?.transitionalLawNote || '',
          generationSource: activeDraft?.generationSource || 'Template Compiler (Offline)',
        }
      );

      const now = new Date().toISOString();
      const docRecord: GeneratedDocument = {
        id: `doc-${Date.now()}`,
        matterId: updatedMatter.id,
        matterTitle: updatedMatter.title,
        draftId: compiled.newDraft.id,
        fileName: compiled.clonedFileName,
        folderPath: slugifyFolder(updatedMatter.title),
        format: compiled.docFormat,
        approvalStatus: compiled.newDraft.approvalStatus,
        templateUsedName: compiled.readyTpl.name,
        fileSizeBytes: compiled.bytes.byteLength,
        binaryBase64: compiled.newDraft.clonedArchiveBase64!,
        textPreview: compiled.newDraft.renderedFullText,
        htmlPreview: compiled.previewHtml,
        createdAt: now,
        lastAccessedAt: now,
      };

      await onSaveDocument(docRecord);
      await onLogAudit(
        `Exported Format-Exact Cloned ${compiled.docFormat}`,
        'Document',
        `${compiled.clonedFileName} from "${compiled.readyTpl.name}" (Replaced: ${compiled.stats.replacedCount}, Repeated: ${compiled.stats.repeatedEmittedCount}, Deleted: ${compiled.stats.deletedCount})`
      );

      triggerDownloadBytes(compiled.bytes, compiled.clonedFileName, compiled.mimeType);
      setShowCloneMapper(false);
      setStudioNotice({
        type: 'success',
        message: `Cloned exact ${compiled.docFormat} copy of "${compiled.readyTpl.name}" (Replaced ${compiled.stats.replacedCount}, Repeated ${compiled.stats.repeatedEmittedCount}, Deleted ${compiled.stats.deletedCount}), updated preview, and saved to ${docRecord.folderPath}`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Template cloning failed.';
      setStudioNotice({ type: 'error', message: msg });
    } finally {
      setIsExporting(false);
    }
  };

  const handleInsertClause = (note: KnowledgeNote) => {
    setMatter((prev) => ({
      ...prev,
      grounds: prev.grounds.trim()
        ? `${prev.grounds.trim()}\n${note.content}`
        : note.content,
    }));
    setShowClausesDrawer(false);
    setStudioNotice({
      type: 'success',
      message: `Inserted "${note.title}" (${note.verificationStatus}) into Grounds field.`,
    });
  };

  const updateMarginMm = (side: 'top' | 'bottom' | 'left' | 'right', rawMm: string) => {
    const mm = Number(rawMm);
    if (Number.isNaN(mm)) return;
    const clampedMm = Math.min(75, Math.max(10, mm));
    const inches = Math.round((clampedMm / 25.4) * 100) / 100;
    setFormattingProfile((p) => ({
      ...p,
      margins: { ...p.margins, [side]: inches },
    }));
  };

  const enabledParts = draftParts.filter((p) => p.enabled);
  const previewSectionsToRender =
    previewMode === 'section'
      ? enabledParts.filter((p) => p.id === previewSectionId)
      : enabledParts;

  return (
    <div className="space-y-6">
      {/* Studio Top Bar: Matter Selector & Rules */}
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
            Active Matter Record:
          </label>
          <select
            value={cases.some((c) => c.id === matter.id) ? matter.id : '__NEW__'}
            onChange={(e) => handleSelectExistingMatter(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 max-w-md w-full focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
          >
            <option value="__NEW__">+ New Matter / Unsaved Brief</option>
            {cases.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title} ({c.proceedingName})
              </option>
            ))}
          </select>
          {matter.isSample && (
            <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300 whitespace-nowrap">
              Sample Test Matter
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowRulesModal(true)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Shield className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
            13 AI Drafting Rules
          </button>
          <button
            type="button"
            onClick={() => setShowClausesDrawer(true)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5 text-[#0A1628] dark:text-[#D4AE5D]" />
            Insert KB Grounds
          </button>
          <button
            type="button"
            onClick={handleSaveCaseRecord}
            className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            Save Case Record
          </button>
        </div>
      </div>

      {isReadOnlyDraft && activeDraft && (
        <div className="px-4 py-3.5 rounded-xl border bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/50 text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">
                Existing Chamber Draft — Read-Only for Remote Users
              </div>
              <div className="text-amber-900/90 dark:text-amber-200/80 mt-0.5">
                You may view and export this existing filing, or create an independent editable draft copy in New Drafts without altering the original.
              </div>
            </div>
          </div>
          {onCopyDraft && (
            <button
              type="button"
              disabled={isCopyingDraft}
              onClick={async () => {
                setIsCopyingDraft(true);
                try {
                  await onCopyDraft(activeDraft.id);
                } finally {
                  setIsCopyingDraft(false);
                }
              }}
              className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-60"
            >
              <CopyPlus className="w-3.5 h-3.5" />
              {isCopyingDraft ? 'Creating Copy...' : 'Create New Draft from Existing Document'}
            </button>
          )}
        </div>
      )}

      {studioNotice && (
        <div
          className={`px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-4 ${
            studioNotice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
              : studioNotice.type === 'warning'
                ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200'
                : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800/50 text-red-900 dark:text-red-200'
          }`}
        >
          <span>{studioNotice.message}</span>
          <button
            type="button"
            onClick={() => setStudioNotice(null)}
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Drafting Mode Switcher & Workspace Sub-Tabs */}
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-3.5 space-y-3 transition-colors">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* 3-Way Document Mode Switcher */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1 uppercase tracking-wide">
              Document Type:
            </span>
            {(
              [
                { id: 'new_case', label: 'New Case / Main Petition' },
                { id: 'pending_application', label: 'Additional Application (I.A.) in Pending Case' },
                { id: 'standalone_affidavit', label: 'Standalone Affidavit' },
              ] as const
            ).map((mOpt) => (
              <button
                key={mOpt.id}
                type="button"
                onClick={() => handleSwitchDraftingMode(mOpt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  currentMode === mOpt.id
                    ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                    : 'bg-slate-50 dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926]'
                }`}
              >
                {mOpt.label}
              </button>
            ))}
          </div>

          {/* 2-Way Workspace Sub-Tabs: Studio vs Rough Facts & Grounds Lab */}
          <div className="flex items-center gap-1.5 shrink-0 bg-slate-100 dark:bg-[#0B0E14] p-1 rounded-lg border border-slate-200 dark:border-[#1E2533]">
            <button
              type="button"
              onClick={() => setWorkspaceView('studio')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                workspaceView === 'studio'
                  ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-xs font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
              }`}
            >
              Case Setup &amp; Final Compilation
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceView('rough')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 ${
                workspaceView === 'rough'
                  ? 'bg-[#B4882E] dark:bg-[#C59B43] text-white dark:text-black shadow-xs font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:text-[#0A1628] dark:hover:text-slate-100'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Rough Facts &amp; Grounds Lab</span>
              <span
                className={`text-[10px] font-mono-tabular px-1.5 py-0.2 rounded ${
                  workspaceView === 'rough'
                    ? 'bg-white/20 dark:bg-black/20 text-white dark:text-black'
                    : 'bg-slate-200 dark:bg-[#131926] text-slate-700 dark:text-slate-300'
                }`}
              >
                {(matter.roughFacts || []).length}F / {(matter.roughGrounds || []).length}G
              </span>
            </button>
          </div>
        </div>

        {/* Optional Quick Import from Saved Pending Case when in I.A. or Standalone Affidavit mode */}
        {(currentMode === 'pending_application' || currentMode === 'standalone_affidavit') &&
          cases.filter((c) => c.id !== matter.id).length > 0 && (
            <div className="pt-2.5 border-t border-slate-100 dark:border-[#1E2533] flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-medium text-[#0A1628] dark:text-slate-200">
                Import Court, Case No. &amp; Parties from Pending Main Case:
              </span>
              <select
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    handleImportPartiesFromSavedCase(e.target.value);
                    e.target.value = '';
                  }
                }}
                className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-slate-50 dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 max-w-sm"
              >
                <option value="">-- Copy Cause Title &amp; Case No. from Saved Case --</option>
                {cases
                  .filter((c) => c.id !== matter.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.caseNumber ? `[${c.caseNumber}] ` : ''}
                      {c.title}
                    </option>
                  ))}
              </select>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                (Copies details into this {currentMode === 'pending_application' ? 'I.A.' : 'Affidavit'} without overwriting the original case.)
              </span>
            </div>
          )}
      </div>

      {workspaceView === 'rough' ? (
        <RoughLabView
          matter={matter}
          isOnline={isOnline}
          redactDefault={settings.redactBeforeCloudAI}
          onUpdateMatter={(updater) => setMatter((prev) => updater(prev))}
          onApplyToFinal={handleApplyRoughToFinal}
          onSaveCaseRecord={handleSaveCaseRecord}
          onLogAudit={onLogAudit}
        />
      ) : (
      /* Main Two-Column Studio Workspace */
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left 6 Columns: Case Particulars, Multi-Party Builder, Optional Chronology, Content & Annexures */}
        <div className="xl:col-span-6 space-y-5">
          {/* Card 1: Jurisdiction, Proceeding & Master Format */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4 transition-colors">
            <div className="border-b border-slate-100 dark:border-[#1E2533] pb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                {currentMode === 'pending_application'
                  ? '1. Pending Case Heading & I.A. Particulars'
                  : currentMode === 'standalone_affidavit'
                    ? '1. Affidavit Title, Heading & Deponent Selection'
                    : '1. Court Heading, Proceeding & Format'}
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">Consistent Across Compilation</span>
            </div>

            {currentMode === 'pending_application' && (
              <div className="p-3.5 rounded-lg bg-[#0A1628]/[0.03] dark:bg-[#0B0E14] border border-[#0A1628]/15 dark:border-[#1E2533] space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      I.A. Number &amp; Year
                    </label>
                    <input
                      type="text"
                      value={matter.pendingAppConfig?.iaNumber || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          pendingAppConfig: {
                            ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                            iaNumber: e.target.value,
                          },
                        }))
                      }
                      placeholder="e.g., I.A. No. 4512 / 2026"
                      className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-md"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Application Type Preset
                    </label>
                    <select
                      value={
                        IA_TITLE_PRESETS.includes(matter.pendingAppConfig?.applicationTitle || '')
                          ? matter.pendingAppConfig?.applicationTitle
                          : '__CUSTOM__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__CUSTOM__') {
                          setMatter((prev) => ({
                            ...prev,
                            pendingAppConfig: {
                              ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                              applicationTitle: e.target.value,
                            },
                          }));
                        }
                      }}
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded-md"
                    >
                      {IA_TITLE_PRESETS.map((preset) => (
                        <option key={preset} value={preset}>
                          {preset}
                        </option>
                      ))}
                      <option value="__CUSTOM__">Custom Application Heading...</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Application Heading (Printed Centered Above Body)
                    </label>
                    <input
                      type="text"
                      value={matter.pendingAppConfig?.applicationTitle || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          pendingAppConfig: {
                            ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                            applicationTitle: e.target.value,
                          },
                        }))
                      }
                      placeholder="APPLICATION FOR URGENT HEARING"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Filing Provision (Under Section / Rule)
                    </label>
                    <input
                      type="text"
                      value={matter.pendingAppConfig?.applicationProvision || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          pendingAppConfig: {
                            ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                            applicationProvision: e.target.value,
                          },
                        }))
                      }
                      placeholder="e.g., UNDER SECTION 151 OF CPC, 1908"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-md"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-medium text-slate-700 dark:text-slate-300">Filed On Behalf Of:</span>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="radio"
                        name="iaApplicantSide"
                        checked={(matter.pendingAppConfig?.applicantOnSide || 'petitioner') === 'petitioner'}
                        onChange={() =>
                          setMatter((prev) => ({
                            ...prev,
                            pendingAppConfig: {
                              ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                              applicantOnSide: 'petitioner',
                            },
                          }))
                        }
                      />
                      <span>Petitioner / Appellant / Applicant</span>
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="radio"
                        name="iaApplicantSide"
                        checked={matter.pendingAppConfig?.applicantOnSide === 'respondent'}
                        onChange={() =>
                          setMatter((prev) => ({
                            ...prev,
                            pendingAppConfig: {
                              ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                              applicantOnSide: 'respondent',
                            },
                          }))
                        }
                      />
                      <span>Respondent / Non-Applicant</span>
                    </label>
                  </div>

                  <label className="flex items-center gap-1.5 text-xs font-medium text-[#0A1628] dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={matter.pendingAppConfig?.includeIndex !== false}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setMatter((prev) => ({
                          ...prev,
                          pendingAppConfig: {
                            ...(prev.pendingAppConfig || defaultPendingAppConfig()),
                            includeIndex: checked,
                          },
                        }));
                        setDraftParts((prev) =>
                          prev.map((p) => (p.role === 'index' ? { ...p, enabled: checked } : p))
                        );
                      }}
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Include Front Index Sheet
                  </label>
                </div>
              </div>
            )}

            {currentMode === 'standalone_affidavit' && (
              <div className="p-3.5 rounded-lg bg-[#0A1628]/[0.03] dark:bg-[#0B0E14] border border-[#0A1628]/15 dark:border-[#1E2533] space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Affidavit Type Preset
                    </label>
                    <select
                      value={
                        AFFIDAVIT_TITLE_PRESETS.includes(
                          matter.standaloneAffidavitConfig?.affidavitTitle || ''
                        )
                          ? matter.standaloneAffidavitConfig?.affidavitTitle
                          : '__CUSTOM__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__CUSTOM__') {
                          setMatter((prev) => ({
                            ...prev,
                            standaloneAffidavitConfig: {
                              ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                              affidavitTitle: e.target.value,
                            },
                          }));
                        }
                      }}
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded-md"
                    >
                      {AFFIDAVIT_TITLE_PRESETS.map((preset) => (
                        <option key={preset} value={preset}>
                          {preset}
                        </option>
                      ))}
                      <option value="__CUSTOM__">Custom Affidavit Heading...</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Printed Affidavit Heading
                    </label>
                    <input
                      type="text"
                      value={matter.standaloneAffidavitConfig?.affidavitTitle || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          standaloneAffidavitConfig: {
                            ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                            affidavitTitle: e.target.value,
                          },
                        }))
                      }
                      placeholder="AFFIDAVIT"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-md"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs font-medium text-[#0A1628] dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={matter.standaloneAffidavitConfig?.includeCourtHeading !== false}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          standaloneAffidavitConfig: {
                            ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                            includeCourtHeading: e.target.checked,
                          },
                        }))
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Include Court Heading &amp; Standard Cause Title (uncheck for Stamp-Paper / Non-Court Affidavit)
                  </label>
                </div>

                <div className="pt-2 border-t border-slate-200 dark:border-[#1E2533] space-y-2.5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Deponent Source
                      </label>
                      <select
                        value={matter.standaloneAffidavitConfig?.deponentSide || 'petitioner'}
                        onChange={(e) =>
                          setMatter((prev) => ({
                            ...prev,
                            standaloneAffidavitConfig: {
                              ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                              deponentSide: e.target.value as 'petitioner' | 'respondent' | 'custom',
                              deponentIndex: 0,
                            },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded-md"
                      >
                        <option value="petitioner">From Petitioner / Applicant Side</option>
                        <option value="respondent">From Respondent / Non-Applicant Side</option>
                        <option value="custom">Custom Independent Deponent (Pairokar / Witness / Third Party)</option>
                      </select>
                    </div>

                    {(matter.standaloneAffidavitConfig?.deponentSide || 'petitioner') !== 'custom' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Select Party Member as Deponent
                        </label>
                        <select
                          value={matter.standaloneAffidavitConfig?.deponentIndex || 0}
                          onChange={(e) =>
                            setMatter((prev) => ({
                              ...prev,
                              standaloneAffidavitConfig: {
                                ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                                deponentIndex: Number(e.target.value),
                              },
                            }))
                          }
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded-md"
                        >
                          {(matter.standaloneAffidavitConfig?.deponentSide === 'respondent'
                            ? matter.respondents || []
                            : matter.petitioners || []
                          ).map((m, idx) => (
                            <option key={m.id} value={idx}>
                              #{idx + 1}: {m.name.trim() || '(Unnamed Party)'}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {matter.standaloneAffidavitConfig?.deponentSide === 'custom' && (
                    <div className="p-3 bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-lg space-y-2">
                      <div className="text-[11px] font-semibold text-[#0A1628] dark:text-slate-200">
                        Custom Deponent Details (S/o / D/o / W/o, Age, Occupation, Address)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          value={matter.standaloneAffidavitConfig.customDeponent?.name || ''}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    name: e.target.value,
                                  },
                                },
                              };
                            })
                          }
                          placeholder="Deponent Full Name"
                          className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                        <select
                          value={matter.standaloneAffidavitConfig.customDeponent?.relationType || 'S/o'}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    relationType: e.target.value as PartyMember['relationType'],
                                  },
                                },
                              };
                            })
                          }
                          className="sm:col-span-2 px-2 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                        >
                          <option value="S/o">S/o</option>
                          <option value="D/o">D/o</option>
                          <option value="W/o">W/o</option>
                          <option value="C/o">C/o</option>
                        </select>
                        <input
                          type="text"
                          value={matter.standaloneAffidavitConfig.customDeponent?.relationName || ''}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    relationName: e.target.value,
                                  },
                                },
                              };
                            })
                          }
                          placeholder="Father's / Husband's Name"
                          className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          value={matter.standaloneAffidavitConfig.customDeponent?.age || ''}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    age: e.target.value,
                                  },
                                },
                              };
                            })
                          }
                          placeholder="Age (yrs)"
                          className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                        <input
                          type="text"
                          value={matter.standaloneAffidavitConfig.customDeponent?.occupation || ''}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    occupation: e.target.value,
                                  },
                                },
                              };
                            })
                          }
                          placeholder="Occupation"
                          className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                        <input
                          type="text"
                          value={matter.standaloneAffidavitConfig.customDeponent?.address || ''}
                          onChange={(e) =>
                            setMatter((prev) => {
                              const cfg = prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig();
                              return {
                                ...prev,
                                standaloneAffidavitConfig: {
                                  ...cfg,
                                  customDeponent: {
                                    ...(cfg.customDeponent || { id: 'dep-custom', name: '' }),
                                    address: e.target.value,
                                  },
                                },
                              };
                            })
                          }
                          placeholder="Complete Residential Address"
                          className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Matter Title (For Local Folder &amp; Case File)
              </label>
              <input
                type="text"
                value={matter.title}
                onChange={(e) => setMatter((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="e.g., Shalom Benjamin & Anr. vs. State of M.P."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Proceeding Type
                </label>
                <select
                  value={matter.proceedingTypeId}
                  onChange={(e) => handleProceedingChange(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  {proceedings.map((cat) => (
                    <optgroup key={cat.id} label={cat.name}>
                      {cat.items.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  High Court Bench / Subordinate Court
                </label>
                <select
                  value={matter.court}
                  onChange={(e) => setMatter((prev) => ({ ...prev, court: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  {MADHYA_PRADESH_COURTS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Case Number &amp; Year
                </label>
                <input
                  type="text"
                  value={matter.caseNumber}
                  onChange={(e) => setMatter((prev) => ({ ...prev, caseNumber: e.target.value }))}
                  placeholder="e.g., W.P. No. ____ / 2026"
                  className="w-full px-3 py-2 text-sm font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Language
                </label>
                <select
                  value={matter.language}
                  onChange={(e) =>
                    setMatter((prev) => ({ ...prev, language: e.target.value as DraftLanguage }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  <option value="English">English</option>
                  <option value="Hindi">Hindi (हिन्दी)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Drafting Style
                </label>
                <select
                  value={matter.draftingStyle}
                  onChange={(e) =>
                    setMatter((prev) => ({
                      ...prev,
                      draftingStyle: e.target.value as DraftingStyle,
                    }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  {DRAFTING_STYLES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Crime No. &amp; Police Station (Criminal Matters)
                </label>
                <input
                  type="text"
                  value={matter.policeStationCrimeNo}
                  onChange={(e) =>
                    setMatter((prev) => ({ ...prev, policeStationCrimeNo: e.target.value }))
                  }
                  placeholder="e.g., P.S. Madan Mahal, Jabalpur — Crime No. 112/2026"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Saved Chamber Format (Optional)
                </label>
                <select
                  value={matter.selectedTemplateId || ''}
                  onChange={(e) => handleSelectMasterTemplate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  <option value="">
                    Standardized MP High Court Compilation (A4 Default)
                  </option>
                  {matchingTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} ({tpl.language}{tpl.docxBinaryBase64 ? (tpl.fileName.toLowerCase().endsWith('.odt') ? ' · Exact ODT Duplicate' : ' · Exact DOCX Duplicate') : ''})
                    </option>
                  ))}
                  {otherTemplates.length > 0 && (
                    <optgroup label="All Other Saved Chamber Formats">
                      {otherTemplates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} ({tpl.proceedingName} · {tpl.language}{tpl.docxBinaryBase64 ? (tpl.fileName.toLowerCase().endsWith('.odt') ? ' · Exact ODT Duplicate' : ' · Exact DOCX Duplicate') : ''})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
            </div>

            {selectedTemplateIsBinaryArchive && selectedTemplate && (
              <div className="p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-emerald-950 dark:text-emerald-200">
                  <span className="font-semibold">Duplicated Sample Format Active:</span>{' '}
                  Drafting &amp; Exporting makes a duplicate copy of{' '}
                  <span className="font-mono-tabular font-medium">{selectedTemplate.fileName}</span>{' '}
                  and updates only the case content inside that exact file.
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={handleOpenCloneMapper}
                    className="px-3 py-1.5 text-xs font-medium bg-white dark:bg-[#0D1119] border border-emerald-400 dark:border-emerald-700/60 text-emerald-900 dark:text-emerald-300 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/50 whitespace-nowrap transition-colors"
                  >
                    Review &amp; Fit Slots
                  </button>
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => handleExportClonedArchive(undefined, true)}
                    className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1 whitespace-nowrap transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Re-Clone &amp; Download {selectedTemplate.fileName.toLowerCase().endsWith('.odt') ? '.ODT' : '.DOCX'}
                  </button>
                </div>
              </div>
            )}

            {templateCompatibility && !templateCompatibility.compatible && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/50 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Proceeding / Template Mismatch Warning:</span>{' '}
                  {templateCompatibility.reason} You may switch templates or still download anyhow if intended.
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Statutory Regime
                </label>
                <select
                  value={matter.statutoryRegime}
                  onChange={(e) =>
                    setMatter((prev) => ({
                      ...prev,
                      statutoryRegime: e.target.value as StatutoryRegime,
                    }))
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                >
                  {STATUTORY_REGIMES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Applicable Statutory Provisions / Articles
                </label>
                <input
                  type="text"
                  value={matter.statutoryProvisions}
                  onChange={(e) =>
                    setMatter((prev) => ({ ...prev, statutoryProvisions: e.target.value }))
                  }
                  placeholder="e.g., Article 226 of Constitution / Sec. 483 BNSS"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                />
              </div>
            </div>
          </section>

          {/* Card 2: Multi-Party Builder (Hidden in Standalone Affidavit mode when Court Heading is disabled) */}
          {(currentMode !== 'standalone_affidavit' ||
            matter.standaloneAffidavitConfig?.includeCourtHeading !== false) && (
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4 transition-colors">
            <div className="border-b border-slate-100 dark:border-[#1E2533] pb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  2. Cause Title &amp; Complete Party Particulars
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular mt-0.5">
                  Standard Cause Title: {causeTitleSummaryPreview}
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <select
                  value={matter.partySideLabelPetitioner || inferSideLabels(matter).petitionerSingular}
                  onChange={(e) =>
                    setMatter((prev) => ({
                      ...prev,
                      partySideLabelPetitioner: e.target.value as PartySidePetitionerLabel,
                    }))
                  }
                  className="px-2 py-1 border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 text-xs"
                  title="Side 1 Label"
                >
                  <option value="PETITIONER">PETITIONER(S)</option>
                  <option value="APPLICANT">APPLICANT(S)</option>
                  <option value="APPELLANT">APPELLANT(S)</option>
                  <option value="REVISIONIST">REVISIONIST(S)</option>
                </select>
                <span className="text-slate-400 dark:text-slate-500">vs.</span>
                <select
                  value={matter.partySideLabelRespondent || inferSideLabels(matter).respondentSingular}
                  onChange={(e) =>
                    setMatter((prev) => ({
                      ...prev,
                      partySideLabelRespondent: e.target.value as PartySideRespondentLabel,
                    }))
                  }
                  className="px-2 py-1 border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 text-xs"
                  title="Side 2 Label"
                >
                  <option value="RESPONDENT">RESPONDENT(S)</option>
                  <option value="NON-APPLICANT">NON-APPLICANT(S)</option>
                </select>
              </div>
            </div>

            {/* Petitioners / Applicants List */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                  Petitioner / Applicant Side ({(matter.petitioners || []).length})
                </span>
                <button
                  type="button"
                  onClick={() => handleAddParty('petitioner')}
                  className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Petitioner
                </button>
              </div>

              {(matter.petitioners || []).map((pet, idx) => (
                <div
                  key={pet.id}
                  className="p-3 border border-slate-200 dark:border-[#1E2533] rounded-lg bg-slate-50/50 dark:bg-[#0B0E14] space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Petitioner No. {idx + 1}
                    </span>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(pet.isInstitutional)}
                          onChange={(e) => {
                            const next = (matter.petitioners || []).map((p) =>
                              p.id === pet.id ? { ...p, isInstitutional: e.target.checked } : p
                            );
                            updatePetitioners(next);
                          }}
                          className="rounded border-slate-300 dark:border-[#232B3A]"
                        />
                        Entity / Institution
                      </label>
                      {(matter.petitioners || []).length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveParty('petitioner', pet.id)}
                          className="text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                          title="Remove Petitioner"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={pet.name}
                      onChange={(e) => {
                        const next = (matter.petitioners || []).map((p) =>
                          p.id === pet.id ? { ...p, name: e.target.value } : p
                        );
                        updatePetitioners(next);
                      }}
                      placeholder="Full Legal Name"
                      className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                    />
                    {pet.isInstitutional ? (
                      <input
                        type="text"
                        value={pet.designation || ''}
                        onChange={(e) => {
                          const next = (matter.petitioners || []).map((p) =>
                            p.id === pet.id ? { ...p, designation: e.target.value } : p
                          );
                          updatePetitioners(next);
                        }}
                        placeholder="Through Authorized Officer / Director"
                        className="sm:col-span-7 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                    ) : (
                      <>
                        <select
                          value={pet.relationType || 'S/o'}
                          onChange={(e) => {
                            const next = (matter.petitioners || []).map((p) =>
                              p.id === pet.id
                                ? { ...p, relationType: e.target.value as PartyMember['relationType'] }
                                : p
                            );
                            updatePetitioners(next);
                          }}
                          className="sm:col-span-2 px-2 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded"
                        >
                          <option value="S/o">S/o</option>
                          <option value="D/o">D/o</option>
                          <option value="W/o">W/o</option>
                          <option value="C/o">C/o</option>
                        </select>
                        <input
                          type="text"
                          value={pet.relationName || ''}
                          onChange={(e) => {
                            const next = (matter.petitioners || []).map((p) =>
                              p.id === pet.id ? { ...p, relationName: e.target.value } : p
                            );
                            updatePetitioners(next);
                          }}
                          placeholder="Father's / Husband's Name"
                          className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                      </>
                    )}
                  </div>

                  {!pet.isInstitutional && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input
                        type="text"
                        value={pet.age || ''}
                        onChange={(e) => {
                          const next = (matter.petitioners || []).map((p) =>
                            p.id === pet.id ? { ...p, age: e.target.value } : p
                          );
                          updatePetitioners(next);
                        }}
                        placeholder="Age (yrs)"
                        className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                      <input
                        type="text"
                        value={pet.occupation || ''}
                        onChange={(e) => {
                          const next = (matter.petitioners || []).map((p) =>
                            p.id === pet.id ? { ...p, occupation: e.target.value } : p
                          );
                          updatePetitioners(next);
                        }}
                        placeholder="Occupation"
                        className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                      <input
                        type="text"
                        value={pet.custodyOrStatus || ''}
                        onChange={(e) => {
                          const next = (matter.petitioners || []).map((p) =>
                            p.id === pet.id ? { ...p, custodyOrStatus: e.target.value } : p
                          );
                          updatePetitioners(next);
                        }}
                        placeholder="Custody / Status (if Bail)"
                        className="sm:col-span-5 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                    </div>
                  )}

                  <input
                    type="text"
                    value={pet.address || ''}
                    onChange={(e) => {
                      const next = (matter.petitioners || []).map((p) =>
                        p.id === pet.id ? { ...p, address: e.target.value } : p
                      );
                      updatePetitioners(next);
                    }}
                    placeholder="Complete Residential / Office Address"
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                  />
                </div>
              ))}
            </div>

            {/* Respondents / Non-Applicants List */}
            <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-[#1E2533]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                  Respondent / Non-Applicant Side ({(matter.respondents || []).length})
                </span>
                <button
                  type="button"
                  onClick={() => handleAddParty('respondent')}
                  className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Respondent
                </button>
              </div>

              {(matter.respondents || []).map((resp, idx) => (
                <div
                  key={resp.id}
                  className="p-3 border border-slate-200 dark:border-[#1E2533] rounded-lg bg-slate-50/50 dark:bg-[#0B0E14] space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Respondent No. {idx + 1}
                    </span>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(resp.isInstitutional)}
                          onChange={(e) => {
                            const next = (matter.respondents || []).map((r) =>
                              r.id === resp.id ? { ...r, isInstitutional: e.target.checked } : r
                            );
                            updateRespondents(next);
                          }}
                          className="rounded border-slate-300 dark:border-[#232B3A]"
                        />
                        Govt. / Institutional Party
                      </label>
                      {(matter.respondents || []).length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveParty('respondent', resp.id)}
                          className="text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                          title="Remove Respondent"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={resp.name}
                      onChange={(e) => {
                        const next = (matter.respondents || []).map((r) =>
                          r.id === resp.id ? { ...r, name: e.target.value } : r
                        );
                        updateRespondents(next);
                      }}
                      placeholder="State / Authority / Individual Name"
                      className="sm:col-span-6 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                    />
                    {resp.isInstitutional ? (
                      <input
                        type="text"
                        value={resp.designation || ''}
                        onChange={(e) => {
                          const next = (matter.respondents || []).map((r) =>
                            r.id === resp.id ? { ...r, designation: e.target.value } : r
                          );
                          updateRespondents(next);
                        }}
                        placeholder="Through Designation (e.g., Principal Secretary, Home)"
                        className="sm:col-span-6 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                    ) : (
                      <input
                        type="text"
                        value={resp.relationName || ''}
                        onChange={(e) => {
                          const next = (matter.respondents || []).map((r) =>
                            r.id === resp.id ? { ...r, relationName: e.target.value } : r
                          );
                          updateRespondents(next);
                        }}
                        placeholder="S/o or W/o (if known)"
                        className="sm:col-span-6 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                    )}
                  </div>

                  {!resp.isInstitutional && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={resp.age || ''}
                        onChange={(e) => {
                          const next = (matter.respondents || []).map((r) =>
                            r.id === resp.id ? { ...r, age: e.target.value } : r
                          );
                          updateRespondents(next);
                        }}
                        placeholder="Age (where applicable)"
                        className="px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                      <input
                        type="text"
                        value={resp.occupation || ''}
                        onChange={(e) => {
                          const next = (matter.respondents || []).map((r) =>
                            r.id === resp.id ? { ...r, occupation: e.target.value } : r
                          );
                          updateRespondents(next);
                        }}
                        placeholder="Occupation (where applicable)"
                        className="px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                      />
                    </div>
                  )}

                  <input
                    type="text"
                    value={resp.address || ''}
                    onChange={(e) => {
                      const next = (matter.respondents || []).map((r) =>
                        r.id === resp.id ? { ...r, address: e.target.value } : r
                      );
                      updateRespondents(next);
                    }}
                    placeholder="Official / Institutional / Residential Address"
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                  />
                </div>
              ))}
            </div>
          </section>
          )}

          {/* Card 3: Optional Chronology of Events (Only for New Case / Petition mode) */}
          {currentMode === 'new_case' && (
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3 transition-colors">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  3. Chronology of Events (Optional Section)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Omit for Bail applications or enable for Writ Petitions / Quashing / Revisions.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#0A1628] dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(matter.includeChronology)}
                  onChange={(e) => handleToggleChronologyEnabled(e.target.checked)}
                  className="rounded border-slate-300 dark:border-[#232B3A]"
                />
                Include Chronology in Compilation
              </label>
            </div>

            {matter.includeChronology && (
              <div className="pt-3 border-t border-slate-100 dark:border-[#1E2533] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleSortChronology}
                      className="text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-[#0A1628] dark:hover:text-slate-100 underline"
                    >
                      Sort Earliest Date First
                    </button>
                    <button
                      type="button"
                      onClick={handleSyncFromFacts}
                      className="text-xs font-medium text-[#9A7020] dark:text-[#D4AE5D] hover:underline"
                    >
                      Sync Dates &amp; Annexures from Facts
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      updateChronologyList([
                        ...(matter.chronologyEvents || []),
                        { id: `ev-${Date.now()}`, date: '', particulars: '' },
                      ])
                    }
                    className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Event Row
                  </button>
                </div>

                {(matter.chronologyEvents || []).length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No chronological events added yet. Click &ldquo;Add Event Row&rdquo; to enter dates and factual events.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {(matter.chronologyEvents || []).map((ev) => (
                      <div key={ev.id} className="flex items-start gap-2">
                        <input
                          type="text"
                          value={ev.date}
                          onChange={(e) => {
                            const next = (matter.chronologyEvents || []).map((row) =>
                              row.id === ev.id ? { ...row, date: e.target.value } : row
                            );
                            updateChronologyList(next);
                          }}
                          placeholder="DD.MM.YYYY"
                          className="w-28 px-2.5 py-1.5 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                        <textarea
                          rows={2}
                          value={ev.particulars}
                          onChange={(e) => {
                            const next = (matter.chronologyEvents || []).map((row) =>
                              row.id === ev.id ? { ...row, particulars: e.target.value } : row
                            );
                            updateChronologyList(next);
                          }}
                          placeholder="Objective event description (preserved verbatim)..."
                          className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateChronologyList(
                              (matter.chronologyEvents || []).filter((row) => row.id !== ev.id)
                            )
                          }
                          className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                          title="Delete Event"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
          )}

          {/* Optional Card: Brief of the Case (Separate Opt-In Pre-Facts Summary) */}
          {currentMode !== 'standalone_affidavit' && (
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3 transition-colors">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                    Brief of the Case (Optional Summary)
                  </h2>
                  <span
                    className={`text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded border ${
                      matter.includeBriefOfCase
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700/60 text-emerald-800 dark:text-emerald-300'
                        : 'bg-slate-50 dark:bg-[#0B0E14] border-slate-200 dark:border-[#1E2533] text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {matter.includeBriefOfCase ? 'Opted In — Included in Final Draft' : 'Opted Out — Excluded Unless Checked'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Draft or generate a concise overview right before Facts. Opt it in only if you find it fit for the final output.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  disabled={!isOnline || isGeneratingBriefAI}
                  onClick={handleGenerateBriefWithAI}
                  className="px-3 py-1.5 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {isGeneratingBriefAI ? 'Drafting Brief...' : 'Draft Brief with AI'}
                </button>
                <label className="flex items-center gap-2 text-xs font-semibold text-[#0A1628] dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(matter.includeBriefOfCase)}
                    onChange={(e) =>
                      setMatter((prev) => ({
                        ...prev,
                        includeBriefOfCase: e.target.checked,
                      }))
                    }
                    className="rounded border-slate-300 dark:border-[#232B3A]"
                  />
                  Include &ldquo;Brief of the Case&rdquo; in Final Output
                </label>
              </div>
            </div>

            <textarea
              rows={3}
              value={matter.briefOfCase || ''}
              onChange={(e) =>
                setMatter((prev) => ({
                  ...prev,
                  briefOfCase: e.target.value,
                }))
              }
              placeholder="Write or click 'Draft Brief with AI' for a concise 2–4 paragraph case overview (only added to the final output when you check Include above)..."
              className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
            />
          </section>
          )}

          {/* Card 4: Separate Facts, Grounds, Interim Relief, Prayer & Annexures OR Standalone Affidavit Editor */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4 transition-colors">
            <div className="border-b border-slate-100 dark:border-[#1E2533] pb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                {currentMode === 'standalone_affidavit'
                  ? 'Affidavit Statements & Verification Split'
                  : currentMode === 'pending_application'
                    ? '3. Application Facts, Grounds, Prayer & Annexures'
                    : '4. Facts, Grounds, Prayer & Attached Annexures'}
              </h2>
              <button
                type="button"
                onClick={() => setWorkspaceView('rough')}
                className="text-xs font-medium text-[#9A7020] dark:text-[#D4AE5D] hover:underline flex items-center gap-1"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Open Rough Facts &amp; Grounds Lab
              </button>
            </div>

            {currentMode === 'standalone_affidavit' ? (
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                      Numbered Affidavit Statements on Oath (1 paragraph per line)
                    </label>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Auto-numbered 1, 2, 3...</span>
                  </div>
                  <textarea
                    rows={7}
                    value={
                      (matter.standaloneAffidavitConfig?.paragraphs || []).length > 0
                        ? (matter.standaloneAffidavitConfig?.paragraphs || []).join('\n')
                        : matter.facts
                    }
                    onChange={(e) => {
                      const raw = e.target.value;
                      const paras = raw.split('\n');
                      setMatter((prev) => ({
                        ...prev,
                        facts: raw,
                        standaloneAffidavitConfig: {
                          ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                          paragraphs: paras,
                        },
                      }));
                    }}
                    placeholder="1. That I am the Petitioner No. 1 and am well conversant with the facts deposed herein...&#10;2. That in compliance with the order dated..., the certified copy is enclosed..."
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Personal Knowledge Paras
                    </label>
                    <input
                      type="text"
                      value={matter.standaloneAffidavitConfig?.personalKnowledgeParas || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          standaloneAffidavitConfig: {
                            ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                            personalKnowledgeParas: e.target.value,
                          },
                        }))
                      }
                      placeholder="e.g., 1 to 3"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Official / Court Record Paras (Opt.)
                    </label>
                    <input
                      type="text"
                      value={matter.standaloneAffidavitConfig?.recordKnowledgeParas || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          standaloneAffidavitConfig: {
                            ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                            recordKnowledgeParas: e.target.value,
                          },
                        }))
                      }
                      placeholder="e.g., 4 to 5"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Legal Advice Paras (Opt.)
                    </label>
                    <input
                      type="text"
                      value={matter.standaloneAffidavitConfig?.legalAdviceParas || ''}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          standaloneAffidavitConfig: {
                            ...(prev.standaloneAffidavitConfig || defaultStandaloneAffidavitConfig()),
                            legalAdviceParas: e.target.value,
                          },
                        }))
                      }
                      placeholder="e.g., 6"
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                    />
                  </div>
                </div>
              </div>
            ) : (
            <>
            {/* Facts */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                  {currentMode === 'pending_application'
                    ? 'Facts & Reasons for Application'
                    : 'Facts of the Case'}
                </label>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Objective chronology (one paragraph per line)</span>
              </div>
              <textarea
                rows={4}
                value={matter.facts}
                onChange={(e) => setMatter((prev) => ({ ...prev, facts: e.target.value }))}
                placeholder="Enter factual chronology without legal arguments..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            {/* Grounds */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                  {currentMode === 'pending_application'
                    ? 'Legal Grounds in Support (Optional)'
                    : 'Grounds'}
                </label>
                <button
                  type="button"
                  onClick={() => setShowClausesDrawer(true)}
                  className="text-[11px] font-medium text-[#9A7020] dark:text-[#D4AE5D] hover:underline"
                >
                  + Insert Saved Ground
                </button>
              </div>
              <textarea
                rows={4}
                value={matter.grounds}
                onChange={(e) => setMatter((prev) => ({ ...prev, grounds: e.target.value }))}
                placeholder="Enter legal & equitable grounds (A, B, C...)..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            {/* Interim Relief */}
            <div>
              <label className="block text-xs font-semibold text-[#0A1628] dark:text-slate-200 mb-1">
                Interim Relief (Optional — Writ / Civil / Revisions)
              </label>
              <textarea
                rows={2}
                value={matter.interimRelief || ''}
                onChange={(e) =>
                  setMatter((prev) => ({ ...prev, interimRelief: e.target.value }))
                }
                placeholder="Specify ad-interim stay / status quo prayer if applicable..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            {/* Main Prayer */}
            <div>
              <label className="block text-xs font-semibold text-[#0A1628] dark:text-slate-200 mb-1">
                Main Prayer
              </label>
              <textarea
                rows={3}
                value={matter.prayer}
                onChange={(e) => setMatter((prev) => ({ ...prev, prayer: e.target.value }))}
                placeholder="Specify final relief sought from the Hon'ble Court..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            {/* Annexures & Actual PDF/Image Attachments */}
            <div className="pt-3 border-t border-slate-100 dark:border-[#1E2533] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-200">
                    Documents &amp; Actual Annexure Attachments (PDF / Images)
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 mt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={matter.includeAnnexureSeparators !== false}
                      onChange={(e) =>
                        setMatter((prev) => ({
                          ...prev,
                          includeAnnexureSeparators: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Include Annexure Separator Sheets (ANNEXURE P/1...) before attached files
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSyncFromFacts}
                    className="px-2.5 py-1.5 text-xs font-medium border border-amber-300 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/35 text-[#8A6114] dark:text-amber-300 rounded-lg hover:bg-amber-100/70 dark:hover:bg-amber-950/55 flex items-center gap-1 transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Sync from Facts
                  </button>
                  <button
                    type="button"
                    onClick={handleAddAnnexure}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Annexure
                  </button>
                </div>
              </div>

              {matter.annexures.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No annexures added. Add FIR, Impugned Order, or supporting documents and attach their PDF/Image scans directly.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {matter.annexures.map((anx, idx) => (
                    <div
                      key={anx.id}
                      className="p-3 border border-slate-200 dark:border-[#1E2533] rounded-lg bg-slate-50/40 dark:bg-[#0B0E14] space-y-2"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={anx.label}
                          onChange={(e) => handleUpdateAnnexure(anx.id, 'label', e.target.value)}
                          className="w-28 px-2 py-1 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded font-semibold"
                          placeholder="Annexure P/1"
                        />
                        <input
                          type="text"
                          value={anx.description}
                          onChange={(e) =>
                            handleUpdateAnnexure(anx.id, 'description', e.target.value)
                          }
                          className="flex-1 min-w-[160px] px-2 py-1 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                          placeholder="Particulars of document (e.g., Copy of FIR)"
                        />
                        <input
                          type="text"
                          value={anx.date || ''}
                          onChange={(e) => handleUpdateAnnexure(anx.id, 'date', e.target.value)}
                          className="w-24 px-2 py-1 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded"
                          placeholder="Date"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateAnnexure(anx.id, 'isOriginal', !anx.isOriginal)
                          }
                          className={`px-2 py-1 text-[11px] font-medium border rounded ${
                            anx.isOriginal
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700/60 text-emerald-800 dark:text-emerald-300'
                              : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]'
                          }`}
                          title="Toggle Original vs Copy for List of Documents"
                        >
                          {anx.isOriginal ? 'Original' : 'Copy'}
                        </button>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveAnnexure(anx.id, -1)}
                            className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200 disabled:opacity-30"
                            title="Move Up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === matter.annexures.length - 1}
                            onClick={() => handleMoveAnnexure(anx.id, 1)}
                            className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200 disabled:opacity-30"
                            title="Move Down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveAnnexure(anx.id)}
                            className="p-1 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                            title="Remove Annexure"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <label className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded cursor-pointer hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200">
                          <Paperclip className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
                          <span>
                            {anx.attachmentFileName
                              ? `Replace File (${anx.attachmentFileName})`
                              : 'Attach PDF / Image'}
                          </span>
                          <input
                            type="file"
                            accept=".pdf,image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleAttachAnnexureFile(anx.id, file);
                              e.target.value = '';
                            }}
                          />
                        </label>

                        {anx.attachmentBase64 ? (
                          <div className="flex items-center gap-2 text-[11px] text-emerald-800 dark:text-emerald-300">
                            <span>
                              Attached: {anx.attachmentFileName} ({anx.attachmentPageCount || 1} pg)
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setMatter((prev) => ({
                                  ...prev,
                                  annexures: prev.annexures.map((item) =>
                                    item.id === anx.id
                                      ? {
                                          ...item,
                                          attachmentBase64: undefined,
                                          attachmentFileName: undefined,
                                          attachmentMimeType: undefined,
                                          attachmentPageCount: undefined,
                                        }
                                      : item
                                  ),
                                }))
                              }
                              className="text-red-700 dark:text-red-400 hover:underline"
                            >
                              Remove File
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">
                            No PDF/image attached yet
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Advocate&rsquo;s Special Drafting Instructions (Optional)
              </label>
              <input
                type="text"
                value={matter.advocateInstructions}
                onChange={(e) =>
                  setMatter((prev) => ({ ...prev, advocateInstructions: e.target.value }))
                }
                placeholder="e.g., Highlight parity with co-accused, medical grounds, or Section 531 BNSS savings..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>
            </>
            )}

            {/* Primary Draft Generation Actions */}
            <div className="pt-3 border-t border-slate-200 dark:border-[#1E2533] flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                disabled={isRepaginating}
                onClick={handleCompileOffline}
                className="flex-1 py-2.5 px-4 bg-[#0A1628] dark:bg-[#131926] hover:bg-[#132644] dark:hover:bg-[#1B2436] dark:border dark:border-[#232B3A] disabled:opacity-60 text-white dark:text-slate-100 text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <FilePlus2 className="w-4 h-4" />
                {isRepaginating
                  ? 'Compiling A4 File...'
                  : currentMode === 'standalone_affidavit'
                    ? 'Compile Standalone Affidavit (Offline)'
                    : currentMode === 'pending_application'
                      ? 'Compile I.A. Application (Offline)'
                      : 'Compile Standardized Petition (Offline)'}
              </button>
              {currentMode !== 'standalone_affidavit' && (
                <button
                  type="button"
                  disabled={isGeneratingAI}
                  onClick={() => setShowCloudGuardModal(true)}
                  className="flex-1 py-2.5 px-4 bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-60 text-white dark:text-black text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4" />
                  {isGeneratingAI ? 'Drafting via Cloud AI...' : 'AI-Assisted Draft'}
                </button>
              )}
            </div>
          </section>
        </div>

        {/* Right 6 Columns: 5-Component Compilation Editor, Dynamic Index & Export */}
        <div className="xl:col-span-6 space-y-5 xl:sticky xl:top-6">
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden transition-colors">
            {/* Editor Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-3 bg-slate-50/50 dark:bg-[#0B0E14]">
              <div>
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#0A1628] dark:text-[#D4AE5D]" />
                  <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                    {activeDraft?.clonedArchiveBase64
                      ? 'Duplicated Sample Format Draft'
                      : 'High Court Case-File Compilation'}
                  </h2>
                  {activeDraft?.clonedArchiveBase64 && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-700/60 text-emerald-800 dark:text-emerald-300">
                      Exact {(activeDraft.clonedArchiveFormat || 'docx').toUpperCase()} Duplicate
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {activeDraft ? (
                    <>
                      <span>v{activeDraft.version}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono-tabular">
                        {activeDraft.clonedArchiveBase64
                          ? `Source: ${activeDraft.templateName || 'Uploaded Sample'}`
                          : paginationManifest
                            ? `${paginationManifest.totalPages} A4 pages`
                            : 'A4'}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span
                        className={`font-semibold ${
                          activeDraft.approvalStatus === 'Advocate Approved'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {activeDraft.approvalStatus}
                      </span>
                    </>
                  ) : selectedTemplateIsBinaryArchive ? (
                    `Ready to duplicate "${selectedTemplate?.name}" (${selectedTemplate?.fileName}) — click Compile or AI-Assisted Draft`
                  ) : (
                    'Compile offline or via Cloud AI to build Index, Cause Titles, Affidavit & Annexures'
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!activeDraft?.clonedArchiveBase64 && !isReadOnlyDraft && (
                  <button
                    type="button"
                    disabled={!hasEnabledDraftContent || isRepaginating}
                    onClick={handleRegenerateIndexAndPagination}
                    title="Recalculate exact A4 page numbers and regenerate Index & List of Documents while keeping your edits"
                    className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-40 flex items-center gap-1 whitespace-nowrap transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRepaginating ? 'animate-spin' : ''}`} />
                    Regenerate Index &amp; Pages
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowFormatPanel((v) => !v)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1 transition-colors whitespace-nowrap ${
                    showFormatPanel
                      ? 'bg-[#0A1628]/5 dark:bg-[#C59B43]/15 border-[#0A1628]/30 dark:border-[#C59B43]/50 text-[#0A1628] dark:text-[#D4AE5D]'
                      : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  A4 Setup
                </button>
                {!isReadOnlyDraft && (
                  <>
                    <button
                      type="button"
                      onClick={handleToggleAdvocateApproval}
                      disabled={!hasEnabledDraftContent}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1 transition-colors disabled:opacity-40 whitespace-nowrap ${
                        activeDraft?.approvalStatus === 'Advocate Approved'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700/60 text-emerald-800 dark:text-emerald-300'
                          : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {activeDraft?.approvalStatus === 'Advocate Approved' ? 'Approved' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveEditedDraft}
                      disabled={!hasEnabledDraftContent || isRepaginating}
                      className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-40 flex items-center gap-1 whitespace-nowrap transition-colors"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* A4 Court Typography & Margins Configuration (MP High Court Standard) */}
            {showFormatPanel && (
              <div className="px-5 py-4 bg-slate-50/70 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                    High Court A4 Page Setup (Default: Left 35mm, Top/Right/Bottom 25mm)
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                    {formattingProfile.paperSize} · {formattingProfile.fontFamily}{' '}
                    {formattingProfile.bodyFontSizePt}pt · {formattingProfile.lineSpacing}x
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">Paper</label>
                    <select
                      value={formattingProfile.paperSize}
                      onChange={(e) =>
                        setFormattingProfile((p) => ({
                          ...p,
                          paperSize: e.target.value as CourtPaperSize,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs"
                    >
                      <option value="A4">A4 (210×297mm)</option>
                      <option value="LEGAL">Legal</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">Font Family</label>
                    <select
                      value={formattingProfile.fontFamily}
                      onChange={(e) =>
                        setFormattingProfile((p) => ({
                          ...p,
                          fontFamily: e.target.value as CourtFontFamily,
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs"
                    >
                      <option value="Times New Roman">Times New Roman</option>
                      <option value="Liberation Serif">Liberation Serif</option>
                      <option value="Georgia">Georgia</option>
                      <option value="Arial">Arial</option>
                      <option value="Mangal">Mangal (Hindi)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">Size (pt)</label>
                    <select
                      value={formattingProfile.bodyFontSizePt}
                      onChange={(e) => {
                        const pt = Number(e.target.value);
                        setFormattingProfile((p) => ({
                          ...p,
                          bodyFontSizePt: pt,
                          headingFontSizePt: pt,
                        }));
                      }}
                      className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs"
                    >
                      {[12, 13, 14, 15, 16].map((pt) => (
                        <option key={pt} value={pt}>
                          {pt} pt
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">Line Gap</label>
                    <select
                      value={formattingProfile.lineSpacing}
                      onChange={(e) =>
                        setFormattingProfile((p) => ({
                          ...p,
                          lineSpacing: Number(e.target.value),
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs"
                    >
                      <option value={1.15}>1.15x</option>
                      <option value={1.5}>1.5x (Std)</option>
                      <option value={2.0}>2.0x</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs items-end">
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">Para Gap (pt)</label>
                    <select
                      value={formattingProfile.paragraphAfterPt}
                      onChange={(e) =>
                        setFormattingProfile((p) => ({
                          ...p,
                          paragraphAfterPt: Number(e.target.value),
                        }))
                      }
                      className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs"
                    >
                      {[4, 6, 8, 10, 12].map((pt) => (
                        <option key={pt} value={pt}>
                          {pt} pt
                        </option>
                      ))}
                    </select>
                  </div>

                  {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                    <div key={side}>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1 capitalize">
                        {side} (mm)
                      </label>
                      <input
                        type="number"
                        step="1"
                        min="10"
                        max="75"
                        value={Math.round((formattingProfile.margins[side] || 1) * 25.4)}
                        onChange={(e) => updateMarginMm(side, e.target.value)}
                        className="w-full px-2 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-900 dark:text-slate-100 rounded text-xs font-mono-tabular"
                      />
                    </div>
                  ))}

                  <label className="flex items-center gap-1.5 py-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formattingProfile.includeRunningHeaderFooter}
                      onChange={(e) =>
                        setFormattingProfile((p) => ({
                          ...p,
                          includeRunningHeaderFooter: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Page X of Y
                  </label>
                </div>
              </div>
            )}

            {/* Component Tabs Bar */}
            <div className="px-4 py-2.5 bg-slate-100 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center gap-1.5">
              {draftParts.map((part) => {
                if (!part.enabled) {
                  return null;
                }
                const isSelected = part.id === activePart?.id;
                const pageBadge =
                  part.startPage && part.endPage
                    ? part.startPage === part.endPage
                      ? `p.${part.startPage}`
                      : `pp.${part.startPage}-${part.endPage}`
                    : null;
                return (
                  <button
                    key={part.id}
                    type="button"
                    onClick={() => {
                      syncCurrentEditorDomToParts();
                      setActivePartId(part.id);
                    }}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 ${
                      isSelected
                        ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                        : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 border-slate-300 dark:border-[#232B3A] hover:bg-slate-50 dark:hover:bg-[#131926]'
                    }`}
                  >
                    <span>{part.title}</span>
                    {pageBadge && (
                      <span
                        className={`text-[10px] font-mono-tabular ${
                          isSelected ? 'text-[#D4AE5D] dark:text-black/75' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {pageBadge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Active Part Options & Inline Writer Formatting Ribbon */}
            {activePart && (
              <div className="px-4 py-2 border-b border-slate-200 dark:border-[#1E2533] bg-white dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    title="Bold"
                    onClick={() => execEditorCommand('bold')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <Bold className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Italic"
                    onClick={() => execEditorCommand('italic')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <Italic className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Underline"
                    onClick={() => execEditorCommand('underline')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <Underline className="w-3.5 h-3.5" />
                  </button>
                  <span className="h-4 w-px bg-slate-200 dark:bg-[#232B3A] mx-1" />
                  <button
                    type="button"
                    title="Align Left"
                    onClick={() => execEditorCommand('justifyLeft')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <AlignLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Align Center"
                    onClick={() => execEditorCommand('justifyCenter')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <AlignCenter className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Align Right"
                    onClick={() => execEditorCommand('justifyRight')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <AlignRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Justify"
                    onClick={() => execEditorCommand('justifyFull')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <AlignJustify className="w-3.5 h-3.5" />
                  </button>
                  <span className="h-4 w-px bg-slate-200 dark:bg-[#232B3A] mx-1" />
                  <button
                    type="button"
                    title="Numbered List"
                    onClick={() => execEditorCommand('insertOrderedList')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Bulleted List"
                    onClick={() => execEditorCommand('insertUnorderedList')}
                    className="p-1.5 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {activePart.role !== 'index' && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleMovePart(activePart.id, -1)}
                        title="Move Section Earlier"
                        className="p-1 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMovePart(activePart.id, 1)}
                        title="Move Section Later"
                        className="p-1 border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-[#131926]"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activePart.startOnNewPage}
                      onChange={() => handleTogglePartNewPage(activePart.id)}
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    New Page Break
                  </label>
                </div>
              </div>
            )}

            {/* Rule Warnings */}
            {activeDraft &&
              (activeDraft.missingInformationChecklist.length > 0 ||
                activeDraft.unverifiedAuthoritiesAlert.length > 0 ||
                activeDraft.transitionalLawNote) && (
                <div className="px-5 py-3 bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/50 space-y-2 text-xs text-amber-950 dark:text-amber-200">
                  {activeDraft.missingInformationChecklist.length > 0 && (
                    <div>
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                        Missing Particulars Identified (Retained as Placeholders — Never Fabricated):
                      </div>
                      <ul className="list-disc pl-5 mt-1 space-y-0.5 text-amber-900 dark:text-amber-200/90">
                        {activeDraft.missingInformationChecklist.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeDraft.unverifiedAuthoritiesAlert.length > 0 && (
                    <div>
                      <div className="font-semibold text-red-800 dark:text-red-300">
                        Unverified Legal Authorities — Verify Before Filing:
                      </div>
                      <ul className="list-disc pl-5 mt-1 space-y-0.5 text-red-900 dark:text-red-200/90">
                        {activeDraft.unverifiedAuthoritiesAlert.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeDraft.transitionalLawNote && (
                    <div className="text-slate-800 dark:text-slate-200 pt-1 border-t border-amber-200/70 dark:border-amber-800/40">
                      <span className="font-semibold">Transitional Law Note: </span>
                      {activeDraft.transitionalLawNote}
                    </div>
                  )}
                </div>
              )}

            {/* Editable A4 Paper Surface for Active Component */}
            <div className="p-4 bg-slate-200/70 dark:bg-[#05070A]">
              <div
                ref={partEditorRef}
                contentEditable={!isReadOnlyDraft}
                suppressContentEditableWarning
                onInput={(e) => {
                  if (!isReadOnlyDraft) {
                    updateActivePartHtml(e.currentTarget.innerHTML);
                  }
                }}
                className="court-sheet bg-white border border-slate-300 dark:border-[#232B3A] shadow-sm min-h-[480px] max-h-[660px] overflow-y-auto focus:outline-none text-[#111827]"
                style={{
                  fontFamily: `"${formattingProfile.fontFamily}", "Liberation Serif", "Noto Sans Devanagari", Georgia, serif`,
                  fontSize: `${formattingProfile.bodyFontSizePt}pt`,
                  lineHeight: formattingProfile.lineSpacing,
                  paddingTop: `${Math.min(1.2, formattingProfile.margins.top * 0.55)}in`,
                  paddingBottom: `${Math.min(1.2, formattingProfile.margins.bottom * 0.55)}in`,
                  paddingLeft: `${Math.min(1.3, formattingProfile.margins.left * 0.55)}in`,
                  paddingRight: `${Math.min(1.2, formattingProfile.margins.right * 0.55)}in`,
                }}
              />
            </div>

            {/* Export & Complete A4 Compilation Preview Footer */}
            <div className="px-5 py-4 border-t border-slate-200 dark:border-[#1E2533] bg-slate-50/60 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={!hasEnabledDraftContent || isRepaginating}
                onClick={handleOpenPreviewModal}
                className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Eye className="w-3.5 h-3.5" />
                Complete A4 Case-File Preview &amp; Print
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {(selectedTemplateIsBinaryArchive && selectedTemplate) ||
                activeDraft?.clonedArchiveBase64 ? (
                  <>
                    {selectedTemplateIsBinaryArchive && selectedTemplate && (
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={handleOpenCloneMapper}
                        className="px-3 py-2 text-xs font-medium border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 disabled:opacity-40 text-emerald-900 dark:text-emerald-300 rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        Clone Slot Mapper
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => handleExportClonedArchive()}
                      className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#131926] hover:bg-[#132644] dark:hover:bg-[#1B2436] dark:border dark:border-[#232B3A] disabled:opacity-40 text-white dark:text-slate-100 rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Exact Duplicated{' '}
                      {(activeDraft?.clonedArchiveFormat ||
                        (selectedTemplate?.fileName.toLowerCase().endsWith('.odt')
                          ? 'odt'
                          : 'docx')) === 'odt'
                        ? 'ODT'
                        : 'DOCX'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!hasEnabledDraftContent || isExporting}
                    onClick={() => handleExportDocument('DOCX')}
                    className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#131926] hover:bg-[#132644] dark:hover:bg-[#1B2436] dark:border dark:border-[#232B3A] disabled:opacity-40 text-white dark:text-slate-100 rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Editable DOCX
                  </button>
                )}
                <button
                  type="button"
                  disabled={!hasEnabledDraftContent || isExporting}
                  onClick={() => handleExportDocument('PDF')}
                  className="px-3.5 py-2 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-40 text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <FileCheck className="w-3.5 h-3.5" />
                  Export Print-Ready A4 PDF
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
      )}

      {/* Modal: Cloud AI Transmission & Redaction Guard */}
      {showCloudGuardModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  Manual Cloud AI Control &amp; PII Redaction Guard
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCloudGuardModal(false)}
                className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto text-sm">
              <p className="text-slate-600 dark:text-slate-400 text-xs leading-relaxed">
                CHAMBER DRAFT never sends unrelated client folders to Cloud AI. Review the privacy preference and payload below before generating AI-assisted Memo of Petition text.
              </p>

              <label className="flex items-start gap-3 p-3.5 border border-slate-200 dark:border-[#1E2533] rounded-lg bg-slate-50 dark:bg-[#0B0E14] cursor-pointer">
                <input
                  type="checkbox"
                  checked={redactForCloud}
                  onChange={(e) => setRedactForCloud(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 dark:border-[#232B3A]"
                />
                <div>
                  <div className="text-sm font-medium text-[#0A1628] dark:text-slate-100">
                    Redact Personal Identifiers Before Sending to Cloud AI
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Replaces petitioner/respondent names, guardian names, addresses, case/crime numbers, and contact IDs with reversible tokens ({redactionPreview.tokenMap.length} tokens detected) and restores them locally.
                  </div>
                </div>
              </label>

              <div>
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Payload Preview ({redactForCloud ? 'Redacted' : 'Unredacted'}):
                </div>
                <pre className="p-3 bg-slate-950 dark:bg-[#05070A] text-slate-100 border border-transparent dark:border-[#1E2533] rounded-lg text-xs overflow-x-auto max-h-56 whitespace-pre-wrap font-mono">
                  {JSON.stringify(
                    redactForCloud
                      ? redactionPreview.redactedPayload
                      : {
                          caseNumber: matter.caseNumber,
                          applicantDetails: matter.applicantDetails,
                          respondentDetails: matter.respondentDetails,
                          policeStationCrimeNo: matter.policeStationCrimeNo,
                          facts: matter.facts,
                          grounds: matter.grounds,
                          prayer: matter.prayer,
                        },
                    null,
                    2
                  )}
                </pre>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-[#1E2533] flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCloudGuardModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteCloudAIDraft}
                className="px-4 py-2 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
              >
                Confirm &amp; Generate AI Draft
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: 13 Permanent AI Drafting Rules */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-xl w-full max-h-[85vh] flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Permanent AI Drafting Rules (Chamber Policy)
              </h3>
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="p-6 space-y-2.5 overflow-y-auto text-sm text-slate-700 dark:text-slate-300 list-decimal pl-10">
              {PERMANENT_AI_DRAFTING_RULES.map((rule, idx) => (
                <li key={idx} className="leading-relaxed">
                  {rule}
                </li>
              ))}
            </ol>
            <div className="px-6 py-3 border-t border-slate-200 dark:border-[#1E2533] flex justify-end">
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="px-4 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Insert Grounds / Clauses from Knowledge Base */}
      {showClausesDrawer && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Insert Ground or Clause from Legal Knowledge Base
              </h3>
              <button
                type="button"
                onClick={() => setShowClausesDrawer(false)}
                className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 overflow-y-auto">
              {knowledge.map((note) => (
                <div
                  key={note.id}
                  className="p-4 border border-slate-200 dark:border-[#1E2533] bg-white dark:bg-[#0B0E14] rounded-lg flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">{note.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {note.type} · {note.subject} ·{' '}
                      <span
                        className={
                          note.verificationStatus === 'Advocate Verified'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : 'text-amber-700 dark:text-amber-400 font-medium'
                        }
                      >
                        {note.verificationStatus}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{note.content}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleInsertClause(note)}
                    className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg shrink-0 whitespace-nowrap transition-colors"
                  >
                    Insert into Grounds
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Complete Case-File A4 Preview, Individual Section Preview & Direct Print */}
      {showCourtPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-5xl w-full max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] bg-white dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  High Court Case-File Preview (A4 210mm × 297mm)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Margins: L {formatInchesToMmLabel(formattingProfile.margins.left)} · R{' '}
                  {formatInchesToMmLabel(formattingProfile.margins.right)} · T{' '}
                  {formatInchesToMmLabel(formattingProfile.margins.top)} · B{' '}
                  {formatInchesToMmLabel(formattingProfile.margins.bottom)} ·{' '}
                  {formattingProfile.fontFamily} {formattingProfile.bodyFontSizePt}pt ·{' '}
                  {paginationManifest ? `${paginationManifest.totalPages} Total Pages` : 'A4'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#07090D] rounded-lg border border-slate-200 dark:border-[#1E2533] text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('complete')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      previewMode === 'complete'
                        ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 font-medium shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Complete Case-File
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('section')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      previewMode === 'section'
                        ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 font-medium shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Individual Section
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('pdf')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      previewMode === 'pdf'
                        ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 font-medium shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Compiled A4 PDF
                  </button>
                </div>

                {previewMode === 'section' && (
                  <select
                    value={previewSectionId}
                    onChange={(e) => setPreviewSectionId(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                  >
                    {enabledParts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                )}

                {(selectedTemplateIsBinaryArchive || activeDraft?.clonedArchiveBase64) && (
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => handleExportClonedArchive()}
                    className="px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg flex items-center gap-1.5 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Cloned{' '}
                    {(activeDraft?.clonedArchiveFormat ||
                      (selectedTemplate?.fileName.toLowerCase().endsWith('.odt')
                        ? 'odt'
                        : 'docx')) === 'odt'
                      ? 'ODT'
                      : 'DOCX'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#131926] dark:border dark:border-[#232B3A] text-white dark:text-slate-100 rounded-lg flex items-center gap-1.5 transition-colors"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print A4
                </button>
                <button
                  type="button"
                  onClick={() => handleExportDocument('PDF')}
                  className="px-3 py-1.5 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowCourtPreview(false)}
                  className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 bg-slate-200 dark:bg-[#05070A] overflow-y-auto flex-1">
              {previewMode === 'pdf' && previewPdfUrl ? (
                <div className="max-w-[210mm] mx-auto bg-white border border-slate-300 dark:border-[#232B3A] shadow-sm h-[76vh]">
                  <iframe
                    src={previewPdfUrl}
                    title="Compiled High Court A4 PDF"
                    className="w-full h-full border-0"
                  />
                </div>
              ) : (
                <div id="printable-court-document" className="space-y-6">
                  {previewSectionsToRender.map((part, idx) => (
                    <div key={part.id} className={idx > 0 ? 'a4-section-break' : ''}>
                      <div className="max-w-[210mm] mx-auto mb-1 flex items-center justify-between text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400 print:hidden">
                        <span>{part.title}</span>
                        <span>
                          {part.startPage
                            ? `Page${part.endPage && part.endPage > part.startPage ? 's' : ''} ${part.startPage}${
                                part.endPage && part.endPage > part.startPage ? ` - ${part.endPage}` : ''
                              }`
                            : ''}
                        </span>
                      </div>
                      <div
                        className="court-sheet bg-white text-[#111827] max-w-[210mm] min-h-[297mm] mx-auto border border-slate-300 dark:border-[#232B3A] shadow-sm flex flex-col justify-between"
                        style={{
                          fontFamily: `"${formattingProfile.fontFamily}", "Liberation Serif", "Noto Sans Devanagari", Georgia, serif`,
                          fontSize: `${formattingProfile.bodyFontSizePt}pt`,
                          lineHeight: formattingProfile.lineSpacing,
                          paddingTop: `${formattingProfile.margins.top}in`,
                          paddingBottom: `${formattingProfile.margins.bottom}in`,
                          paddingLeft: `${formattingProfile.margins.left}in`,
                          paddingRight: `${formattingProfile.margins.right}in`,
                        }}
                      >
                        <div>
                          {idx === 0 && activeDraft?.approvalStatus !== 'Advocate Approved' && (
                            <div className="text-center text-xs font-sans font-semibold text-amber-800 border-b border-amber-200 pb-2 mb-6 print:hidden">
                              [WORKING DRAFT — REQUIRES ADVOCATE APPROVAL PRIOR TO FILING]
                            </div>
                          )}
                          <div dangerouslySetInnerHTML={{ __html: part.htmlContent }} />
                        </div>
                        {formattingProfile.includeRunningHeaderFooter && part.startPage && (
                          <div className="text-right text-[9.5pt] text-slate-500 pt-4">
                            Page {part.startPage}
                            {paginationManifest ? ` of ${paginationManifest.totalPages}` : ''}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Also render Annexures in Complete Case-File Mode (unless Standalone Affidavit or Cloned Archive) */}
                  {previewMode === 'complete' &&
                    !activeDraft?.clonedArchiveBase64 &&
                    currentMode !== 'standalone_affidavit' &&
                    matter.annexures.map((anx) => {
                      const docEntry = paginationManifest?.documentListEntries.find(
                        (e) => e.annexureId === anx.id
                      );
                      const showSep =
                        anx.includeSeparatorSheet !== undefined
                          ? anx.includeSeparatorSheet
                          : matter.includeAnnexureSeparators !== false;
                      return (
                        <React.Fragment key={anx.id}>
                          {showSep && (
                            <div className="a4-section-break">
                              <div className="max-w-[210mm] mx-auto mb-1 flex items-center justify-between text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400 print:hidden">
                                <span>{anx.label} — Separator Sheet</span>
                                <span>{docEntry ? `pp. ${docEntry.pageLabel}` : ''}</span>
                              </div>
                              <div
                                className="court-sheet bg-white text-[#111827] max-w-[210mm] min-h-[297mm] mx-auto border border-slate-300 dark:border-[#232B3A] shadow-sm flex flex-col justify-between"
                                style={{
                                  fontFamily: `"${formattingProfile.fontFamily}", Georgia, serif`,
                                  fontSize: `${formattingProfile.bodyFontSizePt}pt`,
                                  paddingTop: `${formattingProfile.margins.top}in`,
                                  paddingBottom: `${formattingProfile.margins.bottom}in`,
                                  paddingLeft: `${formattingProfile.margins.left}in`,
                                  paddingRight: `${formattingProfile.margins.right}in`,
                                }}
                              >
                                <div
                                  dangerouslySetInnerHTML={{
                                    __html: buildAnnexureSeparatorHtml(anx),
                                  }}
                                />
                              </div>
                            </div>
                          )}

                          {anx.attachmentBase64 && anx.attachmentMimeType?.startsWith('image/') && (
                            <div className="a4-section-break">
                              <div
                                className="bg-white max-w-[210mm] min-h-[297mm] mx-auto border border-slate-300 dark:border-[#232B3A] shadow-sm p-8 flex flex-col items-center justify-center"
                              >
                                <img
                                  src={`data:${anx.attachmentMimeType};base64,${anx.attachmentBase64}`}
                                  alt={anx.label}
                                  className="max-w-full max-h-[260mm] object-contain"
                                />
                              </div>
                            </div>
                          )}

                          {anx.attachmentBase64 &&
                            anx.attachmentMimeType === 'application/pdf' && (
                              <div className="a4-section-break">
                                <div className="bg-white text-[#111827] max-w-[210mm] min-h-[297mm] mx-auto border border-slate-300 dark:border-[#232B3A] shadow-sm p-12 flex flex-col items-center justify-center text-center space-y-3">
                                  <div className="text-sm font-semibold text-[#0A1628]">
                                    {anx.label} — Attached PDF Document Merged
                                  </div>
                                  <div className="text-xs text-slate-600">
                                    File: {anx.attachmentFileName} ({anx.attachmentPageCount || 1}{' '}
                                    page{(anx.attachmentPageCount || 1) > 1 ? 's' : ''})
                                    {docEntry ? ` · Compiled Pages ${docEntry.pageLabel}` : ''}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setPreviewMode('pdf')}
                                    className="px-3.5 py-1.5 text-xs font-medium bg-[#0A1628] text-white rounded print:hidden"
                                  >
                                    Inspect &amp; Print Merged Pages in Compiled A4 PDF
                                  </button>
                                </div>
                              </div>
                            )}
                        </React.Fragment>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Backend Template Clone Content Mapper */}
      {showCloneMapper && cloneModalTemplate && clonePlan && (
        <TemplateCloneMapperModal
          template={cloneModalTemplate}
          plan={clonePlan}
          validationReport={cloneValidationReport}
          isOnline={isOnline}
          redactDefault={settings.redactBeforeCloudAI}
          isFittingAI={isFittingCloneAI}
          isExporting={isExporting}
          onUpdatePlan={setClonePlan}
          onResetPlan={handleResetClonePlan}
          onRunAIFit={handleRunCloneAIFit}
          onExportClone={(bypassGate) => handleExportClonedArchive(clonePlan, false, bypassGate)}
          onClose={() => setShowCloneMapper(false)}
        />
      )}

      {/* Modal: Download Exact Duplicated DOCX/ODT — Validation Warning & Download Anyhow */}
      {downloadAnyhowPrompt && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-xl w-full shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between bg-amber-50/70 dark:bg-amber-950/30">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                  Download Exact Duplicated {downloadAnyhowPrompt.docLabel} — Validation Warnings
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDownloadAnyhowPrompt(null)}
                className="p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700 dark:text-slate-300">
              <p>
                The 14-point pre-export check flagged{' '}
                <strong className="text-red-700 dark:text-red-400">
                  {downloadAnyhowPrompt.report.blockingErrors.length} issue(s)
                </strong>
                . You can review and fix them in the Slot Mapper, or download the exact duplicated{' '}
                {downloadAnyhowPrompt.docLabel} anyhow:
              </p>
              <div className="max-h-48 overflow-y-auto bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800/50 rounded-lg p-3 space-y-1.5 text-[11px] text-red-900 dark:text-red-200">
                {downloadAnyhowPrompt.report.blockingErrors.map((err) => (
                  <div key={err.id}>
                    • <span className="font-semibold">#{err.number} {err.label}:</span> {err.detail}
                  </div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-[#1E2533] bg-slate-50 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setDownloadAnyhowPrompt(null)}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131926] transition-colors"
              >
                Cancel
              </button>
              <div className="flex flex-wrap items-center gap-2">
                {downloadAnyhowPrompt.readyTpl?.docxBinaryBase64 &&
                  downloadAnyhowPrompt.effectivePlan && (
                    <button
                      type="button"
                      onClick={() => {
                        setCloneModalTemplate(downloadAnyhowPrompt.readyTpl!);
                        setClonePlan(downloadAnyhowPrompt.effectivePlan!);
                        setShowCloneMapper(true);
                        setDownloadAnyhowPrompt(null);
                      }}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-[#0A1628] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#131926] transition-colors"
                    >
                      Review &amp; Fix Slots
                    </button>
                  )}
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() =>
                    handleExportClonedArchive(
                      downloadAnyhowPrompt.overridePlan,
                      downloadAnyhowPrompt.forceFreshFromMatter,
                      true
                    )
                  }
                  className="px-4 py-1.5 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isExporting
                    ? `Downloading ${downloadAnyhowPrompt.docLabel}...`
                    : `Download Anyhow (${downloadAnyhowPrompt.docLabel})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
