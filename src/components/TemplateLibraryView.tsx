import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  Italic,
  List,
  ListOrdered,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
  Underline,
  Upload,
} from 'lucide-react';
import {
  CourtFontFamily,
  CourtFormattingProfile,
  CourtPaperSize,
  DraftLanguage,
  MasterTemplate,
  ProceedingCategory,
  StatutoryRegime,
  TemplateBlueprint,
  TemplateFormattingMetadata,
  TemplateNodeLockMode,
  TemplatePart,
  TemplateSlotCategory,
  TemplateSlotRole,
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
  TEMPLATE_FIELD_TOKENS,
  triggerDownloadBytes,
} from '../services/documentEngine';
import {
  CURRENT_BLUEPRINT_VERSION,
  inferSlotCategory,
  inspectTemplateArchiveOnServer,
  renderClonedArchivePreviewHtml,
} from '../services/templateCloneClient';
import { WordFormatStudio } from './WordFormatStudio';
import {
  filterSavedTemplates,
  formatBlueprintSummary,
  formatMarginSummary,
  type SavedFormatSourceFilter,
} from '../utils/templateFormatHelpers';

interface TemplateLibraryViewProps {
  templates: MasterTemplate[];
  proceedings: ProceedingCategory[];
  readOnly?: boolean;
  onSaveTemplate: (template: MasterTemplate) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const REGIMES: StatutoryRegime[] = [
  'BNS / BNSS / BSA (New Criminal Laws, w.e.f. 01.07.2024)',
  'IPC / CrPC / Indian Evidence Act (Pre-01.07.2024 / Savings Sec. 531 BNSS)',
  'Constitutional & Statutory Special Acts',
  'CPC / Civil & Family Laws',
  'Motor Vehicles Act, 1988',
];

export const TemplateLibraryView: React.FC<TemplateLibraryViewProps> = ({
  templates,
  proceedings,
  readOnly = false,
  onSaveTemplate,
  onDeleteTemplate,
  onLogAudit,
}) => {
  const allProceedings = proceedings.flatMap((c) => c.items);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  const [activeTab, setActiveTab] = useState<'builder' | 'upload' | 'word_studio' | 'saved'>(
    () => (readOnly ? 'saved' : 'builder')
  );
  const [wordStudioTemplateId, setWordStudioTemplateId] = useState<string | null>(null);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);

  // Template Metadata
  const [name, setName] = useState('');
  const [proceedingTypeId, setProceedingTypeId] = useState(allProceedings[0]?.id || '');
  const [court, setCourt] = useState(MADHYA_PRADESH_COURTS[0]);
  const [language, setLanguage] = useState<DraftLanguage>('English');
  const [statutoryRegime, setStatutoryRegime] = useState<StatutoryRegime>(REGIMES[0]);
  const [isApprovedMaster, setIsApprovedMaster] = useState(true);

  // LibreOffice Page & Typography Setup
  const [pageSetup, setPageSetup] = useState<CourtFormattingProfile>(DEFAULT_PAGE_SETUP);

  // Multi-Part Petition Structure (Part 1 Index, Part 2 Chronology [Optional], Part 3 Memo of Petition, + Custom)
  const [parts, setParts] = useState<TemplatePart[]>(() => createBlankMultiPartStructure());
  const [activePartId, setActivePartId] = useState<string>('part-index');
  const [selectedFieldToken, setSelectedFieldToken] = useState<string>(
    TEMPLATE_FIELD_TOKENS[0].token
  );
  const [builderNotice, setBuilderNotice] = useState<string | null>(null);

