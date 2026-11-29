import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { AdvocateBandIcon } from './components/AdvocateBandIcon';
import { ChamberIntroOverlay } from './components/ChamberIntroOverlay';
import {
  AuditLogEntry,
  CaseMatter,
  DraftLanguage,
  GeneratedDocument,
  KnowledgeNote,
  LegalDraft,
  MasterTemplate,
  MentionMemoFormat,
  MentionMemoRecord,
  NavSection,
  ProceedingCategory,
  SecuritySettings,
  StudioDraftingMode,
} from './types/legal';
import {
  deleteItemFromStore,
  loadOrSeedVault,
  MENTION_MEMO_FORMAT_STORE_ID,
  putItemInStore,
  replaceStoreItems,
  sha256Hex,
  VaultState,
} from './services/localVault';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { DraftingStudio } from './components/DraftingStudio';
import { MentionMemoView } from './components/MentionMemoView';
import { ProceedingLibraryView } from './components/ProceedingLibraryView';
import { TemplateLibraryView } from './components/TemplateLibraryView';
import { DocumentCentreView } from './components/DocumentCentreView';
import { KnowledgeBaseView } from './components/KnowledgeBaseView';
import { VaultSecurityView } from './components/VaultSecurityView';
import { AiServerStatus, CustomizeChamberModal } from './components/CustomizeChamberModal';
import { buildAiRequestHeaders, setStoredGeminiApiKey } from './services/aiClient';

const SECTION_TITLES: Record<NavSection, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Chamber Dashboard',
    subtitle: 'Overview of local matters, saved drafts, templates, and urgent filing shortcuts',
  },
  studio: {
    title: 'Drafting Studio',
    subtitle: 'Prepare, edit, approve, and export court-ready pleadings in English or Hindi',
  },
  mention_memo: {
    title: 'Mention Memo',
    subtitle: 'Constant single-page format across all case types — upload format & generate 1-page output',
  },
  proceedings: {
    title: 'Proceeding Library',
    subtitle: 'Criminal, Constitutional, Civil, Family, Motor Accident & custom categories',
  },
  templates: {
    title: 'Master Template Library',
    subtitle: 'LibreOffice-style multi-part Template Builder & uploaded .docx / .odt formats',
  },
  documents: {
    title: 'Document Centre',
    subtitle: 'Matter-wise local folders for saved drafts, DOCX, and PDF filings',
  },
  knowledge: {
    title: 'Legal Knowledge Base',
    subtitle: 'Judgments, statutory transitional notes, reusable grounds & Obsidian Markdown export',
  },
  vault: {
    title: 'Vault & Security',
    subtitle: 'Private access control, PII redaction policy, encrypted backups & audit history',
  },
};

