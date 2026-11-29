import React, { useMemo, useState } from 'react';
import { Download, Lock, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import {
  CloneEditOperation,
  CloneOperationAction,
  MasterTemplate,
  TemplateClonePlan,
  TemplateSlotRole,
} from '../types/legal';

interface TemplateCloneMapperModalProps {
  template: MasterTemplate;
  plan: TemplateClonePlan;
  isOnline: boolean;
  redactDefault: boolean;
  isFittingAI: boolean;
  isExporting: boolean;
  onUpdatePlan: (nextPlan: TemplateClonePlan) => void;
  onResetPlan: () => void;
  onRunAIFit: (redact: boolean) => Promise<void>;
  onExportClone: () => Promise<void>;
  onClose: () => void;
}

const ROLE_LABELS: Record<TemplateSlotRole, string> = {
  court_heading: 'Court Heading',
  case_number: 'Case No.',
  police_crime_particulars: 'Police / Crime Particulars',
  statutory_provisions: 'Statutory Provisions',
  standard_cause_title_petitioner: 'Std Petitioner',
  standard_cause_title_respondent: 'Std Respondent',
  elaborate_petitioner: 'Elaborate Petitioner',
  elaborate_respondent: 'Elaborate Respondent',
  chronology_heading: 'Chronology Heading',
  chronology_row: 'Chronology Row',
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

  const counts = useMemo(() => {
    const ops = plan.operations;
    return {
      all: ops.length,
      replace: ops.filter((o) => o.action === 'replace').length,
      clone_repeat: ops.filter((o) => o.action === 'clone_repeat').length,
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
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg max-w-6xl w-full max-h-[92vh] flex flex-col">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold text-[#0A1628]">
                Template Clone Content Mapper — {template.name}
              </h3>
              <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800">
                Exact {extLabel} Archive Clone
              </span>
              {plan.fittedWithAI && (
                <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800">
                  AI Diplomatic Fit Applied
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              100% of your master template&rsquo;s styles, fonts, spacing, borders, and page geometry stay untouched. Edit, repeat, or delete only content blocks below before cloning.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls & Filter Strip */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-slate-200 rounded-md text-xs">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'replace', label: `Replaced (${counts.replace})` },
                { id: 'clone_repeat', label: `Repeated (${counts.clone_repeat})` },
                { id: 'delete', label: `Deleted (${counts.delete})` },
                { id: 'keep', label: `Kept (${counts.keep})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterAction(tab.id)}
                className={`px-2.5 py-1 rounded font-mono-tabular transition-colors ${
                  filterAction === tab.id
                    ? 'bg-[#0A1628] text-white font-medium'
                    : 'text-slate-600 hover:text-[#0A1628]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={redactPII}
                onChange={(e) => setRedactPII(e.target.checked)}
                className="rounded border-slate-300"
              />
              <Lock className="w-3 h-3 text-[#B4882E]" />
              <span>Redact PII before AI Fit</span>
            </label>

            <button
              type="button"
              disabled={!isOnline || isFittingAI}
              onClick={() => onRunAIFit(redactPII)}
              className="px-3 py-1.5 text-xs font-medium bg-[#B4882E] hover:bg-[#9C7322] disabled:opacity-50 text-white rounded flex items-center gap-1.5 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isFittingAI ? 'Fitting to Template Style...' : 'AI Diplomatic Fit (Match Template)'}
            </button>
          </div>
        </div>

        {/* Mapping Grid */}
        <div className="flex-1 overflow-y-auto">
          {visibleOps.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No operations match this filter.
            </div>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead className="bg-slate-100 sticky top-0 z-10 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 text-left font-semibold w-40">Slot &amp; Role</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-64">Template Original</th>
                  <th className="py-2.5 px-3 text-left font-semibold w-36">Clone Action</th>
                  <th className="py-2.5 px-3 text-left font-semibold">Cloned Output Content</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {visibleOps.map((op, idx) => (
                  <tr key={op.id} className="align-top hover:bg-slate-50/50">
                    <td className="py-2.5 px-3">
                      <div className="font-mono-tabular text-[11px] text-slate-400">
                        #{idx + 1} · {op.kind === 'table_row' ? 'Table Row' : 'Paragraph'}
                      </div>
                      <div className="font-medium text-[#0A1628] mt-0.5">
                        {ROLE_LABELS[op.role] || op.role}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-slate-600">
                      <div className="line-clamp-3 leading-relaxed">{op.originalText}</div>
                      {op.action === 'clone_repeat' &&
                        (op.surplusNodeIdsToDelete?.length || 0) > 0 && (
                          <div className="mt-1 text-[10px] font-mono-tabular text-slate-400">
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
                        className={`w-full px-2 py-1 text-[11px] font-medium border rounded ${
                          op.action === 'replace'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                            : op.action === 'clone_repeat'
                              ? 'bg-blue-50 border-blue-300 text-blue-800'
                              : op.action === 'delete'
                                ? 'bg-red-50 border-red-300 text-red-800'
                                : 'bg-slate-50 border-slate-300 text-slate-700'
                        }`}
                      >
                        <option value="keep">Keep Verbatim</option>
                        <option value="replace">Replace Text</option>
                        <option value="clone_repeat">Repeat Prototype</option>
                        <option value="delete">Delete Block</option>
                      </select>
                    </td>

                    <td className="py-2.5 px-3">
                      {op.action === 'keep' && (
                        <span className="text-slate-400 italic">
                          Kept verbatim from original template formatting.
                        </span>
                      )}

                      {op.action === 'delete' && (
                        <span className="text-red-700 font-medium">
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
                                className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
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
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                          />
                        ))}

                      {op.action === 'clone_repeat' && op.repeatedItems && (
                        <div className="space-y-1.5">
                          {op.repeatedItems.map((itemText, itemIdx) => (
                            <div key={itemIdx} className="flex items-start gap-1.5">
                              <span className="font-mono-tabular text-[11px] text-slate-400 pt-1.5 w-6 shrink-0">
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
                                className="flex-1 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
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
                                className="p-1 text-slate-400 hover:text-red-600"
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
                            className="px-2 py-1 text-[11px] border border-dashed border-slate-300 rounded text-slate-700 hover:bg-slate-50 flex items-center gap-1"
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
                                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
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
                                className="p-1 text-slate-400 hover:text-red-600"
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
                            className="px-2 py-1 text-[11px] border border-dashed border-slate-300 rounded text-slate-700 hover:bg-slate-50 flex items-center gap-1"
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
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onResetPlan}
            className="px-3 py-2 text-xs font-medium border border-slate-300 bg-white rounded-md text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Rebuild Mapping from Case Inputs
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium border border-slate-300 bg-white rounded-md text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isExporting}
              onClick={onExportClone}
              className="px-4 py-2 text-xs font-medium bg-[#0A1628] hover:bg-[#132644] disabled:opacity-50 text-white rounded-md flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {isExporting
                ? `Cloning ${extLabel}...`
                : `Export Exact Cloned ${extLabel} & Save to Vault`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
