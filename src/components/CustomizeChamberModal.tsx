import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  LayoutGrid,
  Moon,
  RefreshCw,
  Server,
  ShieldCheck,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { SecuritySettings } from '../types/legal';
import { buildAiRequestHeaders, maskApiKeyPreview } from '../services/aiClient';

export interface AiServerStatus {
  checked: boolean;
  reachable: boolean;
  aiConfigured: boolean;
  keySource?: 'chamber_app' | 'server_env' | 'none';
  mode?: string;
}

interface CustomizeChamberModalProps {
  initialTab?: 'theme' | 'ai';
  settings: SecuritySettings;
  aiServerStatus: AiServerStatus;
  onRefreshAiStatus: (overrideApiKey?: string) => Promise<AiServerStatus>;
  onUpdateSettings: (next: SecuritySettings) => Promise<void>;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
  onClose: () => void;
}

export const CustomizeChamberModal: React.FC<CustomizeChamberModalProps> = ({
  initialTab = 'theme',
  settings,
  aiServerStatus,
  onRefreshAiStatus,
  onUpdateSettings,
  onLogAudit,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'theme' | 'ai'>(initialTab);
  const [isTesting, setIsTesting] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);

  const [apiKeyInput, setApiKeyInput] = useState(settings.customGeminiApiKey || '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [isVerifyingKey, setIsVerifyingKey] = useState(false);
  const [showEnvFallback, setShowEnvFallback] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  useEffect(() => {
    setApiKeyInput(settings.customGeminiApiKey || '');
  }, [settings.customGeminiApiKey]);

  const currentTheme = settings.theme === 'amoled' ? 'amoled' : 'light';
  const isCompact = Boolean(settings.uiCompactDensity);

  const handleSelectTheme = async (nextTheme: 'light' | 'amoled') => {
    if (nextTheme === currentTheme) return;
    await onUpdateSettings({ ...settings, theme: nextTheme });
    await onLogAudit(
      'Switched Chamber Theme',
      'Security',
      nextTheme === 'amoled' ? 'AMOLED Black Dark Mode' : 'Parchment Light Mode'
    );
  };

  const handleToggleCompact = async () => {
    const nextVal = !isCompact;
    await onUpdateSettings({ ...settings, uiCompactDensity: nextVal });
    await onLogAudit(
      'Updated Workspace Density',
      'Security',
      nextVal ? 'Compact layout enabled' : 'Standard spacious layout enabled'
    );
  };

  const handleToggleFlag = async (
    key: 'redactBeforeCloudAI' | 'requireManualCloudConfirmation'
  ) => {
    const nextVal = !settings[key];
    await onUpdateSettings({ ...settings, [key]: nextVal });
    await onLogAudit('Updated AI Confidentiality Flag', 'Security', `${key}: ${nextVal}`);
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestNotice(null);
    try {
      const res = await onRefreshAiStatus(settings.customGeminiApiKey || '');
      if (!res.reachable) {
        setTestNotice('Backend server is unreachable. Start the local or cloud server to test AI access.');
      } else if (res.aiConfigured) {
        setTestNotice(
          res.keySource === 'chamber_app'
            ? 'In-App Chamber Gemini API Key is active and ready across all AI drafting endpoints.'
            : 'Server environment GEMINI_API_KEY detected and active across all AI drafting endpoints.'
        );
      } else {
        setTestNotice(
          'Server responded, but no Gemini API key is configured yet. Paste your key below to enable Cloud AI.'
        );
      }
    } finally {
      setIsTesting(false);
    }
  };

  const handleSaveApiKeyOnly = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyFeedback({
        type: 'error',
        message: 'Paste a valid Gemini API key first, or click Clear Key to remove an existing key.',
      });
      return;
    }
    setIsSavingKey(true);
    setKeyFeedback(null);
    try {
      await onUpdateSettings({ ...settings, customGeminiApiKey: trimmed });
      await onRefreshAiStatus(trimmed);
      await onLogAudit(
        'Saved Chamber Gemini API Key',
        'Security',
        `In-app key stored locally (${maskApiKeyPreview(trimmed)})`
      );
      setKeyFeedback({
        type: 'success',
        message: `Saved in-app API key (${maskApiKeyPreview(trimmed)}) to your local Chamber Vault.`,
      });
    } finally {
      setIsSavingKey(false);
    }
  };

  const handleSaveAndVerifyApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyFeedback({
        type: 'error',
        message: 'Enter your Gemini API key before verifying.',
      });
      return;
    }
    setIsVerifyingKey(true);
    setKeyFeedback(null);
    try {
      await onUpdateSettings({ ...settings, customGeminiApiKey: trimmed });
      const resp = await fetch('/api/ai/verify-key', {
        method: 'POST',
        credentials: 'include',
        headers: buildAiRequestHeaders(undefined, trimmed),
        body: JSON.stringify({ apiKey: trimmed }),
      });
      const json = await resp.json().catch(() => ({}));
      const statusRes = await onRefreshAiStatus(trimmed);

      if (!resp.ok || !json.ok) {
        setKeyFeedback({
          type: 'error',
          message:
            json.error ||
            'API key saved locally, but live verification failed. Check the key and try again.',
        });
        return;
      }

      await onLogAudit(
        'Verified Chamber Gemini API Key',
        'Security',
        `Verified active in-app key (${maskApiKeyPreview(trimmed)})`
      );
      setKeyFeedback({
        type: 'success',
        message: statusRes.aiConfigured
          ? `Key verified & active (${maskApiKeyPreview(trimmed)}). All Cloud AI drafting features are ready.`
          : 'Key verified against Gemini.',
      });
    } catch {
      setKeyFeedback({
        type: 'error',
        message: 'Key saved locally, but unable to reach /api/ai/verify-key right now.',
      });
    } finally {
      setIsVerifyingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    setIsSavingKey(true);
    setKeyFeedback(null);
    try {
      setApiKeyInput('');
      await onUpdateSettings({ ...settings, customGeminiApiKey: '' });
      const statusRes = await onRefreshAiStatus('');
      await onLogAudit(
        'Cleared In-App Gemini API Key',
        'Security',
        'Removed custom in-app API key from Chamber Vault'
      );
      setKeyFeedback({
        type: 'info',
        message: statusRes.aiConfigured
          ? 'In-app API key cleared. Falling back to server GEMINI_API_KEY.'
          : 'In-app API key cleared. Offline Structured Draft Compiler remains active.',
      });
    } finally {
      setIsSavingKey(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 dark:bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Chamber Customization and AI Setup"
    >
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-[#1A202C] flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
              Chamber Preferences &amp; AI Access
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Customize display theme, workspace density, and server-side AI configuration.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#111622] transition-colors"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Control */}
        <div className="px-6 pt-4">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0D1119] border border-slate-200 dark:border-[#1B2230]">
            <button
              type="button"
              onClick={() => setActiveTab('theme')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'theme'
                  ? 'bg-white dark:bg-[#161C29] text-[#0A1628] dark:text-[#E6C885] border border-slate-200/80 dark:border-[#C59B43]/35'
                  : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              Appearance &amp; Display
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ai')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'ai'
                  ? 'bg-white dark:bg-[#161C29] text-[#0A1628] dark:text-[#E6C885] border border-slate-200/80 dark:border-[#C59B43]/35'
                  : 'text-slate-600 dark:text-slate-400 hover:text-[#0A1628] dark:hover:text-slate-200'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              AI Engine &amp; API Setup
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {activeTab === 'theme' ? (
            <>
              <div>
                <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 mb-3">
                  Color Theme
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Light Mode Preview Card */}
                  <button
                    type="button"
                    onClick={() => handleSelectTheme('light')}
                    className={`text-left p-4 rounded-xl border transition-colors ${
                      currentTheme === 'light'
                        ? 'border-[#C59B43] bg-[#FFFDF8] dark:bg-[#10151F]'
                        : 'border-slate-200 dark:border-[#1E2533] bg-slate-50/70 dark:bg-[#0B0F17] hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="h-20 rounded-lg border border-slate-200 bg-[#F6F7F9] overflow-hidden flex mb-3">
                      <div className="w-9 bg-[#0A1628] h-full p-1.5 space-y-1">
                        <div className="h-1.5 w-5 rounded bg-[#D4AE5D]/80" />
                        <div className="h-1 w-full rounded bg-slate-600/70" />
                        <div className="h-1 w-4 rounded bg-slate-600/50" />
                      </div>
                      <div className="flex-1 p-2 space-y-1.5">
                        <div className="h-2 w-16 rounded bg-[#0A1628]/80" />
                        <div className="h-8 rounded bg-white border border-slate-200 p-1.5 space-y-1">
                          <div className="h-1 w-12 rounded bg-slate-300" />
                          <div className="h-1 w-20 rounded bg-slate-200" />
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-1.5">
                        <Sun className="w-4 h-4 text-[#B4882E]" />
                        Parchment Light
                      </span>
                      {currentTheme === 'light' && (
                        <CheckCircle2 className="w-4 h-4 text-[#B4882E] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Crisp judicial white surfaces with deep chamber navy chrome for daytime work.
                    </p>
                  </button>

                  {/* AMOLED Black Preview Card */}
                  <button
                    type="button"
                    onClick={() => handleSelectTheme('amoled')}
                    className={`text-left p-4 rounded-xl border transition-colors ${
                      currentTheme === 'amoled'
                        ? 'border-[#C59B43] bg-[#0B0E14] dark:bg-[#0D1119]'
                        : 'border-slate-200 dark:border-[#1E2533] bg-slate-50/70 dark:bg-[#0B0F17] hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="h-20 rounded-lg border border-[#1E2533] bg-black overflow-hidden flex mb-3">
                      <div className="w-9 bg-black border-r border-[#1A202C] h-full p-1.5 space-y-1">
                        <div className="h-1.5 w-5 rounded bg-[#D4AE5D]" />
                        <div className="h-1 w-full rounded bg-slate-700" />
                        <div className="h-1 w-4 rounded bg-slate-800" />
                      </div>
                      <div className="flex-1 p-2 space-y-1.5 bg-black">
                        <div className="h-2 w-16 rounded bg-slate-200/80" />
                        <div className="h-8 rounded bg-[#07090D] border border-[#1E2533] p-1.5 space-y-1">
                          <div className="h-1 w-12 rounded bg-slate-600" />
                          <div className="h-1 w-20 rounded bg-slate-700" />
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-sm font-semibold flex items-center gap-1.5 ${
                          currentTheme === 'amoled'
                            ? 'text-[#E6C885]'
                            : 'text-[#0A1628] dark:text-slate-100'
                        }`}
                      >
                        <Moon className="w-4 h-4 text-[#D4AE5D]" />
                        AMOLED Obsidian Black
                      </span>
                      {currentTheme === 'amoled' && (
                        <CheckCircle2 className="w-4 h-4 text-[#D4AE5D] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Pure #000000 black canvas for OLED displays &amp; late-night drafting while keeping A4 paper sheets crisp white.
                    </p>
                  </button>
                </div>
              </div>

              {/* Workspace Density */}
              <div className="pt-4 border-t border-slate-200 dark:border-[#1A202C] flex items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <LayoutGrid className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D] mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                      Compact Workspace Density
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Reduces outer viewport padding so longer case lists, grounds, and document tables fit cleanly on laptop screens.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isCompact}
                  onClick={handleToggleCompact}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                    isCompact
                      ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black border-[#0A1628] dark:border-[#C59B43]'
                      : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border-slate-300 dark:border-[#232B3A]'
                  }`}
                >
                  {isCompact ? 'Compact: On' : 'Standard'}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Live Server API Status */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/70 dark:bg-[#0B0F17] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Server className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D] shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                        Server-Side Gemini AI Gateway
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                        GET /api/health · {aiServerStatus.mode || 'chamber-server'}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={isTesting}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black hover:bg-[#132644] dark:hover:bg-[#D4AE5D] disabled:opacity-50 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
                    {isTesting ? 'Checking...' : 'Check Server API'}
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-200 dark:border-[#1A202C] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-600 dark:text-slate-400">Cloud AI Status</span>
                  {aiServerStatus.aiConfigured ? (
                    <span className="font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      {aiServerStatus.keySource === 'chamber_app'
                        ? `Active via In-App Key (${maskApiKeyPreview(settings.customGeminiApiKey) || 'Configured'})`
                        : 'Active via Server .env (GEMINI_API_KEY)'}
                    </span>
                  ) : (
                    <span className="font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      Not Configured (Offline Compiler active)
                    </span>
                  )}
                </div>

                {testNotice && (
                  <p className="text-xs text-slate-700 dark:text-slate-300 pt-1">{testNotice}</p>
                )}
              </div>

              {/* In-App Gemini API Key Form */}
              <form
                onSubmit={handleSaveAndVerifyApiKey}
                className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-white dark:bg-[#0D1119] space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                    <h4 className="text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                      Gemini API Key (Set or Change Inside App)
                    </h4>
                  </div>
                  {settings.customGeminiApiKey && (
                    <span className="text-[11px] font-mono-tabular text-emerald-700 dark:text-emerald-400">
                      Saved: {maskApiKeyPreview(settings.customGeminiApiKey)}
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Paste or update your Gemini API key directly here — no <span className="font-mono-tabular">.env</span> file edit required. The key stays stored in your local Chamber Vault and is forwarded per request to the app&apos;s server gateway to power AI Draft Generation, Rough Lab Structuring, Brief Generator, and Template AI Slot Fitting.
                </p>

                <div className="space-y-2">
                  <label
                    htmlFor="chamber-gemini-api-key"
                    className="block text-[11px] font-medium text-slate-700 dark:text-slate-300"
                  >
                    Gemini API Key
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="chamber-gemini-api-key"
                      type={showApiKey ? 'text' : 'password'}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder="AIzaSy... (enter or paste new Gemini API key)"
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full pl-3 pr-10 py-2.5 text-xs font-mono-tabular bg-slate-50 dark:bg-black text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="absolute right-2.5 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                      title={showApiKey ? 'Hide API key' : 'Show API key'}
                      aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                    >
                      {showApiKey ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {keyFeedback && (
                  <div
                    className={`px-3 py-2 rounded-lg border text-xs ${
                      keyFeedback.type === 'success'
                        ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                        : keyFeedback.type === 'error'
                          ? 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                          : 'bg-slate-50 dark:bg-[#111622] border-slate-200 dark:border-[#232B3A] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {keyFeedback.message}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={isVerifyingKey || isSavingKey}
                    className="px-4 py-2 rounded-lg text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isVerifyingKey ? 'animate-spin' : ''}`} />
                    {isVerifyingKey ? 'Verifying Key...' : 'Save & Verify Key'}
                  </button>

                  <button
                    type="button"
                    onClick={handleSaveApiKeyOnly}
                    disabled={isVerifyingKey || isSavingKey}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#07090D] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#131926] disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    Save Locally
                  </button>

                  {(settings.customGeminiApiKey || apiKeyInput.trim()) && (
                    <button
                      type="button"
                      onClick={handleClearApiKey}
                      disabled={isVerifyingKey || isSavingKey}
                      className="ml-auto px-3 py-2 rounded-lg text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/50 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear Key
                    </button>
                  )}
                </div>
              </form>

              {/* Optional .env Fallback Note */}
              <div className="rounded-lg border border-slate-200 dark:border-[#1A202C] bg-slate-50/50 dark:bg-[#0A0D14]">
                <button
                  type="button"
                  onClick={() => setShowEnvFallback((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-[#0A1628] dark:hover:text-slate-100 transition-colors"
                >
                  <span>Optional: Server .env Fallback Configuration</span>
                  {showEnvFallback ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </button>
                {showEnvFallback && (
                  <div className="px-3.5 pb-3.5 space-y-2 border-t border-slate-200 dark:border-[#1A202C] pt-2.5">
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      When no in-app key is entered (or after clicking <strong>Clear Key</strong>), Chamber Draft automatically falls back to <span className="font-mono-tabular">GEMINI_API_KEY</span> from your server environment variables if configured.
                    </p>
                    <div className="p-2.5 rounded-md bg-slate-900 dark:bg-black border border-slate-800 dark:border-[#1E2533] text-[11px] font-mono-tabular text-[#E6C885]">
                      GEMINI_API_KEY=AIzaSy_your_server_key_here
                    </div>
                  </div>
                )}
              </div>

              {/* AI Redaction & Confirmation Policy */}
              <div className="pt-4 border-t border-slate-200 dark:border-[#1A202C] space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#0A1628] dark:text-slate-100">
                  <ShieldCheck className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                  <span>Client Confidentiality Before Cloud AI Calls</span>
                </div>

                <label className="flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.redactBeforeCloudAI}
                    onChange={() => handleToggleFlag('redactBeforeCloudAI')}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                  />
                  <span>
                    <strong className="text-[#0A1628] dark:text-slate-100 block">
                      Mask Personal Particulars (PII Redaction) by Default
                    </strong>
                    Replaces client names, phone numbers, addresses, and crime numbers with reversible tokens before sending text to <span className="font-mono-tabular">/api/ai/*</span>.
                  </span>
                </label>

                <label className="flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.requireManualCloudConfirmation}
                    onChange={() => handleToggleFlag('requireManualCloudConfirmation')}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                  />
                  <span>
                    <strong className="text-[#0A1628] dark:text-slate-100 block">
                      Require Manual Payload Confirmation
                    </strong>
                    Lets you review and approve the exact redacted prompt before any Cloud AI call is dispatched.
                  </span>
                </label>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-[#1A202C] bg-slate-50 dark:bg-[#0A0D14] flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black hover:bg-[#132644] dark:hover:bg-[#D4AE5D] transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
