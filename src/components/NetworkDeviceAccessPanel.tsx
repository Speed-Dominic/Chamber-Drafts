import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Laptop,
  Lock,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wifi,
} from 'lucide-react';
import {
  ActiveSessionInfo,
  AuditLogEntry,
  AuthSessionState,
  ChamberUser,
  DeviceInvitation,
  RegisteredDevice,
  ServerStatusSnapshot,
  UserRole,
} from '../types/legal';
import {
  controlAdminServer,
  createAdminInvitation,
  createAdminUser,
  decideAdminDevice,
  disableAdminUserTotp,
  fetchAdminAuditLogs,
  fetchAdminDevicesAndInvitations,
  fetchAdminServerStatus,
  fetchAdminSessions,
  fetchAdminUsers,
  importLocalVaultToServer,
  resetAdminUserPassword,
  revokeAdminInvitation,
  setupInitialAdmin,
  terminateAdminSession,
  toggleAdminUserActive,
} from '../services/centralVaultClient';
import { loadOrSeedVault } from '../services/localVault';

interface NetworkDeviceAccessPanelProps {
  sessionState: AuthSessionState;
  onSessionRefresh: () => Promise<void>;
  onVaultRefresh: () => Promise<void>;
}

type PanelSubTab = 'server' | 'devices' | 'users' | 'remote' | 'logs';

