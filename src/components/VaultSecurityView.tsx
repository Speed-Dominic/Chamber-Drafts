import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  HardDrive,
  History,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Upload,
  AlertCircle,
  LogOut,
  Smartphone,
} from 'lucide-react';
import { AuditLogEntry, AuthSessionState, SecuritySettings } from '../types/legal';
import {
  decryptVaultBackup,
  encryptVaultBackup,
  sha256Hex,
  VaultState,
} from '../services/localVault';
import { AiServerStatus } from './CustomizeChamberModal';
import { maskApiKeyPreview } from '../services/aiClient';
import { NetworkDeviceAccessPanel } from './NetworkDeviceAccessPanel';
import {
  changeOwnPassword,
  disableOwnTotp,
  setupOwnTotp,
  verifyOwnTotp,
} from '../services/centralVaultClient';

interface VaultSecurityViewProps {
  vaultState: VaultState;
  settings: SecuritySettings;
  auditLog: AuditLogEntry[];
  aiServerStatus: AiServerStatus;
  sessionState?: AuthSessionState | null;
  onSessionRefresh?: () => Promise<void>;
  onVaultRefresh?: () => Promise<void>;
  onLogout?: () => Promise<void>;
  onRefreshAiStatus: (overrideApiKey?: string) => Promise<AiServerStatus>;
  onOpenCustomize: (tab: 'theme' | 'ai') => void;
  onUpdateSettings: (next: SecuritySettings) => Promise<void>;
  onRestoreVault: (restored: VaultState) => Promise<void>;
  onLockNow: () => void;
  onLogAudit: (
    action: string,
    category: 'Case' | 'Draft' | 'Document' | 'Template' | 'Cloud AI' | 'Security',
    details: string
  ) => Promise<void>;
}

