import React, { useState } from 'react';
import {
  ArrowRight,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  Plus,
  Scale,
  ScrollText,
} from 'lucide-react';
import {
  CaseMatter,
  DraftLanguage,
  GeneratedDocument,
  LegalDraft,
  MasterTemplate,
  NavSection,
  ProceedingCategory,
  StudioDraftingMode,
} from '../types/legal';
import { MADHYA_PRADESH_COURTS } from '../data/seedData';
import { base64ToUint8Array, triggerDownloadBytes } from '../services/documentEngine';

interface DashboardViewProps {
  cases: CaseMatter[];
  drafts: LegalDraft[];
  templates: MasterTemplate[];
  documents: GeneratedDocument[];
  proceedings: ProceedingCategory[];
  onStartProceedingDraft: (
    proceedingTypeId: string,
    quickOptions?: {
      court?: string;
      language?: DraftLanguage;
      title?: string;
      draftingMode?: StudioDraftingMode;
      openSubTab?: 'studio' | 'rough';
    }
  ) => void;
  onOpenCaseInStudio: (matterId: string, draftId?: string) => void;
  onNavigate: (section: NavSection) => void;
  onPreviewDocument: (doc: GeneratedDocument) => void;
}

const SHORTCUT_IDS = [
  { id: 'proc-regular-bail', label: 'New Regular Bail Application', code: 'Sec. 483 BNSS / 439 CrPC' },
  { id: 'proc-anticipatory-bail', label: 'New Anticipatory Bail Application', code: 'Sec. 482 BNSS / 438 CrPC' },
  { id: 'proc-writ-226', label: 'New Writ Petition', code: 'Article 226 Constitution' },
  { id: 'proc-criminal-revision', label: 'New Criminal Revision', code: 'Sec. 438 BNSS / 397 CrPC' },
  { id: 'proc-528-bnss', label: 'New Quashing Petition', code: 'Section 528 BNSS' },
];

