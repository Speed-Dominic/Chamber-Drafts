import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Download,
  FileText,
  Italic,
  RotateCcw,
  Save,
  Search,
  Underline,
  Upload,
} from 'lucide-react';
import {
  DraftLanguage,
  MasterTemplate,
  ProceedingCategory,
  StatutoryRegime,
  TemplateBlockFormatting,
  TemplateBlueprint,
  TemplateBlueprintNode,
  TemplateNodeLockMode,
  TemplateSlotCategory,
  TemplateSlotRole,
  TemplateSpacingProfile,
} from '../types/legal';
import { MADHYA_PRADESH_COURTS } from '../data/seedData';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  createBlankMultiPartStructure,
  DEFAULT_PAGE_SETUP,
  generateDocxFromDraft,
  htmlToPlainText,
  inspectDocxTemplate,
  triggerDownloadBytes,
} from '../services/documentEngine';
import {
  applyTemplateFormatEditsOnServer,
  CURRENT_BLUEPRINT_VERSION,
  inspectTemplateArchiveOnServer,
  inferSlotCategory,
} from '../services/templateCloneClient';

interface WordFormatStudioProps {
  templates: MasterTemplate[];
  proceedings: ProceedingCategory[];
  initialTemplateId?: string | null;
  onSaveTemplate: (template: MasterTemplate) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const ROLE_GROUPS: Array<{
  category: TemplateSlotCategory;
  groupLabel: string;
  options: Array<{ value: TemplateSlotRole; label: string }>;
}> = [
  {
    category: 'constant',
    groupLabel: '1. Constant (Kept Verbatim)',
    options: [
      { value: 'keep_verbatim', label: 'Constant Heading / Boilerplate / Header Row' },
      { value: 'facts_heading', label: 'Facts Heading (Constant)' },
      { value: 'grounds_heading', label: 'Grounds Heading (Constant)' },
      { value: 'chronology_heading', label: 'Chronology Heading (Constant)' },
      { value: 'brief_heading', label: 'Brief of Case Heading (Constant)' },
      { value: 'affidavit_heading', label: 'Affidavit Heading (Constant)' },
    ],
  },
  {
    category: 'changeable',
    groupLabel: '2. Changeable (Add / Remove / Vary Per Petition)',
    options: [
      { value: 'elaborate_petitioner', label: 'Petitioners — Full Particulars (Add / Remove)' },
      { value: 'elaborate_respondent', label: 'Respondents — Full Particulars (Add / Remove)' },
      { value: 'standard_cause_title_petitioner', label: 'Petitioner Short Cause Title' },
      { value: 'standard_cause_title_respondent', label: 'Respondent Short Cause Title' },
      { value: 'cause_title_repeat', label: 'Repeated Page Cause Title' },
      { value: 'court_heading', label: 'Court / Bench Line' },
      { value: 'case_number', label: 'Case Number' },
      { value: 'particulars_of_cause', label: 'Particulars of Cause / Impugned Order' },
      { value: 'police_crime_particulars', label: 'Crime No. / Police Station / Custody' },
      { value: 'statutory_provisions', label: 'Statutory Provisions / Sections' },
      { value: 'interim_relief', label: 'Interim Relief (Variable / Optional)' },
      { value: 'prayer', label: 'Prayer Clause (Variable)' },
      { value: 'counsel_signoff', label: 'Counsel / Place / Date' },
      { value: 'affidavit_deponent', label: 'Affidavit Deponent Intro' },
      { value: 'affidavit_verification', label: 'Affidavit Verification' },
      { value: 'optional_deletable', label: 'Optional / Deletable Line' },
    ],
  },
  {
    category: 'replaceable',
    groupLabel: '3. Entirely Replaceable Body & Tables (Sustain Format)',
    options: [
      { value: 'brief_of_case', label: 'Subject Matter / Brief of the Case' },
      { value: 'fact_paragraph', label: 'Facts Paragraph (Replace & Sustain Format)' },
      { value: 'ground_paragraph', label: 'Ground Paragraph (Replace & Sustain Format)' },
      { value: 'annexure_row', label: 'Index / List of Documents Table Row' },
      { value: 'chronology_row', label: 'Chronology / Dates Table Row' },
      { value: 'affidavit_para', label: 'Affidavit Body Paragraph' },
      { value: 'placeholder_token', label: 'Template Token Slot ({{...}})' },
    ],
  },
];

const CATEGORY_META: Record<
  TemplateSlotCategory,
  { numberPrefix: string; shortLabel: string; description: string; badgeTextClass: string }
> = {
  constant: {
    numberPrefix: '1.',
    shortLabel: 'Constant',
    description:
      'Headings, declarations, table column headers, and fixed Index rows kept 100% verbatim across every draft.',
    badgeTextClass: 'text-slate-700 dark:text-slate-300',
  },
  changeable: {
    numberPrefix: '2.',
    shortLabel: 'Changeable',
    description:
      'Petitioners, Respondents, Case No., Crime/PS, Statutory Provisions, Prayer & Counsel that can be added, removed, or vary in count.',
    badgeTextClass: 'text-[#8C6419] dark:text-[#D4AE5D]',
  },
  replaceable: {
    numberPrefix: '3.',
    shortLabel: 'Replaceable',
    description:
      'Facts, Grounds, Brief of Case / Subject Matter, List of Documents, Index & Chronology contents replaced cleanly while sustaining exact formatting & table layout.',
    badgeTextClass: 'text-[#0A1628] dark:text-slate-100',
  },
};

function defaultRoleForCategory(
  category: TemplateSlotCategory,
  currentNode: TemplateBlueprintNode
): { role: TemplateSlotRole; lockMode: TemplateNodeLockMode } {
  const currentCat = currentNode.category || inferSlotCategory(currentNode.role, currentNode.lockMode);
  if (category === 'constant') {
    const headingRoles: TemplateSlotRole[] = [
      'facts_heading',
      'grounds_heading',
      'chronology_heading',
      'brief_heading',
      'affidavit_heading',
    ];
    return {
      role: headingRoles.includes(currentNode.role) ? currentNode.role : 'keep_verbatim',
      lockMode: 'keep_verbatim',
    };
  }
  if (category === 'changeable') {
    if (currentCat === 'changeable' && currentNode.lockMode !== 'keep_verbatim') {
      return { role: currentNode.role, lockMode: 'auto' };
    }
    if (currentNode.kind === 'table_row') {
      return { role: 'standard_cause_title_petitioner', lockMode: 'auto' };
    }
    return { role: 'elaborate_petitioner', lockMode: 'auto' };
  }
  // replaceable
  if (currentCat === 'replaceable' && currentNode.lockMode !== 'keep_verbatim') {
    return { role: currentNode.role, lockMode: 'auto' };
  }
  if (currentNode.kind === 'table_row') {
    return { role: 'annexure_row', lockMode: 'auto' };
  }
  return { role: 'fact_paragraph', lockMode: 'auto' };
}

type CanvasRenderGroup =
  | { type: 'single'; node: TemplateBlueprintNode; index: number }
  | {
      type: 'table';
      tableKey: string;
      rows: Array<{ node: TemplateBlueprintNode; index: number }>;
    };

function buildCanvasGroups(nodes: TemplateBlueprintNode[]): CanvasRenderGroup[] {
  const groups: CanvasRenderGroup[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.kind === 'table_row' && node.nodeId.includes(':tbl:')) {
      const tableKey = node.nodeId.replace(/:r:\d+$/, '');
      const prev = groups[groups.length - 1];
      if (prev && prev.type === 'table' && prev.tableKey === tableKey) {
        prev.rows.push({ node, index: i });
        continue;
      }
      groups.push({ type: 'table', tableKey, rows: [{ node, index: i }] });
    } else {
      groups.push({ type: 'single', node, index: i });
    }
  }
  return groups;
}