export default function App() {
  const [vault, setVault] = useState<VaultState | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [unlockInput, setUnlockInput] = useState('');
  const [unlockError, setUnlockError] = useState('');

  // Studio routing context
  const [studioMatterId, setStudioMatterId] = useState<string | undefined>(undefined);
  const [studioDraftId, setStudioDraftId] = useState<string | undefined>(undefined);
  const [studioProceedingId, setStudioProceedingId] = useState<string | undefined>(undefined);
  const [studioQuickOpts, setStudioQuickOpts] = useState<
    | {
        court?: string;
        language?: DraftLanguage;
        title?: string;
        draftingMode?: StudioDraftingMode;
        openSubTab?: 'studio' | 'rough';
      }
    | undefined
  >(undefined);

  // Document preview modal routing
  const [previewDoc, setPreviewDoc] = useState<GeneratedDocument | null>(null);

  // Customization & Server AI API modal + status
  const [customizeTab, setCustomizeTab] = useState<'theme' | 'ai' | null>(null);
  const [aiServerStatus, setAiServerStatus] = useState<AiServerStatus>({
    checked: false,
    reachable: false,
    aiConfigured: false,
  });

  const refreshAiHealth = async (overrideApiKey?: string): Promise<AiServerStatus> => {
    try {
      const res = await fetch('/api/health', {
        headers: buildAiRequestHeaders(undefined, overrideApiKey),
      });
      if (!res.ok) {
        const next: AiServerStatus = {
          checked: true,
          reachable: false,
          aiConfigured: false,
          keySource: 'none',
        };
        setAiServerStatus(next);
        return next;
      }
      const data = await res.json();
      const next: AiServerStatus = {
        checked: true,
        reachable: true,
        aiConfigured: Boolean(data.aiConfigured),
        keySource: data.keySource,
        mode: data.mode,
      };
      setAiServerStatus(next);
      return next;
    } catch {
      const next: AiServerStatus = {
        checked: true,
        reachable: false,
        aiConfigured: false,
        keySource: 'none',
      };
      setAiServerStatus(next);
      return next;
    }
  };

  useEffect(() => {
    loadOrSeedVault().then((loaded) => {
      setVault(loaded);
      if (loaded.settings.lockEnabled && loaded.settings.passcodeHash) {
        setIsLocked(true);
      }
      void refreshAiHealth(loaded.settings.customGeminiApiKey);
    });

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Synchronize .dark class & localStorage whenever vault theme changes
  useEffect(() => {
    if (!vault) return;
    const isAmoled = vault.settings.theme === 'amoled';
    document.documentElement.classList.toggle('dark', isAmoled);
    try {
      localStorage.setItem('chamber-draft-theme', isAmoled ? 'amoled' : 'light');
    } catch {
      // Ignore storage quota errors
    }
  }, [vault?.settings.theme]);

  const handleLogAudit = async (
    action: string,
    category: AuditLogEntry['category'],
    details: string
  ) => {
    const entry: AuditLogEntry = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      action,
      category,
      details,
    };
    await putItemInStore('auditLog', entry);
    setVault((prev) => (prev ? { ...prev, auditLog: [entry, ...prev.auditLog] } : prev));
  };

  const handleSaveCase = async (matter: CaseMatter) => {
    await putItemInStore('cases', matter);
    setVault((prev) => {
      if (!prev) return prev;
      const exists = prev.cases.some((c) => c.id === matter.id);
      const nextCases = exists
        ? prev.cases.map((c) => (c.id === matter.id ? matter : c))
        : [matter, ...prev.cases];
      return { ...prev, cases: nextCases };
    });
  };

  const handleSaveDraft = async (draft: LegalDraft) => {
    await putItemInStore('drafts', draft);
    setVault((prev) => {
      if (!prev) return prev;
      const exists = prev.drafts.some((d) => d.id === draft.id);
      const nextDrafts = exists
        ? prev.drafts.map((d) => (d.id === draft.id ? draft : d))
        : [draft, ...prev.drafts];
      return { ...prev, drafts: nextDrafts };
    });
  };

  const handleSaveTemplate = async (template: MasterTemplate) => {
    await putItemInStore('templates', template);
    setVault((prev) => {
      if (!prev) return prev;
      const exists = prev.templates.some((t) => t.id === template.id);
      const nextTemplates = exists
        ? prev.templates.map((t) => (t.id === template.id ? template : t))
        : [template, ...prev.templates];
      return { ...prev, templates: nextTemplates };
    });
  };

  const handleDeleteTemplate = async (id: string) => {
    await deleteItemFromStore('templates', id);
    setVault((prev) => {
      if (!prev) return prev;
      return { ...prev, templates: prev.templates.filter((t) => t.id !== id) };
    });
    await handleLogAudit('Deleted Master Template', 'Template', `Removed template ${id}`);
  };

  const handleSaveDocument = async (doc: GeneratedDocument) => {
    await putItemInStore('documents', doc);
    setVault((prev) => {
      if (!prev) return prev;
      const exists = prev.documents.some((d) => d.id === doc.id);
      const nextDocs = exists
        ? prev.documents.map((d) => (d.id === doc.id ? doc : d))
        : [doc, ...prev.documents];
      return { ...prev, documents: nextDocs };
    });
  };

  const handleSaveProceedings = async (updated: ProceedingCategory[]) => {
    await replaceStoreItems('proceedings', updated);
    setVault((prev) => (prev ? { ...prev, proceedings: updated } : prev));
  };

  const handleSaveKnowledge = async (note: KnowledgeNote) => {
    await putItemInStore('knowledge', note);
    setVault((prev) => {
      if (!prev) return prev;
      const exists = prev.knowledge.some((k) => k.id === note.id);
      const nextKnowledge = exists
        ? prev.knowledge.map((k) => (k.id === note.id ? note : k))
        : [note, ...prev.knowledge];
      return { ...prev, knowledge: nextKnowledge };
    });
  };

  const handleUpdateSettings = async (next: SecuritySettings) => {
    setStoredGeminiApiKey(next.customGeminiApiKey);
    await putItemInStore('settings', { id: 'chamber-settings', ...next });
    setVault((prev) => (prev ? { ...prev, settings: next } : prev));
    if (next.customGeminiApiKey !== vault?.settings.customGeminiApiKey) {
      void refreshAiHealth(next.customGeminiApiKey);
    }
  };

  const handleSaveMentionMemoFormat = async (format: MentionMemoFormat | null) => {
    if (format) {
      await putItemInStore('mentionMemos', format);
    } else {
      await deleteItemFromStore('mentionMemos', MENTION_MEMO_FORMAT_STORE_ID);
    }
    setVault((prev) => (prev ? { ...prev, mentionMemoFormat: format } : prev));
  };

  const handleSaveMentionMemoRecord = async (record: MentionMemoRecord) => {
    await putItemInStore('mentionMemos', record);
    setVault((prev) => {
      if (!prev) return prev;
      const existing = prev.mentionMemos || [];
      const exists = existing.some((m) => m.id === record.id);
      const next = exists
        ? existing.map((m) => (m.id === record.id ? record : m))
        : [record, ...existing];
      return { ...prev, mentionMemos: next };
    });
  };

  const handleDeleteMentionMemoRecord = async (id: string) => {
    await deleteItemFromStore('mentionMemos', id);
    setVault((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        mentionMemos: (prev.mentionMemos || []).filter((m) => m.id !== id),
      };
    });
  };

  const handleRestoreVault = async (restored: VaultState) => {
    setStoredGeminiApiKey(restored.settings.customGeminiApiKey);
    const mentionMemoItems: Array<MentionMemoFormat | MentionMemoRecord> = [
      ...(restored.mentionMemoFormat ? [restored.mentionMemoFormat] : []),
      ...(restored.mentionMemos || []),
    ];
    await Promise.all([
      replaceStoreItems('cases', restored.cases),
      replaceStoreItems('drafts', restored.drafts),
      replaceStoreItems('templates', restored.templates),
      replaceStoreItems('documents', restored.documents),
      replaceStoreItems('proceedings', restored.proceedings),
      replaceStoreItems('knowledge', restored.knowledge),
      replaceStoreItems('auditLog', restored.auditLog),
      putItemInStore('settings', { id: 'chamber-settings', ...restored.settings }),
      replaceStoreItems('mentionMemos', mentionMemoItems),
    ]);
    setVault(restored);
    void refreshAiHealth(restored.settings.customGeminiApiKey);
    await handleLogAudit('Restored Encrypted Chamber Backup', 'Security', 'Local IndexedDB vault restored');
  };

  const handleStartProceedingDraft = (
    proceedingTypeId: string,
    quickOptions?: {
      court?: string;
      language?: DraftLanguage;
      title?: string;
      draftingMode?: StudioDraftingMode;
      openSubTab?: 'studio' | 'rough';
    }
  ) => {
    setStudioMatterId(undefined);
    setStudioDraftId(undefined);
    setStudioProceedingId(proceedingTypeId);
    setStudioQuickOpts(quickOptions);
    setActiveSection('studio');
  };

  const handleOpenCaseInStudio = (matterId: string, draftId?: string) => {
    setStudioProceedingId(undefined);
    setStudioQuickOpts(undefined);
    setStudioMatterId(matterId);
    setStudioDraftId(draftId);
    setActiveSection('studio');
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vault?.settings.passcodeHash) {
      setIsLocked(false);
      return;
    }
    const candidate = await sha256Hex(unlockInput);
    if (candidate === vault.settings.passcodeHash) {
      setIsLocked(false);
      setUnlockInput('');
      setUnlockError('');
      await handleLogAudit('Unlocked Chamber Vault', 'Security', 'Private advocate login succeeded');
    } else {
      setUnlockError('Invalid chamber passcode.');
    }
  };

  const headerMeta = SECTION_TITLES[activeSection];
  const isCompact = Boolean(vault?.settings.uiCompactDensity);

  const handleToggleTheme = async () => {
    if (!vault) return;
    const nextTheme = vault.settings.theme === 'amoled' ? 'light' : 'amoled';
    await handleUpdateSettings({ ...vault.settings, theme: nextTheme });
    await handleLogAudit(
      'Switched Chamber Theme',
      'Security',
      nextTheme === 'amoled' ? 'AMOLED Black Dark Mode' : 'Parchment Light Mode'
    );
  };

  return (
    <>
      <ChamberIntroOverlay vaultReady={Boolean(vault)} />

      {!vault ? (
        <div className="min-h-screen bg-[#050608] text-white flex items-center justify-center p-6">
          <div className="text-center space-y-2">
            <AdvocateBandIcon className="w-12 h-12 mx-auto" />
            <div className="font-serif-legal text-2xl font-bold tracking-wide">CHAMBER DRAFT</div>
            <p className="text-xs text-slate-400">Opening Local Chamber Vault...</p>
          </div>
        </div>
      ) : isLocked ? (
        <div className="min-h-screen bg-[#0A1628] dark:bg-black flex items-center justify-center p-6">
          <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl max-w-md w-full p-8 space-y-5">
            <div className="flex items-center gap-3">
              <AdvocateBandIcon className="w-10 h-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <h1 className="font-serif-legal text-xl font-bold text-[#0A1628] dark:text-slate-100">
                  CHAMBER DRAFT
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>Private Advocate Chamber Vault Locked</span>
                </p>
              </div>
            </div>

            <form onSubmit={handleUnlock} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Chamber Passcode
                </label>
                <input
                  type="password"
                  autoFocus
                  required
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  placeholder="Enter passcode to unlock local records"
                  className="w-full px-3 py-2.5 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                />
              </div>
              {unlockError && <p className="text-xs text-red-700 dark:text-red-400">{unlockError}</p>}
              <button
                type="submit"
                className="w-full py-2.5 px-4 bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black text-sm font-medium rounded-lg transition-colors"
              >
                Unlock Chamber
              </button>
            </form>
          </div>
        </div>
      ) : (
        <div className="min-h-screen flex flex-col lg:flex-row bg-[#F6F7F9] dark:bg-black text-[#0F172A] dark:text-slate-100 transition-colors">
          <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        isOnline={isOnline}
        aiConfigured={aiServerStatus.aiConfigured}
        settings={vault.settings}
        onLockChamber={() => setIsLocked(true)}
        onToggleTheme={handleToggleTheme}
        onOpenCustomize={(tab) => setCustomizeTab(tab)}
        counts={{
          cases: vault.cases.length,
          drafts: vault.drafts.length,
          templates: vault.templates.length,
          documents: vault.documents.length,
          mentionMemos: (vault.mentionMemos || []).length,
        }}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Workspace Header */}
        <header
          className={`bg-white dark:bg-[#06080C] border-b border-slate-200 dark:border-[#1A202C] flex items-center justify-between gap-6 transition-colors ${
            isCompact ? 'px-5 lg:px-6 py-3' : 'px-6 lg:px-8 py-4'
          }`}
        >
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-[#0A1628] dark:text-slate-100 truncate">
              {headerMeta.title}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {headerMeta.subtitle}
            </p>
          </div>
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => handleStartProceedingDraft('proc-regular-bail')}
              className="px-4 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              New Draft in Studio
            </button>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main
          className={`flex-1 max-w-[1440px] w-full mx-auto ${
            isCompact ? 'px-5 lg:px-6 py-4' : 'px-6 lg:px-8 py-6'
          }`}
        >
          {activeSection === 'dashboard' && (
            <DashboardView
              cases={vault.cases}
              drafts={vault.drafts}
              templates={vault.templates}
              documents={vault.documents}
              proceedings={vault.proceedings}
              onStartProceedingDraft={handleStartProceedingDraft}
              onOpenCaseInStudio={handleOpenCaseInStudio}
              onNavigate={setActiveSection}
              onPreviewDocument={(doc) => {
                setPreviewDoc(doc);
                setActiveSection('documents');
              }}
            />
          )}

          {activeSection === 'studio' && (
            <DraftingStudio
              cases={vault.cases}
              drafts={vault.drafts}
              templates={vault.templates}
              proceedings={vault.proceedings}
              knowledge={vault.knowledge}
              settings={vault.settings}
              isOnline={isOnline}
              initialMatterId={studioMatterId}
              initialDraftId={studioDraftId}
              initialProceedingId={studioProceedingId}
              initialQuickOptions={studioQuickOpts}
              onSaveCase={handleSaveCase}
              onSaveDraft={handleSaveDraft}
              onSaveDocument={handleSaveDocument}
              onLogAudit={handleLogAudit}
            />
          )}

          {activeSection === 'mention_memo' && (
            <MentionMemoView
              cases={vault.cases}
              proceedings={vault.proceedings}
              settings={vault.settings}
              mentionMemoFormat={vault.mentionMemoFormat || null}
              mentionMemos={vault.mentionMemos || []}
              isOnline={isOnline}
              aiConfigured={aiServerStatus.aiConfigured}
              onSaveMentionMemoFormat={handleSaveMentionMemoFormat}
              onSaveMentionMemoRecord={handleSaveMentionMemoRecord}
              onDeleteMentionMemoRecord={handleDeleteMentionMemoRecord}
              onSaveDocument={handleSaveDocument}
              onLogAudit={handleLogAudit}
            />
          )}

          {activeSection === 'proceedings' && (
            <ProceedingLibraryView
              proceedings={vault.proceedings}
              onSaveProceedings={handleSaveProceedings}
              onStartProceedingDraft={(id) => handleStartProceedingDraft(id)}
              onLogAudit={handleLogAudit}
            />
          )}

          {activeSection === 'templates' && (
            <TemplateLibraryView
              templates={vault.templates}
              proceedings={vault.proceedings}
              onSaveTemplate={handleSaveTemplate}
              onDeleteTemplate={handleDeleteTemplate}
              onLogAudit={handleLogAudit}
            />
          )}

          {activeSection === 'documents' && (
            <DocumentCentreView
              cases={vault.cases}
              drafts={vault.drafts}
              templates={vault.templates}
              documents={vault.documents}
              previewDoc={previewDoc}
              onSetPreviewDoc={setPreviewDoc}
              onOpenCaseInStudio={handleOpenCaseInStudio}
              onSaveDocument={handleSaveDocument}
              onSaveDraft={handleSaveDraft}
              onLogAudit={handleLogAudit}
              advocateName={vault.settings.advocateName}
            />
          )}

          {activeSection === 'knowledge' && (
            <KnowledgeBaseView
              knowledge={vault.knowledge}
              proceedings={vault.proceedings}
              onSaveKnowledge={handleSaveKnowledge}
              onLogAudit={handleLogAudit}
            />
          )}

          {activeSection === 'vault' && (
            <VaultSecurityView
              vaultState={vault}
              settings={vault.settings}
              auditLog={vault.auditLog}
              aiServerStatus={aiServerStatus}
              onRefreshAiStatus={refreshAiHealth}
              onOpenCustomize={(tab) => setCustomizeTab(tab)}
              onUpdateSettings={handleUpdateSettings}
              onRestoreVault={handleRestoreVault}
              onLockNow={() => setIsLocked(true)}
              onLogAudit={handleLogAudit}
            />
          )}
        </main>
      </div>

          {customizeTab && (
            <CustomizeChamberModal
              initialTab={customizeTab}
              settings={vault.settings}
              aiServerStatus={aiServerStatus}
              onRefreshAiStatus={refreshAiHealth}
              onUpdateSettings={handleUpdateSettings}
              onLogAudit={handleLogAudit}
              onClose={() => setCustomizeTab(null)}
            />
          )}
        </div>
      )}
    </>
  );
}
