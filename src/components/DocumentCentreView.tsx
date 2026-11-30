import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  CopyPlus,
  Download,
  Eye,
  FileText,
  Folder,
  Lock,
  Printer,
  ScrollText,
  X,
} from 'lucide-react';
import { CaseMatter, ChamberUser, GeneratedDocument, LegalDraft, MasterTemplate } from '../types/legal';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  generateDocxFromDraft,
  generatePdfFromDraft,
  triggerDownloadBytes,
} from '../services/documentEngine';

interface DocumentCentreViewProps {
  cases: CaseMatter[];
  drafts: LegalDraft[];
  templates?: MasterTemplate[];
  documents: GeneratedDocument[];
  previewDoc: GeneratedDocument | null;
  currentUser?: ChamberUser | null;
  onSetPreviewDoc: (doc: GeneratedDocument | null) => void;
  onOpenCaseInStudio: (matterId: string, draftId?: string) => void;
  onCopyDraft?: (draftId: string) => Promise<void>;
  onCopyDocumentAsDraft?: (docId: string) => Promise<void>;
  onRecordDocumentAccess?: (docId: string, mode: 'view' | 'download') => Promise<void>;
  onSaveDocument: (doc: GeneratedDocument) => Promise<void>;
  onSaveDraft: (draft: LegalDraft) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
  advocateName: string;
}