  // Upload File Mode state
  const [uploadedFileMeta, setUploadedFileMeta] = useState<{
    fileName: string;
    fileSizeBytes: number;
    docxBinaryBase64: string;
    extractedPreviewText: string;
    formattingMeta: TemplateFormattingMetadata;
    blueprint?: TemplateBlueprint;
  } | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [isInspectingUpload, setIsInspectingUpload] = useState(false);
  const [inspectingSavedTpl, setInspectingSavedTpl] = useState<MasterTemplate | null>(null);
  const [savedSearchQuery, setSavedSearchQuery] = useState('');
  const [savedSourceFilter, setSavedSourceFilter] = useState<SavedFormatSourceFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Multi-Template CRUD helpers (Preview, Rename/Recategorize, Replace Archive)
  const replaceArchiveInputRef = useRef<HTMLInputElement | null>(null);
  const replacingTargetTplRef = useRef<MasterTemplate | null>(null);
  const [renamingTpl, setRenamingTpl] = useState<MasterTemplate | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameProcId, setRenameProcId] = useState('');
  const [renameCompatIds, setRenameCompatIds] = useState<string[]>([]);
  const [renameCourt, setRenameCourt] = useState(MADHYA_PRADESH_COURTS[0]);
  const [renameLanguage, setRenameLanguage] = useState<DraftLanguage>('English');
  const [previewModalTpl, setPreviewModalTpl] = useState<{
    name: string;
    subtitle: string;
    html: string;
  } | null>(null);

  const activePart = parts.find((p) => p.id === activePartId) || parts[0];

  // Sync contentEditable DOM when switching active Part or loading template
  useEffect(() => {
    if (readOnly && activeTab !== 'saved') {
      setActiveTab('saved');
    }
  }, [readOnly, activeTab]);

  useEffect(() => {
    if (editorRef.current && activePart) {
      if (editorRef.current.innerHTML !== activePart.htmlContent) {
        editorRef.current.innerHTML = activePart.htmlContent;
      }
    }
  }, [activePartId, editingTemplateId, activeTab]);

  const updateActivePartHtml = (newHtml: string) => {
    setParts((prev) =>
      prev.map((p) => (p.id === activePartId ? { ...p, htmlContent: newHtml } : p))
    );
  };

  const execEditorCommand = (command: string, value?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(command, false, value);
    updateActivePartHtml(editorRef.current.innerHTML);
  };

  const insertHtmlAtCursor = (htmlSnippet: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current.contains(sel.anchorNode)) {
      document.execCommand('insertHTML', false, htmlSnippet);
    } else {
      editorRef.current.innerHTML = `${editorRef.current.innerHTML}${htmlSnippet}`;
    }
    updateActivePartHtml(editorRef.current.innerHTML);
  };

  const handleInsertIndexTable = () => {
    insertHtmlAtCursor(
      `<table style="width: 100%; border-collapse: collapse; margin: 10px 0;" border="1">
        <thead>
          <tr>
            <th style="width: 10%; padding: 6px; text-align: center;">S.No.</th>
            <th style="width: 54%; padding: 6px; text-align: left;">Particulars</th>
            <th style="width: 20%; padding: 6px; text-align: center;">Annexure</th>
            <th style="width: 16%; padding: 6px; text-align: center;">Page No.</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding: 6px; text-align: center;">1.</td>
            <td style="padding: 6px;">Memo of Petition</td>
            <td style="padding: 6px; text-align: center;">—</td>
            <td style="padding: 6px; text-align: center;">1 - </td>
          </tr>
          <tr>{{ANNEXURES_ROWS}}</tr>
        </tbody>
      </table><p><br></p>`
    );
  };

  const handleInsertPartyTable = () => {
    insertHtmlAtCursor(
      `<table data-border="none" style="width: 100%; border-collapse: collapse; border-style: none; margin: 10px 0;">
        <tbody>
          <tr>
            <td style="width: 68%; padding: 4px; vertical-align: top;">{{APPLICANT_DETAILS}}</td>
            <td style="width: 32%; padding: 4px; vertical-align: bottom; text-align: right;"><b>... APPLICANT</b></td>
          </tr>
          <tr>
            <td colspan="2" style="padding: 8px; text-align: center;"><b>VERSUS</b></td>
          </tr>
          <tr>
            <td style="width: 68%; padding: 4px; vertical-align: top;">{{RESPONDENT_DETAILS}}</td>
            <td style="width: 32%; padding: 4px; vertical-align: bottom; text-align: right;"><b>... RESPONDENT</b></td>
          </tr>
        </tbody>
      </table><p><br></p>`
    );
  };

  const handleAddCustomPart = () => {
    const nextNum = parts.length + 1;
    const newPart: TemplatePart = {
      id: `part-custom-${Date.now()}`,
      title: `Part ${nextNum}: Additional Section`,
      role: 'custom',
      isOptional: true,
      enabled: true,
      startOnNewPage: true,
      htmlContent: `<p style="text-align: center;"><b><u>PART ${nextNum}</u></b></p><p><br></p>`,
    };
    setParts((prev) => [...prev, newPart]);
    setActivePartId(newPart.id);
  };

  const handleRemovePart = (partId: string) => {
    if (parts.length <= 1) return;
    const nextParts = parts.filter((p) => p.id !== partId);
    setParts(nextParts);
    if (activePartId === partId) {
      setActivePartId(nextParts[0].id);
    }
  };

  const handleStartBlankBuilder = () => {
    setEditingTemplateId(null);
    setName('');
    setPageSetup(DEFAULT_PAGE_SETUP);
    const freshParts = createBlankMultiPartStructure();
    setParts(freshParts);
    setActivePartId(freshParts[0].id);
    setBuilderNotice('Started standardized MP High Court A4 structure (Index, Chronology [Optional], Memo of Petition, Affidavit, List of Documents).');
    setActiveTab('builder');
  };

  const handleLoadTemplateIntoBuilder = (tpl: MasterTemplate) => {
    setEditingTemplateId(tpl.id);
    setName(tpl.name);
    setProceedingTypeId(tpl.proceedingTypeId);
    setCourt(tpl.court);
    setLanguage(tpl.language);
    setStatutoryRegime(tpl.statutoryRegime);
    setIsApprovedMaster(tpl.isApprovedMaster);
    setPageSetup(tpl.pageSetup || DEFAULT_PAGE_SETUP);
    const loadedParts =
      tpl.parts && tpl.parts.length > 0 ? tpl.parts : createBlankMultiPartStructure();
    setParts(loadedParts);
    setActivePartId(loadedParts[0].id);
    setBuilderNotice(`Loaded "${tpl.name}" into LibreOffice-style Template Builder.`);
    setActiveTab('builder');
  };

  const handleSaveBuilderTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const currentHtmlSynced = parts.map((p) =>
      p.id === activePartId && editorRef.current ? { ...p, htmlContent: editorRef.current.innerHTML } : p
    );
    setParts(currentHtmlSynced);

    const proc = allProceedings.find((p) => p.id === proceedingTypeId);
    const procCategory = proceedings.find((c) => c.items.some((i) => i.id === proceedingTypeId));
    const existingTpl = editingTemplateId ? templates.find((t) => t.id === editingTemplateId) : undefined;
    const nowIso = new Date().toISOString();
    const combinedPlain = currentHtmlSynced
      .map((p) => `${p.title}\n${htmlToPlainText(p.htmlContent)}`)
      .join('\n\n');
    const tokens = Array.from(new Set(combinedPlain.match(/\{\{[A-Z0-9_]+\}\}/g) || []));

    const tplName = name.trim() || `${proc?.name || 'Custom'} Format`;
    const newTemplate: MasterTemplate = {
      id: editingTemplateId || `tpl-${Date.now()}`,
      name: tplName,
      proceedingCategoryId: procCategory?.id,
      proceedingTypeId,
      proceedingName: proc?.name || 'Custom Proceeding',
      compatibleProceedingIds: existingTpl?.compatibleProceedingIds?.length
        ? Array.from(new Set([proceedingTypeId, ...existingTpl.compatibleProceedingIds]))
        : [proceedingTypeId],
      court,
      language,
      statutoryRegime,
      builderMode: 'libreoffice-parts',
      pageSetup,
      parts: currentHtmlSynced,
      documentStructure: currentHtmlSynced
        .map((p) => `${p.title}${p.isOptional ? ' (Optional)' : ''}`)
        .join(' -> '),
      formattingInstructions: `${pageSetup.paperSize} | ${pageSetup.fontFamily} ${pageSetup.bodyFontSizePt}pt | ${pageSetup.lineSpacing}x spacing | Margins L:${pageSetup.margins.left}" R:${pageSetup.margins.right}" T:${pageSetup.margins.top}" B:${pageSetup.margins.bottom}"`,
      fileName: `${tplName.replace(/[^a-zA-Z0-9_-]+/g, '_')}.docx`,
      fileSizeBytes: combinedPlain.length,
      extractedPreviewText: combinedPlain,
      formattingMeta: {
        pageSize: pageSetup.paperSize === 'LEGAL' ? '8.50" × 14.00" (Legal)' : '8.27" × 11.69" (A4)',
        margins: `Left ${pageSetup.margins.left.toFixed(2)}" · Right ${pageSetup.margins.right.toFixed(2)}" · Top ${pageSetup.margins.top.toFixed(2)}" · Bottom ${pageSetup.margins.bottom.toFixed(2)}"`,
        primaryFont: pageSetup.fontFamily,
        fontSize: `${pageSetup.bodyFontSizePt} pt`,
        lineSpacing: `${pageSetup.lineSpacing}x`,
        detectedPlaceholders: tokens,
        paragraphCount: currentHtmlSynced.length,
      },
      isApprovedMaster,
      version: existingTpl ? (existingTpl.version || 1) + 1 : 1,
      uploadedAt: existingTpl?.uploadedAt || nowIso,
      updatedAt: nowIso,
    };

    await onSaveTemplate(newTemplate);
    await onLogAudit(
      editingTemplateId ? 'Updated Master Template Format' : 'Created Master Template Format',
      'Template',
      `${newTemplate.name} (${currentHtmlSynced.length} parts)`
    );
    setEditingTemplateId(newTemplate.id);
    setBuilderNotice(`Saved "${newTemplate.name}" as your Chamber Format. You can now select it in Drafting Studio.`);
  };

  const handleTestExportDocx = async () => {
    const currentHtmlSynced = parts.map((p) =>
      p.id === activePartId && editorRef.current ? { ...p, htmlContent: editorRef.current.innerHTML } : p
    );
    const proc = allProceedings.find((p) => p.id === proceedingTypeId);
    const previewDraft = {
      id: 'preview-tpl',
      matterId: 'preview',
      matterTitle: name.trim() || 'Template Preview',
      proceedingName: proc?.name || 'Petition',
      court,
      language,
      formattingProfile: pageSetup,
      parts: currentHtmlSynced.map((p) => ({ ...p })),
      content: {
        causeTitle: '',
        synopsisAndDates: '',
        factsSection: '',
        groundsSection: '',
        prayerSection: '',
        verificationAndAffidavit: '',
      },
      renderedFullText: currentHtmlSynced.map((p) => htmlToPlainText(p.htmlContent)).join('\n\n'),
      approvalStatus: 'Advocate Approved' as const,
      missingInformationChecklist: [],
      unverifiedAuthoritiesAlert: [],
      transitionalLawNote: '',
      generationSource: 'Template Compiler (Offline)' as const,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const bytes = await generateDocxFromDraft(previewDraft, undefined, undefined, pageSetup);
    triggerDownloadBytes(
      bytes,
      `${(name.trim() || 'Chamber_Template_Preview').replace(/[^a-zA-Z0-9_-]+/g, '_')}.docx`,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
  };

  // Upload File handlers
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.docx') && !lowerName.endsWith('.odt')) {
      setUploadStatus('Please select a valid Word (.docx) or LibreOffice Writer (.odt) file.');
      return;
    }

    setIsInspectingUpload(true);
    setUploadStatus(`Unpacking ${file.name} and inspecting XML styles & structural slots...`);
    try {
      const buffer = await file.arrayBuffer();
      const base64 = arrayBufferToBase64(buffer);
      const inspected = await inspectDocxTemplate(buffer, file.name);

      let blueprint: TemplateBlueprint | undefined;
      let extractedText = inspected.extractedText;
      try {
        const serverRes = await inspectTemplateArchiveOnServer(base64, file.name, true);
        blueprint = serverRes.blueprint;
        if (serverRes.extractedText) extractedText = serverRes.extractedText;
      } catch {
        // Offline / server fallback keeps local formattingMeta intact
      }

      setUploadedFileMeta({
        fileName: file.name,
        fileSizeBytes: file.size,
        docxBinaryBase64: base64,
        extractedPreviewText: extractedText,
        formattingMeta: inspected.formattingMeta,
        blueprint,
      });
      if (!name.trim()) {
        setName(file.name.replace(/\.(docx|odt)$/i, '').replace(/[_-]+/g, ' '));
      }
      setUploadStatus(
        blueprint
          ? `Clone-Ready (${blueprint.archiveFormat.toUpperCase()}) · ${blueprint.summary.totalNodes} XML blocks indexed (${blueprint.summary.factsCount} facts, ${blueprint.summary.groundsCount} grounds, ${blueprint.summary.chronologyRowsCount} chronology rows, ${blueprint.summary.annexureRowsCount} annexure rows). Margins: ${inspected.formattingMeta.margins}.`
          : `Inspected ${file.name} — Margins: ${inspected.formattingMeta.margins} · Font: ${inspected.formattingMeta.primaryFont} ${inspected.formattingMeta.fontSize}.`
      );
    } catch {
      setUploadStatus('Unable to read template archive.');
    } finally {
      setIsInspectingUpload(false);
    }
  };

  const handleUpdateUploadBlueprintNode = (
    nodeId: string,
    patch: Partial<{
      role: TemplateSlotRole;
      lockMode: TemplateNodeLockMode;
      category: TemplateSlotCategory;
    }>
  ) => {
    setUploadedFileMeta((prev) => {
      if (!prev?.blueprint) return prev;
      const nextNodes = prev.blueprint.nodes.map((n) => {
        if (n.nodeId !== nodeId) return n;
        const nextRole = patch.role ?? n.role;
        const nextLock = patch.lockMode ?? n.lockMode;
        const nextCategory = patch.category ?? inferSlotCategory(nextRole, nextLock);
        return { ...n, ...patch, category: nextCategory };
      });
      return {
        ...prev,
        blueprint: {
          ...prev.blueprint,
          nodes: nextNodes,
          summary: {
            totalNodes: nextNodes.length,
            factsCount: nextNodes.filter((n) => n.role === 'fact_paragraph').length,
            groundsCount: nextNodes.filter((n) => n.role === 'ground_paragraph').length,
            chronologyRowsCount: nextNodes.filter((n) => n.role === 'chronology_row').length,
            annexureRowsCount: nextNodes.filter((n) => n.role === 'annexure_row').length,
            hasTokens: nextNodes.some((n) => (n.detectedTokens?.length || 0) > 0),
            constantCount: nextNodes.filter((n) => n.category === 'constant').length,
            changeableCount: nextNodes.filter((n) => n.category === 'changeable').length,
            replaceableCount: nextNodes.filter((n) => n.category === 'replaceable').length,
          },
        },
      };
    });
  };

  const handleOpenInWordStudio = (templateId: string) => {
    setWordStudioTemplateId(templateId);
    setActiveTab('word_studio');
  };

  const handleOpenSavedBlueprintInspector = async (tpl: MasterTemplate) => {
    if (!tpl.docxBinaryBase64) return;
    if (
      tpl.blueprint &&
      tpl.blueprint.nodes.length > 0 &&
      (tpl.blueprint.schemaVersion || 1) >= CURRENT_BLUEPRINT_VERSION
    ) {
      setInspectingSavedTpl(tpl);
      return;
    }
    try {
      const serverRes = await inspectTemplateArchiveOnServer(
        tpl.docxBinaryBase64,
        tpl.fileName,
        true
      );
      const updated: MasterTemplate = {
        ...tpl,
        blueprint: serverRes.blueprint,
      };
      await onSaveTemplate(updated);
      setInspectingSavedTpl(updated);
    } catch {
      setInspectingSavedTpl(tpl);
    }
  };

  const handleSaveSavedBlueprintChanges = async () => {
    if (!inspectingSavedTpl) return;
    await onSaveTemplate(inspectingSavedTpl);
    await onLogAudit(
      'Updated Template Slot Blueprint',
      'Template',
      `${inspectingSavedTpl.name} (${inspectingSavedTpl.blueprint?.nodes.length || 0} slots)`
    );
    setInspectingSavedTpl(null);
  };

  const derivePageSetupFromBlueprint = (
    bp?: TemplateBlueprint,
    fallback: CourtFormattingProfile = pageSetup
  ): CourtFormattingProfile => {
    const fp = bp?.formattingProfile;
    if (!fp) return fallback;
    const allowedFonts: CourtFontFamily[] = [
      'Times New Roman',
      'Liberation Serif',
      'Georgia',
      'Arial',
      'Mangal',
    ];
    const matchedFont = allowedFonts.find((f) =>
      fp.fontFamily.toLowerCase().includes(f.toLowerCase())
    );
    return {
      paperSize: fp.paperSize || fallback.paperSize,
      fontFamily: matchedFont || fallback.fontFamily,
      bodyFontSizePt: fp.fontSizePt || fallback.bodyFontSizePt,
      headingFontSizePt: Math.max(fp.fontSizePt || fallback.bodyFontSizePt, fallback.headingFontSizePt),
      lineSpacing: fp.lineSpacing || fallback.lineSpacing,
      paragraphBeforePt: fp.paragraphBeforePt ?? fallback.paragraphBeforePt,
      paragraphAfterPt: fp.paragraphAfterPt ?? fallback.paragraphAfterPt,
      letterSpacingPt: fp.letterSpacingPt ?? fallback.letterSpacingPt,
      margins: fp.marginsIn || fallback.margins,
      includeRunningHeaderFooter: fp.hasHeader || fp.hasFooter || fp.hasPageNumbering,
    };
  };

  const handleSaveUploadedTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadedFileMeta) {
      setUploadStatus('Select a .docx or .odt file first.');
      return;
    }
    const proc = allProceedings.find((p) => p.id === proceedingTypeId);
    const procCategory = proceedings.find((c) => c.items.some((i) => i.id === proceedingTypeId));
    const nowIso = new Date().toISOString();
    const isOdt = uploadedFileMeta.fileName.toLowerCase().endsWith('.odt');
    const extractedPageSetup = derivePageSetupFromBlueprint(uploadedFileMeta.blueprint, pageSetup);
    const newTemplate: MasterTemplate = {
      id: `tpl-${Date.now()}`,
      name: name.trim() || uploadedFileMeta.fileName,
      proceedingCategoryId: procCategory?.id,
      proceedingTypeId,
      proceedingName: proc?.name || 'Custom Proceeding',
      compatibleProceedingIds: [proceedingTypeId],
      court,
      language,
      statutoryRegime,
      builderMode: 'uploaded-file',
      pageSetup: extractedPageSetup,
      parts: createBlankMultiPartStructure(),
      documentStructure: `Exact ${isOdt ? 'ODT' : 'DOCX'} Archive Clone (${uploadedFileMeta.blueprint?.summary.totalNodes || uploadedFileMeta.formattingMeta.paragraphCount} nodes)`,
      formattingInstructions: `${uploadedFileMeta.formattingMeta.margins} · ${uploadedFileMeta.formattingMeta.primaryFont}`,
      fileName: uploadedFileMeta.fileName,
      fileSizeBytes: uploadedFileMeta.fileSizeBytes,
      docxBinaryBase64: uploadedFileMeta.docxBinaryBase64,
      extractedPreviewText: uploadedFileMeta.extractedPreviewText,
      formattingMeta: uploadedFileMeta.formattingMeta,
      blueprint: uploadedFileMeta.blueprint,
      isApprovedMaster,
      version: 1,
      uploadedAt: nowIso,
      updatedAt: nowIso,
    };
    await onSaveTemplate(newTemplate);
    await onLogAudit('Uploaded Clone-Ready Master Template', 'Template', newTemplate.fileName);
    setUploadedFileMeta(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setUploadStatus(`Saved "${newTemplate.name}".`);
    setActiveTab('saved');
  };

  const handleTriggerReplaceArchive = (tpl: MasterTemplate) => {
    replacingTargetTplRef.current = tpl;
    if (replaceArchiveInputRef.current) {
      replaceArchiveInputRef.current.value = '';
      replaceArchiveInputRef.current.click();
    }
  };

  const handleReplaceArchiveFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetTpl = replacingTargetTplRef.current;
    replacingTargetTplRef.current = null;
    if (!file || !targetTpl) return;
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.docx') && !lowerName.endsWith('.odt')) return;

    try {
      const buffer = await file.arrayBuffer();
      const base64 = arrayBufferToBase64(buffer);
      const inspected = await inspectDocxTemplate(buffer, file.name);
      let blueprint: TemplateBlueprint | undefined = targetTpl.blueprint;
      let extractedText = inspected.extractedText;
      try {
        const serverRes = await inspectTemplateArchiveOnServer(base64, file.name, true);
        blueprint = serverRes.blueprint;
        if (serverRes.extractedText) extractedText = serverRes.extractedText;
      } catch {
        // Offline fallback
      }
      const nowIso = new Date().toISOString();
      const updated: MasterTemplate = {
        ...targetTpl,
        builderMode: 'uploaded-file',
        fileName: file.name,
        fileSizeBytes: file.size,
        docxBinaryBase64: base64,
        extractedPreviewText: extractedText,
        formattingMeta: inspected.formattingMeta,
        pageSetup: derivePageSetupFromBlueprint(blueprint, targetTpl.pageSetup),
        blueprint,
        documentStructure: `Exact ${lowerName.endsWith('.odt') ? 'ODT' : 'DOCX'} Archive Clone (${blueprint?.summary.totalNodes || inspected.formattingMeta.paragraphCount} nodes)`,
        version: (targetTpl.version || 1) + 1,
        updatedAt: nowIso,
      };
      await onSaveTemplate(updated);
      await onLogAudit('Replaced Master Template Archive', 'Template', `${updated.name} -> v${updated.version} (${file.name})`);
    } catch {
      // Keep existing template intact on error
    }
  };

  const handleOpenRenameModal = (tpl: MasterTemplate) => {
    setRenamingTpl(tpl);
    setRenameName(tpl.name);
    setRenameProcId(tpl.proceedingTypeId);
    setRenameCompatIds(
      tpl.compatibleProceedingIds && tpl.compatibleProceedingIds.length > 0
        ? tpl.compatibleProceedingIds
        : [tpl.proceedingTypeId]
    );
    setRenameCourt(tpl.court);
    setRenameLanguage(tpl.language);
  };

  const handleSaveRenameModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingTpl) return;
    const proc = allProceedings.find((p) => p.id === renameProcId);
    const procCategory = proceedings.find((c) => c.items.some((i) => i.id === renameProcId));
    const nowIso = new Date().toISOString();
    const updated: MasterTemplate = {
      ...renamingTpl,
      name: renameName.trim() || renamingTpl.name,
      proceedingCategoryId: procCategory?.id || renamingTpl.proceedingCategoryId,
      proceedingTypeId: renameProcId,
      proceedingName: proc?.name || renamingTpl.proceedingName,
      compatibleProceedingIds: Array.from(new Set([renameProcId, ...renameCompatIds])),
      court: renameCourt,
      language: renameLanguage,
      version: (renamingTpl.version || 1) + 1,
      updatedAt: nowIso,
    };
    await onSaveTemplate(updated);
    await onLogAudit('Renamed / Recategorized Master Template', 'Template', `${updated.name} (${updated.proceedingName})`);
    setRenamingTpl(null);
  };

  const handleDuplicateTemplate = async (tpl: MasterTemplate) => {
    const nowIso = new Date().toISOString();
    const copy: MasterTemplate = {
      ...tpl,
      id: `tpl-${Date.now()}`,
      name: `${tpl.name} (Copy)`,
      version: 1,
      uploadedAt: nowIso,
      updatedAt: nowIso,
    };
    await onSaveTemplate(copy);
    await onLogAudit('Duplicated Master Template', 'Template', copy.name);
  };

  const handlePreviewTemplate = async (tpl: MasterTemplate) => {
    if (tpl.docxBinaryBase64) {
      try {
        const html = await renderClonedArchivePreviewHtml(
          base64ToUint8Array(tpl.docxBinaryBase64),
          tpl.fileName
        );
        setPreviewModalTpl({
          name: tpl.name,
          subtitle: `${tpl.proceedingName} · ${tpl.fileName} · v${tpl.version || 1}`,
          html,
        });
        return;
      } catch {
        // Fallback to plain preview below
      }
    }
    const fallbackHtml =
      tpl.parts && tpl.parts.length > 0 && tpl.builderMode === 'libreoffice-parts'
        ? tpl.parts.map((p) => `<h4>${p.title}</h4>${p.htmlContent}`).join('<hr/>')
        : `<pre style="white-space:pre-wrap;font-family:inherit;">${tpl.extractedPreviewText || 'No preview available.'}</pre>`;
    setPreviewModalTpl({
      name: tpl.name,
      subtitle: `${tpl.proceedingName} · ${tpl.court} · v${tpl.version || 1}`,
      html: fallbackHtml,
    });
  };

  return (
    <div className="space-y-5">
      {/* Top Mode Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg">
          {!readOnly && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('builder')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'builder'
                    ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                }`}
              >
                LibreOffice-Style Builder
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('upload')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'upload'
                    ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                }`}
              >
                Upload .docx / .odt
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('word_studio')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'word_studio'
                    ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                }`}
              >
                Word Format Studio
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('saved')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              activeTab === 'saved'
                ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
            }`}
          >
            Saved Formats ({templates.length})
          </button>
        </div>

        {readOnly ? (
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-amber-800 dark:text-amber-300">
            <Lock className="w-3.5 h-3.5" />
            Master Templates are Read-Only for Remote Users
          </span>
        ) : (
          <button
            type="button"
            onClick={handleStartBlankBuilder}
            className="h-9 px-3.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New Blank Multi-Part Format
          </button>
        )}
      </div>

      {/* TAB 1: LIBREOFFICE-STYLE VISUAL TEMPLATE BUILDER */}
      {!readOnly && activeTab === 'builder' && (
        <form onSubmit={handleSaveBuilderTemplate} className="space-y-4">
          {/* Template Association Strip */}
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-4 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
              <div className="lg:col-span-4">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Format / Template Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., MP High Court Regular Bail Format"
                  className="w-full h-9 px-3 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                />
              </div>

              <div className="lg:col-span-3">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Proceeding Category / Type
                </label>
                <select
                  value={proceedingTypeId}
                  onChange={(e) => setProceedingTypeId(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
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

              <div className="lg:col-span-3">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Court
                </label>
                <select
                  value={court}
                  onChange={(e) => setCourt(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                >
                  {MADHYA_PRADESH_COURTS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Language
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as DraftLanguage)}
                  className="w-full h-9 px-2.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                >
                  <option value="English">English</option>
                  <option value="Hindi">Hindi</option>
                </select>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-[#1A202C] flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Save this multi-part blueprint to your Chamber Formats or export a preview directly as a Word document.
              </p>
              <div className="flex items-center gap-2.5 ml-auto shrink-0">
                <button
                  type="button"
                  onClick={handleTestExportDocx}
                  title="Download .docx preview to open in LibreOffice Writer"
                  className="h-9 px-3.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download .docx</span>
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Format</span>
                </button>
              </div>
            </div>
          </div>

          {builderNotice && (
            <div className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl text-xs text-emerald-900 dark:text-emerald-300">
              {builderNotice}
            </div>
          )}

          {/* Petition Multi-Part Manager (Part 1 Index, Part 2 Chronology [Optional], Part 3 Memo, + Custom) */}
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {parts.map((part, idx) => {
                  const isActive = part.id === activePart.id;
                  return (
                    <button
                      key={part.id}
                      type="button"
                      onClick={() => setActivePartId(part.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 ${
                        isActive
                          ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                          : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 border-slate-300 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#131926]'
                      }`}
                    >
                      <span>{part.title || `Part ${idx + 1}`}</span>
                      {part.isOptional && (
                        <span className={`text-[10px] ${isActive ? 'text-[#E6C885] dark:text-black/70' : 'text-slate-400 dark:text-slate-500'}`}>
                          (Optional)
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={handleAddCustomPart}
                  className="px-2.5 py-1.5 text-xs font-medium border border-dashed border-slate-400 dark:border-[#2D384D] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#131926] rounded-lg flex items-center gap-1 transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  Add Part
                </button>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Each part can start on its own page and be marked Optional
              </div>
            </div>

            {/* Active Part Settings Strip */}
            {activePart && (
              <div className="px-4 py-2.5 bg-white dark:bg-[#07090D] border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Part Title:</span>
                    <input
                      type="text"
                      value={activePart.title}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((p) =>
                            p.id === activePart.id ? { ...p, title: e.target.value } : p
                          )
                        )
                      }
                      className="px-2 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 w-56"
                    />
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={activePart.isOptional}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((p) =>
                            p.id === activePart.id ? { ...p, isOptional: e.target.checked } : p
                          )
                        )
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Optional Part (can be skipped per case)
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={activePart.enabled}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((p) =>
                            p.id === activePart.id ? { ...p, enabled: e.target.checked } : p
                          )
                        )
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Included by default
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={activePart.startOnNewPage}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((p) =>
                            p.id === activePart.id ? { ...p, startOnNewPage: e.target.checked } : p
                          )
                        )
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Start on New Page (Page Break)
                  </label>
                </div>

                {parts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemovePart(activePart.id)}
                    className="text-xs text-red-700 dark:text-red-400 hover:underline flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Part
                  </button>
                )}
              </div>
            )}

            {/* LibreOffice Writer Formatting Ribbon */}
            <div className="px-4 py-2.5 bg-[#F3F4F6] dark:bg-[#0B0E14] border-b border-slate-300 dark:border-[#1E2533] space-y-2">
              {/* Row 1: Typography, Alignment, Lists, Page & Margins */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={pageSetup.fontFamily}
                  onChange={(e) => {
                    const font = e.target.value as CourtFontFamily;
                    setPageSetup((s) => ({ ...s, fontFamily: font }));
                  }}
                  title="Document Font"
                  className="px-2 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="Times New Roman">Times New Roman</option>
                  <option value="Liberation Serif">Liberation Serif</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Arial">Arial</option>
                  <option value="Mangal">Mangal (Hindi)</option>
                </select>

                <select
                  value={pageSetup.bodyFontSizePt}
                  onChange={(e) =>
                    setPageSetup((s) => ({ ...s, bodyFontSizePt: Number(e.target.value) }))
                  }
                  title="Body Font Size (pt)"
                  className="px-2 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                >
                  {[10, 11, 12, 13, 14, 16, 18].map((pt) => (
                    <option key={pt} value={pt}>
                      {pt} pt
                    </option>
                  ))}
                </select>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('bold');
                  }}
                  title="Bold"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('italic');
                  }}
                  title="Italic"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('underline');
                  }}
                  title="Underline"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('justifyLeft');
                  }}
                  title="Align Left"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <AlignLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('justifyCenter');
                  }}
                  title="Align Center"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <AlignCenter className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('justifyRight');
                  }}
                  title="Align Right"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <AlignRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('justifyFull');
                  }}
                  title="Justify"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <AlignJustify className="w-3.5 h-3.5" />
                </button>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('insertOrderedList');
                  }}
                  title="Numbered Paragraphs"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    execEditorCommand('insertUnorderedList');
                  }}
                  title="Bullet List"
                  className="p-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-[#131926]"
                >
                  <List className="w-3.5 h-3.5" />
                </button>

                <div className="h-5 w-px bg-slate-300 dark:bg-[#232B3A] mx-0.5" />

                <label className="flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300">
                  Line:
                  <select
                    value={pageSetup.lineSpacing}
                    onChange={(e) =>
                      setPageSetup((s) => ({ ...s, lineSpacing: Number(e.target.value) }))
                    }
                    className="px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  >
                    <option value={1.0}>1.0</option>
                    <option value={1.15}>1.15</option>
                    <option value={1.5}>1.5</option>
                    <option value={2.0}>2.0</option>
                  </select>
                </label>

                <label className="flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300">
                  Para Gap:
                  <select
                    value={pageSetup.paragraphAfterPt}
                    onChange={(e) =>
                      setPageSetup((s) => ({ ...s, paragraphAfterPt: Number(e.target.value) }))
                    }
                    className="px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                  >
                    {[0, 4, 6, 8, 10, 12, 16].map((pt) => (
                      <option key={pt} value={pt}>
                        {pt} pt
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300">
                  Page:
                  <select
                    value={pageSetup.paperSize}
                    onChange={(e) =>
                      setPageSetup((s) => ({ ...s, paperSize: e.target.value as CourtPaperSize }))
                    }
                    className="px-1.5 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="A4">A4</option>
                    <option value="LEGAL">Legal (8.5&quot;×14&quot;)</option>
                  </select>
                </label>
              </div>

              {/* Row 2: Exact Page Margins (Inches) + Field Token & Table Inserters */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1.5 border-t border-slate-200 dark:border-[#1E2533] text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Margins (in · 1.38&quot;=35mm, 0.98&quot;=25mm):
                  </span>
                  {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                    <label key={side} className="flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300 capitalize">
                      {side}:
                      <input
                        type="number"
                        step="0.01"
                        min="0.25"
                        max="3.0"
                        value={pageSetup.margins[side]}
                        onChange={(e) => {
                          const val = Math.max(0.25, Math.min(3, Number(e.target.value) || 0.5));
                          setPageSetup((s) => ({
                            ...s,
                            margins: { ...s.margins, [side]: val },
                          }));
                        }}
                        className="w-14 px-1.5 py-0.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                      />
                    </label>
                  ))}

                  <label className="flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300 ml-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pageSetup.includeRunningHeaderFooter}
                      onChange={(e) =>
                        setPageSetup((s) => ({
                          ...s,
                          includeRunningHeaderFooter: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 dark:border-[#232B3A]"
                    />
                    Page X of Y Footer
                  </label>
                </div>

                {/* Insert Field Tokens & Court Tables */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={selectedFieldToken}
                    onChange={(e) => setSelectedFieldToken(e.target.value)}
                    className="px-2 py-1 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-xs text-slate-900 dark:text-slate-100"
                  >
                    {TEMPLATE_FIELD_TOKENS.map((f) => (
                      <option key={f.token} value={f.token}>
                        {f.label} ({f.token})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertHtmlAtCursor(`<span>${selectedFieldToken}</span>`);
                    }}
                    className="px-2.5 py-1 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] transition-colors"
                  >
                    Insert Field
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleInsertIndexTable();
                    }}
                    className="px-2.5 py-1 text-xs font-medium bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                  >
                    <Table2 className="w-3.5 h-3.5" />
                    Index Table
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleInsertPartyTable();
                    }}
                    className="px-2.5 py-1 text-xs font-medium bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                  >
                    <Table2 className="w-3.5 h-3.5" />
                    Party Block
                  </button>
                </div>
              </div>
            </div>

            {/* LibreOffice Desk Canvas + Live Page Sheet */}
            <div className="bg-[#D1D5DB] dark:bg-[#05070A] p-6 overflow-x-auto">
              {/* Visual Inch Ruler */}
              <div
                className="mx-auto bg-[#F9FAFB] border border-slate-300 border-b-0 px-2 py-1 flex justify-between text-[10px] font-mono-tabular text-slate-500 select-none"
                style={{ width: pageSetup.paperSize === 'LEGAL' ? '215.9mm' : '210mm' }}
              >
                <span>0&quot;</span>
                <span>1&quot;</span>
                <span>2&quot;</span>
                <span>3&quot;</span>
                <span>4&quot;</span>
                <span>5&quot;</span>
                <span>6&quot;</span>
                <span>7&quot;</span>
                <span>{pageSetup.paperSize === 'LEGAL' ? '8.5"' : '8.27"'}</span>
              </div>

              {/* Actual Paper Sheet matching exact Margins, Font, Size, and Line Spacing */}
              <div
                className="mx-auto bg-white text-[#111827] border border-slate-400 shadow-md relative"
                style={{
                  width: pageSetup.paperSize === 'LEGAL' ? '215.9mm' : '210mm',
                  minHeight: pageSetup.paperSize === 'LEGAL' ? '355.6mm' : '297mm',
                  paddingTop: `${pageSetup.margins.top}in`,
                  paddingBottom: `${pageSetup.margins.bottom}in`,
                  paddingLeft: `${pageSetup.margins.left}in`,
                  paddingRight: `${pageSetup.margins.right}in`,
                }}
              >
                <div
                  ref={editorRef}
                  contentEditable
                  suppressContentEditableWarning
                  onInput={(e) => updateActivePartHtml((e.currentTarget as HTMLDivElement).innerHTML)}
                  className="outline-none min-h-[220mm] text-[#111827] border border-dashed border-slate-200/80 p-1 focus:border-[#B4882E]/50 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-slate-400 [&_th]:p-1.5 [&_td]:border [&_td]:border-slate-300 [&_td]:p-1.5 [&_table[data-border='none']_td]:border-0"
                  style={{
                    fontFamily: `"${pageSetup.fontFamily}", "Noto Sans Devanagari", Georgia, serif`,
                    fontSize: `${pageSetup.bodyFontSizePt}pt`,
                    lineHeight: pageSetup.lineSpacing,
                  }}
                />
              </div>
            </div>
          </div>
        </form>
      )}

      {/* TAB 2: UPLOAD EXISTING .DOCX / .ODT */}
      {activeTab === 'upload' && (
        <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-6 space-y-5">
          <div className="border-b border-slate-100 dark:border-[#1E2533] pb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Upload Real Case Word (.docx) or LibreOffice Writer (.odt) Master Template
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Chamber Draft clones your uploaded archive byte-for-byte on export—preserving 100% of margins, fonts, styles, borders, and page finishing—and alters, repeats, or deletes only mapped content blocks.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveUploadedTemplate} className="space-y-4">
            <label className="flex flex-col items-center justify-center px-4 py-8 border border-dashed border-slate-300 dark:border-[#232B3A] rounded-xl bg-slate-50/70 dark:bg-[#0B0E14] hover:bg-slate-50 dark:hover:bg-[#111622] cursor-pointer text-center transition-colors">
              <Upload className="w-6 h-6 text-[#B4882E] dark:text-[#D4AE5D] mb-2" />
              <span className="text-xs font-medium text-[#0A1628] dark:text-slate-200">
                {isInspectingUpload
                  ? 'Inspecting template XML & classifying slots...'
                  : uploadedFileMeta
                    ? `${uploadedFileMeta.fileName} (${(uploadedFileMeta.fileSizeBytes / 1024).toFixed(1)} KB)`
                    : 'Select a filed .docx or LibreOffice .odt case file from your computer'}
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx,.odt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>

            {uploadStatus && (
              <div className="p-3 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg text-slate-700 dark:text-slate-300">
                {uploadStatus}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Template Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., My High Court Bail Master (.odt)"
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Proceeding Type
                </label>
                <select
                  value={proceedingTypeId}
                  onChange={(e) => setProceedingTypeId(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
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
                  Court / Language
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as DraftLanguage)}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                  >
                    <option value="English">English</option>
                    <option value="Hindi">Hindi</option>
                  </select>
                </div>
              </div>
            </div>

            {uploadedFileMeta?.blueprint && (
              <div className="border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                    Detected Template Blueprint ({uploadedFileMeta.blueprint.archiveFormat.toUpperCase()} · {uploadedFileMeta.blueprint.inspectionSource})
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-tabular text-slate-600 dark:text-slate-400">
                    <span>Blocks: {uploadedFileMeta.blueprint.summary.totalNodes}</span>
                    <span>1. Constant: {uploadedFileMeta.blueprint.summary.constantCount ?? 0}</span>
                    <span>2. Changeable: {uploadedFileMeta.blueprint.summary.changeableCount ?? 0}</span>
                    <span>3. Replaceable: {uploadedFileMeta.blueprint.summary.replaceableCount ?? 0}</span>
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E2533]">
                  {uploadedFileMeta.blueprint.nodes.map((node, idx) => (
                    <div
                      key={node.nodeId}
                      className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50/70 dark:hover:bg-[#0B0E14]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                            #{idx + 1}
                          </span>
                          <span className="text-[10px] uppercase font-mono-tabular px-1.5 py-0.5 bg-slate-100 dark:bg-[#0D1119] text-slate-600 dark:text-slate-300 border border-transparent dark:border-[#232B3A] rounded">
                            {node.kind === 'table_row' ? 'Table Row' : node.isListItem ? 'List Item' : 'Para'}
                          </span>
                          <span className="text-slate-800 dark:text-slate-200 truncate">{node.text}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          value={node.role}
                          onChange={(e) =>
                            handleUpdateUploadBlueprintNode(node.nodeId, {
                              role: e.target.value as TemplateSlotRole,
                            })
                          }
                          className="px-2 py-1 text-[11px] border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                        >
                          <option value="court_heading">Court Heading</option>
                          <option value="case_number">Case No.</option>
                          <option value="police_crime_particulars">Police / Crime Particulars</option>
                          <option value="particulars_of_cause">Particulars of Cause / Order</option>
                          <option value="statutory_provisions">Statutory Provisions</option>
                          <option value="standard_cause_title_petitioner">Std Petitioner</option>
                          <option value="standard_cause_title_respondent">Std Respondent</option>
                          <option value="cause_title_repeat">Repeated Cause Title</option>
                          <option value="elaborate_petitioner">Elaborate Petitioner</option>
                          <option value="elaborate_respondent">Elaborate Respondent</option>
                          <option value="chronology_heading">Chronology Heading</option>
                          <option value="chronology_row">Chronology Row</option>
                          <option value="brief_heading">Brief of Case Heading</option>
                          <option value="brief_of_case">Brief of the Case</option>
                          <option value="facts_heading">Facts Heading</option>
                          <option value="fact_paragraph">Fact Paragraph</option>
                          <option value="grounds_heading">Grounds Heading</option>
                          <option value="ground_paragraph">Ground Paragraph</option>
                          <option value="interim_relief">Interim Relief</option>
                          <option value="prayer">Prayer</option>
                          <option value="counsel_signoff">Counsel / Place / Date</option>
                          <option value="affidavit_heading">Affidavit Heading</option>
                          <option value="affidavit_deponent">Affidavit Deponent</option>
                          <option value="affidavit_para">Affidavit Para</option>
                          <option value="affidavit_verification">Affidavit Verification</option>
                          <option value="annexure_row">Annexure / Index Row</option>
                          <option value="placeholder_token">Token Slot</option>
                          <option value="keep_verbatim">Keep Verbatim</option>
                          <option value="optional_deletable">Optional / Delete</option>
                        </select>
                        <select
                          value={node.lockMode}
                          onChange={(e) =>
                            handleUpdateUploadBlueprintNode(node.nodeId, {
                              lockMode: e.target.value as TemplateNodeLockMode,
                            })
                          }
                          className="px-2 py-1 text-[11px] border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                        >
                          <option value="auto">Auto Map</option>
                          <option value="keep_verbatim">Lock Verbatim</option>
                          <option value="delete_if_unused">Delete in Clones</option>
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={!uploadedFileMeta || isInspectingUpload}
              className="px-4 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg transition-colors"
            >
              Register Clone-Ready Master Template
            </button>
          </form>
        </section>
      )}

      {/* TAB 2B: INTERACTIVE MS-WORD FORMAT STUDIO */}
      {activeTab === 'word_studio' && (
        <WordFormatStudio
          templates={templates}
          proceedings={proceedings}
          initialTemplateId={wordStudioTemplateId}
          onSaveTemplate={onSaveTemplate}
          onLogAudit={onLogAudit}
        />
      )}

      {/* TAB 3: SAVED FORMATS */}
      {activeTab === 'saved' && (() => {
        const filteredTemplates = filterSavedTemplates(
          templates,
          savedSearchQuery,
          savedSourceFilter
        );
        const uploadedCount = templates.filter(
          (t) => Boolean(t.docxBinaryBase64) || t.builderMode === 'uploaded-file'
        ).length;
        const builderCount = templates.length - uploadedCount;

        return (
          <section className="space-y-4">
            {/* Section Header + Search & Filter Toolbar */}
            <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100 tabular-nums">
                    Saved Chamber Formats ({templates.length})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Manage uploaded .docx/.odt court masters and multi-part builder templates used in Drafting Studio.
                  </p>
                </div>

                {!readOnly && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveTab('upload')}
                      className="h-9 px-3.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload .docx / .odt</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleStartBlankBuilder}
                      className="h-9 px-3.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Create in Builder</span>
                    </button>
                  </div>
                )}
              </div>

              {templates.length > 0 && (
                <div className="pt-3 border-t border-slate-100 dark:border-[#161B26] flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={savedSearchQuery}
                      onChange={(e) => setSavedSearchQuery(e.target.value)}
                      placeholder="Search by format name, proceeding, court, or file..."
                      aria-label="Search saved formats"
                      className="w-full h-9 pl-9 pr-3 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg self-start md:self-auto">
                    <button
                      type="button"
                      onClick={() => setSavedSourceFilter('all')}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                        savedSourceFilter === 'all'
                          ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                      }`}
                    >
                      All ({templates.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSavedSourceFilter('uploaded')}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                        savedSourceFilter === 'uploaded'
                          ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                      }`}
                    >
                      Uploaded ({uploadedCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSavedSourceFilter('builder')}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                        savedSourceFilter === 'builder'
                          ? 'bg-white dark:bg-[#131926] text-[#0A1628] dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                      }`}
                    >
                      Builder ({builderCount})
                    </button>
                  </div>
                </div>
              )}
            </div>

            <input
              ref={replaceArchiveInputRef}
              type="file"
              accept=".docx,.odt"
              onChange={handleReplaceArchiveFileSelected}
              className="hidden"
            />

            {templates.length === 0 ? (
              <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-10 text-center space-y-3">
                <FileCode2 className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto" />
                <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                  No formats created yet — clean slate ready for your instructions
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                  Upload a real filed .docx or .odt case template for exact archive cloning, or build a multi-part format in the LibreOffice-style Template Builder.
                </p>
                <div className="pt-1 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('upload')}
                    className="h-9 px-4 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg transition-colors"
                  >
                    Upload .docx / .odt
                  </button>
                  <button
                    type="button"
                    onClick={handleStartBlankBuilder}
                    className="h-9 px-4 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
                  >
                    Open Template Builder
                  </button>
                </div>
              </div>
            ) : filteredTemplates.length === 0 ? (
              <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-8 text-center space-y-2.5">
                <p className="text-sm font-medium text-[#0A1628] dark:text-slate-100">
                  No saved formats match your current filter
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Clear the search query or switch back to All Formats.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSavedSearchQuery('');
                    setSavedSourceFilter('all');
                  }}
                  className="h-8 px-3.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg transition-colors"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredTemplates.map((tpl) => {
                  const isBinaryArchive = Boolean(tpl.docxBinaryBase64);
                  const isOdt = tpl.fileName.toLowerCase().endsWith('.odt');
                  const fp = tpl.blueprint?.formattingProfile;
                  const modifiedStr = new Date(tpl.updatedAt || tpl.uploadedAt).toLocaleDateString('en-IN');
                  const marginSummary = formatMarginSummary(tpl);
                  const bpSummary = formatBlueprintSummary(tpl);
                  const isConfirmingDelete = confirmDeleteId === tpl.id;

                  return (
                    <article
                      key={tpl.id}
                      className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4 transition-colors hover:border-slate-300 dark:hover:border-[#2B3548]"
                    >
                      {/* Tier 1: Format Title, Quiet Metadata & Primary Actions */}
                      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] flex items-center justify-center shrink-0 mt-0.5">
                            {isBinaryArchive ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                            ) : (
                              <FileCode2 className="w-4 h-4 text-[#9A7020] dark:text-[#D4AE5D]" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                              <h4 className="text-[15px] font-semibold text-[#0A1628] dark:text-slate-100 leading-snug">
                                {tpl.name}
                              </h4>
                              <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                                v{tpl.version || 1}
                              </span>
                              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                                ·
                              </span>
                              <span
                                className={`text-xs font-medium ${
                                  isBinaryArchive
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-[#8C6419] dark:text-[#D4AE5D]'
                                }`}
                              >
                                {isBinaryArchive
                                  ? `${isOdt ? 'ODT' : 'DOCX'} Clone-Ready`
                                  : 'Builder Format'}
                              </span>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                              <span>{tpl.proceedingName}</span>
                              <span aria-hidden="true">·</span>
                              <span>{tpl.court}</span>
                              <span aria-hidden="true">·</span>
                              <span>{tpl.language}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">Updated {modifiedStr}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handlePreviewTemplate(tpl)}
                            className="h-9 px-3.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-[#0A1628] dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Preview</span>
                          </button>
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() => handleOpenInWordStudio(tpl.id)}
                              className="h-9 px-4 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                            >
                              <span>Edit as Word Format</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Tier 2: Clean 4-Column Specification Strip */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 py-3 px-4 rounded-lg bg-slate-50/80 dark:bg-[#0B0E14] border border-slate-100 dark:border-[#161B26]">
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Source Archive
                          </div>
                          <div
                            className="text-xs font-medium text-[#0A1628] dark:text-slate-200 mt-0.5 truncate"
                            title={tpl.fileName}
                          >
                            {tpl.fileName}
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Typography &amp; Paper
                          </div>
                          <div className="text-xs font-medium text-[#0A1628] dark:text-slate-200 mt-0.5 leading-snug tabular-nums">
                            {tpl.formattingMeta.primaryFont} · {tpl.formattingMeta.fontSize} ·{' '}
                            {fp ? `${fp.paperSize} ${fp.orientation}` : tpl.pageSetup?.paperSize || 'A4'}
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Page Margins
                          </div>
                          <div className="text-xs font-mono-tabular text-[#0A1628] dark:text-slate-200 mt-0.5 leading-snug">
                            {marginSummary}
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {tpl.blueprint ? 'Blueprint Slots' : 'Document Structure'}
                          </div>
                          <div className="text-xs text-[#0A1628] dark:text-slate-200 mt-0.5 leading-snug tabular-nums">
                            <span className="font-medium">{bpSummary.primary}</span>
                            <span className="text-slate-500 dark:text-slate-400"> · {bpSummary.detail}</span>
                          </div>
                        </div>
                      </div>

                      {/* Tier 3: Cleanly Separated Secondary & Utility Actions */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenRenameModal(tpl)}
                                className="h-8 px-3 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                              >
                                <Edit3 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                <span>Rename / Category</span>
                              </button>

                              {isBinaryArchive ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenSavedBlueprintInspector(tpl)}
                                  className="h-8 px-3 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                                >
                                  <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                  <span>Inspect / Tag Slots</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleLoadTemplateIntoBuilder(tpl)}
                                  className="h-8 px-3 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                                >
                                  <Edit3 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                  <span>Edit in Builder</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleTriggerReplaceArchive(tpl)}
                                title="Upload a new .docx/.odt file for this template (increments version)"
                                className="h-8 px-3 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                              >
                                <RefreshCw className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                <span>Replace File</span>
                              </button>
                            </>
                          )}

                          {tpl.docxBinaryBase64 && (
                            <button
                              type="button"
                              onClick={() =>
                                triggerDownloadBytes(
                                  base64ToUint8Array(tpl.docxBinaryBase64!),
                                  tpl.fileName,
                                  isOdt
                                    ? 'application/vnd.oasis.opendocument.text'
                                    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                )
                              }
                              className="h-8 px-3 text-xs font-medium font-mono-tabular border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                            >
                              <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                              <span>{isOdt ? 'Download .odt' : 'Download .docx'}</span>
                            </button>
                          )}
                        </div>

                        {!readOnly && (
                          <div className="flex items-center gap-2 ml-auto">
                            <button
                              type="button"
                              onClick={() => handleDuplicateTemplate(tpl)}
                              className="h-8 px-3 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-600 dark:text-slate-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                              title="Duplicate Template"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              <span>Duplicate</span>
                            </button>

                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    void onDeleteTemplate(tpl.id);
                                  }}
                                  className="h-8 px-3 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg whitespace-nowrap transition-colors"
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="h-8 px-2.5 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-600 dark:text-slate-300 rounded-lg whitespace-nowrap transition-colors"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(tpl.id)}
                                className="h-8 px-2.5 text-xs font-medium border border-slate-200 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:border-red-300 dark:hover:border-red-900/60 hover:text-red-600 dark:hover:text-red-400 text-slate-500 dark:text-slate-400 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                                title={`Delete ${tpl.name}`}
                                aria-label={`Delete ${tpl.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        );
      })()}

      {/* Modal: Saved Template Blueprint Slot Inspector */}
      {inspectingSavedTpl && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-4xl w-full max-h-[88vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  Template Slot Blueprint — {inspectingSavedTpl.name}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Adjust which paragraphs or table rows get replaced, repeated, locked verbatim, or deleted during backend cloning.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingSavedTpl(null)}
                className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 px-2 py-1"
              >
                Close
              </button>
            </div>
            <div className="overflow-y-auto flex-1 divide-y divide-slate-100 dark:divide-[#1E2533] p-2">
              {(inspectingSavedTpl.blueprint?.nodes || []).map((node, idx) => (
                <div
                  key={node.nodeId}
                  className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-[#0B0E14] rounded-lg"
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                      #{idx + 1}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase">
                      {node.kind === 'table_row' ? 'Row' : node.isListItem ? 'List' : 'Para'}
                    </span>
                    <span className="text-[11px] font-medium text-[#0A1628] dark:text-[#D4AE5D] whitespace-nowrap shrink-0">
                      · {(node.category || inferSlotCategory(node.role, node.lockMode)) === 'constant'
                        ? '1. Constant'
                        : (node.category || inferSlotCategory(node.role, node.lockMode)) === 'changeable'
                          ? '2. Changeable'
                          : '3. Replaceable'}
                    </span>
                    <span className="text-slate-800 dark:text-slate-200 truncate">{node.text}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <select
                      value={node.role}
                      onChange={(e) => {
                        const role = e.target.value as TemplateSlotRole;
                        setInspectingSavedTpl((prev) => {
                          if (!prev?.blueprint) return prev;
                          const nextNodes = prev.blueprint.nodes.map((n) =>
                            n.nodeId === node.nodeId
                              ? { ...n, role, category: inferSlotCategory(role, n.lockMode) }
                              : n
                          );
                          return {
                            ...prev,
                            blueprint: {
                              ...prev.blueprint,
                              nodes: nextNodes,
                              summary: {
                                totalNodes: nextNodes.length,
                                factsCount: nextNodes.filter((n) => n.role === 'fact_paragraph').length,
                                groundsCount: nextNodes.filter((n) => n.role === 'ground_paragraph').length,
                                chronologyRowsCount: nextNodes.filter((n) => n.role === 'chronology_row').length,
                                annexureRowsCount: nextNodes.filter((n) => n.role === 'annexure_row').length,
                                hasTokens: nextNodes.some((n) => (n.detectedTokens?.length || 0) > 0),
                                constantCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'constant').length,
                                changeableCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'changeable').length,
                                replaceableCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'replaceable').length,
                              },
                            },
                          };
                        });
                      }}
                      className="px-2 py-1 text-[11px] border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                    >
                      <option value="court_heading">Court Heading</option>
                      <option value="case_number">Case No.</option>
                      <option value="police_crime_particulars">Police / Crime Particulars</option>
                      <option value="particulars_of_cause">Particulars of Cause / Order</option>
                      <option value="statutory_provisions">Statutory Provisions</option>
                      <option value="standard_cause_title_petitioner">Std Petitioner</option>
                      <option value="standard_cause_title_respondent">Std Respondent</option>
                      <option value="cause_title_repeat">Repeated Cause Title</option>
                      <option value="elaborate_petitioner">Elaborate Petitioner</option>
                      <option value="elaborate_respondent">Elaborate Respondent</option>
                      <option value="chronology_heading">Chronology Heading</option>
                      <option value="chronology_row">Chronology Row</option>
                      <option value="brief_heading">Brief of Case Heading</option>
                      <option value="brief_of_case">Brief of the Case</option>
                      <option value="facts_heading">Facts Heading</option>
                      <option value="fact_paragraph">Fact Paragraph</option>
                      <option value="grounds_heading">Grounds Heading</option>
                      <option value="ground_paragraph">Ground Paragraph</option>
                      <option value="interim_relief">Interim Relief</option>
                      <option value="prayer">Prayer</option>
                      <option value="counsel_signoff">Counsel / Place / Date</option>
                      <option value="affidavit_heading">Affidavit Heading</option>
                      <option value="affidavit_deponent">Affidavit Deponent</option>
                      <option value="affidavit_para">Affidavit Para</option>
                      <option value="affidavit_verification">Affidavit Verification</option>
                      <option value="annexure_row">Annexure / Index Row</option>
                      <option value="placeholder_token">Token Slot</option>
                      <option value="keep_verbatim">Keep Verbatim</option>
                      <option value="optional_deletable">Optional / Delete</option>
                    </select>
                    <select
                      value={node.lockMode}
                      onChange={(e) => {
                        const lockMode = e.target.value as TemplateNodeLockMode;
                        setInspectingSavedTpl((prev) => {
                          if (!prev?.blueprint) return prev;
                          const nextNodes = prev.blueprint.nodes.map((n) =>
                            n.nodeId === node.nodeId
                              ? { ...n, lockMode, category: inferSlotCategory(n.role, lockMode) }
                              : n
                          );
                          return {
                            ...prev,
                            blueprint: {
                              ...prev.blueprint,
                              nodes: nextNodes,
                              summary: {
                                ...prev.blueprint.summary,
                                constantCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'constant').length,
                                changeableCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'changeable').length,
                                replaceableCount: nextNodes.filter((n) => (n.category || inferSlotCategory(n.role, n.lockMode)) === 'replaceable').length,
                              },
                            },
                          };
                        });
                      }}
                      className="px-2 py-1 text-[11px] border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                    >
                      <option value="auto">Auto Map</option>
                      <option value="keep_verbatim">Lock Verbatim</option>
                      <option value="delete_if_unused">Delete in Clones</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-5 py-3 border-t border-slate-200 dark:border-[#1E2533] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setInspectingSavedTpl(null)}
                className="px-3.5 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveSavedBlueprintChanges}
                className="px-4 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
              >
                Save Slot Blueprint
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Rename & Recategorize Master Template */}
      {renamingTpl && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveRenameModal}
            className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-lg w-full p-5 space-y-4"
          >
            <div>
              <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Rename &amp; Categorize Master Template
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Assign the primary proceeding type and any compatible proceeding types for this independent template.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Template Name</label>
              <input
                type="text"
                required
                value={renameName}
                onChange={(e) => setRenameName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Primary Proceeding Type
                </label>
                <select
                  value={renameProcId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setRenameProcId(id);
                    if (!renameCompatIds.includes(id)) {
                      setRenameCompatIds((prev) => [id, ...prev]);
                    }
                  }}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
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
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Language</label>
                <select
                  value={renameLanguage}
                  onChange={(e) => setRenameLanguage(e.target.value as DraftLanguage)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                >
                  <option value="English">English</option>
                  <option value="Hindi">Hindi</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Court</label>
              <select
                value={renameCourt}
                onChange={(e) => setRenameCourt(e.target.value)}
                className="w-full px-2.5 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
              >
                {MADHYA_PRADESH_COURTS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Also Compatible With (Optional)
              </label>
              <div className="max-h-32 overflow-y-auto border border-slate-200 dark:border-[#1E2533] rounded-lg p-2 space-y-1 text-xs bg-white dark:bg-[#0B0E14] text-slate-700 dark:text-slate-300">
                {allProceedings.map((item) => (
                  <label key={item.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={item.id === renameProcId || renameCompatIds.includes(item.id)}
                      disabled={item.id === renameProcId}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setRenameCompatIds((prev) => Array.from(new Set([...prev, item.id])));
                        } else {
                          setRenameCompatIds((prev) => prev.filter((x) => x !== item.id));
                        }
                      }}
                    />
                    <span>{item.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#1E2533]">
              <button
                type="button"
                onClick={() => setRenamingTpl(null)}
                className="px-3.5 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Template Archive Preview */}
      {previewModalTpl && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">{previewModalTpl.name}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{previewModalTpl.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalTpl(null)}
                className="px-3 py-1 text-xs border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]"
              >
                Close
              </button>
            </div>
            <div
              className="flex-1 overflow-y-auto p-6 bg-slate-50 dark:bg-[#05070A] text-sm leading-relaxed"
              dangerouslySetInnerHTML={{
                __html: `<div class="bg-white text-[#111827] border border-slate-200 p-8 shadow-sm max-w-3xl mx-auto">${previewModalTpl.html}</div>`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
