import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Download,
  FileCheck2,
  FileCode2,
  FileText,
  Printer,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CaseMatter,
  ChamberUser,
  GeneratedDocument,
  MentionMemoFieldKey,
  MentionMemoFormat,
  MentionMemoPartyRepresented,
  MentionMemoRecord,
  MentionMemoSlotMapping,
  ProceedingCategory,
  SecuritySettings,
} from '../types/legal';
import { MADHYA_PRADESH_COURTS } from '../data/seedData';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  generateDocxFromDraft,
  generateSinglePageMentionMemoPdf,
  htmlToPlainText,
  triggerDownloadBytes,
} from '../services/documentEngine';
import {
  buildCounselSideLine,
  buildStandardMentionMemoHtml,
  createInitialMentionMemoValues,
  exportMentionMemoFromUploadedFormat,
  formatIndianDate,
  generateStarterMentionMemoDocx,
  getRelativeWorkingDate,
  inspectMentionMemoArchiveOnServer,
  MENTION_MEMO_FIELD_LABELS,
  MentionMemoFormValues,
  OFFICE_DEFAULT_PRESETS,
  PARTY_REPRESENTED_OPTIONS,
  polishMentionMemoUrgencyOnServer,
  populateMentionMemoFromMatter,
  POSTING_REASON_PRESETS,
  URGENCY_PRESETS,
} from '../services/mentionMemoEngine';
import { MENTION_MEMO_FORMAT_STORE_ID } from '../services/localVault';

interface MentionMemoViewProps {
  cases: CaseMatter[];
  proceedings: ProceedingCategory[];
  settings: SecuritySettings;
  mentionMemoFormat: MentionMemoFormat | null;
  mentionMemos: MentionMemoRecord[];
  isOnline: boolean;
  aiConfigured: boolean;
  currentUser?: ChamberUser | null;
  onSaveMentionMemoFormat: (format: MentionMemoFormat | null) => Promise<void>;
  onSaveMentionMemoRecord: (record: MentionMemoRecord) => Promise<void>;
  onDeleteMentionMemoRecord: (id: string) => Promise<void>;
  onSaveDocument: (doc: GeneratedDocument) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const FIELD_KEYS_LIST: MentionMemoFieldKey[] = [
  'court_bench',
  'proceeding_type',
  'institution_no',
  'case_number',
  'petitioner_name',
  'respondent_name',
  'cause_title',
  'office_defaults',
  'reason_for_posting',
  'urgency_reason',
  'prayed_posting_date',
  'mention_date',
  'counsel_name',
  'counsel_side',
  'counsel_block',
  'bench_court_no',
  'list_item_no',
  'counsel_contact',
  'place',
  'custom',
];

export const MentionMemoView: React.FC<MentionMemoViewProps> = ({
  cases,
  proceedings,
  settings,
  mentionMemoFormat,
  mentionMemos,
  isOnline,
  aiConfigured,
  currentUser,
  onSaveMentionMemoFormat,
  onSaveMentionMemoRecord,
  onDeleteMentionMemoRecord,
  onSaveDocument,
  onLogAudit,
}) => {
  const isNonAdminRemote = Boolean(currentUser && currentUser.role !== 'admin');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const allProceedingNames = useMemo(
    () => Array.from(new Set(proceedings.flatMap((c) => c.items.map((i) => i.name)))),
    [proceedings]
  );

  const [values, setValues] = useState<MentionMemoFormValues>(() =>
    createInitialMentionMemoValues(settings)
  );
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);

  const [isUploadingFormat, setIsUploadingFormat] = useState(false);
  const [showSlotMapper, setShowSlotMapper] = useState(false);
  const [isGeneratingOutput, setIsGeneratingOutput] = useState(false);
  const [isPolishingUrgency, setIsPolishingUrgency] = useState(false);

  const [clonedOutput, setClonedOutput] = useState<{
    bytes: Uint8Array;
    archiveFormat: 'docx' | 'odt';
    mimeType: string;
    htmlPreview: string;
    plainText: string;
  } | null>(null);

  const [notice, setNotice] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const standardPreviewHtml = useMemo(() => buildStandardMentionMemoHtml(values), [values]);

  const customSlots = useMemo(
    () =>
      (mentionMemoFormat?.slotMappings || []).filter(
        (m) => m.action === 'replace' && m.fieldKey === 'custom'
      ),
    [mentionMemoFormat]
  );