export const DocumentCentreView: React.FC<DocumentCentreViewProps> = ({
  cases,
  drafts,
  templates = [],
  documents,
  previewDoc,
  currentUser,
  onSetPreviewDoc,
  onOpenCaseInStudio,
  onCopyDraft,
  onCopyDocumentAsDraft,
  onRecordDocumentAccess,
  onSaveDocument,
  onSaveDraft,
  onLogAudit,
  advocateName,
}) => {
  const isRemoteNonAdmin = Boolean(currentUser && currentUser.role !== 'admin');
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string>('ALL');
  const [formatFilter, setFormatFilter] = useState<'ALL' | 'DOCX' | 'ODT' | 'PDF'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const folders = useMemo(() => {
    const map = new Map<string, { folderPath: string; matterTitle: string; count: number }>();
    for (const doc of documents) {
      const existing = map.get(doc.folderPath);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(doc.folderPath, {
          folderPath: doc.folderPath,
          matterTitle: doc.matterTitle,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [documents]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((d) => {
      if (selectedFolder !== 'ALL' && d.folderPath !== selectedFolder) return false;
      if (formatFilter !== 'ALL' && d.format !== formatFilter) return false;
      if (
        q &&
        !d.fileName.toLowerCase().includes(q) &&
        !d.matterTitle.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [documents, selectedFolder, formatFilter, searchQuery]);

  const handleDownload = async (doc: GeneratedDocument) => {
    const bytes = base64ToUint8Array(doc.binaryBase64);
    const mime =
      doc.format === 'DOCX'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : doc.format === 'ODT'
          ? 'application/vnd.oasis.opendocument.text'
          : 'application/pdf';
    triggerDownloadBytes(bytes, doc.fileName, mime);
    if (onRecordDocumentAccess) {
      await onRecordDocumentAccess(doc.id, 'download');
    } else {
      await onSaveDocument({ ...doc, lastAccessedAt: new Date().toISOString() });
      await onLogAudit('Downloaded Document', 'Document', `${doc.fileName} (${doc.format})`);
    }
  };

  const handlePreview = async (doc: GeneratedDocument) => {
    const updated: GeneratedDocument = {
      ...doc,
      lastAccessedAt: new Date().toISOString(),
    };
    if (onRecordDocumentAccess) {
      await onRecordDocumentAccess(doc.id, 'view');
    } else {
      await onSaveDocument(updated);
    }
    onSetPreviewDoc(updated);
  };

  const handleCopyDocAsNewDraft = async (doc: GeneratedDocument) => {
    if (!onCopyDocumentAsDraft) return;
    setCopyingId(doc.id);
    try {
      await onCopyDocumentAsDraft(doc.id);
    } finally {
      setCopyingId(null);
    }
  };

  const handleCopyExistingDraft = async (draft: LegalDraft) => {
    if (!onCopyDraft) return;
    setCopyingId(draft.id);
    try {
      await onCopyDraft(draft.id);
    } finally {
      setCopyingId(null);
    }
  };

  const handleQuickExportFromDraft = async (draft: LegalDraft, format: 'DOCX' | 'PDF') => {
    const matchingMatter = cases.find((c) => c.id === draft.matterId);
    const matchingTemplate = templates.find((t) => t.id === draft.templateId);
    const safeTitle = draft.matterTitle.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
    const now = new Date().toISOString();
    const cleanSlug = draft.matterTitle
      .replace(/[^a-zA-Z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 32);

    if (format === 'DOCX' && draft.clonedArchiveBase64) {
      const clonedExt = draft.clonedArchiveFormat === 'odt' ? 'odt' : 'docx';
      const clonedFormat: 'DOCX' | 'ODT' = clonedExt === 'odt' ? 'ODT' : 'DOCX';
      const fileName =
        draft.clonedFileName || `${safeTitle}_Cloned_v${draft.version}.${clonedExt}`;
      const bytes = base64ToUint8Array(draft.clonedArchiveBase64);
      const mimeType =
        clonedExt === 'odt'
          ? 'application/vnd.oasis.opendocument.text'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

      const newDoc: GeneratedDocument = {
        id: `doc-${Date.now()}`,
        matterId: draft.matterId,
        matterTitle: draft.matterTitle,
        draftId: draft.id,
        fileName,
        folderPath: `/Matters/${cleanSlug || 'Matter'}/`,
        format: clonedFormat,
        approvalStatus: draft.approvalStatus,
        templateUsedName: draft.templateName,
        fileSizeBytes: bytes.byteLength,
        binaryBase64: draft.clonedArchiveBase64,
        textPreview: draft.renderedFullText,
        htmlPreview: draft.parts[0]?.htmlContent,
        createdAt: now,
        lastAccessedAt: now,
      };

      await onSaveDocument(newDoc);
      await onLogAudit(
        `Exported Exact Duplicated ${clonedFormat} from Document Centre`,
        'Document',
        fileName
      );
      triggerDownloadBytes(bytes, fileName, mimeType);
      return;
    }

    const fileName = `${safeTitle}_v${draft.version}.${format.toLowerCase()}`;
    const bytes =
      format === 'DOCX'
        ? await generateDocxFromDraft(draft, matchingTemplate, matchingMatter, draft.formattingProfile)
        : await generatePdfFromDraft(draft, draft.formattingProfile, matchingMatter);

    const newDoc: GeneratedDocument = {
      id: `doc-${Date.now()}`,
      matterId: draft.matterId,
      matterTitle: draft.matterTitle,
      draftId: draft.id,
      fileName,
      folderPath: `/Matters/${cleanSlug || 'Matter'}/`,
      format,
      approvalStatus: draft.approvalStatus,
      templateUsedName: draft.templateName,
      fileSizeBytes: bytes.byteLength,
      binaryBase64: arrayBufferToBase64(bytes.slice().buffer),
      textPreview: draft.renderedFullText,
      htmlPreview: draft.parts[0]?.htmlContent,
      createdAt: now,
      lastAccessedAt: now,
    };

    await onSaveDocument(newDoc);
    await onLogAudit(`Exported ${format} from Document Centre`, 'Document', fileName);
    triggerDownloadBytes(
      bytes,
      fileName,
      format === 'DOCX'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf'
    );
  };

  const handleApproveDraftFromCentre = async (draft: LegalDraft) => {
    const now = new Date().toISOString();
    const updated: LegalDraft = {
      ...draft,
      approvalStatus: 'Advocate Approved',
      approvedBy: advocateName,
      approvedAt: now,
      updatedAt: now,
    };
    await onSaveDraft(updated);
    await onLogAudit('Approved Draft in Document Centre', 'Draft', draft.matterTitle);
  };

  return (
    <div className="space-y-6">
      {/* Header & Filters */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-[#0A1628] dark:text-slate-100">
            Document Centre &amp; Matter-Wise Folders
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            All saved drafts, Microsoft Word (.docx), and offline PDF documents organized privately per matter.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search files or matters..."
            className="px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg w-56 bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
          />

          <div className="flex items-center p-1 bg-slate-100 dark:bg-[#0D1119] border border-transparent dark:border-[#1E2533] rounded-lg">
            {(['ALL', 'DOCX', 'ODT', 'PDF'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setFormatFilter(fmt)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  formatFilter === fmt
                    ? 'bg-white dark:bg-[#161D2B] text-[#0A1628] dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Matter Folders Sidebar (4 cols) */}
        <section className="lg:col-span-4 bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl divide-y divide-slate-100 dark:divide-[#161B26] overflow-hidden">
          <div className="px-5 py-3.5 font-semibold text-sm text-[#0A1628] dark:text-slate-100">
            Matter-Wise Local Folders
          </div>
          <button
            type="button"
            onClick={() => setSelectedFolder('ALL')}
            className={`w-full px-5 py-3 text-left flex items-center justify-between text-xs transition-colors ${
              selectedFolder === 'ALL'
                ? 'bg-slate-50 dark:bg-[#0D1119] font-semibold text-[#0A1628] dark:text-slate-100'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50/70 dark:hover:bg-[#0B0E14]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Folder className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43]" />
              All Matter Folders
            </span>
            <span className="font-mono-tabular text-slate-500 dark:text-slate-400">{documents.length}</span>
          </button>
          {folders.map((folder) => (
            <button
              key={folder.folderPath}
              type="button"
              onClick={() => setSelectedFolder(folder.folderPath)}
              className={`w-full px-5 py-3 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                selectedFolder === folder.folderPath
                  ? 'bg-slate-50 dark:bg-[#0D1119] font-semibold text-[#0A1628] dark:text-slate-100'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50/70 dark:hover:bg-[#0B0E14]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Folder className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43] shrink-0" />
                  <span className="truncate">{folder.matterTitle}</span>
                </div>
                <div className="text-[11px] font-mono-tabular text-slate-400 dark:text-slate-500 pl-6 truncate">
                  {folder.folderPath}
                </div>
              </div>
              <span className="font-mono-tabular text-slate-500 dark:text-slate-400 shrink-0">{folder.count}</span>
            </button>
          ))}
        </section>

        {/* Generated Files + Saved Drafts (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          {/* Generated DOCX / PDF Table */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                Generated Court Documents ({filteredDocs.length})
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">Offline DOCX &amp; PDF Vault</span>
            </div>

            {filteredDocs.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                No documents match the current folder or format filter. Export a draft below or from Drafting Studio.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
                {filteredDocs.map((doc) => {
                  const isProtected = Boolean(doc.isProtectedExisting || doc.canEdit === false);
                  return (
                  <div
                    key={doc.id}
                    className="px-5 py-3.5 flex flex-col gap-2.5 hover:bg-slate-50/60 dark:hover:bg-[#0D1119] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <FileText className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43] shrink-0" />
                        <span className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 break-words">
                          {doc.fileName}
                        </span>
                        {isRemoteNonAdmin && isProtected && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 inline-flex items-center gap-1 shrink-0">
                            <Lock className="w-2.5 h-2.5" />
                            Existing · Read-Only
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 pl-6">
                        <span>{doc.format}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono-tabular">
                          {(doc.fileSizeBytes / 1024).toFixed(1)} KB
                        </span>
                        <span aria-hidden="true"> · </span>
                        <span
                          className={
                            doc.approvalStatus === 'Advocate Approved'
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : 'text-amber-700 dark:text-amber-400 font-medium'
                          }
                        >
                          {doc.approvalStatus}
                        </span>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono-tabular break-all">{doc.folderPath}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      {onCopyDocumentAsDraft && (
                        <button
                          type="button"
                          disabled={copyingId === doc.id}
                          onClick={() => void handleCopyDocAsNewDraft(doc)}
                          className="px-2.5 py-1.5 text-xs font-semibold border border-[#B4882E]/60 dark:border-[#C59B43]/60 text-[#8A6114] dark:text-[#E6C885] bg-amber-50/70 dark:bg-[#C59B43]/10 rounded-lg hover:bg-amber-100/70 dark:hover:bg-[#C59B43]/20 flex items-center gap-1 transition-colors"
                        >
                          <CopyPlus className="w-3.5 h-3.5" />
                          Create New Draft from Existing Document
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePreview(doc)}
                        className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownload(doc)}
                        className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] flex items-center gap-1 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Saved Drafts Ready for Review / Export */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ScrollText className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43]" />
                <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                  Saved Matter Drafts ({drafts.length})
                </h3>
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {cases.length} total case files
              </span>
            </div>
            {drafts.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                No saved drafts yet. Compile or edit a petition in Drafting Studio to save it here.
              </div>
            ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
              {drafts.map((draft) => {
                const canEditThisDraft = draft.canEdit !== false && !(isRemoteNonAdmin && draft.isProtectedExisting);
                return (
                <div
                  key={draft.id}
                  className="px-5 py-3.5 flex flex-col gap-2.5 hover:bg-slate-50/60 dark:hover:bg-[#0D1119] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 break-words">
                        {draft.matterTitle}
                      </span>
                      {!canEditThisDraft ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 inline-flex items-center gap-1 shrink-0">
                          <Lock className="w-2.5 h-2.5" />
                          Existing · Read-Only
                        </span>
                      ) : draft.origin === 'copied' ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 shrink-0">
                          Editable Copy
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {draft.proceedingName} · v<span className="font-mono-tabular">{draft.version}</span> ·{' '}
                      <span
                        className={
                          draft.approvalStatus === 'Advocate Approved'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : 'text-amber-700 dark:text-amber-400 font-medium'
                        }
                      >
                        {draft.approvalStatus}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onCopyDraft && (
                      <button
                        type="button"
                        disabled={copyingId === draft.id}
                        onClick={() => void handleCopyExistingDraft(draft)}
                        className="px-2.5 py-1.5 text-xs font-semibold border border-[#B4882E]/60 dark:border-[#C59B43]/60 text-[#8A6114] dark:text-[#E6C885] bg-amber-50/70 dark:bg-[#C59B43]/10 rounded-lg hover:bg-amber-100/70 dark:hover:bg-[#C59B43]/20 flex items-center gap-1"
                      >
                        <CopyPlus className="w-3.5 h-3.5" />
                        Create New Draft from Existing Document
                      </button>
                    )}
                    {canEditThisDraft && draft.approvalStatus !== 'Advocate Approved' && (
                      <button
                        type="button"
                        onClick={() => handleApproveDraftFromCentre(draft)}
                        className="px-2.5 py-1.5 text-xs font-medium border border-emerald-300 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/35 rounded-lg flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenCaseInStudio(draft.matterId, draft.id)}
                      className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]"
                    >
                      {canEditThisDraft ? 'Edit Draft' : 'View Read-Only'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickExportFromDraft(draft, 'DOCX')}
                      className="px-2.5 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D]"
                    >
                      {draft.clonedArchiveBase64
                        ? draft.clonedArchiveFormat === 'odt'
                          ? 'ODT (Exact)'
                          : 'DOCX (Exact)'
                        : 'DOCX'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickExportFromDraft(draft, 'PDF')}
                      className="px-2.5 py-1.5 text-xs font-medium border border-[#0A1628] dark:border-[#C59B43]/60 text-[#0A1628] dark:text-[#C59B43] rounded-lg hover:bg-slate-50 dark:hover:bg-[#111622]"
                    >
                      PDF
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
            )}
          </section>
        </div>
      </div>

      {/* Document Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                  {previewDoc.fileName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {previewDoc.folderPath} · {previewDoc.format} · {previewDoc.approvalStatus}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <button
                  type="button"
                  onClick={() => handleDownload(previewDoc)}
                  className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download {previewDoc.format}
                </button>
                <button
                  type="button"
                  onClick={() => onSetPreviewDoc(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-6 bg-slate-100 dark:bg-[#05070A] overflow-y-auto flex-1">
              {previewDoc.htmlPreview ? (
                <div
                  id="printable-court-document"
                  className="court-sheet bg-white text-[#111827] max-w-[210mm] mx-auto px-14 py-12 border border-slate-300 shadow-sm text-[15px]"
                  dangerouslySetInnerHTML={{ __html: previewDoc.htmlPreview }}
                />
              ) : (
                <div
                  id="printable-court-document"
                  className="court-sheet bg-white text-[#111827] max-w-[210mm] mx-auto px-14 py-12 border border-slate-300 shadow-sm whitespace-pre-wrap text-[15px]"
                >
                  {previewDoc.textPreview}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