export const WordFormatStudio: React.FC<WordFormatStudioProps> = ({
  templates,
  proceedings,
  initialTemplateId,
  onSaveTemplate,
  onLogAudit,
}) => {
  const allProceedings = proceedings.flatMap((c) => c.items);
  const directUploadRef = useRef<HTMLInputElement | null>(null);
  const blockCanvasRefs = useRef<Record<string, HTMLElement | null>>({});

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    initialTemplateId || templates[0]?.id || ''
  );

  // Active working copy state
  const [workingTemplate, setWorkingTemplate] = useState<MasterTemplate | null>(null);
  const [originalArchiveBase64, setOriginalArchiveBase64] = useState<string>('');
  const [originalDefaultSpacing, setOriginalDefaultSpacing] = useState<TemplateSpacingProfile>({});

  // Interactive edits (buffered cleanly until Save Format Changes, previewed live on canvas!)
  const [textEdits, setTextEdits] = useState<Record<string, { text?: string; cells?: string[] }>>({});
  const [styleEdits, setStyleEdits] = useState<Record<string, TemplateBlockFormatting>>({});
  const [globalSpacingEdit, setGlobalSpacingEdit] = useState<TemplateSpacingProfile | undefined>(undefined);
  const [blockSpacingEdits, setBlockSpacingEdits] = useState<Record<string, TemplateSpacingProfile>>({});
  const [globalTypographyEdit, setGlobalTypographyEdit] = useState<{
    fontFamily?: string;
    fontSizePt?: number;
  }>({});
  const [nodeOverrides, setNodeOverrides] = useState<
    Record<
      string,
      {
        role?: TemplateSlotRole;
        category?: TemplateSlotCategory;
        lockMode?: TemplateNodeLockMode;
        wordSpacingPt?: number;
      }
    >
  >({});

  // Inspector & selection state
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | TemplateSlotCategory>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [spacingScope, setSpacingScope] = useState<'global' | 'block'>('global');
  const [keepOriginalSpacing, setKeepOriginalSpacing] = useState<boolean>(true);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);
  const [studioError, setStudioError] = useState<string | null>(null);

  // Sync external initialTemplateId selection
  useEffect(() => {
    if (initialTemplateId) {
      setSelectedTemplateId(initialTemplateId);
    } else if (!selectedTemplateId && templates.length > 0) {
      setSelectedTemplateId(templates[0].id);
    }
  }, [initialTemplateId, templates]);

  const resetPendingEdits = () => {
    setTextEdits({});
    setStyleEdits({});
    setGlobalSpacingEdit(undefined);
    setBlockSpacingEdits({});
    setGlobalTypographyEdit({});
    setNodeOverrides({});
  };

  // Load selected template (ensuring archive binary + v4 blueprint exist)
  useEffect(() => {
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    if (!tpl) {
      if (templates.length === 0) {
        setWorkingTemplate(null);
      }
      return;
    }

    let cancelled = false;
    const hydrateTemplate = async () => {
      setStudioError(null);
      setStudioNotice(null);
      resetPendingEdits();
      setKeepOriginalSpacing(true);

      let binaryBase64 = tpl.docxBinaryBase64 || '';
      let fileName = tpl.fileName || `${tpl.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.docx`;
      let blueprint = tpl.blueprint;

      const needsConvertOrInspect =
        !binaryBase64 ||
        !blueprint ||
        blueprint.nodes.length === 0 ||
        (blueprint.schemaVersion || 1) < CURRENT_BLUEPRINT_VERSION;

      if (needsConvertOrInspect) {
        setIsLoadingTemplate(true);
        try {
          if (!binaryBase64) {
            const parts =
              tpl.parts && tpl.parts.length > 0 ? tpl.parts : createBlankMultiPartStructure();
            const syntheticDraft = {
              id: `draft-preview-${tpl.id}`,
              matterId: 'preview',
              matterTitle: tpl.name,
              proceedingName: tpl.proceedingName,
              court: tpl.court,
              language: tpl.language,
              formattingProfile: tpl.pageSetup || DEFAULT_PAGE_SETUP,
              parts: parts.map((p) => ({ ...p })),
              content: {
                causeTitle: '',
                synopsisAndDates: '',
                factsSection: '',
                groundsSection: '',
                prayerSection: '',
                verificationAndAffidavit: '',
              },
              renderedFullText: parts.map((p) => htmlToPlainText(p.htmlContent)).join('\n\n'),
              approvalStatus: 'Advocate Approved' as const,
              missingInformationChecklist: [],
              unverifiedAuthoritiesAlert: [],
              transitionalLawNote: '',
              generationSource: 'Template Compiler (Offline)' as const,
              version: 1,
              createdAt: tpl.uploadedAt,
              updatedAt: tpl.uploadedAt,
            };
            const bytes = await generateDocxFromDraft(
              syntheticDraft,
              undefined,
              undefined,
              tpl.pageSetup || DEFAULT_PAGE_SETUP
            );
            const ab = bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength
            ) as ArrayBuffer;
            binaryBase64 = arrayBufferToBase64(ab);
          }

          const res = await inspectTemplateArchiveOnServer(binaryBase64, fileName, false);
          blueprint = res.blueprint;
          if (!cancelled) {
            const hydrated: MasterTemplate = {
              ...tpl,
              fileName,
              docxBinaryBase64: binaryBase64,
              blueprint,
              extractedPreviewText: res.extractedText || tpl.extractedPreviewText,
              formattingMeta: {
                ...tpl.formattingMeta,
                defaultSpacing: blueprint.defaultSpacing,
              },
            };
            setWorkingTemplate(hydrated);
            setOriginalArchiveBase64(binaryBase64);
            setOriginalDefaultSpacing(blueprint.defaultSpacing || {});
            setSelectedNodeId(blueprint.nodes[0]?.nodeId || null);
          }
        } catch (err) {
          if (!cancelled) {
            setWorkingTemplate(tpl);
            setOriginalArchiveBase64(binaryBase64);
            setOriginalDefaultSpacing(tpl.blueprint?.defaultSpacing || {});
            setStudioError(
              err instanceof Error
                ? `Could not inspect XML spacing: ${err.message}`
                : 'Could not inspect template archive.'
            );
          }
        } finally {
          if (!cancelled) setIsLoadingTemplate(false);
        }
      } else {
        setWorkingTemplate(tpl);
        setOriginalArchiveBase64(binaryBase64);
        setOriginalDefaultSpacing(blueprint?.defaultSpacing || {});
        setSelectedNodeId(blueprint?.nodes[0]?.nodeId || null);
      }
    };

    void hydrateTemplate();
    return () => {
      cancelled = true;
    };
  }, [selectedTemplateId]);

  const handleDirectUploadInStudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.docx') && !lower.endsWith('.odt')) {
      setStudioError('Please upload a valid .docx or .odt template file.');
      return;
    }

    setIsLoadingTemplate(true);
    setStudioError(null);
    setStudioNotice(null);
    try {
      const buffer = await file.arrayBuffer();
      const base64 = arrayBufferToBase64(buffer);
      const localInspect = await inspectDocxTemplate(buffer, file.name);
      const serverInspect = await inspectTemplateArchiveOnServer(base64, file.name, true);
      const defaultProc = allProceedings[0];

      const newTpl: MasterTemplate = {
        id: `tpl-${Date.now()}`,
        name: file.name.replace(/\.(docx|odt)$/i, '').replace(/[_-]+/g, ' '),
        proceedingTypeId: defaultProc?.id || 'custom',
        proceedingName: defaultProc?.name || 'Custom Proceeding',
        court: MADHYA_PRADESH_COURTS[0],
        language: 'English' as DraftLanguage,
        statutoryRegime:
          'BNS / BNSS / BSA (New Criminal Laws, w.e.f. 01.07.2024)' as StatutoryRegime,
        builderMode: 'uploaded-file',
        pageSetup: {
          ...DEFAULT_PAGE_SETUP,
          paperSize: serverInspect.blueprint.defaultTypography?.paperSize || 'A4',
          margins: serverInspect.blueprint.defaultTypography?.marginsIn || DEFAULT_PAGE_SETUP.margins,
          bodyFontSizePt:
            serverInspect.blueprint.defaultTypography?.fontSizePt ||
            DEFAULT_PAGE_SETUP.bodyFontSizePt,
          lineSpacing:
            serverInspect.blueprint.defaultSpacing?.lineSpacing || DEFAULT_PAGE_SETUP.lineSpacing,
          paragraphBeforePt: serverInspect.blueprint.defaultSpacing?.beforePt ?? 0,
          paragraphAfterPt: serverInspect.blueprint.defaultSpacing?.afterPt ?? 6,
          wordSpacingPt: serverInspect.blueprint.defaultSpacing?.wordSpacingPt ?? 0,
          letterSpacingPt: serverInspect.blueprint.defaultSpacing?.letterSpacingPt ?? 0,
        },
        parts: createBlankMultiPartStructure(),
        documentStructure: `Exact ${serverInspect.archiveFormat.toUpperCase()} Archive Clone (${serverInspect.blueprint.summary.totalNodes} blocks)`,
        formattingInstructions: `${localInspect.formattingMeta.margins} · ${localInspect.formattingMeta.primaryFont}`,
        fileName: file.name,
        fileSizeBytes: file.size,
        docxBinaryBase64: base64,
        extractedPreviewText: serverInspect.extractedText || localInspect.extractedText,
        formattingMeta: {
          ...localInspect.formattingMeta,
          defaultSpacing: serverInspect.blueprint.defaultSpacing,
        },
        blueprint: serverInspect.blueprint,
        isApprovedMaster: true,
        uploadedAt: new Date().toISOString(),
      };

      await onSaveTemplate(newTpl);
      await onLogAudit('Uploaded Format into Word Studio', 'Template', file.name);
      setSelectedTemplateId(newTpl.id);
      setStudioNotice(
        `Loaded "${file.name}" into Word Format Studio with preserved spacing and 3-category tags.`
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Unable to read uploaded template.');
    } finally {
      setIsLoadingTemplate(false);
      if (directUploadRef.current) directUploadRef.current.value = '';
    }
  };

  // Merge live blueprint nodes with buffered edits
  const effectiveNodes = useMemo<TemplateBlueprintNode[]>(() => {
    const raw = workingTemplate?.blueprint?.nodes || [];
    return raw.map((node) => {
      const tEd = textEdits[node.nodeId];
      const fEd = styleEdits[node.nodeId];
      const ov = nodeOverrides[node.nodeId];
      const bSp = blockSpacingEdits[node.nodeId];

      const role = ov?.role || node.role;
      const lockMode = ov?.lockMode || node.lockMode;
      const category = ov?.category || node.category || inferSlotCategory(role, lockMode);

      const mergedSpacing: TemplateSpacingProfile = {
        ...(node.spacing || {}),
        ...(globalSpacingEdit || {}),
        ...(bSp || {}),
        ...(ov?.wordSpacingPt !== undefined ? { wordSpacingPt: ov.wordSpacingPt } : {}),
      };

      const mergedFormatting: TemplateBlockFormatting = {
        ...(node.formatting || {}),
        ...globalTypographyEdit,
        ...(fEd || {}),
      };

      const nextCells = tEd?.cells ?? node.cells;
      const nextText =
        tEd?.text !== undefined
          ? tEd.text
          : nextCells
            ? nextCells.filter(Boolean).join(' | ')
            : node.text;

      return {
        ...node,
        role,
        lockMode,
        category,
        text: nextText,
        cells: nextCells,
        spacing: mergedSpacing,
        formatting: mergedFormatting,
      };
    });
  }, [
    workingTemplate,
    textEdits,
    styleEdits,
    globalSpacingEdit,
    blockSpacingEdits,
    globalTypographyEdit,
    nodeOverrides,
  ]);

  const categoryCounts = useMemo(() => {
    let constant = 0;
    let changeable = 0;
    let replaceable = 0;
    for (const n of effectiveNodes) {
      const cat = n.category || inferSlotCategory(n.role, n.lockMode);
      if (cat === 'constant') constant++;
      else if (cat === 'changeable') changeable++;
      else replaceable++;
    }
    return { all: effectiveNodes.length, constant, changeable, replaceable };
  }, [effectiveNodes]);

  const filteredInspectorNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return effectiveNodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => {
        const cat = node.category || inferSlotCategory(node.role, node.lockMode);
        if (categoryFilter !== 'all' && cat !== categoryFilter) return false;
        if (!q) return true;
        return (
          node.text.toLowerCase().includes(q) ||
          node.role.toLowerCase().includes(q) ||
          cat.includes(q)
        );
      });
  }, [effectiveNodes, categoryFilter, searchQuery]);

  const canvasGroups = useMemo(() => buildCanvasGroups(effectiveNodes), [effectiveNodes]);

  const selectedNode = useMemo(
    () => effectiveNodes.find((n) => n.nodeId === selectedNodeId) || null,
    [effectiveNodes, selectedNodeId]
  );

  // Active spacing / typography values shown in the ribbon (reflecting scope: selected block vs global document)
  const docTypography = workingTemplate?.blueprint?.defaultTypography;
  const activeFontFamily =
    (spacingScope === 'block' && selectedNode?.formatting?.fontFamily) ||
    globalTypographyEdit.fontFamily ||
    docTypography?.fontFamily ||
    workingTemplate?.formattingMeta.primaryFont ||
    'Times New Roman';

  const activeFontSizePt =
    (spacingScope === 'block' && selectedNode?.formatting?.fontSizePt) ||
    globalTypographyEdit.fontSizePt ||
    docTypography?.fontSizePt ||
    12;

  const activeSpacing: TemplateSpacingProfile =
    spacingScope === 'block' && selectedNode
      ? {
          lineSpacing:
            blockSpacingEdits[selectedNode.nodeId]?.lineSpacing ??
            selectedNode.spacing?.lineSpacing ??
            globalSpacingEdit?.lineSpacing ??
            originalDefaultSpacing.lineSpacing ??
            1.15,
          beforePt:
            blockSpacingEdits[selectedNode.nodeId]?.beforePt ??
            selectedNode.spacing?.beforePt ??
            globalSpacingEdit?.beforePt ??
            originalDefaultSpacing.beforePt ??
            0,
          afterPt:
            blockSpacingEdits[selectedNode.nodeId]?.afterPt ??
            selectedNode.spacing?.afterPt ??
            globalSpacingEdit?.afterPt ??
            originalDefaultSpacing.afterPt ??
            6,
          wordSpacingPt:
            blockSpacingEdits[selectedNode.nodeId]?.wordSpacingPt ??
            selectedNode.spacing?.wordSpacingPt ??
            globalSpacingEdit?.wordSpacingPt ??
            originalDefaultSpacing.wordSpacingPt ??
            0,
          letterSpacingPt:
            blockSpacingEdits[selectedNode.nodeId]?.letterSpacingPt ??
            selectedNode.spacing?.letterSpacingPt ??
            globalSpacingEdit?.letterSpacingPt ??
            originalDefaultSpacing.letterSpacingPt ??
            0,
        }
      : {
          lineSpacing:
            globalSpacingEdit?.lineSpacing ?? originalDefaultSpacing.lineSpacing ?? 1.15,
          beforePt: globalSpacingEdit?.beforePt ?? originalDefaultSpacing.beforePt ?? 0,
          afterPt: globalSpacingEdit?.afterPt ?? originalDefaultSpacing.afterPt ?? 6,
          wordSpacingPt:
            globalSpacingEdit?.wordSpacingPt ?? originalDefaultSpacing.wordSpacingPt ?? 0,
          letterSpacingPt:
            globalSpacingEdit?.letterSpacingPt ?? originalDefaultSpacing.letterSpacingPt ?? 0,
        };

  const hasDirtyChanges =
    Object.keys(textEdits).length > 0 ||
    Object.keys(styleEdits).length > 0 ||
    Boolean(globalSpacingEdit) ||
    Object.keys(blockSpacingEdits).length > 0 ||
    Object.keys(globalTypographyEdit).length > 0 ||
    Object.keys(nodeOverrides).length > 0;

  const updateSpacingValue = (patch: Partial<TemplateSpacingProfile>) => {
    setKeepOriginalSpacing(false);
    if (spacingScope === 'block' && selectedNodeId) {
      setBlockSpacingEdits((prev) => ({
        ...prev,
        [selectedNodeId]: { ...(prev[selectedNodeId] || {}), ...patch },
      }));
    } else {
      setGlobalSpacingEdit((prev) => ({ ...(prev || {}), ...patch }));
    }
  };

  const handleToggleKeepOriginalSpacing = () => {
    setKeepOriginalSpacing(true);
    setGlobalSpacingEdit(undefined);
    setBlockSpacingEdits({});
    setStudioNotice('Spacing reset to match the uploaded format’s original values.');
  };

  const updateSelectedBlockFormatting = (patch: Partial<TemplateBlockFormatting>) => {
    if (spacingScope === 'block' && selectedNodeId) {
      setStyleEdits((prev) => ({
        ...prev,
        [selectedNodeId]: { ...(prev[selectedNodeId] || {}), ...patch },
      }));
    } else if (patch.fontFamily || patch.fontSizePt) {
      setGlobalTypographyEdit((prev) => ({
        ...prev,
        ...(patch.fontFamily ? { fontFamily: patch.fontFamily } : {}),
        ...(patch.fontSizePt !== undefined ? { fontSizePt: patch.fontSizePt } : {}),
      }));
    } else if (selectedNodeId) {
      setStyleEdits((prev) => ({
        ...prev,
        [selectedNodeId]: { ...(prev[selectedNodeId] || {}), ...patch },
      }));
    }
  };

  const handleSetNodeCategory = (node: TemplateBlueprintNode, nextCategory: TemplateSlotCategory) => {
    const synced = defaultRoleForCategory(nextCategory, node);
    setNodeOverrides((prev) => ({
      ...prev,
      [node.nodeId]: {
        ...(prev[node.nodeId] || {}),
        category: nextCategory,
        role: synced.role,
        lockMode: synced.lockMode,
      },
    }));
  };

  const handleSetNodeRole = (nodeId: string, nextRole: TemplateSlotRole) => {
    const lockMode: TemplateNodeLockMode =
      nextRole === 'keep_verbatim'
        ? 'keep_verbatim'
        : nextRole === 'optional_deletable'
          ? 'delete_if_unused'
          : 'auto';
    const nextCat = inferSlotCategory(nextRole, lockMode);
    setNodeOverrides((prev) => ({
      ...prev,
      [nodeId]: {
        ...(prev[nodeId] || {}),
        role: nextRole,
        lockMode,
        category: nextCat,
      },
    }));
  };

  const focusNodeInCanvas = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    const el = blockCanvasRefs.current[nodeId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleSaveFormatChanges = async (downloadAfter = false) => {
    if (!workingTemplate) return;
    const baseArchive = workingTemplate.docxBinaryBase64 || originalArchiveBase64;
    if (!baseArchive) {
      setStudioError('No .docx/.odt archive loaded for this format.');
      return;
    }

    setIsSaving(true);
    setStudioError(null);
    setStudioNotice(null);
    try {
      // Merge existing template overrides so previous manual categorizations persist across saves
      const mergedNodeOverrides: NonNullable<
        Parameters<typeof applyTemplateFormatEditsOnServer>[2]['nodeOverrides']
      > = {};
      for (const n of workingTemplate.blueprint?.nodes || []) {
        const ov = nodeOverrides[n.nodeId];
        mergedNodeOverrides[n.nodeId] = {
          role: ov?.role || n.role,
          category: ov?.category || n.category || inferSlotCategory(n.role, n.lockMode),
          lockMode: ov?.lockMode || n.lockMode,
          wordSpacingPt: ov?.wordSpacingPt ?? n.spacing?.wordSpacingPt,
        };
      }

      const result = await applyTemplateFormatEditsOnServer(baseArchive, workingTemplate.fileName, {
        textEdits: Object.keys(textEdits).length > 0 ? textEdits : undefined,
        styleEdits: Object.keys(styleEdits).length > 0 ? styleEdits : undefined,
        globalSpacing: keepOriginalSpacing ? undefined : globalSpacingEdit,
        blockSpacingEdits:
          !keepOriginalSpacing && Object.keys(blockSpacingEdits).length > 0
            ? blockSpacingEdits
            : undefined,
        globalTypography:
          globalTypographyEdit.fontFamily || globalTypographyEdit.fontSizePt !== undefined
            ? globalTypographyEdit
            : undefined,
        nodeOverrides: mergedNodeOverrides,
      });

      const nextBlueprint: TemplateBlueprint = result.blueprint;
      const lineStr = nextBlueprint.defaultSpacing?.lineSpacing
        ? `${nextBlueprint.defaultSpacing.lineSpacing}x`
        : workingTemplate.formattingMeta.lineSpacing;

      const updatedTemplate: MasterTemplate = {
        ...workingTemplate,
        docxBinaryBase64: result.updatedBase64,
        extractedPreviewText: result.extractedText || workingTemplate.extractedPreviewText,
        blueprint: nextBlueprint,
        formattingMeta: {
          ...workingTemplate.formattingMeta,
          primaryFont: nextBlueprint.defaultTypography?.fontFamily || workingTemplate.formattingMeta.primaryFont,
          fontSize: nextBlueprint.defaultTypography?.fontSizePt
            ? `${nextBlueprint.defaultTypography.fontSizePt} pt`
            : workingTemplate.formattingMeta.fontSize,
          lineSpacing: lineStr,
          defaultSpacing: nextBlueprint.defaultSpacing,
        },
        uploadedAt: new Date().toISOString(),
      };

      await onSaveTemplate(updatedTemplate);
      await onLogAudit(
        'Updated Word Format & Spacing',
        'Template',
        `${updatedTemplate.name} (Constant: ${nextBlueprint.summary.constantCount}, Changeable: ${nextBlueprint.summary.changeableCount}, Replaceable: ${nextBlueprint.summary.replaceableCount})`
      );

      setWorkingTemplate(updatedTemplate);
      setOriginalArchiveBase64(result.updatedBase64);
      setOriginalDefaultSpacing(nextBlueprint.defaultSpacing || {});
      resetPendingEdits();
      setStudioNotice(
        `Saved format, spacing, and 3-category tags directly to "${updatedTemplate.name}".`
      );

      if (downloadAfter) {
        const isOdt = updatedTemplate.fileName.toLowerCase().endsWith('.odt');
        triggerDownloadBytes(
          base64ToUint8Array(result.updatedBase64),
          updatedTemplate.fileName,
          isOdt
            ? 'application/vnd.oasis.opendocument.text'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
      }
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : 'Unable to save format changes to template.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const paperSize = docTypography?.paperSize || workingTemplate?.pageSetup?.paperSize || 'A4';
  const paperMargins = docTypography?.marginsIn || workingTemplate?.pageSetup?.margins || DEFAULT_PAGE_SETUP.margins;

  return (
    <div className="space-y-4">
      {/* Studio Top Bar: Format Source, Metadata Summary, Save & Export */}
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="min-w-[240px]">
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              Active Format File
            </label>
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="w-full px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-[#0A1628] dark:text-slate-100"
            >
              {templates.length === 0 && <option value="">No saved formats — upload one</option>}
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.fileName})
                </option>
              ))}
            </select>
          </div>

          <div className="pt-4 flex items-center gap-2">
            <label className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors">
              <Upload className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
              Open .docx / .odt
              <input
                ref={directUploadRef}
                type="file"
                accept=".docx,.odt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text"
                onChange={handleDirectUploadInStudio}
                className="hidden"
              />
            </label>
          </div>

          {workingTemplate && (
            <div className="pt-4 text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
              {workingTemplate.fileName.toLowerCase().endsWith('.odt') ? 'ODT' : 'DOCX'} ·{' '}
              {categoryCounts.all} Blocks · 1. Constant: {categoryCounts.constant} · 2. Changeable:{' '}
              {categoryCounts.changeable} · 3. Replaceable: {categoryCounts.replaceable}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!workingTemplate || isSaving || isLoadingTemplate}
            onClick={() => void handleSaveFormatChanges(true)}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-50 text-slate-700 dark:text-slate-200 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Save & Download
          </button>
          <button
            type="button"
            disabled={!workingTemplate || isSaving || isLoadingTemplate}
            onClick={() => void handleSaveFormatChanges(false)}
            className="px-4 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {isSaving ? 'Saving Format...' : hasDirtyChanges ? 'Save Format Changes *' : 'Save Format Changes'}
          </button>
        </div>
      </div>

      {studioError && (
        <div className="px-4 py-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl text-xs text-red-800 dark:text-red-300">
          {studioError}
        </div>
      )}
      {studioNotice && (
        <div className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl text-xs text-emerald-900 dark:text-emerald-300">
          {studioNotice}
        </div>
      )}

      {!workingTemplate && !isLoadingTemplate ? (
        <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-12 text-center space-y-3">
          <FileText className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto" />
          <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
            Open a Word (.docx) or LibreOffice (.odt) format to start editing interactively
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
            Upload your existing court petition or bail template. Its word spacing, line spacing, paragraph spacing, margins, and table geometry are preserved while you organize blocks into Constant, Changeable, and Replaceable sections.
          </p>
          <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg cursor-pointer transition-colors">
            <Upload className="w-3.5 h-3.5" />
            Upload .docx / .odt Format
            <input
              type="file"
              accept=".docx,.odt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text"
              onChange={handleDirectUploadInStudio}
              className="hidden"
            />
          </label>
        </div>
      ) : (
        <>
          {/* MS Word Interactive Ribbon: Formatting + Spacing Controls */}
          <div className="bg-[#F3F4F6] dark:bg-[#0B0E14] border border-slate-300 dark:border-[#1E2533] rounded-xl px-4 py-3 space-y-2.5">
            {/* Row 1: Typography, Weight, Alignment */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={activeFontFamily}
                  onChange={(e) => updateSelectedBlockFormatting({ fontFamily: e.target.value })}
                  title="Font Family"
                  className="px-2.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs text-slate-900 dark:text-slate-100"
                >
                  {!['Times New Roman', 'Liberation Serif', 'Georgia', 'Arial', 'Mangal'].includes(
                    activeFontFamily
                  ) && <option value={activeFontFamily}>{activeFontFamily}</option>}
                  <option value="Times New Roman">Times New Roman</option>
                  <option value="Liberation Serif">Liberation Serif</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Arial">Arial</option>
                  <option value="Mangal">Mangal</option>
                </select>

                <select
                  value={activeFontSizePt}
                  onChange={(e) =>
                    updateSelectedBlockFormatting({ fontSizePt: Number(e.target.value) })
                  }
                  title="Font Size (pt)"
                  className="px-2 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                >
                  {![10, 11, 12, 13, 14, 15, 16, 18].includes(activeFontSizePt) && (
                    <option value={activeFontSizePt}>{activeFontSizePt} pt</option>
                  )}
                  {[10, 11, 12, 13, 14, 15, 16, 18].map((pt) => (
                    <option key={pt} value={pt}>
                      {pt} pt
                    </option>
                  ))}
                </select>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                <button
                  type="button"
                  disabled={!selectedNode}
                  onClick={() =>
                    updateSelectedBlockFormatting({
                      bold: !selectedNode?.formatting?.bold,
                    })
                  }
                  title="Toggle Bold on Selected Block"
                  className={`p-1.5 border rounded-lg transition-colors ${
                    selectedNode?.formatting?.bold
                      ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                      : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!selectedNode}
                  onClick={() =>
                    updateSelectedBlockFormatting({
                      italic: !selectedNode?.formatting?.italic,
                    })
                  }
                  title="Toggle Italic on Selected Block"
                  className={`p-1.5 border rounded-lg transition-colors ${
                    selectedNode?.formatting?.italic
                      ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                      : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!selectedNode}
                  onClick={() =>
                    updateSelectedBlockFormatting({
                      underline: !selectedNode?.formatting?.underline,
                    })
                  }
                  title="Toggle Underline on Selected Block"
                  className={`p-1.5 border rounded-lg transition-colors ${
                    selectedNode?.formatting?.underline
                      ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                      : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                {(
                  [
                    { key: 'left', icon: AlignLeft, label: 'Align Left' },
                    { key: 'center', icon: AlignCenter, label: 'Align Center' },
                    { key: 'right', icon: AlignRight, label: 'Align Right' },
                    { key: 'justify', icon: AlignJustify, label: 'Justify' },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = selectedNode?.formatting?.align === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={!selectedNode}
                      onClick={() => updateSelectedBlockFormatting({ align: item.key })}
                      title={item.label}
                      className={`p-1.5 border rounded-lg transition-colors ${
                        active
                          ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                          : 'bg-white dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>

              {/* Scope Switch + Original Format Indicator */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="flex items-center bg-slate-200/80 dark:bg-[#07090D] border border-transparent dark:border-[#1E2533] p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setSpacingScope('global')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                      spacingScope === 'global'
                        ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Whole Document
                  </button>
                  <button
                    type="button"
                    disabled={!selectedNode}
                    onClick={() => setSpacingScope('block')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md whitespace-nowrap shrink-0 disabled:opacity-40 transition-colors ${
                      spacingScope === 'block'
                        ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Selected Block
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleToggleKeepOriginalSpacing}
                  title="Keep original Word, Line, and Paragraph spacing from the uploaded format"
                  className="px-2.5 py-1 text-[11px] font-medium bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset to Format Original
                </button>
              </div>
            </div>

            {/* Row 2: Exact Spacing Controls (Word Spacing, Letter Spacing, Line Spacing, Paragraph Before/After) */}
            <div className="pt-2 border-t border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Word Spacing (pt):</span>
                  <input
                    type="number"
                    step="0.5"
                    min="-4"
                    max="24"
                    value={activeSpacing.wordSpacingPt ?? 0}
                    onChange={(e) =>
                      updateSpacingValue({ wordSpacingPt: Number(e.target.value) || 0 })
                    }
                    className="w-16 px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Char Tracking (pt):</span>
                  <input
                    type="number"
                    step="0.25"
                    min="-3"
                    max="12"
                    value={activeSpacing.letterSpacingPt ?? 0}
                    onChange={(e) =>
                      updateSpacingValue({ letterSpacingPt: Number(e.target.value) || 0 })
                    }
                    className="w-16 px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Line Spacing:</span>
                  <select
                    value={String(activeSpacing.lineSpacing ?? 1.15)}
                    onChange={(e) =>
                      updateSpacingValue({ lineSpacing: Number(e.target.value) || 1.15 })
                    }
                    className="px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  >
                    {![1, 1.15, 1.5, 2].includes(activeSpacing.lineSpacing ?? 1.15) && (
                      <option value={String(activeSpacing.lineSpacing)}>
                        {activeSpacing.lineSpacing}x
                      </option>
                    )}
                    <option value="1">1.0x</option>
                    <option value="1.15">1.15x</option>
                    <option value="1.5">1.5x</option>
                    <option value="2">2.0x</option>
                  </select>
                  <input
                    type="number"
                    step="0.05"
                    min="0.8"
                    max="3.5"
                    value={activeSpacing.lineSpacing ?? 1.15}
                    onChange={(e) =>
                      updateSpacingValue({
                        lineSpacing: Math.max(0.8, Math.min(3.5, Number(e.target.value) || 1.15)),
                      })
                    }
                    className="w-16 px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Para Before (pt):</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="72"
                    value={activeSpacing.beforePt ?? 0}
                    onChange={(e) =>
                      updateSpacingValue({ beforePt: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className="w-14 px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Para After (pt):</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="72"
                    value={activeSpacing.afterPt ?? 6}
                    onChange={(e) =>
                      updateSpacingValue({ afterPt: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className="w-14 px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                Template Original: Line {originalDefaultSpacing.lineSpacing ?? 'Auto'}x · Before{' '}
                {originalDefaultSpacing.beforePt ?? 0}pt · After{' '}
                {originalDefaultSpacing.afterPt ?? 0}pt · Char{' '}
                {originalDefaultSpacing.letterSpacingPt ?? 0}pt
                {keepOriginalSpacing ? ' (Preserved)' : ' (Custom Override Active)'}
              </div>
            </div>
          </div>

          {/* 2-Column Interactive Word Studio Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            {/* LEFT: Interactive MS-Word Document Canvas */}
            <div className="lg:col-span-7 xl:col-span-8 bg-[#D1D5DB] dark:bg-[#05070A] border border-slate-300 dark:border-[#1E2533] rounded-xl overflow-hidden flex flex-col">
              {/* Selected Block Quick Classification Bar */}
              {selectedNode && (
                <div className="bg-white dark:bg-[#0B0E14] border-b border-slate-300 dark:border-[#1E2533] px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                      Block #{effectiveNodes.findIndex((n) => n.nodeId === selectedNode.nodeId) + 1}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-[11px] text-slate-600 dark:text-slate-300 uppercase">
                      {selectedNode.kind === 'table_row'
                        ? 'Table Row'
                        : selectedNode.kind === 'heading'
                          ? 'Heading'
                          : 'Paragraph'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['constant', 'changeable', 'replaceable'] as TemplateSlotCategory[]).map(
                      (cat) => {
                        const isActive =
                          (selectedNode.category ||
                            inferSlotCategory(selectedNode.role, selectedNode.lockMode)) === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => handleSetNodeCategory(selectedNode, cat)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                              isActive
                                ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                                : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 border-slate-300 dark:border-[#232B3A] hover:bg-slate-50 dark:hover:bg-[#131926]'
                            }`}
                          >
                            {CATEGORY_META[cat].numberPrefix} {CATEGORY_META[cat].shortLabel}
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>
              )}

              {/* Scrollable Desk + Ruler + Paper Sheet */}
              <div className="p-5 overflow-auto max-h-[760px] flex-1">
                {isLoadingTemplate ? (
                  <div className="bg-white border border-slate-300 p-10 mx-auto max-w-[210mm] text-center text-xs text-slate-500">
                    Loading document layout, spacing rules, and structural classification...
                  </div>
                ) : (
                  <>
                    {/* Visual Inch Ruler */}
                    <div
                      className="mx-auto bg-[#F9FAFB] border border-slate-300 border-b-0 px-2 py-1 flex justify-between text-[10px] font-mono-tabular text-slate-500 select-none"
                      style={{ width: paperSize === 'LEGAL' ? '215.9mm' : '210mm' }}
                    >
                      <span>0&quot;</span>
                      <span>1&quot;</span>
                      <span>2&quot;</span>
                      <span>3&quot;</span>
                      <span>4&quot;</span>
                      <span>5&quot;</span>
                      <span>6&quot;</span>
                      <span>7&quot;</span>
                      <span>{paperSize === 'LEGAL' ? '8.5"' : '8.27"'}</span>
                    </div>

                    {/* Interactive Paper Sheet */}
                    <div
                      className="mx-auto bg-white text-[#111827] border border-slate-400"
                      style={{
                        width: paperSize === 'LEGAL' ? '215.9mm' : '210mm',
                        minHeight: paperSize === 'LEGAL' ? '355.6mm' : '297mm',
                        paddingTop: `${paperMargins.top}in`,
                        paddingBottom: `${paperMargins.bottom}in`,
                        paddingLeft: `${paperMargins.left}in`,
                        paddingRight: `${paperMargins.right}in`,
                      }}
                    >
                      {canvasGroups.map((group) => {
                        if (group.type === 'table') {
                          return (
                            <table
                              key={group.tableKey}
                              className="w-full border-collapse my-2"
                            >
                              <tbody>
                                {group.rows.map(({ node }) => {
                                  const isSelected = node.nodeId === selectedNodeId;
                                  const cat =
                                    node.category || inferSlotCategory(node.role, node.lockMode);
                                  const sp = node.spacing || {};
                                  const fmt = node.formatting || {};
                                  const cells =
                                    node.cells && node.cells.length > 0 ? node.cells : [node.text];

                                  return (
                                    <tr
                                      key={node.nodeId}
                                      ref={(el) => {
                                        blockCanvasRefs.current[node.nodeId] = el;
                                      }}
                                      onClick={() => setSelectedNodeId(node.nodeId)}
                                      className={`cursor-pointer transition-colors ${
                                        isSelected
                                          ? 'bg-amber-50/50 outline outline-1 outline-[#B4882E]'
                                          : 'hover:bg-slate-50/70'
                                      }`}
                                    >
                                      {cells.map((cellVal, cellIdx) => (
                                        <td
                                          key={`${node.nodeId}-c-${cellIdx}`}
                                          className="border border-slate-300 p-1.5 align-top"
                                          style={{
                                            fontFamily: `"${fmt.fontFamily || activeFontFamily}", "Noto Sans Devanagari", Georgia, serif`,
                                            fontSize: `${fmt.fontSizePt || activeFontSizePt}pt`,
                                            lineHeight: sp.lineSpacing ?? activeSpacing.lineSpacing ?? 1.15,
                                            letterSpacing:
                                              sp.letterSpacingPt !== undefined
                                                ? `${sp.letterSpacingPt}pt`
                                                : undefined,
                                            wordSpacing:
                                              sp.wordSpacingPt !== undefined
                                                ? `${sp.wordSpacingPt}pt`
                                                : undefined,
                                            fontWeight: fmt.bold ? 700 : 400,
                                            fontStyle: fmt.italic ? 'italic' : 'normal',
                                            textDecoration: fmt.underline ? 'underline' : 'none',
                                            textAlign: fmt.align || 'left',
                                          }}
                                        >
                                          {isSelected ? (
                                            <textarea
                                              rows={Math.max(1, cellVal.split('\n').length)}
                                              value={cellVal}
                                              onChange={(e) => {
                                                const updatedCells = [...cells];
                                                updatedCells[cellIdx] = e.target.value;
                                                setTextEdits((prev) => ({
                                                  ...prev,
                                                  [node.nodeId]: { cells: updatedCells },
                                                }));
                                              }}
                                              className="w-full bg-white/90 border border-[#B4882E]/50 rounded px-1 py-0.5 focus:outline-none resize-y"
                                              style={{
                                                font: 'inherit',
                                                letterSpacing: 'inherit',
                                                wordSpacing: 'inherit',
                                                textAlign: fmt.align || 'left',
                                              }}
                                            />
                                          ) : (
                                            <div className="whitespace-pre-wrap">
                                              {cellVal || '\u00A0'}
                                            </div>
                                          )}
                                        </td>
                                      ))}
                                      <td className="border-0 pl-1.5 align-middle w-20 select-none">
                                        <span className={`text-[10px] font-medium ${CATEGORY_META[cat].badgeTextClass}`}>
                                          {CATEGORY_META[cat].numberPrefix} {CATEGORY_META[cat].shortLabel}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          );
                        }

                        const { node } = group;
                        const isSelected = node.nodeId === selectedNodeId;
                        const cat = node.category || inferSlotCategory(node.role, node.lockMode);
                        const sp = node.spacing || {};
                        const fmt = node.formatting || {};

                        return (
                          <div
                            key={node.nodeId}
                            ref={(el) => {
                              blockCanvasRefs.current[node.nodeId] = el;
                            }}
                            onClick={() => setSelectedNodeId(node.nodeId)}
                            className={`group relative rounded px-1.5 py-0.5 cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-amber-50/40 ring-1 ring-[#B4882E]'
                                : 'hover:bg-slate-100/70'
                            }`}
                            style={{
                              marginTop: `${sp.beforePt ?? 0}pt`,
                              marginBottom: `${sp.afterPt ?? 4}pt`,
                            }}
                          >
                            <div
                              style={{
                                fontFamily: `"${fmt.fontFamily || activeFontFamily}", "Noto Sans Devanagari", Georgia, serif`,
                                fontSize: `${fmt.fontSizePt || activeFontSizePt}pt`,
                                lineHeight: sp.lineSpacing ?? activeSpacing.lineSpacing ?? 1.15,
                                letterSpacing:
                                  sp.letterSpacingPt !== undefined
                                    ? `${sp.letterSpacingPt}pt`
                                    : undefined,
                                wordSpacing:
                                  sp.wordSpacingPt !== undefined
                                    ? `${sp.wordSpacingPt}pt`
                                    : undefined,
                                fontWeight: fmt.bold ? 700 : 400,
                                fontStyle: fmt.italic ? 'italic' : 'normal',
                                textDecoration: fmt.underline ? 'underline' : 'none',
                                textAlign: fmt.align || 'justify',
                              }}
                            >
                              {isSelected ? (
                                <textarea
                                  rows={Math.max(2, Math.ceil(node.text.length / 72))}
                                  value={node.text}
                                  onChange={(e) =>
                                    setTextEdits((prev) => ({
                                      ...prev,
                                      [node.nodeId]: { text: e.target.value },
                                    }))
                                  }
                                  className="w-full bg-white border border-[#B4882E]/50 rounded px-1.5 py-1 focus:outline-none resize-y"
                                  style={{
                                    font: 'inherit',
                                    letterSpacing: 'inherit',
                                    wordSpacing: 'inherit',
                                    textAlign: fmt.align || 'justify',
                                  }}
                                />
                              ) : (
                                <div className="whitespace-pre-wrap">{node.text}</div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* RIGHT: 3-Category Classification & Spacing Inspector */}
            <div className="lg:col-span-5 xl:col-span-4 bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl flex flex-col overflow-hidden max-h-[805px]">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1E2533] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                    3-Category Format Structure
                  </h4>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                    Click any item to edit on page
                  </span>
                </div>

                {/* Single-line Category Filter Tabs */}
                <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-[#0B0E14] border border-transparent dark:border-[#1E2533] rounded-lg text-[11px]">
                  {(
                    [
                      { id: 'all', label: `All (${categoryCounts.all})` },
                      { id: 'constant', label: `1. Const (${categoryCounts.constant})` },
                      { id: 'changeable', label: `2. Change (${categoryCounts.changeable})` },
                      { id: 'replaceable', label: `3. Replace (${categoryCounts.replaceable})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryFilter(tab.id)}
                      className={`py-1.5 px-1.5 font-medium rounded-md truncate whitespace-nowrap shrink-0 transition-colors ${
                        categoryFilter === tab.id
                          ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {categoryFilter !== 'all' ? (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    <span className="font-semibold text-[#0A1628] dark:text-slate-100">
                      {CATEGORY_META[categoryFilter].numberPrefix}{' '}
                      {CATEGORY_META[categoryFilter].shortLabel}:{' '}
                    </span>
                    {CATEGORY_META[categoryFilter].description}
                  </p>
                ) : (
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 leading-snug">
                    <div>
                      <span className="font-semibold text-slate-800 dark:text-slate-200">1. Constant:</span> Headings, declarations & fixed Index/Table headers kept verbatim.
                    </div>
                    <div>
                      <span className="font-semibold text-[#8C6419] dark:text-[#D4AE5D]">2. Changeable:</span> Petitioners, Respondents, Case No., Prayer & Counsel added/removed per petition.
                    </div>
                    <div>
                      <span className="font-semibold text-[#0A1628] dark:text-slate-100">3. Replaceable:</span> Facts, Grounds, Brief of Case, Index, List of Documents & Chronology rows replaced while sustaining format.
                    </div>
                  </div>
                )}

                {/* Search Box */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter blocks by text or role..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                  />
                </div>
              </div>

              {/* Block List */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2533]">
                {filteredInspectorNodes.map(({ node, index }) => {
                  const isSelected = node.nodeId === selectedNodeId;
                  const cat = node.category || inferSlotCategory(node.role, node.lockMode);
                  const sp = node.spacing || {};
                  return (
                    <div
                      key={node.nodeId}
                      onClick={() => focusNodeInCanvas(node.nodeId)}
                      className={`px-3.5 py-2.5 cursor-pointer space-y-1.5 transition-colors ${
                        isSelected
                          ? 'bg-amber-50/40 dark:bg-[#C59B43]/10'
                          : 'hover:bg-slate-50/80 dark:hover:bg-[#0B0E14]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono-tabular text-slate-400 dark:text-slate-500">#{index + 1}</span>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="text-slate-500 dark:text-slate-400 uppercase">
                            {node.kind === 'table_row'
                              ? 'Row'
                              : node.kind === 'heading'
                                ? 'Heading'
                                : 'Para'}
                          </span>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                            Line {sp.lineSpacing ?? 'Auto'}x · {sp.beforePt ?? 0}/{sp.afterPt ?? 0}pt
                          </span>
                        </div>
                        <span className={`font-semibold whitespace-nowrap shrink-0 ${CATEGORY_META[cat].badgeTextClass}`}>
                          {CATEGORY_META[cat].numberPrefix} {CATEGORY_META[cat].shortLabel}
                        </span>
                      </div>

                      <div className="text-xs text-[#0A1628] dark:text-slate-200 line-clamp-2">{node.text}</div>

                      <div
                        className="flex flex-wrap items-center gap-1.5 pt-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex rounded-lg border border-slate-200 dark:border-[#232B3A] overflow-hidden text-[11px]">
                          {(['constant', 'changeable', 'replaceable'] as TemplateSlotCategory[]).map(
                            (opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => handleSetNodeCategory(node, opt)}
                                className={`px-2 py-0.5 font-medium whitespace-nowrap shrink-0 transition-colors ${
                                  cat === opt
                                    ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black'
                                    : 'bg-white dark:bg-[#0D1119] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#131926]'
                                }`}
                              >
                                {CATEGORY_META[opt].numberPrefix} {CATEGORY_META[opt].shortLabel}
                              </button>
                            )
                          )}
                        </div>

                        <select
                          value={node.role}
                          onChange={(e) =>
                            handleSetNodeRole(node.nodeId, e.target.value as TemplateSlotRole)
                          }
                          className="flex-1 min-w-[140px] px-2 py-0.5 text-[11px] border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200"
                        >
                          {ROLE_GROUPS.map((grp) => (
                            <optgroup key={grp.category} label={grp.groupLabel}>
                              {grp.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}

                {filteredInspectorNodes.length === 0 && (
                  <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No blocks match this filter or search query.
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
