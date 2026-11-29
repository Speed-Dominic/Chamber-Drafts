import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Plus,
  Upload,
} from 'lucide-react';
import { KnowledgeItemType, KnowledgeNote, ProceedingCategory } from '../types/legal';

interface KnowledgeBaseViewProps {
  knowledge: KnowledgeNote[];
  proceedings: ProceedingCategory[];
  onSaveKnowledge: (note: KnowledgeNote) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const NOTE_TYPES: KnowledgeItemType[] = [
  'Judgment',
  'Legal Proposition',
  'Statutory Provision',
  'Drafting Clause',
  'Frequently Used Ground',
  'Research Note',
  'Court Drafting Rule',
];

export const KnowledgeBaseView: React.FC<KnowledgeBaseViewProps> = ({
  knowledge,
  proceedings,
  onSaveKnowledge,
  onLogAudit,
}) => {
  const allProcNames = proceedings.flatMap((c) => c.items.map((i) => i.name));
  const mdInputRef = useRef<HTMLInputElement | null>(null);

  const [typeFilter, setTypeFilter] = useState<'ALL' | KnowledgeItemType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  // Add note state — defaults to 'Unverified Source' per policy!
  const [title, setTitle] = useState('');
  const [type, setType] = useState<KnowledgeItemType>('Judgment');
  const [subject, setSubject] = useState('Criminal Law & Bail');
  const [proceedingTypeName, setProceedingTypeName] = useState(
    allProcNames[0] || 'Regular Bail Application'
  );
  const [sourceReference, setSourceReference] = useState('');
  const [content, setContent] = useState('');
  const [tagsInput, setTagsInput] = useState('#MPLaw, #Research');

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return knowledge.filter((n) => {
      if (typeFilter !== 'ALL' && n.type !== typeFilter) return false;
      if (
        q &&
        !n.title.toLowerCase().includes(q) &&
        !n.content.toLowerCase().includes(q) &&
        !n.subject.toLowerCase().includes(q) &&
        !n.sourceReference.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [knowledge, typeFilter, searchQuery]);

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    const newNote: KnowledgeNote = {
      id: `kb-${Date.now()}`,
      title: title.trim(),
      type,
      subject: subject.trim() || 'General Law',
      proceedingTypeName,
      sourceReference: sourceReference.trim() || 'Manual Entry — Verify Official Citation',
      // Never treat newly uploaded/added note as verified law automatically
      verificationStatus: 'Unverified Source',
      content: content.trim(),
      obsidianTags: tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => (t.startsWith('#') ? t : `#${t}`)),
      updatedAt: new Date().toISOString(),
    };
    await onSaveKnowledge(newNote);
    await onLogAudit(
      'Added Knowledge Note (Unverified Source)',
      'Case',
      `${newNote.type}: ${newNote.title}`
    );
    setTitle('');
    setSourceReference('');
    setContent('');
    setShowAddForm(false);
  };

  const handleToggleVerification = async (note: KnowledgeNote) => {
    const nextStatus =
      note.verificationStatus === 'Advocate Verified'
        ? 'Unverified Source'
        : 'Advocate Verified';
    const updated: KnowledgeNote = {
      ...note,
      verificationStatus: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    await onSaveKnowledge(updated);
    await onLogAudit(
      `Marked Knowledge Note as ${nextStatus}`,
      'Case',
      note.title
    );
  };

  const handleExportObsidianMarkdown = (note: KnowledgeNote) => {
    const frontmatter = [
      '---',
      `title: "${note.title.replace(/"/g, '\\"')}"`,
      `type: "${note.type}"`,
      `subject: "${note.subject}"`,
      `proceeding: "${note.proceedingTypeName}"`,
      `source: "${note.sourceReference.replace(/"/g, '\\"')}"`,
      `verification: "${note.verificationStatus}"`,
      `tags: [${note.obsidianTags.map((t) => `"${t.replace('#', '')}"`).join(', ')}]`,
      `updated: "${note.updatedAt}"`,
      '---',
      '',
      `# ${note.title}`,
      '',
      `> **Source:** ${note.sourceReference} (${note.verificationStatus})`,
      '',
      note.content,
      '',
      note.obsidianTags.join(' '),
    ].join('\n');

    const blob = new Blob([frontmatter], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${note.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48)}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportObsidianMd = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const raw = await file.text();
    const cleanedTitle = file.name.replace(/\.md$/i, '').replace(/[_-]+/g, ' ');
    const newNote: KnowledgeNote = {
      id: `kb-md-${Date.now()}`,
      title: cleanedTitle,
      type: 'Research Note',
      subject: 'Obsidian Vault Import',
      proceedingTypeName: allProcNames[0] || 'Regular Bail Application',
      sourceReference: `Imported Markdown (${file.name}) — Manual Verification Required`,
      verificationStatus: 'Unverified Source',
      content: raw.trim(),
      obsidianTags: ['#ObsidianImport', '#NeedsVerification'],
      updatedAt: new Date().toISOString(),
    };
    await onSaveKnowledge(newNote);
    await onLogAudit('Imported Obsidian Markdown Note', 'Case', file.name);
    if (mdInputRef.current) mdInputRef.current.value = '';
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-[#0A1628] dark:text-slate-100">
            Legal Knowledge Base (Obsidian-Compatible)
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-3xl">
            Store judgments, statutory notes, reusable grounds, and court rules by subject and proceeding. Newly added or imported judgments remain flagged as <strong className="font-semibold text-amber-800 dark:text-amber-400">Unverified Source</strong> until manually verified by the Advocate.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] cursor-pointer flex items-center gap-1.5 transition-colors">
            <Upload className="w-3.5 h-3.5" />
            Import Obsidian .md
            <input
              ref={mdInputRef}
              type="file"
              accept=".md,text/markdown"
              onChange={handleImportObsidianMd}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Legal Note
          </button>
        </div>
      </section>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTypeFilter('ALL')}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
              typeFilter === 'ALL'
                ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                : 'bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#1E2533] hover:bg-slate-50 dark:hover:bg-[#0D1119]'
            }`}
          >
            All ({knowledge.length})
          </button>
          {NOTE_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                typeFilter === t
                  ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                  : 'bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#1E2533] hover:bg-slate-50 dark:hover:bg-[#0D1119]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search judgments, sections, clauses..."
          className="px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 w-full sm:w-64 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
        />
      </div>

      {/* Add Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddNote}
          className="bg-white dark:bg-[#07090D] border border-[#B4882E] dark:border-[#C59B43]/60 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
              Add Entry to Legal Knowledge Base
            </h3>
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
              Saved initially as Unverified Source
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Title / Legal Proposition Heading
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Parity in Bail Grants (MP High Court Note)"
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Entry Type
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as KnowledgeItemType)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
              >
                {NOTE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Legal Subject
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Associated Proceeding
              </label>
              <select
                value={proceedingTypeName}
                onChange={(e) => setProceedingTypeName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
              >
                {allProcNames.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Source / Citation Reference
              </label>
              <input
                type="text"
                required
                value={sourceReference}
                onChange={(e) => setSourceReference(e.target.value)}
                placeholder="Reporter citation, statute section, or file origin"
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Note / Ground / Statutory Extract
            </label>
            <textarea
              rows={4}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Enter exact proposition, drafting ground, or legal research note..."
              className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="Obsidian tags (comma separated)"
              className="px-3 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 w-64"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#111622]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-semibold bg-[#B4882E] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D]"
              >
                Save to Knowledge Base
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Notes Grid */}
      <div className="space-y-4">
        {filteredNotes.map((note) => (
          <article
            key={note.id}
            className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43] shrink-0" />
                  <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">{note.title}</h3>
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>{note.type}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{note.subject}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{note.proceedingTypeName}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleToggleVerification(note)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 transition-colors ${
                    note.verificationStatus === 'Advocate Verified'
                      ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-400'
                      : 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-400'
                  }`}
                >
                  {note.verificationStatus === 'Advocate Verified' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  {note.verificationStatus}
                </button>
                <button
                  type="button"
                  onClick={() => handleExportObsidianMarkdown(note)}
                  title="Export as Obsidian Markdown (.md)"
                  className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  .md
                </button>
              </div>
            </div>

            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
              {note.content}
            </p>

            <div className="pt-2 border-t border-slate-100 dark:border-[#161B26] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>Source: {note.sourceReference}</span>
              <span className="font-mono-tabular">{note.obsidianTags.join(' ')}</span>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
