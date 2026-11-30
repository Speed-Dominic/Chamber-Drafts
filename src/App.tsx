import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Lock, X } from 'lucide-react';
import { AdvocateBandIcon } from './components/AdvocateBandIcon';
import { ChamberIntroOverlay } from './components/ChamberIntroOverlay';
import {
  AuditLogEntry,
  AuthSessionState,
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
  loadOrSeedVault,
  sha256Hex,
  VaultState,
} from './services/localVault';
import {
  copyDocumentAsNewDraft,
  copyDraftFromExisting,
  deleteCentralMentionMemoRecord,
  deleteCentralTemplate,
  fetchCentralBootstrap,
  fetchSessionState,
  importLocalVaultToServer,
  logCentralAudit,
  logoutFromChamber,
  recordDocumentAccess,
  saveCentralCase,
  saveCentralDocument,
  saveCentralDraft,
  saveCentralKnowledge,
  saveCentralMentionMemoFormat,
  saveCentralMentionMemoRecord,
  saveCentralProceedings,
  saveCentralSettings,
  saveCentralTemplate,
} from './services/centralVaultClient';
import { AuthGateView } from './components/AuthGateView';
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
    subtitle: 'Overview of chamber matters, saved drafts, templates, and urgent filing shortcuts',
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
    subtitle: 'Matter-wise chamber folders for saved drafts, DOCX, ODT, and PDF filings',
  },
  knowledge: {
    title: 'Legal Knowledge Base',
    subtitle: 'Judgments, statutory transitional notes, reusable grounds & Obsidian Markdown export',
  },
  vault: {
    title: 'Vault & Security',
    subtitle: 'Network & device access, user authentication, PII redaction, backups & audit history',
  },
};