export const NetworkDeviceAccessPanel: React.FC<NetworkDeviceAccessPanelProps> = ({
  sessionState,
  onSessionRefresh,
  onVaultRefresh,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<PanelSubTab>('server');
  const [serverStatus, setServerStatus] = useState<ServerStatusSnapshot | null>(null);
  const [firewallCommand, setFirewallCommand] = useState('');
  const [devices, setDevices] = useState<RegisteredDevice[]>([]);
  const [invitations, setInvitations] = useState<DeviceInvitation[]>([]);
  const [sessions, setSessions] = useState<ActiveSessionInfo[]>([]);
  const [users, setUsers] = useState<ChamberUser[]>([]);
  const [serverLogs, setServerLogs] = useState<AuditLogEntry[]>([]);
  const [logCategoryFilter, setLogCategoryFilter] = useState<string>('ALL');

  const [portInput, setPortInput] = useState<string>('3000');
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panelNotice, setPanelNotice] = useState<{
    type: 'success' | 'error';
    msg: string;
  } | null>(null);

  // Initial Admin creation form when running in standaloneLocalMode
  const [setupUsername, setSetupUsername] = useState('admin');
  const [setupDisplayName, setSetupDisplayName] = useState('Chief Advocate');
  const [setupPassword, setSetupPassword] = useState('');

  // Create Invitation state
  const [invLabel, setInvLabel] = useState('Chamber iPad / Laptop');
  const [invUserId, setInvUserId] = useState<string>('');
  const [invMaxUses, setInvMaxUses] = useState<number>(1);
  const [invHours, setInvHours] = useState<number>(24);
  const [latestRawInviteCode, setLatestRawInviteCode] = useState<string | null>(null);

  // Per-pending-device assigned user selector
  const [pendingAssignMap, setPendingAssignMap] = useState<Record<string, string>>({});

  // Create User form state
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('advocate');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [resetPwdTargetId, setResetPwdTargetId] = useState<string | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState('');

  // Tailscale URL config
  const [tailscaleUrlInput, setTailscaleUrlInput] = useState('');

  const loadAllAdminData = useCallback(async () => {
    try {
      const [srv, devInv, sessList, usrList, logs] = await Promise.all([
        fetchAdminServerStatus(),
        fetchAdminDevicesAndInvitations(),
        fetchAdminSessions(),
        fetchAdminUsers(),
        fetchAdminAuditLogs(250, logCategoryFilter),
      ]);
      setServerStatus(srv.status);
      setFirewallCommand(srv.firewallCommand);
      setPortInput(String(srv.status.port));
      setTailscaleUrlInput(srv.status.config.tailscaleHttpsUrl || '');
      setDevices(devInv.devices);
      setInvitations(devInv.invitations);
      setSessions(sessList);
      setUsers(usrList);
      setServerLogs(logs);
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Unable to fetch server status.',
      });
    }
  }, [logCategoryFilter]);

  useEffect(() => {
    void loadAllAdminData();
  }, [loadAllAdminData]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(label);
      setTimeout(() => setCopiedText(null), 2000);
    } catch {
      setPanelNotice({ type: 'error', msg: 'Clipboard copy not permitted in this browser context.' });
    }
  };

  const handleServerAction = async (
    action:
      | 'enable_hosting'
      | 'disable_hosting'
      | 'start'
      | 'stop'
      | 'restart'
      | 'set_port'
      | 'update_config'
      | 'backup_now',
    extra?: { port?: number; configPatch?: any }
  ) => {
    setBusy(true);
    setPanelNotice(null);
    try {
      const res = await controlAdminServer({
        action,
        port: extra?.port,
        configPatch: extra?.configPatch,
      });
      setServerStatus(res.status);
      setFirewallCommand(res.firewallCommand);
      setPortInput(String(res.status.port));
      if (action === 'backup_now' && res.backup) {
        setPanelNotice({
          type: 'success',
          msg: `Central SQLite backup created: ${res.backup.fileName}`,
        });
      } else {
        setPanelNotice({
          type: 'success',
          msg: `Server configuration updated (${res.status.running ? `Active on port ${res.status.port}` : 'Standalone Local Mode'}).`,
        });
      }
      await loadAllAdminData();
      await onSessionRefresh();
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Server control operation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInitialAdminAndEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setPanelNotice(null);
    try {
      await setupInitialAdmin({
        username: setupUsername.trim(),
        displayName: setupDisplayName.trim(),
        password: setupPassword,
      });
      setSetupPassword('');
      await onSessionRefresh();
      await loadAllAdminData();
      setPanelNotice({
        type: 'success',
        msg: 'Administrator account created with Argon2id hashing. You can now enable Network Hosting and issue device invitations.',
      });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to create administrator account.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sessionState.needsInitialAdminSetup) {
      setPanelNotice({
        type: 'error',
        msg: 'Create the Administrator account first before issuing device invitations.',
      });
      return;
    }
    setBusy(true);
    setPanelNotice(null);
    try {
      const res = await createAdminInvitation({
        label: invLabel.trim() || 'Authorized Chamber Device',
        assignedUserId: invUserId || null,
        maxUses: invMaxUses,
        expiresInHours: invHours,
      });
      setLatestRawInviteCode(res.rawInvitationCode);
      await loadAllAdminData();
      setPanelNotice({
        type: 'success',
        msg: 'Device invitation generated. Share this one-time code with the device to register.',
      });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to generate device invitation.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeviceDecision = async (
    deviceId: string,
    decision: 'approve' | 'activate' | 'reject' | 'suspend' | 'revoke'
  ) => {
    setBusy(true);
    setPanelNotice(null);
    try {
      const assignedUserId = pendingAssignMap[deviceId];
      await decideAdminDevice(deviceId, decision, {
        assignedUserId: assignedUserId || undefined,
      });
      await loadAllAdminData();
      setPanelNotice({
        type: 'success',
        msg: `Device ${decision} completed.${decision === 'revoke' || decision === 'suspend' ? ' Active sessions for that device were immediately terminated.' : ''}`,
      });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Device action failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setPanelNotice(null);
    try {
      await createAdminUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim(),
        role: newUserRole,
        password: newUserPassword,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewUserPassword('');
      await loadAllAdminData();
      setPanelNotice({ type: 'success', msg: 'User account created with Argon2id password hashing.' });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to create user.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPwdTargetId) return;
    setBusy(true);
    setPanelNotice(null);
    try {
      await resetAdminUserPassword(resetPwdTargetId, resetPwdValue);
      setResetPwdTargetId(null);
      setResetPwdValue('');
      await loadAllAdminData();
      setPanelNotice({
        type: 'success',
        msg: 'User password reset and existing sessions terminated.',
      });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Password reset failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImportBrowserVault = async () => {
    setBusy(true);
    setPanelNotice(null);
    try {
      const local = await loadOrSeedVault();
      const res = await importLocalVaultToServer(local);
      await onVaultRefresh();
      await loadAllAdminData();
      setPanelNotice({
        type: 'success',
        msg: `Synced ${res.importedCount} local Chamber record(s) into centralized SQLite & Chamber Draft/Existing Documents.`,
      });
    } catch (err) {
      setPanelNotice({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Import failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const pendingDevices = devices.filter((d) => d.approvalStatus === 'pending');

  return (
    <section
      id="network-device-access"
      className="bg-white dark:bg-[#07090D] border border-[#C59B43]/50 dark:border-[#C59B43]/40 rounded-xl overflow-hidden shadow-sm"
    >
      {/* Subsection Header */}
      <div className="px-5 py-4 bg-[#0A1628] dark:bg-[#0B0E14] text-white border-b border-[#182B49] dark:border-[#1E2533] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Server className="w-4 h-4 text-[#D4AE5D]" />
            <h2 className="text-base font-bold tracking-wide uppercase">
              NETWORK &amp; DEVICE ACCESS
            </h2>
            {serverStatus && (
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wide ${
                  serverStatus.running
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                    : 'bg-slate-700/60 text-slate-300 border border-slate-600'
                }`}
              >
                {serverStatus.running
                  ? `Hosting Active · 0.0.0.0:${serverStatus.port}`
                  : 'Standalone Local Mode'}
              </span>
            )}
            {pendingDevices.length > 0 && (
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/25 text-amber-200 border border-amber-400/40">
                {pendingDevices.length} Pending Approval
              </span>
            )}
          </div>
          <p className="text-xs text-slate-300">
            Host Chamber Draft from this Windows PC for authorized iPads and laptops on your Chamber LAN or private Tailscale tailnet.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadAllAdminData()}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[#132644] hover:bg-[#1B3359] border border-[#243E67] text-slate-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleImportBrowserVault}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[#C59B43] hover:bg-[#D4AE5D] text-black font-semibold flex items-center gap-1.5"
          >
            <Database className="w-3.5 h-3.5" />
            Sync Local Records to Server
          </button>
        </div>
      </div>

      {/* Initial Administrator Setup Warning when running in standaloneLocalMode */}
      {sessionState.needsInitialAdminSetup && (
        <div className="p-5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 space-y-3">
          <div className="flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <div className="font-semibold text-sm">
                Step 1 Required Before Multi-Device Hosting: Create Administrator Account
              </div>
              <p>
                Chamber Draft is currently running in passwordless standalone local mode. Create your Administrator credentials (Argon2id hashed) below before enabling LAN/device hosting so unregistered remote devices can never access your chamber files.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleCreateInitialAdminAndEnable}
            className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end"
          >
            <div>
              <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                Admin Username
              </label>
              <input
                type="text"
                required
                value={setupUsername}
                onChange={(e) => setSetupUsername(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                Display Name
              </label>
              <input
                type="text"
                required
                value={setupDisplayName}
                onChange={(e) => setSetupDisplayName(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                Admin Password (8+ chars)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={setupPassword}
                onChange={(e) => setSetupPassword(e.target.value)}
                placeholder="Strong password"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D]"
            >
              Create Admin Account
            </button>
          </form>
        </div>
      )}

      {/* Sub-Navigation Tabs inside NETWORK & DEVICE ACCESS */}
      <div className="px-5 pt-3 pb-2 border-b border-slate-200 dark:border-[#1E2533] bg-slate-50/70 dark:bg-[#0B0E14] flex flex-wrap gap-1.5">
        {[
          { id: 'server' as const, label: 'Server, LAN URL & Storage', icon: Wifi },
          {
            id: 'devices' as const,
            label: `Devices, Approvals & Sessions (${devices.length})`,
            icon: Laptop,
          },
          { id: 'users' as const, label: `Users & Security (${users.length})`, icon: Users },
          { id: 'remote' as const, label: 'Remote Access (Tailscale)', icon: Globe },
          { id: 'logs' as const, label: `Server Activity Logs (${serverLogs.length})`, icon: Activity },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black'
                  : 'bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#141A26]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {panelNotice && (
        <div
          className={`mx-5 mt-4 px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
            panelNotice.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
          }`}
        >
          <span>{panelNotice.msg}</span>
          <button
            type="button"
            onClick={() => setPanelNotice(null)}
            className="text-[11px] underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="p-5 space-y-6">
        {/* ==================== SUBTAB 1: SERVER, LAN URL & STORAGE ==================== */}
        {activeSubTab === 'server' && serverStatus && (
          <div className="space-y-6">
            {/* Live Server Controls & Stats Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Controls & Port */}
              <div className="lg:col-span-6 p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100">
                      Windows HTTP Server Control
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Bind: <span className="font-mono-tabular">{serverStatus.boundHost}:{serverStatus.port}</span> · PID{' '}
                      <span className="font-mono-tabular">{serverStatus.pid}</span> · Uptime{' '}
                      <span className="font-mono-tabular">{serverStatus.uptimeSeconds}s</span>
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={serverStatus.hostingEnabled}
                      disabled={busy || sessionState.needsInitialAdminSetup}
                      onChange={() =>
                        void handleServerAction(
                          serverStatus.hostingEnabled ? 'disable_hosting' : 'enable_hosting'
                        )
                      }
                      className="rounded border-slate-300"
                    />
                    <span>Network Hosting</span>
                  </label>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || sessionState.needsInitialAdminSetup}
                    onClick={() => void handleServerAction('start')}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start Server
                  </button>
                  <button
                    type="button"
                    disabled={busy || !serverStatus.running}
                    onClick={() => void handleServerAction('stop')}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop Server
                  </button>
                  <button
                    type="button"
                    disabled={busy || sessionState.needsInitialAdminSetup}
                    onClick={() => void handleServerAction('restart')}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#232B3A] bg-white dark:bg-[#0D1119] text-slate-700 dark:text-slate-200 disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Restart Server
                  </button>
                </div>

                <div className="pt-3 border-t border-slate-200 dark:border-[#1E2533] flex flex-wrap items-end gap-2">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      HTTP Port (Default 3000)
                    </label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={portInput}
                      onChange={(e) => setPortInput(e.target.value)}
                      className="w-32 px-3 py-1.5 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleServerAction('set_port', { port: Number(portInput) })}
                    className="px-3 py-1.5 text-xs font-medium bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
                  >
                    Apply Port
                  </button>
                </div>

                {/* Live Counts */}
                <div className="grid grid-cols-4 gap-2 pt-2 text-center">
                  <div className="p-2 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533]">
                    <div className="text-base font-bold font-mono-tabular text-[#0A1628] dark:text-slate-100">
                      {serverStatus.activeSocketCount}
                    </div>
                    <div className="text-[10px] text-slate-500">Connected</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533]">
                    <div className="text-base font-bold font-mono-tabular text-[#0A1628] dark:text-slate-100">
                      {serverStatus.registeredDeviceCount}
                    </div>
                    <div className="text-[10px] text-slate-500">Registered</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533]">
                    <div className="text-base font-bold font-mono-tabular text-amber-600 dark:text-amber-400">
                      {serverStatus.pendingApprovalCount}
                    </div>
                    <div className="text-[10px] text-slate-500">Pending</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533]">
                    <div className="text-base font-bold font-mono-tabular text-emerald-700 dark:text-emerald-400">
                      {serverStatus.activeSessionCount}
                    </div>
                    <div className="text-[10px] text-slate-500">Active Logins</div>
                  </div>
                </div>
              </div>

              {/* Dynamic LAN Access URLs & Windows Firewall */}
              <div className="lg:col-span-6 p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-3.5">
                <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                  <Wifi className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                  <span>Detected Host IPv4 &amp; LAN Access URLs</span>
                </div>

                <div className="p-3 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Local Windows URL:</span>
                    <span className="font-mono-tabular font-semibold text-[#0A1628] dark:text-slate-100">
                      {serverStatus.localUrl}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Primary LAN Access URL:</span>
                    {serverStatus.primaryLanUrl ? (
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular font-bold text-emerald-700 dark:text-emerald-400">
                          {serverStatus.primaryLanUrl}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(serverStatus.primaryLanUrl!, 'lan_url')}
                          className="p-1 rounded border border-slate-200 dark:border-[#232B3A] hover:bg-slate-100 dark:hover:bg-[#141A26]"
                          title="Copy LAN URL"
                        >
                          {copiedText === 'lan_url' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">No active Wi-Fi/Ethernet IPv4 detected</span>
                    )}
                  </div>
                </div>

                {serverStatus.interfaces.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Network Adapters Detected on Host:
                    </div>
                    <div className="max-h-24 overflow-y-auto space-y-1">
                      {serverStatus.interfaces.map((iface) => (
                        <div
                          key={`${iface.name}-${iface.address}`}
                          className="flex items-center justify-between px-2.5 py-1.5 rounded bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] text-[11px]"
                        >
                          <span className="truncate font-medium">
                            {iface.name} ({iface.kind.toUpperCase()})
                          </span>
                          <span className="font-mono-tabular text-slate-600 dark:text-slate-300">
                            {iface.url}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Windows Background Service & Firewall */}
                <div className="pt-2 border-t border-slate-200 dark:border-[#1E2533] space-y-2 text-xs">
                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={serverStatus.config.keepRunningInBackground}
                        onChange={() =>
                          void handleServerAction('update_config', {
                            configPatch: {
                              keepRunningInBackground: !serverStatus.config.keepRunningInBackground,
                            },
                          })
                        }
                      />
                      <span>Keep Server Running in System Tray</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={serverStatus.config.autoStartOnBoot}
                        onChange={() =>
                          void handleServerAction('update_config', {
                            configPatch: {
                              autoStartOnBoot: !serverStatus.config.autoStartOnBoot,
                            },
                          })
                        }
                      />
                      <span>Start Server on Windows Sign-In</span>
                    </label>
                  </div>

                  <div className="p-2.5 rounded-lg bg-slate-900 text-slate-200 font-mono-tabular text-[11px] space-y-1">
                    <div className="flex items-center justify-between text-slate-400">
                      <span className="flex items-center gap-1">
                        <Terminal className="w-3 h-3" />
                        Windows Firewall Rule (Run in Elevated CMD):
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(firewallCommand, 'fw_cmd')}
                        className="text-[#D4AE5D] hover:underline flex items-center gap-1"
                      >
                        {copiedText === 'fw_cmd' ? 'Copied' : 'Copy Command'}
                      </button>
                    </div>
                    <div className="overflow-x-auto whitespace-nowrap select-all pb-0.5">{firewallCommand}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Centralized Chamber Draft/ Folder & SQLite Storage Information */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                    <FolderOpen className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                    <span>Centralized Windows Chamber Storage Directory</span>
                  </div>
                  <div className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400 mt-0.5 break-all">
                    Root: {serverStatus.storageRoot}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleServerAction('backup_now')}
                  className="px-3 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg flex items-center gap-1.5"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  Create SQLite Backup Now
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-3 gap-2.5">
                {serverStatus.storageStats.map((stat) => (
                  <div
                    key={stat.folder}
                    className="p-2.5 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                        {stat.folder}/
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono-tabular">
                        {stat.fileCount} file(s)
                      </div>
                    </div>
                    <span className="text-[11px] font-mono-tabular text-slate-600 dark:text-slate-400 shrink-0">
                      {(stat.totalBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== SUBTAB 2: DEVICES, APPROVALS & SESSIONS ==================== */}
        {activeSubTab === 'devices' && (
          <div className="space-y-6">
            {/* Issue Device Invitation Credential */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-3">
              <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <span>Issue Administrator Invitation Credential for New Device</span>
              </div>
              <form onSubmit={handleCreateInvitation} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Device / Purpose Label
                  </label>
                  <input
                    type="text"
                    required
                    value={invLabel}
                    onChange={(e) => setInvLabel(e.target.value)}
                    placeholder="e.g., Senior Associate iPad"
                    className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Pre-Assign User
                  </label>
                  <select
                    value={invUserId}
                    onChange={(e) => setInvUserId(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  >
                    <option value="">Assign on approval</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.username} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Valid Hours / Uses
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={720}
                      value={invHours}
                      onChange={(e) => setInvHours(Number(e.target.value) || 24)}
                      title="Hours valid"
                      className="w-1/2 px-2 py-1.5 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                    />
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={invMaxUses}
                      onChange={(e) => setInvMaxUses(Number(e.target.value) || 1)}
                      title="Max registrations"
                      className="w-1/2 px-2 py-1.5 text-xs font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg hover:bg-[#132644] dark:hover:bg-[#D4AE5D]"
                >
                  Generate Invitation
                </button>
              </form>

              {latestRawInviteCode && (
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800 flex items-center justify-between gap-3">
                  <div className="text-xs">
                    <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                      One-Time Device Invitation Code:{' '}
                    </span>
                    <span className="font-mono-tabular font-bold text-sm text-emerald-800 dark:text-emerald-300">
                      {latestRawInviteCode}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(latestRawInviteCode, 'invite_code')}
                    className="px-2.5 py-1 text-xs font-medium bg-emerald-700 text-white rounded flex items-center gap-1"
                  >
                    {copiedText === 'invite_code' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy Code
                  </button>
                </div>
              )}

              {invitations.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  <div className="text-[11px] font-medium text-slate-500">Issued Invitations:</div>
                  <div className="divide-y divide-slate-200 dark:divide-[#1E2533] rounded-lg border border-slate-200 dark:border-[#1E2533] bg-white dark:bg-[#07090D]">
                    {invitations.map((inv) => (
                      <div key={inv.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold">{inv.label}</span> ·{' '}
                          <span className="font-mono-tabular">{inv.codeHint}</span> · Uses{' '}
                          <span className="font-mono-tabular">
                            {inv.usesCount}/{inv.maxUses}
                          </span>
                          {inv.isRevoked && <span className="ml-2 text-red-600 font-semibold">[REVOKED]</span>}
                        </div>
                        {!inv.isRevoked && (
                          <button
                            type="button"
                            onClick={() => void revokeAdminInvitation(inv.id).then(loadAllAdminData)}
                            className="text-[11px] text-red-600 hover:underline shrink-0"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Pending Device Approvals */}
            {pendingDevices.length > 0 && (
              <div className="rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/20 overflow-hidden">
                <div className="px-4 py-3 border-b border-amber-200 dark:border-amber-800/50 text-xs font-bold uppercase tracking-wide text-amber-900 dark:text-amber-300">
                  Pending Device Approval Requests ({pendingDevices.length})
                </div>
                <div className="divide-y divide-amber-200/70 dark:divide-amber-900/40">
                  {pendingDevices.map((dev) => (
                    <div
                      key={dev.id}
                      className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-semibold text-sm text-[#0A1628] dark:text-slate-100">
                          {dev.deviceName} ({dev.deviceType})
                        </div>
                        <div className="text-slate-600 dark:text-slate-300">
                          ID: <span className="font-mono-tabular">{dev.id}</span> · Browser: {dev.browserInfo} · IP:{' '}
                          <span className="font-mono-tabular">{dev.ipAddress}</span>
                        </div>
                        <div className="text-slate-500">
                          Requested Username: {dev.requestedUsername || 'Not specified'} · Requested:{' '}
                          {new Date(dev.registeredAt).toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={pendingAssignMap[dev.id] || dev.assignedUserId || ''}
                          onChange={(e) =>
                            setPendingAssignMap((prev) => ({ ...prev, [dev.id]: e.target.value }))
                          }
                          className="px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                        >
                          <option value="">Assign Authorized User...</option>
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.username} ({u.role})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeviceDecision(dev.id, 'approve')}
                          className="px-3 py-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeviceDecision(dev.id, 'reject')}
                          className="px-3 py-1.5 text-xs font-semibold bg-red-700 hover:bg-red-800 text-white rounded-lg"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Registered Devices Table */}
            <div className="rounded-xl border border-slate-200 dark:border-[#1E2533] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] text-xs font-semibold">
                All Registered Devices ({devices.length})
              </div>
              {devices.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No devices registered yet.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
                  {devices.map((dev) => (
                    <div
                      key={dev.id}
                      className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-[#0A1628] dark:text-slate-100">
                            {dev.deviceName}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              dev.approvalStatus === 'approved'
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                : dev.approvalStatus === 'pending'
                                  ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                  : 'bg-red-100 dark:bg-red-950/50 text-red-800 dark:text-red-300'
                            }`}
                          >
                            {dev.approvalStatus}
                          </span>
                          {dev.isLocalHost && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                              Windows Host
                            </span>
                          )}
                        </div>
                        <div className="text-slate-600 dark:text-slate-300">
                          {dev.deviceType} · {dev.browserInfo} · IP:{' '}
                          <span className="font-mono-tabular">{dev.ipAddress}</span> · Assigned:{' '}
                          <strong>{dev.assignedUsername || 'Any Admin'}</strong>
                        </div>
                        <div className="text-[11px] font-mono-tabular text-slate-400">
                          ID: {dev.id} · Registered: {new Date(dev.registeredAt).toLocaleString('en-IN')}
                          {dev.lastLoginAt
                            ? ` · Last login: ${new Date(dev.lastLoginAt).toLocaleString('en-IN')}`
                            : ''}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {dev.approvalStatus === 'approved' && !dev.isLocalHost && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeviceDecision(dev.id, 'suspend')}
                            className="px-2.5 py-1 text-xs border border-amber-300 text-amber-800 dark:text-amber-300 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-950/30"
                          >
                            Suspend
                          </button>
                        )}
                        {(dev.approvalStatus === 'suspended' || dev.approvalStatus === 'rejected') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeviceDecision(dev.id, 'activate')}
                            className="px-2.5 py-1 text-xs border border-emerald-300 text-emerald-800 dark:text-emerald-300 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                          >
                            Reactivate
                          </button>
                        )}
                        {dev.approvalStatus !== 'revoked' && !dev.isLocalHost && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeviceDecision(dev.id, 'revoke')}
                            className="px-2.5 py-1 text-xs bg-red-700 hover:bg-red-800 text-white rounded-lg"
                          >
                            Revoke Access
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active Login Sessions */}
            <div className="rounded-xl border border-slate-200 dark:border-[#1E2533] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] text-xs font-semibold">
                Active Login Sessions ({sessions.length})
              </div>
              {sessions.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No active authenticated sessions.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-[#0A1628] dark:text-slate-100">
                          {s.displayName} (@{s.username} · {s.role}) on {s.deviceName}
                          {s.isCurrent && (
                            <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                              Current Session
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono-tabular">
                          IP: {s.ipAddress} · Last active: {new Date(s.lastActivityAt).toLocaleString('en-IN')} · Expires:{' '}
                          {new Date(s.expiresAt).toLocaleString('en-IN')}
                        </div>
                      </div>
                      {!s.isCurrent && (
                        <button
                          type="button"
                          onClick={() => void terminateAdminSession(s.id).then(loadAllAdminData)}
                          className="px-2.5 py-1 text-xs border border-red-300 text-red-700 dark:text-red-300 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 shrink-0"
                        >
                          Terminate Session
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== SUBTAB 3: USERS & SECURITY CONFIG ==================== */}
        {activeSubTab === 'users' && serverStatus && (
          <div className="space-y-6">
            {/* Create User Form */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-3">
              <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <span>Create Individual User Account (Argon2id Hashed)</span>
              </div>
              <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    required
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="e.g., associate1"
                    className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    placeholder="Adv. Priya Sharma"
                    className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Role
                  </label>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  >
                    <option value="advocate">Advocate (Remote User)</option>
                    <option value="clerk">Chamber Clerk (Remote User)</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Password (8+ chars)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
                >
                  Create User
                </button>
              </form>
            </div>

            {/* Users Table */}
            <div className="rounded-xl border border-slate-200 dark:border-[#1E2533] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#0B0E14] border-b border-slate-200 dark:border-[#1E2533] text-xs font-semibold">
                Chamber User Accounts ({users.length})
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#161B26]">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <UserCheck className="w-3.5 h-3.5 text-[#B4882E] dark:text-[#D4AE5D]" />
                        <span className="font-semibold text-sm text-[#0A1628] dark:text-slate-100">
                          {u.displayName}
                        </span>
                        <span className="font-mono-tabular text-slate-500">@{u.username}</span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 dark:bg-[#131926] text-slate-700 dark:text-slate-200">
                          {u.role}
                        </span>
                        {!u.isActive && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700">
                            DEACTIVATED
                          </span>
                        )}
                        {u.totpEnabled && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                            2FA Enabled
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {u.role === 'admin'
                          ? 'Full Chamber & Server Administration'
                          : 'Remote Access: Create new drafts & copy existing documents; Existing chamber files strictly read-only'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setResetPwdTargetId(resetPwdTargetId === u.id ? null : u.id)}
                        className="px-2.5 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg"
                      >
                        Reset Password
                      </button>
                      {u.totpEnabled && (
                        <button
                          type="button"
                          onClick={() => void disableAdminUserTotp(u.id).then(loadAllAdminData)}
                          className="px-2.5 py-1 text-xs border border-amber-300 text-amber-800 rounded-lg"
                        >
                          Reset 2FA
                        </button>
                      )}
                      {u.id !== sessionState.currentUser?.id && (
                        <button
                          type="button"
                          onClick={() => void toggleAdminUserActive(u.id).then(loadAllAdminData)}
                          className="px-2.5 py-1 text-xs border border-slate-300 dark:border-[#232B3A] rounded-lg"
                        >
                          {u.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {resetPwdTargetId && (
                <form
                  onSubmit={handleResetUserPassword}
                  className="p-4 bg-slate-50 dark:bg-[#0B0E14] border-t border-slate-200 dark:border-[#1E2533] flex flex-wrap items-center gap-2"
                >
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={resetPwdValue}
                    onChange={(e) => setResetPwdValue(e.target.value)}
                    placeholder="Enter new password (min 8 chars)"
                    className="px-3 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg flex-1 min-w-[220px]"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
                  >
                    Save New Password
                  </button>
                  <button
                    type="button"
                    onClick={() => setResetPwdTargetId(null)}
                    className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>

            {/* Security Configuration */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-3 text-xs">
              <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                <span>Authentication, Lockout &amp; Session Expiration Policy</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Session Timeout (Minutes)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={10080}
                    defaultValue={serverStatus.config.sessionTtlMinutes}
                    onBlur={(e) =>
                      void handleServerAction('update_config', {
                        configPatch: { sessionTtlMinutes: Number(e.target.value) || 480 },
                      })
                    }
                    className="w-full px-3 py-1.5 font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Max Failed Attempts Before Lockout
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={20}
                    defaultValue={serverStatus.config.maxFailedLoginAttempts}
                    onBlur={(e) =>
                      void handleServerAction('update_config', {
                        configPatch: { maxFailedLoginAttempts: Number(e.target.value) || 5 },
                      })
                    }
                    className="w-full px-3 py-1.5 font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Account Lockout Duration (Minutes)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    defaultValue={serverStatus.config.lockoutMinutes}
                    onBlur={(e) =>
                      void handleServerAction('update_config', {
                        configPatch: { lockoutMinutes: Number(e.target.value) || 15 },
                      })
                    }
                    className="w-full px-3 py-1.5 font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={serverStatus.config.requireAuthOnLocalhost}
                  onChange={() =>
                    void handleServerAction('update_config', {
                      configPatch: {
                        requireAuthOnLocalhost: !serverStatus.config.requireAuthOnLocalhost,
                      },
                    })
                  }
                />
                <span>Require login even on Windows localhost</span>
              </label>
            </div>
          </div>
        )}

        {/* ==================== SUBTAB 4: REMOTE ACCESS (TAILSCALE) ==================== */}
        {activeSubTab === 'remote' && serverStatus && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#1E2533] bg-slate-50/50 dark:bg-[#0B0E14] space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[#0A1628] dark:text-slate-100 flex items-center gap-2">
                    <Globe className="w-4 h-4 text-[#B4882E] dark:text-[#D4AE5D]" />
                    <span>Optional Private Remote Access via Tailscale (Disabled by Default)</span>
                  </div>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                    Never exposes raw ports or SQLite directly to the public internet. Uses your encrypted Tailscale tailnet only when explicitly enabled.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={serverStatus.config.remoteAccessEnabled}
                    disabled={busy}
                    onChange={() =>
                      void handleServerAction('update_config', {
                        configPatch: {
                          remoteAccessEnabled: !serverStatus.config.remoteAccessEnabled,
                        },
                      })
                    }
                  />
                  <span>Enable Tailscale Remote Access</span>
                </label>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Tailscale Status on Host:</span>
                  <span
                    className={`font-semibold ${
                      serverStatus.tailscale.running
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {serverStatus.tailscale.installed
                      ? serverStatus.tailscale.running
                        ? 'Connected & Running'
                        : 'Installed (Not Connected)'
                      : 'Not Detected'}
                  </span>
                </div>
                {serverStatus.tailscale.ipv4 && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Tailscale IPv4:</span>
                    <span className="font-mono-tabular font-semibold">
                      {serverStatus.tailscale.ipv4}
                    </span>
                  </div>
                )}
                {serverStatus.tailscale.magicDnsName && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">MagicDNS Hostname:</span>
                    <span className="font-mono-tabular font-semibold">
                      {serverStatus.tailscale.magicDnsName}
                    </span>
                  </div>
                )}
                <div className="text-slate-500 pt-1">{serverStatus.tailscale.note}</div>
              </div>

              <div className="p-3 rounded-lg bg-slate-900 text-slate-200 font-mono-tabular text-[11px] space-y-1">
                <div className="text-slate-400">
                  Recommended Encrypted Tailscale HTTPS Proxy Command (on Windows Host):
                </div>
                <div>tailscale serve --bg http://127.0.0.1:{serverStatus.port}</div>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[240px]">
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Saved Tailscale HTTPS / MagicDNS URL (Optional Reference)
                  </label>
                  <input
                    type="text"
                    value={tailscaleUrlInput}
                    onChange={(e) => setTailscaleUrlInput(e.target.value)}
                    placeholder="https://chamber-pc.tailnet-name.ts.net"
                    className="w-full px-3 py-1.5 font-mono-tabular bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handleServerAction('update_config', {
                      configPatch: { tailscaleHttpsUrl: tailscaleUrlInput },
                    })
                  }
                  className="px-3 py-1.5 font-semibold bg-[#0A1628] dark:bg-[#C59B43] text-white dark:text-black rounded-lg"
                >
                  Save URL
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== SUBTAB 5: IMMUTABLE AUDIT LOGS ==================== */}
        {activeSubTab === 'logs' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Append-only administrator audit log (persisted in SQLite + JSONL under Chamber Draft/Audit Logs/). Non-admin users cannot read or delete these logs.
              </div>
              <select
                value={logCategoryFilter}
                onChange={(e) => setLogCategoryFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white dark:bg-[#0D1119] border border-slate-300 dark:border-[#232B3A] rounded-lg"
              >
                <option value="ALL">All Categories</option>
                <option value="Auth">Auth</option>
                <option value="Device">Device</option>
                <option value="Permission">Permission Violations</option>
                <option value="Draft">Drafts &amp; Duplications</option>
                <option value="Document">Documents</option>
                <option value="Server">Server &amp; Backups</option>
                <option value="Security">Security</option>
              </select>
            </div>

            <div className="max-h-96 overflow-y-auto rounded-xl border border-slate-200 dark:border-[#1E2533] divide-y divide-slate-100 dark:divide-[#161B26]">
              {serverLogs.map((entry) => (
                <div key={entry.id} className="px-4 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          entry.outcome === 'denied'
                            ? 'bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300'
                            : 'bg-slate-100 dark:bg-[#131926] text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {entry.category}
                      </span>
                      <span className="font-semibold text-[#0A1628] dark:text-slate-100 truncate">
                        {entry.action}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {new Date(entry.timestamp).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {entry.details}
                    {entry.actorUsername ? ` · User: @${entry.actorUsername}` : ''}
                    {entry.ipAddress ? ` · IP: ${entry.ipAddress}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