export const VaultSecurityView: React.FC<VaultSecurityViewProps> = ({
  vaultState,
  settings,
  auditLog,
  aiServerStatus,
  sessionState,
  onSessionRefresh,
  onVaultRefresh,
  onLogout,
  onRefreshAiStatus,
  onOpenCustomize,
  onUpdateSettings,
  onRestoreVault,
  onLockNow,
  onLogAudit,
}) => {
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const currentUser = sessionState?.currentUser || null;
  const isAdmin = !currentUser || currentUser.role === 'admin';
  const isAuthenticatedUser = Boolean(sessionState && !sessionState.standaloneLocalMode && currentUser);

  const [advocateName, setAdvocateName] = useState(settings.advocateName);
  const [chamberLocation, setChamberLocation] = useState(settings.chamberLocation);
  const [enrollmentNo, setEnrollmentNo] = useState(settings.enrollmentNo);

  const [newPasscode, setNewPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');

  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [isTestingApi, setIsTestingApi] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Self-service password & TOTP 2FA state
  const [curPwd, setCurPwd] = useState('');
  const [nextAccountPwd, setNextAccountPwd] = useState('');
  const [totpSecretData, setTotpSecretData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpDisablePwd, setTotpDisablePwd] = useState('');

  const isAmoled = settings.theme === 'amoled';

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await changeOwnPassword(curPwd, nextAccountPwd);
      setCurPwd('');
      setNextAccountPwd('');
      setNotice({ type: 'success', msg: 'Your Chamber account password has been updated.' });
    } catch (err) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to update password.',
      });
    }
  };

  const handleStartTotpSetup = async () => {
    try {
      const data = await setupOwnTotp();
      setTotpSecretData(data);
    } catch (err) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to start 2FA setup.',
      });
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await verifyOwnTotp(totpVerifyCode);
      setTotpSecretData(null);
      setTotpVerifyCode('');
      if (onSessionRefresh) await onSessionRefresh();
      setNotice({ type: 'success', msg: 'Two-Factor Authentication (TOTP) enabled for your account.' });
    } catch (err) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Invalid 2FA verification code.',
      });
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await disableOwnTotp(totpDisablePwd);
      setTotpDisablePwd('');
      if (onSessionRefresh) await onSessionRefresh();
      setNotice({ type: 'success', msg: 'Two-Factor Authentication disabled.' });
    } catch (err) {
      setNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to disable 2FA.',
      });
    }
  };

  const handleSaveProfileAndPrivacy = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: SecuritySettings = {
      ...settings,
      advocateName: advocateName.trim() || settings.advocateName,
      chamberLocation: chamberLocation.trim() || settings.chamberLocation,
      enrollmentNo: enrollmentNo.trim() || settings.enrollmentNo,
    };
    await onUpdateSettings(next);
    await onLogAudit('Updated Advocate Profile', 'Security', next.advocateName);
    setNotice({ type: 'success', msg: 'Advocate chamber profile saved locally.' });
  };

  const handleSetPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPasscode.length < 4) {
      setNotice({ type: 'error', msg: 'Passcode must be at least 4 characters.' });
      return;
    }
    if (newPasscode !== confirmPasscode) {
      setNotice({ type: 'error', msg: 'Passcodes do not match.' });
      return;
    }
    const hash = await sha256Hex(newPasscode);
    const next: SecuritySettings = {
      ...settings,
      lockEnabled: true,
      passcodeHash: hash,
    };
    await onUpdateSettings(next);
    await onLogAudit('Enabled Chamber Vault Passcode Lock', 'Security', 'SHA-256 passcode configured.');
    setNewPasscode('');
    setConfirmPasscode('');
    setNotice({ type: 'success', msg: 'Private Chamber Lock enabled and stored locally.' });
  };

  const handleDisablePasscode = async () => {
    const next: SecuritySettings = {
      ...settings,
      lockEnabled: false,
      passcodeHash: undefined,
    };
    await onUpdateSettings(next);
    await onLogAudit('Disabled Chamber Vault Passcode Lock', 'Security', 'Lock removed by advocate.');
    setNotice({ type: 'success', msg: 'Chamber Lock disabled.' });
  };

  const handleTogglePrivacyFlag = async (
    key: 'redactBeforeCloudAI' | 'requireManualCloudConfirmation'
  ) => {
    const next: SecuritySettings = {
      ...settings,
      [key]: !settings[key],
    };
    await onUpdateSettings(next);
    await onLogAudit('Updated Cloud AI Privacy Setting', 'Security', `${key}: ${next[key]}`);
  };

  const handleCheckApi = async () => {
    setIsTestingApi(true);
    try {
      const res = await onRefreshAiStatus(settings.customGeminiApiKey || '');
      setNotice({
        type: res.aiConfigured ? 'success' : 'error',
        msg: res.aiConfigured
          ? res.keySource === 'chamber_app'
            ? `In-App Chamber Gemini API key (${maskApiKeyPreview(settings.customGeminiApiKey) || 'active'}) is ready for Cloud AI drafting.`
            : 'Server environment GEMINI_API_KEY is active and ready for Cloud AI drafting.'
          : res.reachable
            ? 'Server reachable, but no Gemini API key is configured. Click "Configure API Key" to add one inside the app.'
            : 'Unable to reach /api/health.',
      });
    } finally {
      setIsTestingApi(false);
    }
  };

  const handleExportEncryptedBackup = async () => {
    if (backupPassphrase.length < 6) {
      setNotice({
        type: 'error',
        msg: 'Enter a backup encryption passphrase (at least 6 characters).',
      });
      return;
    }
    try {
      const encrypted = await encryptVaultBackup(vaultState, backupPassphrase);
      const blob = new Blob([encrypted], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ChamberDraft_Backup_${new Date().toISOString().slice(0, 10)}.chamber`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      const now = new Date().toISOString();
      await onUpdateSettings({ ...settings, lastBackupAt: now });
      await onLogAudit('Exported Encrypted Chamber Backup', 'Security', 'AES-256-GCM .chamber file');
      setBackupPassphrase('');
      setNotice({ type: 'success', msg: 'Encrypted .chamber backup exported to your computer.' });
    } catch {
      setNotice({ type: 'error', msg: 'Failed to create encrypted backup.' });
    }
  };

  const handleRestoreEncryptedBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!restorePassphrase) {
      setNotice({
        type: 'error',
        msg: 'Enter the backup decryption passphrase first before selecting the .chamber file.',
      });
      if (backupFileRef.current) backupFileRef.current.value = '';
      return;
    }
    try {
      const text = await file.text();
      const restored = await decryptVaultBackup(text, restorePassphrase);
      await onRestoreVault(restored);
      setRestorePassphrase('');
      setNotice({ type: 'success', msg: 'Encrypted Chamber Vault restored successfully.' });
    } catch {
      setNotice({
        type: 'error',
        msg: 'Decryption failed. Verify your passphrase and .chamber backup file.',
      });
    } finally {
      if (backupFileRef.current) backupFileRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div
          className={`px-4 py-3 rounded-lg border text-sm ${
            notice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
          }`}
        >
          {notice.msg}
        </div>
      )}

      {/* Account Session & Self-Service Password / 2FA (for authenticated multi-device users & admins) */}
      {isAuthenticatedUser && currentUser && (
        <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-[#1A202C] pb-3">
            <div>
              <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Signed-In Chamber Account &amp; Two-Factor Security
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                User: <strong>{currentUser.displayName}</strong> (@{currentUser.username}) · Role:{' '}
                <span className="uppercase font-semibold">{currentUser.role}</span>
                {sessionState?.currentDevice ? ` · Device: ${sessionState.currentDevice.deviceName}` : ''}
              </p>
            </div>
            {onLogout && (
              <button
                type="button"
                onClick={() => void onLogout()}
                className="px-3 py-1.5 text-xs font-medium border border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 flex items-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <form onSubmit={handleChangeOwnPassword} className="space-y-2.5 text-xs">
              <div className="font-semibold text-[#0A1628] dark:text-slate-200">
                Change Account Password (Argon2id)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="password"
                  required
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  placeholder="Current password"
                  className="px-3 py-2 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
                <input
                  type="password"
                  required
                  minLength={8}
                  value={nextAccountPwd}
                  onChange={(e) => setNextAccountPwd(e.target.value)}
                  placeholder="New password (8+ chars)"
                  className="px-3 py-2 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <button
                type="submit"
                className="px-3.5 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
              >
                Update Account Password
              </button>
            </form>

            <div className="space-y-2.5 text-xs">
              <div className="font-semibold text-[#0A1628] dark:text-slate-200 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
                <span>Two-Factor Authentication (TOTP Authenticator)</span>
              </div>
              {currentUser.totpEnabled ? (
                <form onSubmit={handleDisableTotp} className="flex flex-wrap items-center gap-2">
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    Active on your account.
                  </span>
                  <input
                    type="password"
                    required
                    value={totpDisablePwd}
                    onChange={(e) => setTotpDisablePwd(e.target.value)}
                    placeholder="Password to disable 2FA"
                    className="px-2.5 py-1.5 bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 border border-red-300 text-red-700 dark:text-red-300 rounded-lg"
                  >
                    Disable 2FA
                  </button>
                </form>
              ) : totpSecretData ? (
                <form onSubmit={handleConfirmTotp} className="space-y-2">
                  <div className="p-2 rounded bg-slate-50 dark:bg-[#0D1119] border border-slate-200 dark:border-[#232B3A] font-mono-tabular break-all">
                    Secret Key: <strong>{totpSecretData.secret}</strong>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      required
                      maxLength={6}
                      value={totpVerifyCode}
                      onChange={(e) => setTotpVerifyCode(e.target.value)}
                      placeholder="6-digit authenticator code"
                      className="px-3 py-1.5 font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 font-semibold bg-emerald-700 text-white rounded-lg"
                    >
                      Verify &amp; Enable
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStartTotpSetup()}
                  className="px-3 py-1.5 border border-slate-300 dark:border-[#232B3A] rounded-lg hover:bg-slate-50 dark:hover:bg-[#111622]"
                >
                  Configure 2FA Authenticator
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* PART 3: NETWORK & DEVICE ACCESS SUBSECTION (Administrator Only) */}
      {isAdmin && sessionState && onSessionRefresh && onVaultRefresh && (
        <NetworkDeviceAccessPanel
          sessionState={sessionState}
          onSessionRefresh={onSessionRefresh}
          onVaultRefresh={onVaultRefresh}
        />
      )}

      {!isAdmin && (
        <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 text-xs text-slate-600 dark:text-slate-400">
          Server configuration, user/device administration, master templates, and security audit logs are restricted to the Chamber Draft administrator on the host Windows PC.
        </section>
      )}

      {isAdmin && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 6 Cols: Customization, AI Access, Profile & Chamber Lock */}
        <div className="lg:col-span-6 space-y-6">
          {/* Display Theme & Server AI Setup */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#1A202C] pb-3">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  Chamber Appearance &amp; AI Access
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onOpenCustomize('ai')}
                className="text-xs font-medium text-[#9A7020] dark:text-[#D4AE5D] hover:underline whitespace-nowrap"
              >
                Open Full Setup
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, theme: 'light' })}
                className={`px-3 py-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition-colors ${
                  !isAmoled
                    ? 'bg-[#0A1628] text-white border-[#0A1628]'
                    : 'bg-slate-50 dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#232B3A] hover:border-slate-300 dark:hover:border-slate-600'
                }`}
              >
                <Sun className="w-3.5 h-3.5 text-[#D4AE5D]" />
                Parchment Light
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, theme: 'amoled' })}
                className={`px-3 py-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition-colors ${
                  isAmoled
                    ? 'bg-[#C59B43] text-black border-[#C59B43]'
                    : 'bg-slate-50 dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#232B3A] hover:border-slate-300'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                AMOLED Obsidian
              </button>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-[#1A202C] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
                  <span>Gemini Cloud AI Status</span>
                </div>
                <div className="text-xs flex items-center gap-1.5">
                  {aiServerStatus.aiConfigured ? (
                    <span className="text-emerald-700 dark:text-emerald-400 flex items-center gap-1 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {aiServerStatus.keySource === 'chamber_app'
                        ? `Active via In-App Key (${maskApiKeyPreview(settings.customGeminiApiKey) || 'Saved'})`
                        : 'Active via Server GEMINI_API_KEY'}
                    </span>
                  ) : (
                    <span className="text-amber-700 dark:text-amber-400 flex items-center gap-1 font-medium">
                      <AlertCircle className="w-3.5 h-3.5" />
                      No API Key configured yet
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCheckApi}
                  disabled={isTestingApi}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#111622] flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isTestingApi ? 'animate-spin' : ''}`} />
                  Test API
                </button>
                <button
                  type="button"
                  onClick={() => onOpenCustomize('ai')}
                  className="px-3 py-1.5 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] text-white dark:text-black rounded-lg transition-colors"
                >
                  Configure API Key
                </button>
              </div>
            </div>
          </section>

          {/* Advocate Profile */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5">
            <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100 border-b border-slate-100 dark:border-[#1A202C] pb-3">
              Advocate Chamber Profile (Appears in Court Signature Blocks)
            </h2>
            <form onSubmit={handleSaveProfileAndPrivacy} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Advocate Name
                </label>
                <input
                  type="text"
                  value={advocateName}
                  onChange={(e) => setAdvocateName(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    State Bar Enrollment No.
                  </label>
                  <input
                    type="text"
                    value={enrollmentNo}
                    onChange={(e) => setEnrollmentNo(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-tabular bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Chamber Location
                  </label>
                  <input
                    type="text"
                    value={chamberLocation}
                    onChange={(e) => setChamberLocation(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] transition-colors"
              >
                Save Chamber Profile
              </button>
            </form>
          </section>

          {/* Private Login / Chamber Lock */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#1A202C] pb-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  Private Login &amp; Chamber Vault Lock
                </h2>
              </div>
              {settings.lockEnabled && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#131926] text-white border border-transparent dark:border-[#232B3A] rounded-lg flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Now
                </button>
              )}
            </div>

            <form onSubmit={handleSetPasscode} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="password"
                  value={newPasscode}
                  onChange={(e) => setNewPasscode(e.target.value)}
                  placeholder="New Chamber Passcode"
                  className="px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
                <input
                  type="password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Confirm Passcode"
                  className="px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-[#B4882E] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] transition-colors"
                >
                  {settings.lockEnabled ? 'Update Passcode' : 'Enable Passcode Lock'}
                </button>
                {settings.lockEnabled && (
                  <button
                    type="button"
                    onClick={handleDisablePasscode}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-[#232B3A] rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#111622]"
                  >
                    Disable Lock
                  </button>
                )}
              </div>
            </form>
          </section>

          {/* Cloud AI Confidentiality Controls */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 dark:border-[#1A202C] pb-3">
              <ShieldCheck className="w-4 h-4 text-[#0A1628] dark:text-[#D4AE5D]" />
              <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                Cloud AI Confidentiality &amp; Key Governance
              </h2>
            </div>

            <label className="flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.redactBeforeCloudAI}
                onChange={() => handleTogglePrivacyFlag('redactBeforeCloudAI')}
                className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
              />
              <span>
                <strong className="text-[#0A1628] dark:text-slate-100 block">
                  Default to PII Redaction Before Cloud AI Calls
                </strong>
                Automatically masks names, addresses, mobile numbers, IDs, and crime numbers locally before transmitting a brief to the server-side AI endpoint.
              </span>
            </label>

            <label className="flex items-start gap-3 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.requireManualCloudConfirmation}
                onChange={() => handleTogglePrivacyFlag('requireManualCloudConfirmation')}
                className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
              />
              <span>
                <strong className="text-[#0A1628] dark:text-slate-100 block">
                  Require Manual Payload Inspection Prior to Cloud AI
                </strong>
                Prevents automatic background transmission; advocate reviews the exact outbound payload before clicking confirm.
              </span>
            </label>

            <div className="p-3 bg-slate-50 dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] rounded-lg text-xs text-slate-600 dark:text-slate-400">
              In-app Gemini API keys are kept locally inside your Chamber Vault and forwarded only through the app&apos;s own <span className="font-mono-tabular">/api/*</span> gateway (with optional <span className="font-mono-tabular">.env</span> <span className="font-mono-tabular">GEMINI_API_KEY</span> fallback when cleared).
            </div>
          </section>
        </div>

        {/* Right 6 Cols: Encrypted Backup, Local Storage & Audit History */}
        <div className="lg:col-span-6 space-y-6">
          {/* Encrypted Backup */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#1A202C] pb-3">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <h2 className="text-base font-semibold text-[#0A1628] dark:text-slate-100">
                  Encrypted Local Vault Backup (AES-256-GCM)
                </h2>
              </div>
              {settings.lastBackupAt && (
                <span className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                  Last backup: {new Date(settings.lastBackupAt).toLocaleDateString('en-IN')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Export Encrypted .chamber Archive
                </label>
                <input
                  type="password"
                  value={backupPassphrase}
                  onChange={(e) => setBackupPassphrase(e.target.value)}
                  placeholder="Encryption passphrase"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
                <button
                  type="button"
                  onClick={handleExportEncryptedBackup}
                  className="w-full py-2 px-3 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Encrypted Backup
                </button>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Restore from .chamber Archive
                </label>
                <input
                  type="password"
                  value={restorePassphrase}
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  placeholder="Decryption passphrase"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
                <label className="w-full py-2 px-3 text-xs font-medium border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-[#131926] cursor-pointer flex items-center justify-center gap-1.5 transition-colors">
                  <Upload className="w-3.5 h-3.5" />
                  Select .chamber File
                  <input
                    ref={backupFileRef}
                    type="file"
                    accept=".chamber,application/json"
                    onChange={handleRestoreEncryptedBackup}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </section>

          {/* Local Windows Architecture Note */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl p-5 space-y-2">
            <h2 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
              Local-First &amp; Windows Desktop Deployment Blueprint
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              This interactive web chamber stores all cases, drafts, master `.docx` templates, generated DOCX/PDF files, and knowledge notes locally in your browser’s IndexedDB vault — enabling offline drafting, editing, and DOCX/PDF export without cloud databases. For native Windows desktop installation (`C:\ChamberDraft\`), the modular frontend connects identically to a local Python FastAPI + SQLite + `python-docx` + LibreOffice (headless PDF) + optional local LLM backend.
            </p>
          </section>

          {/* Audit History */}
          <section className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#1A202C] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#0A1628] dark:text-[#D4AE5D]" />
                <h2 className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                  Local Chamber Audit History
                </h2>
              </div>
              <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                {auditLog.length} events
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#151B26]">
              {auditLog.map((entry) => (
                <div key={entry.id} className="px-5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0A1628] dark:text-slate-100">
                      {entry.action}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                      {new Date(entry.timestamp).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {entry.category} · {entry.details}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
      )}
    </div>
  );
};