  // Auto-generate exact preview when uploaded format changes
  useEffect(() => {
    if (!mentionMemoFormat) {
      setClonedOutput(null);
      return;
    }
    let cancelled = false;
    const run = async () => {
      try {
        const res = await exportMentionMemoFromUploadedFormat(mentionMemoFormat, values);
        if (!cancelled) setClonedOutput(res);
      } catch {
        // User can click Generate / Refresh Output for detailed errors
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [mentionMemoFormat?.updatedAt]);

  const handleUploadConstantFormat = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.docx') && !lower.endsWith('.odt')) {
      setNotice({
        type: 'error',
        msg: 'Please upload a .docx (Word) or .odt (LibreOffice Writer) Mention Memo format.',
      });
      return;
    }

    setIsUploadingFormat(true);
    setNotice(null);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const archiveBase64 = arrayBufferToBase64(arrayBuffer);
      const inspected = await inspectMentionMemoArchiveOnServer(
        archiveBase64,
        file.name,
        isOnline && aiConfigured
      );

      const now = new Date().toISOString();
      const newFormat: MentionMemoFormat = {
        id: MENTION_MEMO_FORMAT_STORE_ID,
        name: file.name.replace(/\.(docx|odt)$/i, ''),
        fileName: file.name,
        archiveFormat: inspected.archiveFormat,
        fileSizeBytes: file.size,
        archiveBase64,
        extractedPreviewText: inspected.extractedText,
        blueprint: inspected.blueprint,
        slotMappings: inspected.slotMappings,
        uploadedAt: mentionMemoFormat?.uploadedAt || now,
        updatedAt: now,
      };

      await onSaveMentionMemoFormat(newFormat);
      await onLogAudit(
        'Uploaded Constant Mention Memo Format',
        'Template',
        `${file.name} (${inspected.slotMappings.filter((m) => m.action === 'replace').length} mapped slots)`
      );

      const generated = await exportMentionMemoFromUploadedFormat(newFormat, values);
      setClonedOutput(generated);
      setNotice({
        type: 'success',
        msg: `Constant Mention Memo format "${file.name}" saved. Review Field Mapping if needed, then enter case details to generate your single-page output.`,
      });
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to inspect uploaded Mention Memo file.',
      });
    } finally {
      setIsUploadingFormat(false);
    }
  };

  const handleUpdateSlotMapping = async (
    nodeId: string,
    patch: Partial<MentionMemoSlotMapping>
  ) => {
    if (!mentionMemoFormat) return;
    const nextMappings = mentionMemoFormat.slotMappings.map((m) =>
      m.nodeId === nodeId ? { ...m, ...patch } : m
    );
    const updatedFormat: MentionMemoFormat = {
      ...mentionMemoFormat,
      slotMappings: nextMappings,
      updatedAt: new Date().toISOString(),
    };
    await onSaveMentionMemoFormat(updatedFormat);
  };

  const handleRemoveConstantFormat = async () => {
    await onSaveMentionMemoFormat(null);
    setClonedOutput(null);
    setShowSlotMapper(false);
    await onLogAudit('Removed Constant Mention Memo Format', 'Template', 'Cleared uploaded format');
    setNotice({
      type: 'success',
      msg: 'Uploaded Mention Memo format removed. Standard single-page Mention Memo layout is active.',
    });
  };

  const handleDownloadStarterDocx = async () => {
    const bytes = await generateStarterMentionMemoDocx(settings);
    triggerDownloadBytes(
      bytes,
      'Mention_Memo_Constant_Format.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    setNotice({
      type: 'success',
      msg: 'Downloaded starter single-page Mention_Memo_Constant_Format.docx matching your exact layout. Edit or upload your own format anytime.',
    });
  };

  const handleSelectMatter = (matterId: string) => {
    if (!matterId) {
      setValues((prev) => ({ ...prev, matterId: undefined }));
      return;
    }
    const found = cases.find((c) => c.id === matterId);
    if (!found) return;
    const nextValues = populateMentionMemoFromMatter(found, settings, values);
    setValues(nextValues);
    setNotice({
      type: 'success',
      msg: `Loaded Petitioner, Respondent, and Case/Institution details from "${found.title}".`,
    });
  };

  const handlePolishUrgency = async () => {
    if (!values.urgencyReason.trim()) {
      setNotice({ type: 'error', msg: 'Enter a brief urgency note first.' });
      return;
    }
    setIsPolishingUrgency(true);
    setNotice(null);
    try {
      const polished = await polishMentionMemoUrgencyOnServer(values);
      setValues((prev) => ({ ...prev, urgencyReason: polished }));
      await onLogAudit(
        'Polished Mention Memo Urgency (AI)',
        'Cloud AI',
        values.institutionNo || values.caseNumber || values.proceedingType
      );
      setNotice({ type: 'success', msg: 'Urgency refined into concise High Court prose.' });
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to polish urgency reason.',
      });
    } finally {
      setIsPolishingUrgency(false);
    }
  };

  const handleRefreshExactOutput = async (): Promise<{
    bytes: Uint8Array;
    archiveFormat: 'docx' | 'odt';
    mimeType: string;
    htmlPreview: string;
    plainText: string;
  } | null> => {
    if (!mentionMemoFormat) {
      setNotice({
        type: 'success',
        msg: 'Standard single-page Mention Memo preview updated.',
      });
      return null;
    }
    setIsGeneratingOutput(true);
    setNotice(null);
    try {
      const res = await exportMentionMemoFromUploadedFormat(mentionMemoFormat, values);
      setClonedOutput(res);
      setNotice({
        type: 'success',
        msg: `Single-page Mention Memo populated from "${mentionMemoFormat.fileName}".`,
      });
      return res;
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to populate uploaded Mention Memo format.',
      });
      return null;
    } finally {
      setIsGeneratingOutput(false);
    }
  };

  const buildSafeBaseFileName = () => {
    const raw = (
      values.institutionNo ||
      values.caseNumber ||
      values.petitionerName ||
      values.proceedingType ||
      'Mention_Memo'
    )
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 44);
    return `Mention_Memo_${raw || 'Case'}`;
  };

  const handleExportArchive = async () => {
    setIsGeneratingOutput(true);
    setNotice(null);
    try {
      if (mentionMemoFormat) {
        const res = await exportMentionMemoFromUploadedFormat(mentionMemoFormat, values);
        setClonedOutput(res);
        const fileName = `${buildSafeBaseFileName()}.${res.archiveFormat}`;
        triggerDownloadBytes(res.bytes, fileName, res.mimeType);
        await onLogAudit(
          `Exported Mention Memo (${res.archiveFormat.toUpperCase()})`,
          'Document',
          `${fileName} using constant format ${mentionMemoFormat.fileName}`
        );
        setNotice({
          type: 'success',
          msg: `Exported ${fileName} preserving your exact uploaded constant format.`,
        });
      } else {
        const fileName = `${buildSafeBaseFileName()}.docx`;
        const bytes = await generateDocxFromDraft(
          {
            id: `mm-draft-${Date.now()}`,
            matterId: values.matterId || 'mention-memo',
            matterTitle: values.institutionNo || values.caseNumber || values.petitionerName || 'Mention Memo',
            proceedingName: 'Mention Memo',
            court: values.court,
            language: 'English',
            formattingProfile: {
              paperSize: 'A4',
              fontFamily: 'Times New Roman',
              bodyFontSizePt: 12,
              headingFontSizePt: 13,
              lineSpacing: 1.5,
              paragraphAfterPt: 6,
              margins: { top: 0.75, bottom: 0.75, left: 1.15, right: 0.75 },
              includeRunningHeaderFooter: false,
            },
            parts: [
              {
                id: 'mm-part',
                title: 'Mention Memo',
                role: 'memo',
                isOptional: false,
                enabled: true,
                startOnNewPage: false,
                htmlContent: standardPreviewHtml,
              },
            ],
            content: {
              causeTitle: '',
              synopsisAndDates: '',
              factsSection: '',
              groundsSection: '',
              prayerSection: '',
              verificationAndAffidavit: '',
            },
            renderedFullText: htmlToPlainText(standardPreviewHtml),
            approvalStatus: 'Working Draft',
            missingInformationChecklist: [],
            unverifiedAuthoritiesAlert: [],
            transitionalLawNote: '',
            generationSource: 'Template Compiler (Offline)',
            version: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          undefined,
          undefined
        );
        triggerDownloadBytes(
          bytes,
          fileName,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
        await onLogAudit('Exported Standard Mention Memo (DOCX)', 'Document', fileName);
        setNotice({
          type: 'success',
          msg: `Exported ${fileName}. Upload your own .docx/.odt format above anytime to use your chamber's exact layout.`,
        });
      }
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to export Mention Memo file.',
      });
    } finally {
      setIsGeneratingOutput(false);
    }
  };

  const handleExportSinglePagePdf = async () => {
    setIsGeneratingOutput(true);
    setNotice(null);
    try {
      let previewHtml = standardPreviewHtml;
      if (mentionMemoFormat) {
        const res = await exportMentionMemoFromUploadedFormat(mentionMemoFormat, values);
        setClonedOutput(res);
        previewHtml = res.htmlPreview || standardPreviewHtml;
      }

      const fontFamily =
        (mentionMemoFormat?.blueprint.defaultTypography?.fontFamily as
          | 'Times New Roman'
          | 'Liberation Serif'
          | 'Georgia'
          | 'Arial'
          | 'Mangal'
          | undefined) || 'Times New Roman';

      const { bytes, pageCount, fittedFontPt } = await generateSinglePageMentionMemoPdf(
        previewHtml,
        {
          fontFamily,
          margins: mentionMemoFormat?.blueprint.defaultTypography?.marginsIn || {
            top: 0.78,
            bottom: 0.72,
            left: 1.15,
            right: 0.78,
          },
        }
      );

      const fileName = `${buildSafeBaseFileName()}.pdf`;
      triggerDownloadBytes(bytes, fileName, 'application/pdf');
      await onLogAudit(
        'Exported Single-Page Mention Memo PDF',
        'Document',
        `${fileName} (${pageCount} page, ${fittedFontPt}pt)`
      );
      setNotice({
        type: 'success',
        msg: `Exported ${fileName} as a verified single-page A4 PDF (${fittedFontPt}pt fit).`,
      });
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to generate single-page PDF.',
      });
    } finally {
      setIsGeneratingOutput(false);
    }
  };

  const handleSaveRecord = async (alsoSaveToDocumentCentre = false) => {
    setIsGeneratingOutput(true);
    setNotice(null);
    try {
      let htmlPreview = standardPreviewHtml;
      let plainText = htmlToPlainText(standardPreviewHtml);
      let outputArchiveBase64: string | undefined;
      let outputArchiveFormat: 'docx' | 'odt' | undefined;
      let outputFileName: string | undefined;

      if (mentionMemoFormat) {
        const res = await exportMentionMemoFromUploadedFormat(mentionMemoFormat, values);
        setClonedOutput(res);
        htmlPreview = res.htmlPreview;
        plainText = res.plainText;
        outputArchiveBase64 = arrayBufferToBase64(res.bytes.slice().buffer);
        outputArchiveFormat = res.archiveFormat;
        outputFileName = `${buildSafeBaseFileName()}.${res.archiveFormat}`;
      }

      const now = new Date().toISOString();
      const loadedRec = selectedRecordId ? mentionMemos.find((m) => m.id === selectedRecordId) : undefined;
      const isProtectedTarget = Boolean(
        loadedRec && isNonAdminRemote && (loadedRec.canEdit === false || loadedRec.isProtectedExisting)
      );
      const recordId = !isProtectedTarget && selectedRecordId ? selectedRecordId : `mm-${Date.now()}`;
      const record: MentionMemoRecord = {
        id: recordId,
        matterId: values.matterId,
        court: values.court,
        proceedingType: values.proceedingType,
        institutionNo: values.institutionNo,
        caseNumber: values.caseNumber,
        petitionerName: values.petitionerName,
        respondentName: values.respondentName,
        officeDefaults: values.officeDefaults,
        reasonForPosting: values.reasonForPosting,
        urgencyReason: values.urgencyReason,
        prayedPostingDate: values.prayedPostingDate,
        benchOrCourtRoom: values.benchOrCourtRoom,
        listTypeAndItemNo: values.listTypeAndItemNo,
        mentionDate: values.mentionDate,
        counselName: values.counselName,
        partyRepresented: values.partyRepresented,
        counselSide: values.counselSide,
        counselContact: values.counselContact,
        place: values.place,
        customFieldValues: values.customFieldValues,
        renderedHtml: htmlPreview,
        renderedText: plainText,
        outputArchiveBase64,
        outputArchiveFormat,
        outputFileName,
        createdAt: mentionMemos.find((m) => m.id === recordId)?.createdAt || now,
        updatedAt: now,
      };

      await onSaveMentionMemoRecord(record);
      setSelectedRecordId(record.id);

      if (alsoSaveToDocumentCentre) {
        const { bytes: pdfBytes } = await generateSinglePageMentionMemoPdf(htmlPreview);
        const pdfName = `${buildSafeBaseFileName()}.pdf`;
        const docRecord: GeneratedDocument = {
          id: `doc-mm-${Date.now()}`,
          matterId: values.matterId || 'mention-memos',
          matterTitle:
            values.institutionNo || values.caseNumber
              ? `${values.institutionNo || values.caseNumber} (${values.petitionerName || 'Mention Memo'})`
              : values.petitionerName || 'Mention Memos',
          draftId: record.id,
          fileName: outputFileName || pdfName,
          folderPath: '/Mention-Memos/',
          format: outputArchiveFormat === 'odt' ? 'ODT' : outputArchiveBase64 ? 'DOCX' : 'PDF',
          approvalStatus: 'Advocate Approved',
          templateUsedName: mentionMemoFormat?.fileName || 'Standard Single-Page Mention Memo',
          fileSizeBytes: outputArchiveBase64
            ? base64ToUint8Array(outputArchiveBase64).byteLength
            : pdfBytes.byteLength,
          binaryBase64: outputArchiveBase64 || arrayBufferToBase64(pdfBytes.slice().buffer),
          textPreview: plainText,
          htmlPreview,
          createdAt: now,
          lastAccessedAt: now,
        };
        await onSaveDocument(docRecord);
        await onLogAudit('Saved Mention Memo to Document Centre', 'Document', docRecord.fileName);
        setNotice({
          type: 'success',
          msg: `Saved Mention Memo and stored "${docRecord.fileName}" in Document Centre (/Mention-Memos/).`,
        });
      } else {
        await onLogAudit(
          'Saved Mention Memo Record',
          'Draft',
          `${values.institutionNo || values.caseNumber || values.petitionerName || 'Mention Memo'} (${values.mentionDate})`
        );
        setNotice({
          type: 'success',
          msg: 'Mention Memo saved to local chamber history.',
        });
      }
    } catch (err: unknown) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to save Mention Memo.',
      });
    } finally {
      setIsGeneratingOutput(false);
    }
  };

  const handleLoadSavedRecord = (rec: MentionMemoRecord) => {
    setSelectedRecordId(rec.id);
    const partyRep: MentionMemoPartyRepresented = rec.partyRepresented || 'Petitioner';
    setValues({
      matterId: rec.matterId,
      court: rec.court,
      proceedingType: rec.proceedingType,
      institutionNo: rec.institutionNo || rec.caseNumber || '',
      caseNumber: rec.caseNumber || '',
      petitionerName: rec.petitionerName,
      respondentName: rec.respondentName,
      officeDefaults: rec.officeDefaults || 'No',
      reasonForPosting: rec.reasonForPosting || 'For Admission',
      urgencyReason: rec.urgencyReason || '',
      prayedPostingDate: rec.prayedPostingDate || '',
      benchOrCourtRoom: rec.benchOrCourtRoom || '',
      listTypeAndItemNo: rec.listTypeAndItemNo || '',
      mentionDate: rec.mentionDate || formatIndianDate(new Date()),
      counselName: rec.counselName || settings.advocateName || '',
      partyRepresented: partyRep,
      counselSide: rec.counselSide || buildCounselSideLine(partyRep),
      counselContact: rec.counselContact || '',
      place: rec.place || 'Jabalpur (M.P.)',
      customFieldValues: rec.customFieldValues || {},
    });
    if (rec.outputArchiveBase64 && rec.outputArchiveFormat) {
      setClonedOutput({
        bytes: base64ToUint8Array(rec.outputArchiveBase64),
        archiveFormat: rec.outputArchiveFormat,
        mimeType:
          rec.outputArchiveFormat === 'odt'
            ? 'application/vnd.oasis.opendocument.text'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        htmlPreview: rec.renderedHtml,
        plainText: rec.renderedText,
      });
    } else {
      setClonedOutput(null);
    }
    setNotice({
      type: 'success',
      msg: `Loaded Mention Memo "${rec.institutionNo || rec.caseNumber || rec.petitionerName || 'Saved Memo'}".`,
    });
  };

  const activePreviewHtml =
    mentionMemoFormat && clonedOutput?.htmlPreview
      ? clonedOutput.htmlPreview
      : standardPreviewHtml;

  const mappedSlotCount = mentionMemoFormat
    ? mentionMemoFormat.slotMappings.filter((m) => m.action === 'replace').length
    : 0;

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx,.odt"
        onChange={handleUploadConstantFormat}
        className="hidden"
      />

      {notice && (
        <div
          className={`flex items-start gap-2.5 px-4 py-3 rounded-xl border text-xs ${
            notice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800/50 text-red-900 dark:text-red-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
          )}
          <span>{notice.msg}</span>
        </div>
      )}

      {/* Constant Format Header Card */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <FileCode2 className="w-4 h-4 text-[#C59B43]" />
              <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                Constant Mention Memo Format (Single-Page Across All Case Types)
              </h3>
              <span className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-slate-100 dark:bg-[#101622] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#232B3A]">
                1 Page A4 Document
              </span>
            </div>
            {mentionMemoFormat ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Active Format:{' '}
                <span className="font-medium text-[#0A1628] dark:text-[#E6C885]">
                  {mentionMemoFormat.fileName}
                </span>{' '}
                ({mentionMemoFormat.archiveFormat.toUpperCase()} ·{' '}
                {(mentionMemoFormat.fileSizeBytes / 1024).toFixed(1)} KB · {mappedSlotCount}{' '}
                fillable fields mapped, remaining format preserved verbatim)
              </p>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Upload your chamber’s constant <span className="font-medium">.docx</span> or{' '}
                <span className="font-medium">.odt</span> Mention Memo format once. It will be
                reused across all case types to generate a clean single-page output.
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {!isNonAdminRemote && (
              <button
                type="button"
                disabled={isUploadingFormat}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black transition-colors disabled:opacity-60"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {isUploadingFormat
                    ? 'Inspecting Format...'
                    : mentionMemoFormat
                      ? 'Replace Format (.docx / .odt)'
                      : 'Upload Constant Format (.docx / .odt)'}
                </span>
              </button>
            )}

            {!isNonAdminRemote && mentionMemoFormat && (
              <button
                type="button"
                onClick={() => setShowSlotMapper((s) => !s)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#141A26] transition-colors"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#C59B43]" />
                <span>{showSlotMapper ? 'Hide Field Mapping' : `Field Mapping (${mappedSlotCount})`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDownloadStarterDocx}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#141A26] transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Starter .DOCX</span>
            </button>

            {!isNonAdminRemote && mentionMemoFormat && (
              <button
                type="button"
                onClick={handleRemoveConstantFormat}
                title="Clear uploaded format"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Field Slot Mapper for Uploaded Constant Format */}
        {mentionMemoFormat && showSlotMapper && (
          <div className="pt-4 border-t border-slate-200 dark:border-[#1E2533] space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h4 className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                  Uploaded Format Slot Mapping
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Choose which lines or table cells in your uploaded file stay fixed verbatim and
                  which ones receive the Mention Memo details.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRefreshExactOutput}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Apply &amp; Preview</span>
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto border border-slate-200 dark:border-[#1E2533] rounded-lg divide-y divide-slate-100 dark:divide-[#1A202C]">
              {mentionMemoFormat.slotMappings
                .filter((m) => m.originalText.trim().length > 0)
                .map((m) => {
                  const hasMultiCell = Boolean(m.cellMappings && m.cellMappings.length > 1);
                  return (
                    <div
                      key={m.nodeId}
                      className="grid grid-cols-1 md:grid-cols-12 gap-2 px-3 py-2 text-xs items-center bg-white dark:bg-[#090C12]"
                    >
                      <div className="md:col-span-5 min-w-0">
                        <span className="inline-block text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#131A26] text-slate-600 dark:text-slate-400 mr-1.5">
                          {m.kind === 'table_row' ? 'ROW' : 'TEXT'}
                        </span>
                        <span className="text-slate-800 dark:text-slate-200 break-words">
                          {m.cells && m.cells.length > 0
                            ? m.cells.join('  |  ')
                            : m.originalText}
                        </span>
                      </div>

                      <div className="md:col-span-2">
                        <select
                          value={m.action}
                          onChange={(e) => {
                            const nextAction = e.target.value as 'keep' | 'replace';
                            void handleUpdateSlotMapping(m.nodeId, {
                              action: nextAction,
                              fieldKey:
                                nextAction === 'replace' ? m.fieldKey || 'custom' : undefined,
                              targetCellIndex:
                                nextAction === 'replace' &&
                                m.kind === 'table_row' &&
                                m.cells &&
                                m.cells.length > 0
                                  ? m.targetCellIndex ?? m.cells.length - 1
                                  : undefined,
                            });
                          }}
                          className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                        >
                          <option value="keep">Keep Verbatim</option>
                          <option value="replace">Fill / Replace</option>
                        </select>
                      </div>

                      <div className="md:col-span-3">
                        {m.action === 'replace' ? (
                          hasMultiCell ? (
                            <div className="space-y-1">
                              {m.cellMappings!.map((cm) => (
                                <div key={cm.cellIndex} className="flex items-center gap-1">
                                  <span className="text-[10px] text-slate-500 shrink-0">
                                    C{cm.cellIndex + 1}:
                                  </span>
                                  <select
                                    value={cm.fieldKey}
                                    onChange={(e) => {
                                      const nextCellsMap = m.cellMappings!.map((item) =>
                                        item.cellIndex === cm.cellIndex
                                          ? {
                                              ...item,
                                              fieldKey: e.target.value as MentionMemoFieldKey,
                                            }
                                          : item
                                      );
                                      void handleUpdateSlotMapping(m.nodeId, {
                                        cellMappings: nextCellsMap,
                                      });
                                    }}
                                    className="w-full px-1.5 py-0.5 text-[11px] rounded border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                                  >
                                    {FIELD_KEYS_LIST.map((fk) => (
                                      <option key={fk} value={fk}>
                                        {MENTION_MEMO_FIELD_LABELS[fk]}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <select
                              value={m.fieldKey || 'custom'}
                              onChange={(e) =>
                                void handleUpdateSlotMapping(m.nodeId, {
                                  fieldKey: e.target.value as MentionMemoFieldKey,
                                })
                              }
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                            >
                              {FIELD_KEYS_LIST.map((fk) => (
                                <option key={fk} value={fk}>
                                  {MENTION_MEMO_FIELD_LABELS[fk]}
                                </option>
                              ))}
                            </select>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-400">Constant layout text</span>
                        )}
                      </div>

                      <div className="md:col-span-2">
                        {m.action === 'replace' &&
                          !hasMultiCell &&
                          m.kind === 'table_row' &&
                          m.cells &&
                          m.cells.length > 1 && (
                            <select
                              value={m.targetCellIndex ?? m.cells.length - 1}
                              onChange={(e) =>
                                void handleUpdateSlotMapping(m.nodeId, {
                                  targetCellIndex: Number(e.target.value),
                                })
                              }
                              className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                              title="Which table cell receives the value"
                            >
                              {m.cells.map((_, ci) => (
                                <option key={ci} value={ci}>
                                  Cell {ci + 1}
                                </option>
                              ))}
                            </select>
                          )}
                        {m.action === 'replace' && m.kind !== 'table_row' && (
                          <input
                            type="text"
                            value={m.prefixLabel || ''}
                            onChange={(e) =>
                              void handleUpdateSlotMapping(m.nodeId, {
                                prefixLabel: e.target.value,
                              })
                            }
                            placeholder="Label prefix (opt.)"
                            className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                            title="Optional label prefix to keep before value, e.g. 'Institution No.: '"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
      </section>

      {/* Main Two-Column Generator + Single-Page Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Mention Memo Particulars Form */}
        <section className="xl:col-span-5 bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#1E2533]">
            <div>
              <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                Mention Memo Particulars
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Constant single-page format across all case types
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedRecordId(null);
                setValues(createInitialMentionMemoValues(settings));
              }}
              className="text-xs text-slate-500 hover:text-[#0A1628] dark:text-slate-400 dark:hover:text-slate-200"
            >
              Reset Form
            </button>
          </div>

          {/* Load from Existing Chamber Matter */}
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Quick-Fill from Existing Case Matter (Optional)
            </label>
            <select
              value={values.matterId || ''}
              onChange={(e) => handleSelectMatter(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
            >
              <option value="">-- Enter particulars manually or select a saved matter --</option>
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.caseNumber ? `${c.caseNumber} — ` : ''}
                  {c.title} ({c.proceedingName})
                </option>
              ))}
            </select>
          </div>

          {/* Constant 4th Line Banner */}
          <div className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-[#0D1119] border border-slate-200 dark:border-[#232B3A]">
            <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Constant 4th Line on Memo
            </div>
            <div className="text-xs font-semibold text-[#0A1628] dark:text-[#E6C885] mt-0.5">
              Special Request by the Petitioner for urgently listing the case
            </div>
          </div>

          {/* Court + Case Type */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Court / Bench
              </label>
              <select
                value={
                  MADHYA_PRADESH_COURTS.includes(values.court) ? values.court : '__custom__'
                }
                onChange={(e) => {
                  if (e.target.value !== '__custom__') {
                    const nextCourt = e.target.value;
                    setValues((prev) => ({
                      ...prev,
                      court: nextCourt,
                      place: nextCourt.includes('Indore')
                        ? 'Indore (M.P.)'
                        : nextCourt.includes('Gwalior')
                          ? 'Gwalior (M.P.)'
                          : nextCourt.includes('Jabalpur')
                            ? 'Jabalpur (M.P.)'
                            : prev.place,
                    }));
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              >
                {MADHYA_PRADESH_COURTS.map((ct) => (
                  <option key={ct} value={ct}>
                    {ct}
                  </option>
                ))}
                {!MADHYA_PRADESH_COURTS.includes(values.court) && (
                  <option value="__custom__">{values.court}</option>
                )}
              </select>
            </div>

            {/* 1. Petitioner & Respondent Name (One of each) */}
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Petitioner Name (One)
              </label>
              <input
                type="text"
                value={values.petitionerName}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, petitionerName: e.target.value }))
                }
                placeholder="e.g. RAMESH KUMAR SHARMA"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Respondent Name (One)
              </label>
              <input
                type="text"
                value={values.respondentName}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, respondentName: e.target.value }))
                }
                placeholder="e.g. STATE OF MADHYA PRADESH"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>

            {/* 2. Institution No. of the Case & Case Type */}
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Institution No. of the Case
              </label>
              <input
                type="text"
                value={values.institutionNo}
                onChange={(e) =>
                  setValues((prev) => ({
                    ...prev,
                    institutionNo: e.target.value,
                    caseNumber: prev.caseNumber || e.target.value,
                  }))
                }
                placeholder="e.g. W.P. No. 14210 / 2026 or Filing No."
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Case Type / Proceeding
              </label>
              <input
                type="text"
                list="mention-memo-proceeding-types"
                value={values.proceedingType}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, proceedingType: e.target.value }))
                }
                placeholder="e.g. Writ Petition / Bail / Appeal"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
              <datalist id="mention-memo-proceeding-types">
                {allProceedingNames.map((pn) => (
                  <option key={pn} value={pn} />
                ))}
              </datalist>
            </div>

            {/* 3. Whether office pointed out any default(s): */}
            <div className="sm:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Whether office pointed out any default(s):
              </label>
              <input
                type="text"
                value={values.officeDefaults}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, officeDefaults: e.target.value }))
                }
                placeholder="No / Yes — Default(s) Cured"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
              <div className="flex flex-wrap gap-1.5">
                {OFFICE_DEFAULT_PRESETS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setValues((prev) => ({ ...prev, officeDefaults: opt }))}
                    className={`px-2 py-0.5 text-[11px] rounded border transition-colors ${
                      values.officeDefaults === opt
                        ? 'border-[#C59B43] bg-[#C59B43]/15 text-[#0A1628] dark:text-[#F3D89B]'
                        : 'border-slate-200 dark:border-[#232B3A] bg-slate-50 dark:bg-[#0D1119] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>

            {/* 4. Reason for Posting */}
            <div className="sm:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Reason for Posting
              </label>
              <input
                type="text"
                value={values.reasonForPosting}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, reasonForPosting: e.target.value }))
                }
                placeholder="e.g. For Admission / For Orders on I.A. / For Bail"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
              <div className="flex flex-wrap gap-1.5">
                {POSTING_REASON_PRESETS.map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => setValues((prev) => ({ ...prev, reasonForPosting: reason }))}
                    className={`px-2 py-0.5 text-[11px] rounded border transition-colors ${
                      values.reasonForPosting === reason
                        ? 'border-[#C59B43] bg-[#C59B43]/15 text-[#0A1628] dark:text-[#F3D89B]'
                        : 'border-slate-200 dark:border-[#232B3A] bg-slate-50 dark:bg-[#0D1119] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {reason}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 5. Urgency + Quick Presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Urgency
              </label>
              {aiConfigured && (
                <button
                  type="button"
                  disabled={isPolishingUrgency}
                  onClick={handlePolishUrgency}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0A1628] dark:text-[#E6C885] hover:underline disabled:opacity-50"
                >
                  <Sparkles className="w-3 h-3 text-[#C59B43]" />
                  <span>{isPolishingUrgency ? 'Refining...' : 'Polish Urgency (AI)'}</span>
                </button>
              )}
            </div>
            <textarea
              rows={3}
              value={values.urgencyReason}
              onChange={(e) => setValues((prev) => ({ ...prev, urgencyReason: e.target.value }))}
              placeholder="State urgency (e.g. stay expiring, coercive notice, custody period, fresh admission)..."
              className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
            />
            <div className="flex flex-wrap gap-1.5">
              {URGENCY_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    setValues((prev) => ({
                      ...prev,
                      urgencyReason: preset.text,
                    }))
                  }
                  className="px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-[#232B3A] bg-slate-50 dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 hover:border-[#C59B43]/60 transition-colors"
                >
                  + {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* 6. Date for which the posting is prayed & 7. Date (Today - Automatic) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Date for which posting is prayed
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={values.prayedPostingDate}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, prayedPostingDate: e.target.value }))
                  }
                  placeholder="DD.MM.YYYY"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
                <label
                  className="relative inline-flex items-center justify-center p-2 rounded-lg border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-600 dark:text-slate-300 cursor-pointer hover:bg-slate-50 dark:hover:bg-[#141A26]"
                  title="Pick date from calendar"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <input
                    type="date"
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const [yyyy, mm, dd] = e.target.value.split('-');
                      if (yyyy && mm && dd) {
                        setValues((prev) => ({
                          ...prev,
                          prayedPostingDate: `${dd}.${mm}.${yyyy}`,
                        }));
                      }
                    }}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setValues((prev) => ({
                      ...prev,
                      prayedPostingDate: getRelativeWorkingDate(1),
                    }))
                  }
                  className="px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-[#232B3A] bg-slate-50 dark:bg-[#0D1119] text-slate-600 dark:text-slate-300"
                >
                  Next Working Day
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setValues((prev) => ({
                      ...prev,
                      prayedPostingDate: getRelativeWorkingDate(2),
                    }))
                  }
                  className="px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-[#232B3A] bg-slate-50 dark:bg-[#0D1119] text-slate-600 dark:text-slate-300"
                >
                  +2 Days
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Date (Today — Automatic)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setValues((prev) => ({
                      ...prev,
                      mentionDate: formatIndianDate(new Date()),
                    }))
                  }
                  className="text-[11px] text-[#0A1628] dark:text-[#E6C885] hover:underline"
                >
                  Reset Today
                </button>
              </div>
              <input
                type="text"
                value={values.mentionDate}
                onChange={(e) => setValues((prev) => ({ ...prev, mentionDate: e.target.value }))}
                placeholder="DD.MM.YYYY"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>
          </div>

          {/* 8. Bottom-Right Advocate Name + Party Represented Selector */}
          <div className="pt-3 border-t border-slate-200 dark:border-[#1E2533] space-y-3">
            <div>
              <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                Bottom-Right Counsel Sign-off
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Placed at bottom-right with at least 3 blank lines above for signature, and
                &ldquo;Counsel for the [Selected Party]&rdquo; directly below. Replaces any sample
                counsel name (such as Shalom Benjamin) in uploaded formats.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Advocate / Counsel Name
                  </label>
                  {settings.advocateName && values.counselName !== settings.advocateName && (
                    <button
                      type="button"
                      onClick={() =>
                        setValues((prev) => ({ ...prev, counselName: settings.advocateName }))
                      }
                      className="text-[11px] text-[#0A1628] dark:text-[#E6C885] hover:underline"
                    >
                      Use Chamber Name
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={values.counselName}
                  onChange={(e) => setValues((prev) => ({ ...prev, counselName: e.target.value }))}
                  placeholder="Advocate Name"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Party Represented by Advocate
                </label>
                <select
                  value={values.partyRepresented}
                  onChange={(e) => {
                    const nextParty = e.target.value as MentionMemoPartyRepresented;
                    setValues((prev) => ({
                      ...prev,
                      partyRepresented: nextParty,
                      counselSide: buildCounselSideLine(nextParty),
                    }));
                  }}
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                >
                  {PARTY_REPRESENTED_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      Counsel for the {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Optional Extra Fields (for custom uploaded formats) */}
          <details className="pt-2 border-t border-slate-100 dark:border-[#1A202C]">
            <summary className="text-xs font-medium text-slate-600 dark:text-slate-400 cursor-pointer select-none">
              Additional Optional Fields (for custom uploaded templates)
            </summary>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Registered Case No. (if different)
                </label>
                <input
                  type="text"
                  value={values.caseNumber}
                  onChange={(e) => setValues((prev) => ({ ...prev, caseNumber: e.target.value }))}
                  placeholder="e.g. M.Cr.C. No. 4120 / 2026"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Place
                </label>
                <input
                  type="text"
                  value={values.place}
                  onChange={(e) => setValues((prev) => ({ ...prev, place: e.target.value }))}
                  placeholder="Jabalpur (M.P.)"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Bench / Court Room No.
                </label>
                <input
                  type="text"
                  value={values.benchOrCourtRoom}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, benchOrCourtRoom: e.target.value }))
                  }
                  placeholder="e.g. Court Room No. 04"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Cause List / Item No.
                </label>
                <input
                  type="text"
                  value={values.listTypeAndItemNo}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, listTypeAndItemNo: e.target.value }))
                  }
                  placeholder="e.g. Motion List / Item No. 18"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Enrollment No. / Mobile
                </label>
                <input
                  type="text"
                  value={values.counselContact}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, counselContact: e.target.value }))
                  }
                  placeholder="e.g. MP/1234/2018"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
            </div>
          </details>

          {/* Custom Mapped Fields from Uploaded Format */}
          {customSlots.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-[#1E2533] space-y-2.5">
              <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                Additional Custom Fields from Uploaded Format
              </div>
              {customSlots.map((slot) => (
                <div key={slot.nodeId}>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    {slot.customLabel || slot.originalText.slice(0, 60)}
                  </label>
                  <input
                    type="text"
                    value={values.customFieldValues[slot.nodeId] ?? ''}
                    onChange={(e) =>
                      setValues((prev) => ({
                        ...prev,
                        customFieldValues: {
                          ...prev.customFieldValues,
                          [slot.nodeId]: e.target.value,
                        },
                      }))
                    }
                    placeholder="Enter value for this slot..."
                    className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right: Single-Page A4 Preview & Export Actions */}
        <section className="xl:col-span-7 space-y-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-4 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-[#C59B43]" />
              <span className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                Single-Page Output
              </span>
              <span className="px-2 py-0.5 text-[11px] rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50">
                {mentionMemoFormat
                  ? `Exact ${mentionMemoFormat.archiveFormat.toUpperCase()} Format`
                  : 'Standard Single-Page A4'}
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {mentionMemoFormat && (
                <button
                  type="button"
                  disabled={isGeneratingOutput}
                  onClick={handleRefreshExactOutput}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#141A26]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isGeneratingOutput ? 'animate-spin' : ''}`} />
                  <span>Generate / Refresh</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#263042] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#141A26]"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print 1 Page</span>
              </button>

              <button
                type="button"
                disabled={isGeneratingOutput}
                onClick={handleExportArchive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black transition-colors disabled:opacity-60"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  Export{' '}
                  {mentionMemoFormat
                    ? `.${mentionMemoFormat.archiveFormat.toUpperCase()}`
                    : '.DOCX'}
                </span>
              </button>

              <button
                type="button"
                disabled={isGeneratingOutput}
                onClick={handleExportSinglePagePdf}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[#0A1628] dark:border-[#C59B43]/60 text-[#0A1628] dark:text-[#E6C885] hover:bg-slate-50 dark:hover:bg-[#121824] transition-colors disabled:opacity-60"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>1-Page PDF</span>
              </button>

              <button
                type="button"
                disabled={isGeneratingOutput}
                onClick={() => handleSaveRecord(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save to Vault</span>
              </button>
            </div>
          </div>

          {/* Crisp Single-Page A4 Preview Sheet */}
          <div className="bg-slate-200/70 dark:bg-[#05070A] border border-slate-300 dark:border-[#1E2533] rounded-xl p-4 sm:p-6 overflow-x-auto">
            <div
              id="printable-mention-memo"
              className="court-sheet mx-auto bg-white text-slate-900 shadow-sm border border-slate-200 w-full max-w-[794px] min-h-[1040px] px-10 py-9 text-[12.5pt] leading-[1.5]"
              dangerouslySetInnerHTML={{ __html: activePreviewHtml }}
            />
          </div>
        </section>
      </div>

      {/* Saved Mention Memos History */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
              Saved Mention Memos ({mentionMemos.length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reopen, reprint, or re-export previously prepared Mention Memos
            </p>
          </div>
          <button
            type="button"
            disabled={isGeneratingOutput}
            onClick={() => handleSaveRecord(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#263042] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#121824]"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Current to History</span>
          </button>
        </div>

        {mentionMemos.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center border border-dashed border-slate-200 dark:border-[#1E2533] rounded-lg">
            No saved Mention Memos yet. Fill the details above and click &ldquo;Save to Vault&rdquo; or
            &ldquo;Save Current to History&rdquo;.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-[#1A202C] border border-slate-200 dark:border-[#1E2533] rounded-lg overflow-hidden">
            {mentionMemos.map((rec) => (
              <div
                key={rec.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-white dark:bg-[#090C12]"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                    {rec.institutionNo || rec.caseNumber || 'Unnumbered Matter'} —{' '}
                    {rec.petitionerName || 'Petitioner'} vs. {rec.respondentName || 'Respondent'}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {rec.reasonForPosting || rec.proceedingType} · Prayed: {rec.prayedPostingDate || 'N/A'} · Date:{' '}
                    {rec.mentionDate}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleLoadSavedRecord(rec)}
                    className="px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-[#263042] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#141A26]"
                  >
                    Load
                  </button>
                  {rec.outputArchiveBase64 && rec.outputArchiveFormat && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerDownloadBytes(
                          base64ToUint8Array(rec.outputArchiveBase64!),
                          rec.outputFileName || `Mention_Memo.${rec.outputArchiveFormat}`,
                          rec.outputArchiveFormat === 'odt'
                            ? 'application/vnd.oasis.opendocument.text'
                            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                        )
                      }
                      className="px-2.5 py-1 text-xs font-medium rounded bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black"
                    >
                      Download .{rec.outputArchiveFormat.toUpperCase()}
                    </button>
                  )}
                  {(!isNonAdminRemote || rec.canDelete) && (
                    <button
                      type="button"
                      onClick={() => void onDeleteMentionMemoRecord(rec.id)}
                      className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                      title="Delete saved record"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