export default function App() {
  const [sessionState, setSessionState] = useState<AuthSessionState | null>(null);
  const [vault, setVault] = useState<VaultState | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [unlockInput, setUnlockInput] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const initialLockCheckedRef = useRef(false);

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

  const refreshAiHealth = useCallback(async (overrideApiKey?: string): Promise<AiServerStatus> => {
    try {
      const res = await fetch('/api/health', {
        credentials: 'include',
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
  }, []);

  const refreshCentralVault = useCallback(async () => {
    const loaded = await fetchCentralBootstrap();
    setVault(loaded);
    if (loaded.settings.customGeminiApiKey) {
      setStoredGeminiApiKey(loaded.settings.customGeminiApiKey);
    }
    void refreshAiHealth(loaded.settings.customGeminiApiKey);
    return loaded;
  }, [refreshAiHealth]);

  const refreshSessionAndVault = useCallback(async () => {
    setBootError(null);
    try {
      const session = await fetchSessionState();
      setSessionState(session);

      if (!session.authenticated) {
        setVault(null);
        setIsLocked(false);
        return;
      }

      let loaded = await fetchCentralBootstrap();

      // Seamless upgrade path: if central DB has no cases yet on first standalone local launch,
      // migrate any pre-existing IndexedDB records once into SQLite.
      if (
        session.standaloneLocalMode &&
        loaded.cases.length === 0 &&
        loaded.drafts.length === 0 &&
        loaded.documents.length === 0
      ) {
        try {
          const localLegacy = await loadOrSeedVault();
          if (localLegacy.cases.length > 0 || localLegacy.templates.length > 0) {
            await importLocalVaultToServer(localLegacy);
            loaded = await fetchCentralBootstrap();
          }
        } catch {
          // Non-fatal fallback; central DB already seeded defaults
        }
      }

      setVault(loaded);
      if (loaded.settings.customGeminiApiKey) {
        setStoredGeminiApiKey(loaded.settings.customGeminiApiKey);
      }

      if (
        !initialLockCheckedRef.current &&
        session.standaloneLocalMode &&
        loaded.settings.lockEnabled &&
        loaded.settings.passcodeHash
      ) {
        setIsLocked(true);
      }
      initialLockCheckedRef.current = true;
      void refreshAiHealth(loaded.settings.customGeminiApiKey);
    } catch (err: unknown) {
      setBootError(
        err instanceof Error
          ? err.message
          : 'Unable to reach Chamber Draft backend server.'
      );
    }
  }, [refreshAiHealth]);

  useEffect(() => {
    void refreshSessionAndVault();

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [refreshSessionAndVault]);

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

  const handleApiError = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : fallback;
    setActionError(msg);
    throw err instanceof Error ? err : new Error(msg);
  };

  const handleLogAudit = async (
    action: string,
    category: AuditLogEntry['category'],
    details: string
  ) => {
    try {
      const entry = await logCentralAudit(action, category, details);
      setVault((prev) => (prev ? { ...prev, auditLog: [entry, ...prev.auditLog] } : prev));
    } catch {
      // Audit failures must not block user drafting workflow
    }
  };

  const handleSaveCase = async (matter: CaseMatter) => {
    setActionError(null);
    try {
      const saved = await saveCentralCase(matter);
      setVault((prev) => {
        if (!prev) return prev;
        const exists = prev.cases.some((c) => c.id === saved.id);
        const nextCases = exists
          ? prev.cases.map((c) => (c.id === saved.id ? saved : c))
          : [saved, ...prev.cases];
        return { ...prev, cases: nextCases };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save case matter.');
    }
  };

  const handleSaveDraft = async (draft: LegalDraft) => {
    setActionError(null);
    try {
      const saved = await saveCentralDraft(draft);
      setVault((prev) => {
        if (!prev) return prev;
        const exists = prev.drafts.some((d) => d.id === saved.id);
        const nextDrafts = exists
          ? prev.drafts.map((d) => (d.id === saved.id ? saved : d))
          : [saved, ...prev.drafts];
        return { ...prev, drafts: nextDrafts };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save draft.');
    }
  };

  const handleSaveTemplate = async (template: MasterTemplate) => {
    setActionError(null);
    try {
      const saved = await saveCentralTemplate(template);
      setVault((prev) => {
        if (!prev) return prev;
        const exists = prev.templates.some((t) => t.id === saved.id);
        const nextTemplates = exists
          ? prev.templates.map((t) => (t.id === saved.id ? saved : t))
          : [saved, ...prev.templates];
        return { ...prev, templates: nextTemplates };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save master template.');
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    setActionError(null);
    try {
      await deleteCentralTemplate(id);
      setVault((prev) => {
        if (!prev) return prev;
        return { ...prev, templates: prev.templates.filter((t) => t.id !== id) };
      });
    } catch (err) {
      handleApiError(err, 'Unable to delete master template.');
    }
  };

  const handleSaveDocument = async (doc: GeneratedDocument) => {
    setActionError(null);
    try {
      const saved = await saveCentralDocument(doc);
      setVault((prev) => {
        if (!prev) return prev;
        const exists = prev.documents.some((d) => d.id === saved.id);
        const nextDocs = exists
          ? prev.documents.map((d) => (d.id === saved.id ? saved : d))
          : [saved, ...prev.documents];
        return { ...prev, documents: nextDocs };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save document.');
    }
  };

  const handleRecordDocumentAccess = async (docId: string, mode: 'view' | 'download') => {
    try {
      await recordDocumentAccess(docId, mode);
      const now = new Date().toISOString();
      setVault((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          documents: prev.documents.map((d) =>
            d.id === docId ? { ...d, lastAccessedAt: now } : d
          ),
        };
      });
    } catch {
      // Access logging should not disrupt read-only preview/download
    }
  };

  const handleCopyDraftFromExisting = async (draftId: string) => {
    setActionError(null);
    try {
      const copied = await copyDraftFromExisting(draftId);
      setVault((prev) => {
        if (!prev) return prev;
        return { ...prev, drafts: [copied, ...prev.drafts] };
      });
      handleOpenCaseInStudio(copied.matterId, copied.id);
    } catch (err) {
      handleApiError(err, 'Unable to create new draft copy from existing draft.');
    }
  };

  const handleCopyDocumentAsNewDraft = async (docId: string) => {
    setActionError(null);
    try {
      const copied = await copyDocumentAsNewDraft(docId);
      await refreshCentralVault();
      handleOpenCaseInStudio(copied.matterId, copied.id);
    } catch (err) {
      handleApiError(err, 'Unable to create new draft from existing document.');
    }
  };

  const handleSaveProceedings = async (updated: ProceedingCategory[]) => {
    setActionError(null);
    try {
      await saveCentralProceedings(updated);
      setVault((prev) => (prev ? { ...prev, proceedings: updated } : prev));
    } catch (err) {
      handleApiError(err, 'Unable to update proceeding library.');
    }
  };

  const handleSaveKnowledge = async (note: KnowledgeNote) => {
    setActionError(null);
    try {
      const saved = await saveCentralKnowledge(note);
      setVault((prev) => {
        if (!prev) return prev;
        const exists = prev.knowledge.some((k) => k.id === saved.id);
        const nextKnowledge = exists
          ? prev.knowledge.map((k) => (k.id === saved.id ? saved : k))
          : [saved, ...prev.knowledge];
        return { ...prev, knowledge: nextKnowledge };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save knowledge note.');
    }
  };

  const handleUpdateSettings = async (next: SecuritySettings) => {
    setActionError(null);
    try {
      const saved = await saveCentralSettings(next);
      setStoredGeminiApiKey(saved.customGeminiApiKey);
      setVault((prev) => (prev ? { ...prev, settings: saved } : prev));
      if (saved.customGeminiApiKey !== vault?.settings.customGeminiApiKey) {
        void refreshAiHealth(saved.customGeminiApiKey);
      }
    } catch (err) {
      handleApiError(err, 'Unable to update chamber settings.');
    }
  };

  const handleSaveMentionMemoFormat = async (format: MentionMemoFormat | null) => {
    setActionError(null);
    try {
      await saveCentralMentionMemoFormat(format);
      setVault((prev) => (prev ? { ...prev, mentionMemoFormat: format } : prev));
    } catch (err) {
      handleApiError(err, 'Unable to update constant Mention Memo format.');
    }
  };

  const handleSaveMentionMemoRecord = async (record: MentionMemoRecord) => {
    setActionError(null);
    try {
      const saved = await saveCentralMentionMemoRecord(record);
      setVault((prev) => {
        if (!prev) return prev;
        const existing = prev.mentionMemos || [];
        const exists = existing.some((m) => m.id === saved.id);
        const next = exists
          ? existing.map((m) => (m.id === saved.id ? saved : m))
          : [saved, ...existing];
        return { ...prev, mentionMemos: next };
      });
    } catch (err) {
      handleApiError(err, 'Unable to save Mention Memo record.');
    }
  };

  const handleDeleteMentionMemoRecord = async (id: string) => {
    setActionError(null);
    try {
      await deleteCentralMentionMemoRecord(id);
      setVault((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          mentionMemos: (prev.mentionMemos || []).filter((m) => m.id !== id),
        };
      });
    } catch (err) {
      handleApiError(err, 'Unable to delete Mention Memo record.');
    }
  };

  const handleRestoreVault = async (restored: VaultState) => {
    setActionError(null);
    try {
      await importLocalVaultToServer(restored);
      if (restored.settings) {
        await saveCentralSettings(restored.settings);
      }
      if (restored.proceedings) {
        await saveCentralProceedings(restored.proceedings);
      }
      await refreshCentralVault();
      await handleLogAudit(
        'Restored Encrypted Chamber Backup',
        'Security',
        'Imported encrypted backup into central Chamber Draft server'
      );
    } catch (err) {
      handleApiError(err, 'Unable to restore encrypted backup into central server.');
    }
  };

  const handleLogout = async () => {
    try {
      await logoutFromChamber();
    } finally {
      await refreshSessionAndVault();
    }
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
  const currentUser = sessionState?.currentUser || null;
  const isReadOnlyRemote = Boolean(currentUser && currentUser.role !== 'admin');

  const handleToggleTheme = async () => {
    if (!vault) return;
    const nextTheme = vault.settings.theme === 'amoled' ? 'light' : 'amoled';
    if (isReadOnlyRemote) {
      setVault((prev) =>
        prev ? { ...prev, settings: { ...prev.settings, theme: nextTheme } } : prev
      );
      return;
    }
    await handleUpdateSettings({ ...vault.settings, theme: nextTheme });
    await handleLogAudit(
      'Switched Chamber Theme',
      'Security',
      nextTheme === 'amoled' ? 'AMOLED Black Dark Mode' : 'Parchment Light Mode'
    );
  };

  const introReady =
    Boolean(vault) ||
    Boolean(sessionState && !sessionState.authenticated) ||
    Boolean(bootError);

  return (
    <>
      <ChamberIntroOverlay vaultReady={introReady} />

      {bootError ? (
        <div className="min-h-screen bg-[#050608] text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#0B0E14] border border-red-900/50 rounded-xl p-6 text-center space-y-4">
            <AdvocateBandIcon className="w-11 h-11 mx-auto" />
            <div className="font-serif-legal text-xl font-bold tracking-wide">CHAMBER DRAFT</div>
            <p className="text-xs text-red-300 leading-relaxed">{bootError}</p>
            <button
              type="button"
              onClick={() => void refreshSessionAndVault()}
              className="px-4 py-2 text-xs font-medium bg-[#C59B43] hover:bg-[#D4AE5D] text-black rounded-lg transition-colors"
            >
              Retry Connection
            </button>
          </div>
        </div>
      ) : sessionState && !sessionState.authenticated ? (
        <AuthGateView
          sessionState={sessionState}
          onAuthenticated={refreshSessionAndVault}
        />
      ) : !vault ? (
        <div className="min-h-screen bg-[#050608] text-white flex items-center justify-center p-6">
          <div className="text-center space-y-2">
            <AdvocateBandIcon className="w-12 h-12 mx-auto" />
            <div className="font-serif-legal text-2xl font-bold tracking-wide">CHAMBER DRAFT</div>
            <p className="text-xs text-slate-400">Connecting to Chamber Vault...</p>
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
            sessionState={sessionState}
            onLogout={handleLogout}
            onLockChamber={() => {
              if (sessionState && !sessionState.standaloneLocalMode) {
                void handleLogout();
              } else {
                setIsLocked(true);
              }
            }}
            onToggleTheme={handleToggleTheme}
            onOpenCustomize={(tab) => {
              if (tab === 'ai' && isReadOnlyRemote) return;
              setCustomizeTab(tab);
            }}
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
              {actionError && (
                <div className="mb-4 px-4 py-3 rounded-xl border bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800/50 text-red-900 dark:text-red-200 text-xs flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-600 dark:text-red-400" />
                    <span>{actionError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActionError(null)}
                    className="p-1 opacity-70 hover:opacity-100"
                    aria-label="Dismiss error"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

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
                    void handleRecordDocumentAccess(doc.id, 'view');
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
                  currentUser={currentUser}
                  initialMatterId={studioMatterId}
                  initialDraftId={studioDraftId}
                  initialProceedingId={studioProceedingId}
                  initialQuickOptions={studioQuickOpts}
                  onSaveCase={handleSaveCase}
                  onSaveDraft={handleSaveDraft}
                  onCopyDraft={handleCopyDraftFromExisting}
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
                  currentUser={currentUser}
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
                  readOnly={isReadOnlyRemote}
                  onSaveProceedings={handleSaveProceedings}
                  onStartProceedingDraft={(id) => handleStartProceedingDraft(id)}
                  onLogAudit={handleLogAudit}
                />
              )}

              {activeSection === 'templates' && (
                <TemplateLibraryView
                  templates={vault.templates}
                  proceedings={vault.proceedings}
                  readOnly={isReadOnlyRemote}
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
                  currentUser={currentUser}
                  onSetPreviewDoc={setPreviewDoc}
                  onOpenCaseInStudio={handleOpenCaseInStudio}
                  onCopyDraft={handleCopyDraftFromExisting}
                  onCopyDocumentAsDraft={handleCopyDocumentAsNewDraft}
                  onRecordDocumentAccess={handleRecordDocumentAccess}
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
                  sessionState={sessionState}
                  onSessionRefresh={refreshSessionAndVault}
                  onVaultRefresh={async () => {
                    await refreshCentralVault();
                  }}
                  onLogout={handleLogout}
                  onRefreshAiStatus={refreshAiHealth}
                  onOpenCustomize={(tab) => {
                    if (tab === 'ai' && isReadOnlyRemote) return;
                    setCustomizeTab(tab);
                  }}
                  onUpdateSettings={handleUpdateSettings}
                  onRestoreVault={handleRestoreVault}
                  onLockNow={() => {
                    if (sessionState && !sessionState.standaloneLocalMode) {
                      void handleLogout();
                    } else {
                      setIsLocked(true);
                    }
                  }}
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
