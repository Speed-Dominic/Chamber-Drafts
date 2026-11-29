import React, { useRef, useState } from 'react';
import {
  Download,
  HardDrive,
  History,
  KeyRound,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { AuditLogEntry, SecuritySettings } from '../types/legal';
import {
  decryptVaultBackup,
  encryptVaultBackup,
  sha256Hex,
  VaultState,
} from '../services/localVault';

interface VaultSecurityViewProps {
  vaultState: VaultState;
  settings: SecuritySettings;
  auditLog: AuditLogEntry[];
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
  onUpdateSettings,
  onRestoreVault,
  onLockNow,
  onLogAudit,
}) => {
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  const [advocateName, setAdvocateName] = useState(settings.advocateName);
  const [chamberLocation, setChamberLocation] = useState(settings.chamberLocation);
  const [enrollmentNo, setEnrollmentNo] = useState(settings.enrollmentNo);

  const [newPasscode, setNewPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');

  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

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
          className={`px-4 py-3 rounded-md border text-sm ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {notice.msg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 6 Cols: Chamber Access, Profile & Cloud AI Controls */}
        <div className="lg:col-span-6 space-y-6">
          {/* Advocate Profile */}
          <section className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-base font-semibold text-[#0A1628] border-b border-slate-100 pb-3">
              Advocate Chamber Profile (Appears in Court Signature Blocks)
            </h2>
            <form onSubmit={handleSaveProfileAndPrivacy} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Advocate Name
                </label>
                <input
                  type="text"
                  value={advocateName}
                  onChange={(e) => setAdvocateName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    State Bar Enrollment No.
                  </label>
                  <input
                    type="text"
                    value={enrollmentNo}
                    onChange={(e) => setEnrollmentNo(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono-tabular border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Chamber Location
                  </label>
                  <input
                    type="text"
                    value={chamberLocation}
                    onChange={(e) => setChamberLocation(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium bg-[#0A1628] text-white rounded-md"
              >
                Save Chamber Profile
              </button>
            </form>
          </section>

          {/* Private Login / Chamber Lock */}
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#B4882E]" />
                <h2 className="text-base font-semibold text-[#0A1628]">
                  Private Login &amp; Chamber Vault Lock
                </h2>
              </div>
              {settings.lockEnabled && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] text-white rounded-md flex items-center gap-1.5"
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
                  className="px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
                <input
                  type="password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Confirm Passcode"
                  className="px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-[#B4882E] text-white rounded-md"
                >
                  {settings.lockEnabled ? 'Update Passcode' : 'Enable Passcode Lock'}
                </button>
                {settings.lockEnabled && (
                  <button
                    type="button"
                    onClick={handleDisablePasscode}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-md text-slate-700"
                  >
                    Disable Lock
                  </button>
                )}
              </div>
            </form>
          </section>

          {/* Cloud AI Confidentiality Controls */}
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <ShieldCheck className="w-4 h-4 text-[#0A1628]" />
              <h2 className="text-base font-semibold text-[#0A1628]">
                Cloud AI Confidentiality &amp; Key Governance
              </h2>
            </div>

            <label className="flex items-start gap-3 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.redactBeforeCloudAI}
                onChange={() => handleTogglePrivacyFlag('redactBeforeCloudAI')}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                <strong className="text-[#0A1628] block">
                  Default to PII Redaction Before Cloud AI Calls
                </strong>
                Automatically masks names, addresses, mobile numbers, IDs, and crime numbers locally before transmitting a brief to the server-side AI endpoint.
              </span>
            </label>

            <label className="flex items-start gap-3 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.requireManualCloudConfirmation}
                onChange={() => handleTogglePrivacyFlag('requireManualCloudConfirmation')}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                <strong className="text-[#0A1628] block">
                  Require Manual Payload Inspection Prior to Cloud AI
                </strong>
                Prevents automatic background transmission; advocate reviews the exact outbound payload before clicking confirm.
              </span>
            </label>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs text-slate-600">
              API credentials remain exclusively on the backend server environment and are never stored or exposed in browser frontend code.
            </div>
          </section>
        </div>

        {/* Right 6 Cols: Encrypted Backup, Local Storage & Audit History */}
        <div className="lg:col-span-6 space-y-6">
          {/* Encrypted Backup */}
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#B4882E]" />
                <h2 className="text-base font-semibold text-[#0A1628]">
                  Encrypted Local Vault Backup (AES-256-GCM)
                </h2>
              </div>
              {settings.lastBackupAt && (
                <span className="text-[11px] text-slate-500">
                  Last backup: {new Date(settings.lastBackupAt).toLocaleDateString('en-IN')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">
                  Export Encrypted .chamber Archive
                </label>
                <input
                  type="password"
                  value={backupPassphrase}
                  onChange={(e) => setBackupPassphrase(e.target.value)}
                  placeholder="Encryption passphrase"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="button"
                  onClick={handleExportEncryptedBackup}
                  className="w-full py-2 px-3 text-xs font-medium bg-[#0A1628] text-white rounded-md flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Encrypted Backup
                </button>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">
                  Restore from .chamber Archive
                </label>
                <input
                  type="password"
                  value={restorePassphrase}
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  placeholder="Decryption passphrase"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
                <label className="w-full py-2 px-3 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer flex items-center justify-center gap-1.5">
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
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
            <h2 className="text-sm font-semibold text-[#0A1628]">
              Local-First &amp; Windows Desktop Deployment Blueprint
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              This interactive web chamber stores all cases, drafts, master `.docx` templates, generated DOCX/PDF files, and knowledge notes locally in your browser’s IndexedDB vault — enabling offline drafting, editing, and DOCX/PDF export without cloud databases. For native Windows desktop installation (`C:\ChamberDraft\`), the modular frontend connects identically to a local Python FastAPI + SQLite + `python-docx` + LibreOffice (headless PDF) + optional local LLM backend.
            </p>
          </section>

          {/* Audit History */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#0A1628]" />
                <h2 className="text-sm font-semibold text-[#0A1628]">Local Chamber Audit History</h2>
              </div>
              <span className="text-xs font-mono-tabular text-slate-500">
                {auditLog.length} events
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {auditLog.map((entry) => (
                <div key={entry.id} className="px-5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0A1628]">{entry.action}</span>
                    <span className="font-mono-tabular text-[11px] text-slate-400">
                      {new Date(entry.timestamp).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="text-slate-600 mt-0.5">
                    {entry.category} · {entry.details}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