export const DashboardView: React.FC<DashboardViewProps> = ({
  cases,
  drafts,
  templates,
  documents,
  proceedings,
  onStartProceedingDraft,
  onOpenCaseInStudio,
  onNavigate,
  onPreviewDocument,
}) => {
  const allProceedingTypes = proceedings.flatMap((c) => c.items);

  const [quickProceedingId, setQuickProceedingId] = useState<string>(
    allProceedingTypes[0]?.id || 'proc-regular-bail'
  );
  const [quickCourt, setQuickCourt] = useState<string>(MADHYA_PRADESH_COURTS[0]);
  const [quickLanguage, setQuickLanguage] = useState<DraftLanguage>('English');
  const [quickTitle, setQuickTitle] = useState<string>('');

  const activeMatters = cases.filter((c) => c.status === 'Active' || c.status === 'Pending Filing');
  const highCourtMattersCount = cases.filter((c) => c.court.includes('High Court')).length;
  const approvedDraftsCount = drafts.filter((d) => d.approvalStatus === 'Advocate Approved').length;

  const handleQuickLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    onStartProceedingDraft(quickProceedingId, {
      court: quickCourt,
      language: quickLanguage,
      title: quickTitle.trim() || undefined,
    });
  };

  const handleDownloadDoc = (doc: GeneratedDocument) => {
    const bytes = base64ToUint8Array(doc.binaryBase64);
    const mime =
      doc.format === 'DOCX'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf';
    triggerDownloadBytes(bytes, doc.fileName, mime);
  };

  return (
    <div className="space-y-8">
      {/* Prominent Drafting Shortcuts */}
      <section aria-labelledby="shortcuts-heading">
        <div className="flex items-center justify-between mb-3">
          <h2 id="shortcuts-heading" className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
            Urgent Filing Shortcuts
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Madhya Pradesh High Court &amp; Subordinate Jurisdictions
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {SHORTCUT_IDS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => onStartProceedingDraft(sc.id)}
              className="group bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] hover:border-[#B4882E] dark:hover:border-[#C59B43] dark:hover:bg-[#0D1119] rounded-xl p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#B4882E]"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <Plus className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43] shrink-0" />
                <ArrowRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 group-hover:text-[#0A1628] dark:group-hover:text-[#C59B43] transition-colors shrink-0" />
              </div>
              <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 leading-snug">
                {sc.label}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono-tabular truncate">
                {sc.code}
              </div>
            </button>
          ))}
        </div>

        {/* Pending Case Applications, Standalone Affidavits & Rough Discussion Pad */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
          <button
            type="button"
            onClick={() =>
              onStartProceedingDraft('proc-writ-226', {
                draftingMode: 'pending_application',
                title: 'Additional I.A. in Pending Case',
              })
            }
            className="group bg-[#0A1628]/[0.03] dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] hover:border-[#0A1628] dark:hover:border-[#C59B43] rounded-xl px-4 py-3 text-left transition-colors flex items-center justify-between gap-3"
          >
            <div>
              <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                Additional Application (I.A.) in Pending Case
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Urgent Hearing, Stay, Amendment, Addl. Documents, Sec. 430 BNSS
              </div>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 group-hover:text-[#0A1628] dark:group-hover:text-[#C59B43] shrink-0" />
          </button>

          <button
            type="button"
            onClick={() =>
              onStartProceedingDraft('proc-writ-226', {
                draftingMode: 'standalone_affidavit',
                title: 'Standalone Affidavit',
              })
            }
            className="group bg-[#0A1628]/[0.03] dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] hover:border-[#0A1628] dark:hover:border-[#C59B43] rounded-xl px-4 py-3 text-left transition-colors flex items-center justify-between gap-3"
          >
            <div>
              <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                Standalone Affidavit
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Counter / Rejoinder / Compliance / Custom Deponent Oath Format
              </div>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 group-hover:text-[#0A1628] dark:group-hover:text-[#C59B43] shrink-0" />
          </button>

          <button
            type="button"
            onClick={() =>
              onStartProceedingDraft('proc-writ-226', {
                draftingMode: 'new_case',
                openSubTab: 'rough',
              })
            }
            className="group bg-[#B4882E]/[0.06] dark:bg-[#C59B43]/10 border border-[#B4882E]/30 dark:border-[#C59B43]/35 hover:border-[#B4882E] dark:hover:border-[#C59B43] rounded-xl px-4 py-3 text-left transition-colors flex items-center justify-between gap-3"
          >
            <div>
              <div className="text-xs font-semibold text-[#0A1628] dark:text-[#E5C272]">
                Rough Facts &amp; Grounds Discussion Pad
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                Jot rough points, arrange &amp; reiterate in diplomatic language via AI
              </div>
            </div>
            <ArrowRight className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#C59B43] group-hover:text-[#0A1628] dark:group-hover:text-[#E5C272] shrink-0" />
          </button>
        </div>
      </section>

      {/* Sections 1 & 2 Summary Row: Total Cases, Active Matters, Master Templates, Document Centre */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* 1. Total Cases */}
        <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Cases</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-semibold text-[#0A1628] dark:text-slate-100 font-mono-tabular">
              {cases.length}
            </span>
            <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              {highCourtMattersCount} High Court
            </span>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#161B26] text-xs text-slate-500 dark:text-slate-400">
            Stored locally in Chamber Vault
          </div>
        </div>

        {/* 2. Active Matters */}
        <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Matters</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-semibold text-[#0A1628] dark:text-slate-100 font-mono-tabular">
              {activeMatters.length}
            </span>
            <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium tabular-nums">
              {approvedDraftsCount} Approved Drafts
            </span>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#161B26] text-xs text-slate-500 dark:text-slate-400">
            Active &amp; pending court filings
          </div>
        </div>

        {/* 6. Template Library Summary */}
        <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Template Library</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-semibold text-[#0A1628] dark:text-slate-100 font-mono-tabular">
              {templates.length}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('templates')}
              className="text-xs font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline whitespace-nowrap shrink-0"
            >
              Manage Templates
            </button>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#161B26] text-xs text-slate-500 dark:text-slate-400">
            Approved .docx court master formats
          </div>
        </div>

        {/* 7. Document Centre Summary */}
        <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Document Centre</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-semibold text-[#0A1628] dark:text-slate-100 font-mono-tabular">
              {documents.length}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('documents')}
              className="text-xs font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline whitespace-nowrap shrink-0"
            >
              Open Folders
            </button>
          </div>
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#161B26] text-xs text-slate-500 dark:text-slate-400">
            Matter-wise DOCX &amp; PDF exports
          </div>
        </div>
      </section>

      {/* Main Split: Active Matters + Quick Drafting */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Active Matters & Recent Drafts (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          {/* Active Matters List */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Scale className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">Active Matters</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="text-xs font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline whitespace-nowrap shrink-0"
              >
                Open Drafting Studio
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
              {activeMatters.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                  No active matters yet. Launch a shortcut above to create your first case record.
                </div>
              ) : (
                activeMatters.map((matter) => (
                  <div
                    key={matter.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#0D1119] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                        {matter.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span>{matter.proceedingName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{matter.caseNumber || 'Unnumbered'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{matter.court}</span>
                        <span aria-hidden="true">·</span>
                        <span>{matter.language}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-400">{matter.status}</span>
                      <button
                        type="button"
                        onClick={() => onOpenCaseInStudio(matter.id)}
                        className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] transition-colors whitespace-nowrap shrink-0"
                      >
                        Draft / Edit
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* 3. Recent Drafts */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <ScrollText className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">Recent Drafts</h2>
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {drafts.length} saved locally
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-[#1E2533] text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-[#0B0E14]">
                    <th className="py-2.5 px-5">Matter &amp; Proceeding</th>
                    <th className="py-2.5 px-4">Language / Source</th>
                    <th className="py-2.5 px-4">Approval State</th>
                    <th className="py-2.5 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#161B26] text-sm">
                  {drafts.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 px-5 text-xs text-slate-500 dark:text-slate-400">
                        No saved drafts yet. Start a matter from the shortcuts above or open Drafting Studio.
                      </td>
                    </tr>
                  ) : (
                    drafts.slice(0, 6).map((draft) => (
                      <tr key={draft.id} className="hover:bg-slate-50/70 dark:hover:bg-[#0D1119] transition-colors">
                        <td className="py-3 px-5">
                          <div className="font-medium text-[#0A1628] dark:text-slate-100">{draft.matterTitle}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {draft.proceedingName} · v<span className="font-mono-tabular">{draft.version}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                          <div>{draft.language}</div>
                          <div className="text-slate-400 dark:text-slate-500">{draft.generationSource}</div>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <span
                            className={`font-medium ${
                              draft.approvalStatus === 'Advocate Approved'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : draft.approvalStatus === 'AI Assisted (Unapproved)'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {draft.approvalStatus}
                          </span>
                        </td>
                        <td className="py-3 px-5 text-right">
                          <button
                            type="button"
                            onClick={() => onOpenCaseInStudio(draft.matterId, draft.id)}
                            className="text-xs font-medium text-[#0A1628] dark:text-[#C59B43] hover:text-[#9A7020] dark:hover:text-[#E5C272] underline-offset-2 hover:underline whitespace-nowrap"
                          >
                            Open Draft
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Right Column (4 cols): 5. Quick Drafting + 4. Recently Accessed Documents + Template Library */}
        <div className="lg:col-span-4 space-y-6">
          {/* 5. Quick Drafting */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
            <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">Quick Drafting</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Start a structured petition in English or Hindi using chamber formats.
            </p>
            <form onSubmit={handleQuickLaunch} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Matter Title (Optional)
                </label>
                <input
                  type="text"
                  value={quickTitle}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  placeholder="e.g., Ajay Singh vs. State of M.P."
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Proceeding Type
                </label>
                <select
                  value={quickProceedingId}
                  onChange={(e) => setQuickProceedingId(e.target.value)}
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
                  Court / Forum
                </label>
                <select
                  value={quickCourt}
                  onChange={(e) => setQuickCourt(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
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
                  Drafting Language
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['English', 'Hindi'] as DraftLanguage[]).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setQuickLanguage(lang)}
                      className={`py-2 px-3 text-xs font-medium rounded-lg border transition-colors ${
                        quickLanguage === lang
                          ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                          : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-[#232B3A] hover:bg-slate-50 dark:hover:bg-[#131926]'
                      }`}
                    >
                      {lang === 'Hindi' ? 'Hindi (हिन्दी)' : 'English'}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 px-4 bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] text-white dark:text-black text-sm font-semibold rounded-lg transition-colors"
              >
                Launch Drafting Studio
              </button>
            </form>
          </section>

          {/* 4. Recently Accessed Documents */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">Recently Accessed Documents</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('documents')}
                className="text-xs font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline whitespace-nowrap shrink-0"
              >
                View All
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
              {documents.length === 0 ? (
                <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                  Generated DOCX and PDF files will appear here.
                </div>
              ) : (
                documents.slice(0, 4).map((doc) => (
                  <div key={doc.id} className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#0D1119] transition-colors">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                        {doc.fileName}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {doc.format} · {doc.approvalStatus} · {doc.folderPath}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onPreviewDocument(doc)}
                        title="Preview Document"
                        className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] border border-slate-200 dark:border-[#232B3A] rounded-lg"
                      >
                        <FileText className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadDoc(doc)}
                        title="Download File"
                        className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] border border-slate-200 dark:border-[#232B3A] rounded-lg"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* 6. Master Template Library Snapshot */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1E2533] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">Approved Templates</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('templates')}
                className="text-xs font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline whitespace-nowrap shrink-0"
              >
                Open Builder
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
              {templates.length === 0 ? (
                <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                  No custom formats saved yet. Open Template Builder to define your multi-part court layout.
                </div>
              ) : (
                templates.slice(0, 3).map((tpl) => (
                  <div key={tpl.id} className="px-5 py-3">
                    <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">{tpl.name}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tpl.language} · {tpl.parts?.length || 3} parts · {tpl.formattingMeta.margins}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
