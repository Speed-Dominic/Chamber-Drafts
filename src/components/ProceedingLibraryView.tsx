import React, { useState } from 'react';
import { ChevronDown, ChevronRight, FolderPlus, Plus, Scale } from 'lucide-react';
import { ProceedingCategory, ProceedingTypeItem, StatutoryRegime } from '../types/legal';
import { MADHYA_PRADESH_COURTS } from '../data/seedData';

interface ProceedingLibraryViewProps {
  proceedings: ProceedingCategory[];
  readOnly?: boolean;
  onSaveProceedings: (updated: ProceedingCategory[]) => Promise<void>;
  onStartProceedingDraft: (proceedingTypeId: string) => void;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

const REGIME_OPTIONS: StatutoryRegime[] = [
  'BNS / BNSS / BSA (New Criminal Laws, w.e.f. 01.07.2024)',
  'IPC / CrPC / Indian Evidence Act (Pre-01.07.2024 / Savings Sec. 531 BNSS)',
  'Constitutional & Statutory Special Acts',
  'CPC / Civil & Family Laws',
  'Motor Vehicles Act, 1988',
];

export const ProceedingLibraryView: React.FC<ProceedingLibraryViewProps> = ({
  proceedings,
  readOnly = false,
  onSaveProceedings,
  onStartProceedingDraft,
  onLogAudit,
}) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(proceedings.map((p) => [p.id, true]))
  );
  const [searchQuery, setSearchQuery] = useState('');

  // Add Category Modal/Panel
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  // Add Proceeding Type Form
  const [addingToCatId, setAddingToCatId] = useState<string | null>(null);
  const [newProcName, setNewProcName] = useState('');
  const [newProcCode, setNewProcCode] = useState('');
  const [newProcCourt, setNewProcCourt] = useState(MADHYA_PRADESH_COURTS[0]);
  const [newProcRegime, setNewProcRegime] = useState<StatutoryRegime>(REGIME_OPTIONS[0]);
  const [newProcProvisions, setNewProcProvisions] = useState('');
  const [newProcDesc, setNewProcDesc] = useState('');

  const toggleCategory = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    const newCat: ProceedingCategory = {
      id: `cat-custom-${Date.now()}`,
      name: newCatName.trim(),
      description: newCatDesc.trim() || 'Custom proceeding category added by Advocate.',
      isCustom: true,
      items: [],
    };
    const updated = [...proceedings, newCat];
    await onSaveProceedings(updated);
    await onLogAudit('Added Proceeding Category', 'Case', `Category: ${newCat.name}`);
    setExpandedIds((prev) => ({ ...prev, [newCat.id]: true }));
    setNewCatName('');
    setNewCatDesc('');
    setShowAddCategory(false);
  };

  const handleAddProceedingType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addingToCatId || !newProcName.trim()) return;
    const newItem: ProceedingTypeItem = {
      id: `proc-custom-${Date.now()}`,
      name: newProcName.trim(),
      code: newProcCode.trim() || 'Misc.',
      defaultCourt: newProcCourt,
      defaultRegime: newProcRegime,
      defaultProvisions: newProcProvisions.trim(),
      description: newProcDesc.trim() || 'Custom proceeding type configured in chamber.',
    };
    const updated = proceedings.map((cat) =>
      cat.id === addingToCatId ? { ...cat, items: [...cat.items, newItem] } : cat
    );
    await onSaveProceedings(updated);
    await onLogAudit('Added Proceeding Type', 'Case', `Added ${newItem.name}`);
    setAddingToCatId(null);
    setNewProcName('');
    setNewProcCode('');
    setNewProcProvisions('');
    setNewProcDesc('');
  };

  const q = searchQuery.trim().toLowerCase();

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-[#0A1628] dark:text-slate-100">
            Expandable Legal Proceeding Library
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Organized by Madhya Pradesh jurisdiction. Add custom categories or proceeding types anytime without rebuilding the application.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter proceedings..."
            className="px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg w-56 bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
          />
          {!readOnly && (
          <button
            type="button"
            onClick={() => setShowAddCategory((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Add Proceeding Category
          </button>
          )}
        </div>
      </div>

      {/* Add New Category Form */}
      {showAddCategory && (
        <form
          onSubmit={handleAddCategory}
          className="bg-white dark:bg-[#07090D] border border-[#B4882E] dark:border-[#C59B43]/60 rounded-xl p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
            Create New Proceeding Category
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Category Name
              </label>
              <input
                type="text"
                required
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="e.g., Revenue & Land Proceedings / Consumer / Arbitration"
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description
              </label>
              <input
                type="text"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                placeholder="Scope of courts, boards, or tribunals covered..."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddCategory(false)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#111622]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-semibold bg-[#B4882E] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D]"
            >
              Save Category
            </button>
          </div>
        </form>
      )}

      {/* Categories List */}
      <div className="space-y-4">
        {proceedings.map((cat) => {
          const filteredItems = q
            ? cat.items.filter(
                (i) =>
                  i.name.toLowerCase().includes(q) ||
                  i.code.toLowerCase().includes(q) ||
                  i.defaultProvisions.toLowerCase().includes(q)
              )
            : cat.items;

          if (q && filteredItems.length === 0 && !cat.name.toLowerCase().includes(q)) {
            return null;
          }

          const isExpanded = expandedIds[cat.id] ?? true;

          return (
            <section key={cat.id} className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
              <div className="px-5 py-4 flex items-center justify-between gap-4 bg-slate-50/60 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533]">
                <button
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className="flex items-center gap-3 text-left min-w-0 flex-1"
                >
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43] shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[#0A1628] dark:text-[#C59B43] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">{cat.name}</h3>
                      <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                        ({filteredItems.length})
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{cat.description}</p>
                  </div>
                </button>

                {!readOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setAddingToCatId(cat.id);
                    setExpandedIds((prev) => ({ ...prev, [cat.id]: true }));
                  }}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] rounded-lg flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Proceeding Type
                </button>
                )}
              </div>

              {isExpanded && (
                <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
                  {addingToCatId === cat.id && (
                    <form onSubmit={handleAddProceedingType} className="p-5 bg-amber-50/40 dark:bg-[#0D1119] space-y-3">
                      <div className="text-xs font-semibold text-[#0A1628] dark:text-[#C59B43]">
                        New Proceeding Type under {cat.name}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <input
                          type="text"
                          required
                          value={newProcName}
                          onChange={(e) => setNewProcName(e.target.value)}
                          placeholder="Proceeding Name (e.g., Sec. 138 NI Act Complaint)"
                          className="px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                        />
                        <input
                          type="text"
                          value={newProcCode}
                          onChange={(e) => setNewProcCode(e.target.value)}
                          placeholder="Filing Code (e.g., SC-NIA)"
                          className="px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                        />
                        <select
                          value={newProcCourt}
                          onChange={(e) => setNewProcCourt(e.target.value)}
                          className="px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100"
                        >
                          {MADHYA_PRADESH_COURTS.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <select
                          value={newProcRegime}
                          onChange={(e) => setNewProcRegime(e.target.value as StatutoryRegime)}
                          className="px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100"
                        >
                          {REGIME_OPTIONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={newProcProvisions}
                          onChange={(e) => setNewProcProvisions(e.target.value)}
                          placeholder="Default Statutory Provisions"
                          className="px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                        />
                      </div>
                      <input
                        type="text"
                        value={newProcDesc}
                        onChange={(e) => setNewProcDesc(e.target.value)}
                        placeholder="Short description of relief / procedure..."
                        className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setAddingToCatId(null)}
                          className="px-3 py-1.5 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-300"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="px-3.5 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
                        >
                          Save Proceeding Type
                        </button>
                      </div>
                    </form>
                  )}

                  {filteredItems.length === 0 ? (
                    <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                      No proceeding types in this category yet. Click &ldquo;Add Proceeding Type&rdquo; above.
                    </div>
                  ) : (
                    filteredItems.map((item) => (
                      <div
                        key={item.id}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#0D1119] transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Scale className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#C59B43] shrink-0" />
                            <span className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                              {item.name}
                            </span>
                            <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                              [{item.code}]
                            </span>
                          </div>
                          <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">{item.description}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {item.defaultCourt} · {item.defaultProvisions}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onStartProceedingDraft(item.id)}
                          className="px-3.5 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg whitespace-nowrap shrink-0 transition-colors"
                        >
                          Draft Petition
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
