import React, { useMemo, useState } from 'react';
import { Download, Lock, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import {
  CloneEditOperation,
  CloneOperationAction,
  MasterTemplate,
  PreExportValidationReport,
  TemplateClonePlan,
  TemplateSlotRole,
} from '../types/legal';

interface TemplateCloneMapperModalProps {
  template: MasterTemplate;
  plan: TemplateClonePlan;
  validationReport?: PreExportValidationReport | null;
  isOnline: boolean;
  redactDefault: boolean;
  isFittingAI: boolean;
  isExporting: boolean;
  onUpdatePlan: (nextPlan: TemplateClonePlan) => void;
  onResetPlan: () => void;
  onRunAIFit: (redact: boolean) => Promise<void>;
  onExportClone: (bypassGate?: boolean) => Promise<void>;
  onClose: () => void;
}

const ROLE_LABELS: Record<TemplateSlotRole, string> = {
  court_heading: 'Court Heading',
  case_number: 'Case No.',
  police_crime_particulars: 'Police / Crime Particulars',
  statutory_provisions: 'Statutory Provisions',
  standard_cause_title_petitioner: 'Std Petitioner',
  standard_cause_title_respondent: 'Std Respondent',
  cause_title_repeat: 'Repeated Cause Title',
  elaborate_petitioner: 'Elaborate Petitioner',
  elaborate_respondent: 'Elaborate Respondent',
  particulars_of_cause: 'Particulars of Cause / Order',
  chronology_heading: 'Chronology Heading',
  chronology_row: 'Chronology Row',
  brief_heading: 'Brief of Case Heading',
  brief_of_case: 'Brief of the Case',
  facts_heading: 'Facts Heading',
  fact_paragraph: 'Facts Block',
  grounds_heading: 'Grounds Heading',
  ground_paragraph: 'Grounds Block',
  interim_relief: 'Interim Relief',
  prayer: 'Prayer',
  counsel_signoff: 'Counsel / Place / Date',
  affidavit_heading: 'Affidavit Heading',
  affidavit_deponent: 'Affidavit Deponent',
  affidavit_para: 'Affidavit Para',
  affidavit_verification: 'Affidavit Verification',
  annexure_row: 'Annexure / Index Row',
  placeholder_token: 'Token Slot',
  keep_verbatim: 'Template Fixed Text',
  optional_deletable: 'Optional / Deletable',
};

export const TemplateCloneMapperModal: React.FC<TemplateCloneMapperModalProps> = ({
  template,
  plan,
  validationReport,
  isOnline,
  redactDefault,
  isFittingAI,
  isExporting,
  onUpdatePlan,
  onResetPlan,
  onRunAIFit,
  onExportClone,
  onClose,
}) => {
  const [filterAction, setFilterAction] = useState<'all' | CloneOperationAction>('all');
  const [redactPII, setRedactPII] = useState<boolean>(redactDefault);
  const [showAIDiff, setShowAIDiff] = useState<boolean>(false);

  const counts = useMemo(() => {
    const ops = plan.operations;
    return {
      all: ops.length,
      replace: ops.filter((o) => o.action === 'replace').length,
      clone_repeat: ops.filter((o) => o.action === 'clone_repeat').length,
      insert_before: ops.filter((o) => o.action === 'insert_before').length,
      delete: ops.filter((o) => o.action === 'delete').length,
      keep: ops.filter((o) => o.action === 'keep').length,
    };
  }, [plan.operations]);

  const visibleOps = useMemo(() => {
    if (filterAction === 'all') return plan.operations;
    return plan.operations.filter((o) => o.action === filterAction);
  }, [plan.operations, filterAction]);

  const updateOperation = (
    opId: string,
    updater: (op: CloneEditOperation) => CloneEditOperation
  ) => {
    onUpdatePlan({
      ...plan,
      operations: plan.operations.map((o) => (o.id === opId ? updater(o) : o)),
    });
  };

  const extLabel = plan.archiveFormat === 'odt' ? '.ODT' : '.DOCX';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#232B3A] rounded-xl max-w-6xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Template Clone Content Mapper — {template.name}
              </h3>
              <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-400">
                Exact {extLabel} Archive Clone
              </span>
              {plan.fittedWithAI && (
                <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-400">
                  AI Diplomatic Fit Applied
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              100% of your master template&rsquo;s styles, fonts, spacing, borders, and page geometry stay untouched. Edit, repeat, or delete only content blocks below before cloning.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls & Filter Strip */}
        <div className="px-6 py-3 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-white dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] rounded-lg text-xs">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'replace', label: `Replaced (${counts.replace})` },
                { id: 'clone_repeat', label: `Repeated (${counts.clone_repeat})` },
                ...(counts.insert_before > 0
                  ? [{ id: 'insert_before' as const, label: `Inserted (${counts.insert_before})` }]
                  : []),
                { id: 'delete', label: `Deleted (${counts.delete})` },
                { id: 'keep', label: `Kept (${counts.keep})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterAction(tab.id)}
                className={`px-2.5 py-1 rounded-md font-mono-tabular transition-colors ${
                  filterAction === tab.id
                    ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black font-medium'
                    : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={redactPII}
                onChange={(e) => setRedactPII(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600"
              />
              <Lock className="w-3 h-3 text-[#B4882E] dark:text-[#C59B43]" />
              <span>Redact PII before AI Pick</span>
            </label>

            <button
              type="button"
              disabled={!isOnline || isFittingAI}
              onClick={() => onRunAIFit(redactPII)}
              className="px-3 py-1.5 text-xs font-semibold bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isFittingAI ? 'AI Picking Needed Slots...' : 'AI Pick & Replace Needed Slots'}
            </button>
          </div>
        </div>

        {/* AI Content-Fitting Comparison & Validation Summary Strip */}
        {(plan.aiComparison || validationReport) && (
          <div className="px-6 py-2.5 bg-amber-50/60 dark:bg-[#0D1119] border-b border-amber-200/80 dark:border-[#232B3A] text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 text-[#0A1628] dark:text-slate-200">
                {plan.aiComparison && (
                  <span>
                    <strong className="font-semibold">AI Fit Audit:</strong>{' '}
                    {plan.aiComparison.changedCount} slot diff(s)
                    {plan.aiComparison.preservedRedactionTokens.length > 0
                      ? ` · ${plan.aiComparison.preservedRedactionTokens.length} redaction token(s) preserved`
                      : ''}
                    {plan.aiComparison.materialWarnings.length > 0 && (
                      <span className="text-red-700 dark:text-red-400 font-medium">
                        {' '}
                        · {plan.aiComparison.materialWarnings.length} material warning(s)
                      </span>
                    )}
                  </span>
                )}
                {validationReport && (
                  <span
                    className={
                      validationReport.blockingErrors.length > 0
                        ? 'text-red-700 dark:text-red-400 font-medium'
                        : 'text-emerald-800 dark:text-emerald-400 font-medium'
                    }
                  >
                    14-Point Gate:{' '}
                    {validationReport.blockingErrors.length > 0
                      ? `${validationReport.blockingErrors.length} Blocking Error(s)`
                      : `Passed (${validationReport.warnings.length} warning(s))`}
                  </span>
                )}
              </div>
              {plan.aiComparison && plan.aiComparison.diffs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAIDiff((prev) => !prev)}
                  className="text-[11px] font-medium text-[#9A7020] dark:text-[#C59B43] hover:underline"
                >
                  {showAIDiff ? 'Hide AI Diffs' : `Inspect ${plan.aiComparison.diffs.length} AI Diff(s)`}
                </button>
              )}
            </div>

            {plan.aiComparison && plan.aiComparison.materialWarnings.length > 0 && (
              <div className="text-[11px] text-red-800 dark:text-red-300 bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 rounded-lg px-2.5 py-1.5 space-y-0.5">
                {plan.aiComparison.materialWarnings.map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}

            {validationReport && validationReport.blockingErrors.length > 0 && (
              <div className="text-[11px] text-amber-950 dark:text-red-300 bg-red-50 dark:bg-red-950/35 border border-red-300 dark:border-red-900/60 rounded-lg px-3 py-2 space-y-1">
                <div className="font-semibold text-red-900 dark:text-red-200">
                  Validation Check Warning — {validationReport.blockingErrors.length} Issue(s) Found (fix below or choose Download Anyhow):
                </div>
                {validationReport.blockingErrors.map((err) => (
                  <div key={err.id}>
                    • <span className="font-semibold">#{err.number} {err.label}:</span> {err.detail}
                  </div>
                ))}
              </div>
            )}

            {validationReport && validationReport.warnings.length > 0 && (
              <div className="text-[11px] text-amber-900 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 rounded-lg px-3 py-1.5 space-y-0.5">
                {validationReport.warnings.slice(0, 4).map((warn) => (
                  <div key={warn.id}>
                    • <span className="font-semibold">#{warn.number} {warn.label}:</span> {warn.detail}
                  </div>
                ))}
              </div>
            )}

            {showAIDiff && plan.aiComparison && (
              <div className="max-h-40 overflow-y-auto bg-white dark:bg-[#07090D] border border-amber-200 dark:border-[#232B3A] rounded-lg divide-y divide-slate-100 dark:divide-[#161B26]">
                {plan.aiComparison.diffs.slice(0, 20).map((d, di) => (
                  <div key={di} className="p-2 text-[11px] grid grid-cols-1 md:grid-cols-2 gap-2">
                    <div>
                      <div className="font-semibold text-slate-600 dark:text-slate-400">{d.label} (Before)</div>
                      <div className="text-slate-500 dark:text-slate-500 line-clamp-2">{d.beforeText}</div>
                    </div>
                    <div>
                      <div className="font-semibold text-emerald-800 dark:text-emerald-400">
                        After {d.warnings.length > 0 ? `· ${d.warnings.join('; ')}` : ''}
                      </div>
                      <div className="text-slate-800 dark:text-slate-200 line-clamp-2">{d.afterText}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mapping Grid */}
        <div className="flex-1 overflow-y-auto">
          {visibleOps.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No operations match this filter.
            </div>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead className="bg-slate-100 dark:bg-[#0B0E14] sticky top-0 z-10 border-b border-slate-200 dark:border-[#1E2533] text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="py-2.5 px-3 text-left font-semibold w-40">Slot &amp; Role</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-64">Template Original</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-36">Clone Action</th>
                  <th className="py-2.5 px-3 text-left font-semibold">Cloned Output Content</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#161B26]">
                {visibleOps.map((op, idx) => (
                  <tr key={op.id} className="align-top hover:bg-slate-50/50 dark:hover:bg-[#0B0E14]">
                    <td className="py-2.5 px-3">
                      <div className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                        #{idx + 1} · {op.kind === 'table_row' ? 'Table Row' : 'Paragraph'}
                      </div>
                      <div className="font-medium text-[#0A1628] dark:text-slate-100 mt-0.5">
                        {ROLE_LABELS[op.role] || op.role}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                      <div className="line-clamp-3 leading-relaxed">{op.originalText}</div>
                      {op.action === 'clone_repeat' &&
                        (op.surplusNodeIdsToDelete?.length || 0) > 0 && (
                          <div className="mt-1 text-[10px] font-mono-tabular text-slate-400 dark:text-slate-500">
                            Covers +{op.surplusNodeIdsToDelete!.length} template sample blocks
                          </div>
                        )}
                    </td>

                    <td className="py-2.5 px-3">
                      <select
                        value={op.action}
                        onChange={(e) => {
                          const nextAction = e.target.value as CloneOperationAction;
                          updateOperation(op.id, (prev) => ({
                            ...prev,
                            action: nextAction,
                            newText:
                              nextAction === 'replace' && prev.newText === undefined
                                ? prev.originalText
                                : prev.newText,
                            repeatedItems:
                              nextAction === 'clone_repeat' &&
                              !prev.repeatedItems &&
                              !prev.repeatedRows
                                ? [prev.newText || prev.originalText]
                                : prev.repeatedItems,
                          }));
                        }}
                        className={`w-full px-2 py-1 text-[11px] font-medium border rounded-md ${
                          op.action === 'replace'
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                            : op.action === 'clone_repeat'
                              ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800/60 text-blue-800 dark:text-blue-300'
                              : op.action === 'insert_before'
                                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800/60 text-amber-800 dark:text-amber-300'
                                : op.action === 'delete'
                                  ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-800/60 text-red-800 dark:text-red-300'
                                  : 'bg-slate-50 dark:bg-[#0D1119] border-slate-300 dark:border-[#232B3A] text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <option value="keep">Keep Verbatim</option>
                        <option value="replace">Replace Text</option>
                        <option value="clone_repeat">Repeat Prototype</option>
                        <option value="insert_before">Insert Before Block</option>
                        <option value="delete">Delete Block</option>
                      </select>
                    </td>

                    <td className="py-2.5 px-3">
                      {op.action === 'keep' && (
                        <span className="text-slate-400 dark:text-slate-500 italic">
                          Kept verbatim from original template formatting.
                        </span>
                      )}

                      {op.action === 'delete' && (
                        <span className="text-red-700 dark:text-red-400 font-medium">
                          Will be removed cleanly from the cloned document.
                        </span>
                      )}

                      {op.action === 'replace' &&
                        (op.kind === 'table_row' && op.repeatedRows?.[0] ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {op.repeatedRows[0].map((cellVal, ci) => (
                              <input
                                key={ci}
                                type="text"
                                value={cellVal}
                                onChange={(e) => {
                                  const nextRow = [...(op.repeatedRows?.[0] || [])];
                                  nextRow[ci] = e.target.value;
                                  updateOperation(op.id, (prev) => ({
                                    ...prev,
                                    repeatedRows: [nextRow],
                                  }));
                                }}
                                className="px-2 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                              />
                            ))}
                          </div>
                        ) : (
                          <textarea
                            rows={Math.min(4, Math.max(2, (op.newText || '').split('\n').length))}
                            value={op.newText ?? ''}
                            onChange={(e) =>
                              updateOperation(op.id, (prev) => ({
                                ...prev,
                                newText: e.target.value,
                              }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                          />
                        ))}

                      {op.action === 'insert_before' && (
                        <div className="space-y-2">
                          {op.insertHeadingText !== undefined && (
                            <input
                              type="text"
                              value={op.insertHeadingText}
                              onChange={(e) =>
                                updateOperation(op.id, (prev) => ({
                                  ...prev,
                                  insertHeadingText: e.target.value,
                                }))
                              }
                              placeholder="Optional section heading (e.g., BRIEF OF THE CASE:)"
                              className="w-full px-2.5 py-1 text-xs font-semibold border border-amber-300 dark:border-amber-800/60 rounded bg-amber-50/40 dark:bg-amber-950/30 text-slate-900 dark:text-amber-200"
                            />
                          )}
                          {(op.repeatedItems || [op.newText || '']).map((itemText, itemIdx) => (
                            <div key={itemIdx} className="flex items-start gap-1.5">
                              <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500 pt-1.5 w-6 shrink-0">
                                {itemIdx + 1}.
                              </span>
                              <textarea
                                rows={2}
                                value={itemText}
                                onChange={(e) => {
                                  const next = [...(op.repeatedItems || [op.newText || ''])];
                                  next[itemIdx] = e.target.value;
                                  updateOperation(op.id, (prev) => ({
                                    ...prev,
                                    repeatedItems: next,
                                  }));
                                }}
                                className="flex-1 px-2 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      {op.action === 'clone_repeat' && op.repeatedItems && (
                        <div className="space-y-1.5">
                          {op.repeatedItems.map((itemText, itemIdx) => (
                            <div key={itemIdx} className="flex items-start gap-1.5">
                              <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500 pt-1.5 w-6 shrink-0">
                                {itemIdx + 1}.
                              </span>
                              <textarea
                                rows={2}
                                value={itemText}
                                onChange={(e) => {
                                  const next = [...(op.repeatedItems || [])];
                                  next[itemIdx] = e.target.value;
                                  updateOperation(op.id, (prev) => ({
                                    ...prev,
                                    repeatedItems: next,
                                  }));
                                }}
                                className="flex-1 px-2 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const next = (op.repeatedItems || []).filter(
                                    (_, i) => i !== itemIdx
                                  );
                                  updateOperation(op.id, (prev) => ({
                                    ...prev,
                                    repeatedItems: next,
                                  }));
                                }}
                                className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                                title="Remove Paragraph"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              updateOperation(op.id, (prev) => ({
                                ...prev,
                                repeatedItems: [...(prev.repeatedItems || []), ''],
                              }))
                            }
                            className="px-2 py-1 text-[11px] border border-dashed border-slate-300 dark:border-[#232B3A] rounded text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#111622] flex items-center gap-1"
                          >
                            <Plus className="w-3 h-3" />
                            Add Cloned Paragraph
                          </button>
                        </div>
                      )}

                      {op.action === 'clone_repeat' && op.repeatedRows && (
                        <div className="space-y-1.5">
                          {op.repeatedRows.map((rowCells, rIdx) => (
                            <div key={rIdx} className="flex items-center gap-1.5">
                              <div className="flex-1 grid grid-cols-2 sm:grid-cols-4 gap-1">
                                {rowCells.map((cell, cIdx) => (
                                  <input
                                    key={cIdx}
                                    type="text"
                                    value={cell}
                                    onChange={(e) => {
                                      const nextRows = (op.repeatedRows || []).map((r, ri) =>
                                        ri === rIdx
                                          ? r.map((c, ci) => (ci === cIdx ? e.target.value : c))
                                          : r
                                      );
                                      updateOperation(op.id, (prev) => ({
                                        ...prev,
                                        repeatedRows: nextRows,
                                      }));
                                    }}
                                    className="px-2 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100"
                                  />
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  const nextRows = (op.repeatedRows || []).filter(
                                    (_, ri) => ri !== rIdx
                                  );
                                  updateOperation(op.id, (prev) => ({
                                    ...prev,
                                    repeatedRows: nextRows,
                                  }));
                                }}
                                className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                                title="Remove Row"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => {
                              const colCount = op.repeatedRows?.[0]?.length || 3;
                              updateOperation(op.id, (prev) => ({
                                ...prev,
                                repeatedRows: [
                                  ...(prev.repeatedRows || []),
                                  Array(colCount).fill(''),
                                ],
                              }));
                            }}
                            className="px-2 py-1 text-[11px] border border-dashed border-slate-300 dark:border-[#232B3A] rounded text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#111622] flex items-center gap-1"
                          >
                            <Plus className="w-3 h-3" />
                            Add Cloned Table Row
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-[#1E2533] bg-slate-50 dark:bg-[#0B0E14] flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onResetPlan}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Rebuild Mapping from Case Inputs
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] transition-colors"
            >
              Cancel
            </button>
            {validationReport && validationReport.blockingErrors.length > 0 ? (
              <button
                type="button"
                disabled={isExporting}
                onClick={() => onExportClone(true)}
                className="px-4 py-2 text-xs font-semibold bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                {isExporting
                  ? `Cloning ${extLabel}...`
                  : `Download Anyhow (${extLabel}) & Save to Vault`}
              </button>
            ) : (
              <button
                type="button"
                disabled={isExporting}
                onClick={() => onExportClone(false)}
                className="px-4 py-2 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-50 text-white dark:text-black rounded-lg flex items-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                {isExporting
                  ? `Cloning ${extLabel}...`
                  : `Export Exact Cloned ${extLabel} & Save to Vault`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
