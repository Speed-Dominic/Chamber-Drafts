import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ClipboardPaste,
  FileText,
  ListChecks,
  Lock,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { CaseMatter, RoughFactOrGroundItem } from '../types/legal';
import {
  maskRoughInputsForCloudAI,
  restoreStringsWithTokenMap,
} from '../services/redaction';
import { buildAiRequestHeaders } from '../services/aiClient';

interface RoughLabViewProps {
  matter: CaseMatter;
  isOnline: boolean;
  redactDefault: boolean;
  onUpdateMatter: (updater: (prev: CaseMatter) => CaseMatter) => void;
  onApplyToFinal: (
    target: 'facts' | 'grounds' | 'both',
    mode: 'replace' | 'append',
    factsText: string,
    groundsText: string,
    switchBackToStudio: boolean
  ) => void;
  onSaveCaseRecord: () => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

type RefineOperation =
  | 'diplomatic'
  | 'arrange'
  | 'elaborate'
  | 'concise'
  | 'grammar_only';

export const RoughLabView: React.FC<RoughLabViewProps> = ({
  matter,
  isOnline,
  redactDefault,
  onUpdateMatter,
  onApplyToFinal,
  onSaveCaseRecord,
  onLogAudit,
}) => {
  const roughFacts = matter.roughFacts || [];
  const roughGrounds = matter.roughGrounds || [];
  const roughNotes = matter.roughDiscussionNotes || '';
  const stagedFacts = matter.roughRefinedFacts || '';
  const stagedGrounds = matter.roughRefinedGrounds || '';

  const [target, setTarget] = useState<'both' | 'facts' | 'grounds'>('both');
  const [operation, setOperation] = useState<RefineOperation>('diplomatic');
  const [customInstruction, setCustomInstruction] = useState('');
  const [redactPII, setRedactPII] = useState<boolean>(redactDefault);
  const [isRefining, setIsRefining] = useState(false);

  const [bulkFactsOpen, setBulkFactsOpen] = useState(false);
  const [bulkFactsInput, setBulkFactsInput] = useState('');
  const [bulkGroundsOpen, setBulkGroundsOpen] = useState(false);
  const [bulkGroundsInput, setBulkGroundsInput] = useState('');

  const [arrangedNote, setArrangedNote] = useState<string | null>(null);
  const [flaggedGaps, setFlaggedGaps] = useState<string[]>([]);
  const [labNotice, setLabNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const setRoughFacts = (next: RoughFactOrGroundItem[]) => {
    onUpdateMatter((prev) => ({ ...prev, roughFacts: next }));
  };

  const setRoughGrounds = (next: RoughFactOrGroundItem[]) => {
    onUpdateMatter((prev) => ({ ...prev, roughGrounds: next }));
  };

  const handleAddItem = (kind: 'facts' | 'grounds') => {
    const newItem: RoughFactOrGroundItem = {
      id: `rough-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      text: '',
      note: '',
      included: true,
    };
    if (kind === 'facts') setRoughFacts([...roughFacts, newItem]);
    else setRoughGrounds([...roughGrounds, newItem]);
  };

  const handleMoveItem = (kind: 'facts' | 'grounds', id: string, dir: -1 | 1) => {
    const list = kind === 'facts' ? roughFacts : roughGrounds;
    const idx = list.findIndex((i) => i.id === id);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const copy = [...list];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved);
    if (kind === 'facts') setRoughFacts(copy);
    else setRoughGrounds(copy);
  };

  const handleBulkAdd = (kind: 'facts' | 'grounds') => {
    const raw = (kind === 'facts' ? bulkFactsInput : bulkGroundsInput)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (raw.length === 0) return;

    const added: RoughFactOrGroundItem[] = raw.map((line, i) => ({
      id: `rough-${kind}-${Date.now()}-${i}`,
      text: line.replace(/^(\d+[\.)]|\([A-Z]\)|[-•])\s*/, ''),
      note: '',
      included: true,
    }));

    if (kind === 'facts') {
      setRoughFacts([...roughFacts, ...added]);
      setBulkFactsInput('');
      setBulkFactsOpen(false);
    } else {
      setRoughGrounds([...roughGrounds, ...added]);
      setBulkGroundsInput('');
      setBulkGroundsOpen(false);
    }
  };

  const handleOfflineArrange = () => {
    const activeFacts = roughFacts
      .filter((f) => f.included && f.text.trim())
      .map((f) => f.text.trim().replace(/^\d+[\.)]\s*/, ''));
    const activeGrounds = roughGrounds
      .filter((g) => g.included && g.text.trim())
      .map((g) => g.text.trim().replace(/^(\(?[A-Z]\)|\d+\.)\s*/, ''));

    if (
      (target === 'facts' && activeFacts.length === 0) ||
      (target === 'grounds' && activeGrounds.length === 0) ||
      (target === 'both' && activeFacts.length === 0 && activeGrounds.length === 0)
    ) {
      setLabNotice({
        type: 'warning',
        message: 'Add and check at least one rough fact or ground point first.',
      });
      return;
    }

    onUpdateMatter((prev) => ({
      ...prev,
      roughRefinedFacts:
        target === 'grounds' ? prev.roughRefinedFacts : activeFacts.join('\n'),
      roughRefinedGrounds:
        target === 'facts' ? prev.roughRefinedGrounds : activeGrounds.join('\n'),
    }));
    setArrangedNote(
      'Arranged included rough points in local sequence offline (no internet used). Review below and move to Final Section.'
    );
    setFlaggedGaps([]);
    setLabNotice({
      type: 'success',
      message: 'Rough items staged cleanly offline into Staged Facts & Grounds below.',
    });
  };

  const handleAIRefine = async () => {
    if (!isOnline) {
      setLabNotice({
        type: 'warning',
        message:
          'You are currently offline. Use "Offline Arrange & Clean" or reconnect for Cloud AI reiteration.',
      });
      return;
    }

    const activeFacts = roughFacts.filter((f) => f.included && f.text.trim());
    const activeGrounds = roughGrounds.filter((g) => g.included && g.text.trim());

    if (
      (target === 'facts' && activeFacts.length === 0) ||
      (target === 'grounds' && activeGrounds.length === 0) ||
      (target === 'both' && activeFacts.length === 0 && activeGrounds.length === 0)
    ) {
      setLabNotice({
        type: 'warning',
        message: 'Add and select at least one Rough Fact or Rough Ground point before running AI.',
      });
      return;
    }

    setIsRefining(true);
    setLabNotice(null);
    try {
      const factsMask = redactPII
        ? maskRoughInputsForCloudAI(matter, activeFacts, roughNotes)
        : { maskedItems: activeFacts, maskedNotes: roughNotes, tokenMap: [] };
      const groundsMask = redactPII
        ? maskRoughInputsForCloudAI(matter, activeGrounds, '')
        : { maskedItems: activeGrounds, maskedNotes: '', tokenMap: [] };

      const combinedTokenMap = [...factsMask.tokenMap, ...groundsMask.tokenMap];

      const resp = await fetch('/api/ai/refine-rough', {
        method: 'POST',
        credentials: 'include',
        headers: buildAiRequestHeaders(),
        body: JSON.stringify({
          target,
          operation,
          court: matter.court,
          proceedingName:
            matter.draftingMode === 'pending_application'
              ? matter.pendingAppConfig?.applicationTitle || 'Interlocutory Application'
              : matter.proceedingName,
          language: matter.language,
          statutoryRegime: matter.statutoryRegime,
          statutoryProvisions: matter.statutoryProvisions,
          roughFacts: target === 'grounds' ? [] : factsMask.maskedItems,
          roughGrounds: target === 'facts' ? [] : groundsMask.maskedItems,
          roughDiscussionNotes: factsMask.maskedNotes,
          customInstruction: customInstruction.trim(),
        }),
      });

      const json = await resp.json();
      if (!resp.ok) {
        throw new Error(json.error || 'AI Rough-Lab refinement failed.');
      }

      const rawResult = json.result || {};
      const restoredFacts = redactPII
        ? restoreStringsWithTokenMap(rawResult.refinedFacts || [], combinedTokenMap)
        : rawResult.refinedFacts || [];
      const restoredGrounds = redactPII
        ? restoreStringsWithTokenMap(rawResult.refinedGrounds || [], combinedTokenMap)
        : rawResult.refinedGrounds || [];

      onUpdateMatter((prev) => ({
        ...prev,
        roughRefinedFacts:
          target === 'grounds' || restoredFacts.length === 0
            ? prev.roughRefinedFacts
            : restoredFacts.join('\n'),
        roughRefinedGrounds:
          target === 'facts' || restoredGrounds.length === 0
            ? prev.roughRefinedGrounds
            : restoredGrounds.join('\n'),
      }));

      setArrangedNote(rawResult.arrangedSummaryNote || null);
      setFlaggedGaps(Array.isArray(rawResult.flaggedGaps) ? rawResult.flaggedGaps : []);

      await onLogAudit(
        'AI Refined Rough Facts & Grounds',
        'Cloud AI',
        `Operation: ${operation} · Target: ${target} · Redacted: ${redactPII}`
      );

      setLabNotice({
        type: 'success',
        message:
          'AI arranged and reiterated your rough points in diplomatic, court-ready language. Review and edit below, then move them into your Final Facts & Grounds.',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to refine rough notes via AI.';
      setLabNotice({ type: 'error', message: msg });
    } finally {
      setIsRefining(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Rough Workspace Banner & Conference Notes */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-[#161B26] pb-3">
          <div>
            <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
              Rough Facts &amp; Grounds Discussion Pad
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Jot down individual rough facts and legal grounds during client/chamber discussions, arrange or reiterate them via AI in diplomatic court language, and push approved text into Final Facts &amp; Grounds.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onSaveCaseRecord}
              className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              Save Rough Notes to Vault
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Chamber Discussion / Client Conference Scratch Notes
          </label>
          <textarea
            rows={2}
            value={roughNotes}
            onChange={(e) =>
              onUpdateMatter((prev) => ({ ...prev, roughDiscussionNotes: e.target.value }))
            }
            placeholder="Notes from client conference, opposing counsel's objections, parity bail order dates, points to emphasize or tone down..."
            className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
          />
        </div>
      </section>

      {labNotice && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            labNotice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-300'
              : labNotice.type === 'warning'
                ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-300'
                : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-300'
          }`}
        >
          <span>{labNotice.message}</span>
          <button
            type="button"
            onClick={() => setLabNotice(null)}
            className="text-xs font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Two-Column Individual Rough Facts & Rough Grounds Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* Rough Facts Column */}
        <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-[#161B26] pb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                Rough Facts Points ({roughFacts.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Write each date/event or factual point separately
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBulkFactsOpen((v) => !v)}
                className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Bulk Paste
              </button>
              <button
                type="button"
                onClick={() => handleAddItem('facts')}
                className="px-2.5 py-1 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Fact
              </button>
            </div>
          </div>

          {bulkFactsOpen && (
            <div className="p-3 bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg space-y-2">
              <textarea
                rows={4}
                value={bulkFactsInput}
                onChange={(e) => setBulkFactsInput(e.target.value)}
                placeholder="Paste rough factual lines (one point per line)..."
                className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setBulkFactsOpen(false)}
                  className="px-2.5 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkAdd('facts')}
                  className="px-2.5 py-1 text-xs bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg font-medium"
                >
                  Split into Fact Cards
                </button>
              </div>
            </div>
          )}

          {roughFacts.length === 0 ? (
            <div className="py-6 text-center border border-dashed border-slate-200 dark:border-[#232B3A] rounded-lg text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p>No individual rough fact points yet.</p>
              {matter.facts.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    const imported = matter.facts
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean)
                      .map((line, i) => ({
                        id: `rough-fact-imp-${Date.now()}-${i}`,
                        text: line.replace(/^\d+[\.)]\s*/, ''),
                        note: '',
                        included: true,
                      }));
                    setRoughFacts(imported);
                  }}
                  className="px-3 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]"
                >
                  Import Existing Final Facts into Rough Cards
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {roughFacts.map((item, idx) => (
                <div
                  key={item.id}
                  className={`p-3 border rounded-lg space-y-2 transition-colors ${
                    item.included
                      ? 'border-slate-200 dark:border-[#1E2533] bg-slate-50/40 dark:bg-[#0B0E14]'
                      : 'border-slate-200 dark:border-[#1E2533] bg-slate-100/70 dark:bg-[#05070A] opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-semibold text-[#0A1628] dark:text-slate-100 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={item.included}
                        onChange={(e) =>
                          setRoughFacts(
                            roughFacts.map((f) =>
                              f.id === item.id ? { ...f, included: e.target.checked } : f
                            )
                          )
                        }
                        className="rounded border-slate-300 dark:border-slate-600"
                      />
                      <span>Fact Point {idx + 1}</span>
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveItem('facts', item.id, -1)}
                        className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] disabled:opacity-30"
                        title="Move Up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === roughFacts.length - 1}
                        onClick={() => handleMoveItem('facts', item.id, 1)}
                        className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] disabled:opacity-30"
                        title="Move Down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRoughFacts(roughFacts.filter((f) => f.id !== item.id))
                        }
                        className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                        title="Remove"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={item.text}
                    onChange={(e) =>
                      setRoughFacts(
                        roughFacts.map((f) =>
                          f.id === item.id ? { ...f, text: e.target.value } : f
                        )
                      )
                    }
                    placeholder="Write rough fact / date / event in plain words..."
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                  />
                  <input
                    type="text"
                    value={item.note || ''}
                    onChange={(e) =>
                      setRoughFacts(
                        roughFacts.map((f) =>
                          f.id === item.id ? { ...f, note: e.target.value } : f
                        )
                      )
                    }
                    placeholder="Discussion note for this point (optional: e.g., place first, annex P/2)..."
                    className="w-full px-2.5 py-1 text-[11px] bg-white dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] rounded-lg text-slate-600 dark:text-slate-300 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Rough Grounds Column */}
        <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-[#161B26] pb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                Rough Grounds Points ({roughGrounds.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Write individual legal, factual, or equitable points cleanly
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBulkGroundsOpen((v) => !v)}
                className="px-2.5 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Bulk Paste
              </button>
              <button
                type="button"
                onClick={() => handleAddItem('grounds')}
                className="px-2.5 py-1 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Ground
              </button>
            </div>
          </div>

          {bulkGroundsOpen && (
            <div className="p-3 bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg space-y-2">
              <textarea
                rows={4}
                value={bulkGroundsInput}
                onChange={(e) => setBulkGroundsInput(e.target.value)}
                placeholder="Paste rough legal ground ideas (one point per line)..."
                className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setBulkGroundsOpen(false)}
                  className="px-2.5 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkAdd('grounds')}
                  className="px-2.5 py-1 text-xs bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg font-medium"
                >
                  Split into Ground Cards
                </button>
              </div>
            </div>
          )}

          {roughGrounds.length === 0 ? (
            <div className="py-6 text-center border border-dashed border-slate-200 dark:border-[#232B3A] rounded-lg text-xs text-slate-500 dark:text-slate-400 space-y-2">
              <p>No individual rough ground points yet.</p>
              {matter.grounds.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    const imported = matter.grounds
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean)
                      .map((line, i) => ({
                        id: `rough-gnd-imp-${Date.now()}-${i}`,
                        text: line.replace(/^(\(?[A-Z]\)|[A-Z]\.|\d+\.)\s*/, ''),
                        note: '',
                        included: true,
                      }));
                    setRoughGrounds(imported);
                  }}
                  className="px-3 py-1 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926]"
                >
                  Import Existing Final Grounds into Rough Cards
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {roughGrounds.map((item, idx) => (
                <div
                  key={item.id}
                  className={`p-3 border rounded-lg space-y-2 transition-colors ${
                    item.included
                      ? 'border-slate-200 dark:border-[#1E2533] bg-slate-50/40 dark:bg-[#0B0E14]'
                      : 'border-slate-200 dark:border-[#1E2533] bg-slate-100/70 dark:bg-[#05070A] opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-semibold text-[#0A1628] dark:text-slate-100 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={item.included}
                        onChange={(e) =>
                          setRoughGrounds(
                            roughGrounds.map((g) =>
                              g.id === item.id ? { ...g, included: e.target.checked } : g
                            )
                          )
                        }
                        className="rounded border-slate-300 dark:border-slate-600"
                      />
                      <span>Ground ({String.fromCharCode(65 + (idx % 26))}) Draft</span>
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveItem('grounds', item.id, -1)}
                        className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] disabled:opacity-30"
                        title="Move Up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === roughGrounds.length - 1}
                        onClick={() => handleMoveItem('grounds', item.id, 1)}
                        className="p-1 text-slate-500 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-[#C59B43] disabled:opacity-30"
                        title="Move Down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setRoughGrounds(roughGrounds.filter((g) => g.id !== item.id))
                        }
                        className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                        title="Remove"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={item.text}
                    onChange={(e) =>
                      setRoughGrounds(
                        roughGrounds.map((g) =>
                          g.id === item.id ? { ...g, text: e.target.value } : g
                        )
                      )
                    }
                    placeholder="Write rough legal argument / ground idea..."
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                  />
                  <input
                    type="text"
                    value={item.note || ''}
                    onChange={(e) =>
                      setRoughGrounds(
                        roughGrounds.map((g) =>
                          g.id === item.id ? { ...g, note: e.target.value } : g
                        )
                      )
                    }
                    placeholder="Refinement hint (e.g., alter tone, reiterate politely, merge with previous)..."
                    className="w-full px-2.5 py-1 text-[11px] bg-white dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] rounded-lg text-slate-600 dark:text-slate-300 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* AI Arrangement, Alteration & Reiteration Control Panel */}
      <section className="bg-white dark:bg-[#07090D] border border-[#B4882E]/40 dark:border-[#C59B43]/35 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-[#161B26] pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#B4882E] dark:text-[#C59B43]" />
            <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
              Arrange, Alter &amp; Reiterate in Diplomatic Court Language
            </h3>
          </div>
          <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <Lock className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#C59B43]" />
            <input
              type="checkbox"
              checked={redactPII}
              onChange={(e) => setRedactPII(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600"
            />
            Redact Client Names &amp; Case/Crime Nos. Before Cloud AI
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-3">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Target Section(s)
            </label>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value as 'both' | 'facts' | 'grounds')}
              className="w-full px-2.5 py-2 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100"
            >
              <option value="both">Arrange Both Facts &amp; Grounds</option>
              <option value="facts">Facts Only</option>
              <option value="grounds">Grounds Only</option>
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Arrangement / Reiteration Style
            </label>
            <select
              value={operation}
              onChange={(e) => setOperation(e.target.value as RefineOperation)}
              className="w-full px-2.5 py-2 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-900 dark:text-slate-100"
            >
              <option value="diplomatic">
                Diplomatic &amp; Deferential High Court Reiteration
              </option>
              <option value="arrange">
                Arrange Chronologically / Logically + Formalize
              </option>
              <option value="elaborate">
                Elaborate Constitutional / Writ Framing
              </option>
              <option value="concise">
                Concise &amp; Tight Court Summarization
              </option>
              <option value="grammar_only">
                Grammar &amp; Legal Terminology Polish Only
              </option>
            </select>
          </div>

          <div className="md:col-span-5">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Specific Alteration / Arrangement Instructions (Optional)
            </label>
            <input
              type="text"
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder="e.g., Put jurisdiction ground first; soften language against Magistrate; merge Fact 2 & 3..."
              className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={isRefining}
            onClick={handleAIRefine}
            className="px-4 py-2 text-xs font-semibold bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-60 text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isRefining
              ? 'Arranging & Polishing via AI...'
              : 'Arrange, Alter & Reiterate with Cloud AI'}
          </button>
          <button
            type="button"
            onClick={handleOfflineArrange}
            className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] hover:bg-slate-50 dark:hover:bg-[#131926] text-slate-700 dark:text-slate-200 rounded-lg flex items-center gap-1.5 transition-colors"
          >
            <ListChecks className="w-3.5 h-3.5" />
            Offline Arrange &amp; Stage Locally
          </button>
        </div>
      </section>

      {/* Staged Diplomatic Output & Final Transfer Section */}
      <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-[#161B26] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
              Staged Diplomatic Legal Text (Edit &amp; Push to Final Petition / Application)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Review, tweak wording directly, and transfer cleanly into your Final Facts &amp; Grounds sections.
            </p>
          </div>
          <button
            type="button"
            disabled={!stagedFacts.trim() && !stagedGrounds.trim()}
            onClick={() =>
              onApplyToFinal('both', 'replace', stagedFacts, stagedGrounds, true)
            }
            className="px-3.5 py-2 text-xs font-medium bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white rounded-lg flex items-center gap-1.5 transition-colors"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Put Both into Final Facts &amp; Grounds &amp; Open Studio
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {(arrangedNote || flaggedGaps.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {arrangedNote && (
              <div className="p-3 bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-[#1E2533] rounded-lg text-slate-700 dark:text-slate-300">
                <div className="font-semibold text-[#0A1628] dark:text-slate-100 mb-0.5">Arrangement Summary</div>
                {arrangedNote}
              </div>
            )}
            {flaggedGaps.length > 0 && (
              <div className="p-3 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 rounded-lg text-amber-900 dark:text-amber-300">
                <div className="font-semibold flex items-center gap-1 mb-0.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Particulars Flagged for Verification
                </div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {flaggedGaps.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Staged Facts */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-[#0A1628] dark:text-[#C59B43]" />
                Staged Diplomatic Facts (1 paragraph per line)
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!stagedFacts.trim()}
                  onClick={() =>
                    onApplyToFinal('facts', 'append', stagedFacts, stagedGrounds, false)
                  }
                  className="px-2 py-1 text-[11px] font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-40"
                >
                  Append to Final Facts
                </button>
                <button
                  type="button"
                  disabled={!stagedFacts.trim()}
                  onClick={() =>
                    onApplyToFinal('facts', 'replace', stagedFacts, stagedGrounds, false)
                  }
                  className="px-2.5 py-1 text-[11px] font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-40"
                >
                  Replace Final Facts
                </button>
              </div>
            </div>
            <textarea
              rows={7}
              value={stagedFacts}
              onChange={(e) =>
                onUpdateMatter((prev) => ({ ...prev, roughRefinedFacts: e.target.value }))
              }
              placeholder="Run AI Arrange/Reiterate or Offline Arrange above to preview polished Facts here..."
              className="w-full px-3 py-2 text-xs leading-relaxed border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
            />
          </div>

          {/* Staged Grounds */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#C59B43]" />
                Staged Diplomatic Grounds (1 ground per line)
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!stagedGrounds.trim()}
                  onClick={() =>
                    onApplyToFinal('grounds', 'append', stagedFacts, stagedGrounds, false)
                  }
                  className="px-2 py-1 text-[11px] font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-40"
                >
                  Append to Final Grounds
                </button>
                <button
                  type="button"
                  disabled={!stagedGrounds.trim()}
                  onClick={() =>
                    onApplyToFinal('grounds', 'replace', stagedFacts, stagedGrounds, false)
                  }
                  className="px-2.5 py-1 text-[11px] font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-40"
                >
                  Replace Final Grounds
                </button>
              </div>
            </div>
            <textarea
              rows={7}
              value={stagedGrounds}
              onChange={(e) =>
                onUpdateMatter((prev) => ({ ...prev, roughRefinedGrounds: e.target.value }))
              }
              placeholder="Run AI Arrange/Reiterate or Offline Arrange above to preview diplomatic Grounds here..."
              className="w-full px-3 py-2 text-xs leading-relaxed border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
            />
          </div>
        </div>
      </section>
    </div>
  );
};
