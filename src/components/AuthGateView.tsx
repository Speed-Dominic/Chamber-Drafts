import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  KeyRound,
  Laptop,
  Lock,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tablet,
  UserPlus,
} from 'lucide-react';
import { AuthSessionState } from '../types/legal';
import { AdvocateBandIcon } from './AdvocateBandIcon';
import {
  checkDeviceRegistrationStatus,
  loginToChamber,
  registerRemoteDevice,
  setupInitialAdmin,
} from '../services/centralVaultClient';

interface AuthGateViewProps {
  sessionState: AuthSessionState;
  onAuthenticated: () => Promise<void>;
}

function guessDefaultDeviceInfo(): { deviceName: string; deviceType: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/ipad/i.test(ua) || (/macintosh/i.test(ua) && /mobile/i.test(ua))) {
    return { deviceName: 'Chamber iPad', deviceType: 'iPad / Tablet' };
  }
  if (/iphone/i.test(ua)) {
    return { deviceName: 'Advocate iPhone', deviceType: 'iPhone' };
  }
  if (/android/i.test(ua)) {
    return {
      deviceName: /mobile/i.test(ua) ? 'Android Phone' : 'Android Tablet',
      deviceType: /mobile/i.test(ua) ? 'Android Phone' : 'Android Tablet',
    };
  }
  if (/macintosh|mac os/i.test(ua)) {
    return { deviceName: 'Chamber MacBook', deviceType: 'Mac' };
  }
  if (/windows/i.test(ua)) {
    return { deviceName: 'Chamber Windows Laptop', deviceType: 'Windows PC' };
  }
  return { deviceName: 'Authorized Chamber Browser', deviceType: 'Desktop Browser' };
}

export const AuthGateView: React.FC<AuthGateViewProps> = ({
  sessionState,
  onAuthenticated,
}) => {
  const defaultTab = sessionState.needsInitialAdminSetup
    ? 'setup_admin'
    : sessionState.deviceStatus === 'unregistered'
      ? 'register_device'
      : 'login';

  const [activeTab, setActiveTab] = useState<'login' | 'register_device' | 'setup_admin'>(
    defaultTab
  );

  // Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [requiresTotp, setRequiresTotp] = useState(false);

  // Device Registration state
  const guessed = guessDefaultDeviceInfo();
  const [invitationCode, setInvitationCode] = useState('');
  const [deviceName, setDeviceName] = useState(guessed.deviceName);
  const [deviceType, setDeviceType] = useState(guessed.deviceType);
  const [requestedUsername, setRequestedUsername] = useState('');
  const [regStatus, setRegStatus] = useState<{
    registered: boolean;
    deviceId?: string;
    deviceName?: string;
    approvalStatus: string;
    assignedUsername?: string | null;
  }>({
    registered: Boolean(sessionState.deviceStatus && sessionState.deviceStatus !== 'unregistered'),
    deviceId: sessionState.currentDevice?.id,
    deviceName: sessionState.currentDevice?.deviceName,
    approvalStatus: sessionState.deviceStatus || 'unregistered',
  });

  // Initial Admin Setup state
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminDisplayName, setAdminDisplayName] = useState('Chief Advocate');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    setRegStatus({
      registered: Boolean(sessionState.deviceStatus && sessionState.deviceStatus !== 'unregistered'),
      deviceId: sessionState.currentDevice?.id,
      deviceName: sessionState.currentDevice?.deviceName,
      approvalStatus: sessionState.deviceStatus || 'unregistered',
    });
  }, [sessionState.deviceStatus, sessionState.currentDevice]);

  const handleCheckApproval = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const status = await checkDeviceRegistrationStatus();
      setRegStatus(status);
      if (status.approvalStatus === 'approved') {
        setInfoMsg(
          `Device approved${status.assignedUsername ? ` for @${status.assignedUsername}` : ''}. Sign in with your Chamber account credentials.`
        );
        setActiveTab('login');
        if (status.assignedUsername && !username) {
          setUsername(status.assignedUsername);
        }
      } else if (status.approvalStatus === 'pending') {
        setInfoMsg('Device request is still waiting for Administrator approval on the host PC.');
      } else {
        setErrorMsg(`Device access status: ${status.approvalStatus}.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to check device status.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await loginToChamber({
        username: username.trim(),
        password,
        totpCode: requiresTotp ? totpCode.trim() : undefined,
      });
      if (res.requiresTotp && !res.authenticated) {
        setRequiresTotp(true);
        setInfoMsg('Enter the 6-digit Two-Factor Authentication code from your authenticator app.');
        return;
      }
      if (res.authenticated) {
        await onAuthenticated();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await registerRemoteDevice({
        invitationCode: invitationCode.trim(),
        deviceName: deviceName.trim(),
        deviceType,
        requestedUsername: requestedUsername.trim() || undefined,
      });
      setRegStatus({
        registered: true,
        deviceId: res.deviceId,
        deviceName: res.deviceName,
        approvalStatus: res.approvalStatus,
      });
      setInfoMsg(
        `Device registered (${res.deviceId}). Ask the Chamber Draft administrator on the Windows host PC to approve this device under Vault & Security → Network & Device Access.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Device registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSetupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adminPassword !== adminConfirm) {
      setErrorMsg('Administrator passwords do not match.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await setupInitialAdmin({
        username: adminUsername.trim(),
        displayName: adminDisplayName.trim(),
        password: adminPassword,
      });
      await onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to initialize administrator account.');
    } finally {
      setBusy(false);
    }
  };

  const DeviceIcon =
    /ipad|tablet/i.test(deviceType) ? Tablet : /phone/i.test(deviceType) ? Smartphone : Laptop;

  return (
    <div className="min-h-screen bg-[#0A1628] dark:bg-black flex items-center justify-center p-4 sm:p-6">
      <div className="bg-white dark:bg-[#07090D] border border-slate-200 dark:border-[#1E2533] rounded-2xl max-w-lg w-full p-6 sm:p-8 space-y-5 shadow-2xl">
        <div className="flex items-center gap-3 pb-4 border-b border-slate-100 dark:border-[#1A202C]">
          <AdvocateBandIcon className="w-10 h-10 shrink-0" />
          <div className="min-w-0 flex-1">
            <h1 className="font-serif-legal text-xl font-bold text-[#0A1628] dark:text-slate-100 tracking-wide">
              CHAMBER DRAFT
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-[#B4882E] dark:text-[#D4AE5D] shrink-0" />
              <span>Centralized Multi-Device Chamber Portal · Authorized Access Only</span>
            </p>
          </div>
        </div>

        {/* Device Authorization Status Banner */}
        <div
          className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            regStatus.approvalStatus === 'approved'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
              : regStatus.approvalStatus === 'pending'
                ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
                : 'bg-slate-50 dark:bg-[#0D1119] border-slate-200 dark:border-[#232B3A] text-slate-700 dark:text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {regStatus.approvalStatus === 'approved' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : regStatus.approvalStatus === 'pending' ? (
              <Clock className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <ShieldCheck className="w-4 h-4 shrink-0 text-slate-500" />
            )}
            <div className="min-w-0">
              <div className="font-semibold truncate">
                Device Status:{' '}
                <span className="uppercase">{regStatus.approvalStatus}</span>
                {regStatus.deviceName ? ` (${regStatus.deviceName})` : ''}
              </div>
              {regStatus.deviceId && (
                <div className="text-[11px] font-mono-tabular opacity-80 truncate">
                  ID: {regStatus.deviceId}
                </div>
              )}
            </div>
          </div>

          {regStatus.registered && regStatus.approvalStatus !== 'approved' && (
            <button
              type="button"
              onClick={handleCheckApproval}
              disabled={busy}
              className="px-2.5 py-1 rounded border border-current/25 text-[11px] font-medium flex items-center gap-1 shrink-0 hover:bg-black/5 dark:hover:bg-white/5"
            >
              <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
              Check
            </button>
          )}
        </div>

        {/* Portal Mode Tabs */}
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0D1119] rounded-lg border border-slate-200 dark:border-[#1E2533]">
          <button
            type="button"
            onClick={() => {
              setActiveTab('login');
              setErrorMsg(null);
            }}
            className={`flex-1 py-1.5 px-2.5 text-xs font-medium rounded-md transition-colors ${
              activeTab === 'login'
                ? 'bg-white dark:bg-[#161D2B] text-[#0A1628] dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            User Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('register_device');
              setErrorMsg(null);
            }}
            className={`flex-1 py-1.5 px-2.5 text-xs font-medium rounded-md transition-colors ${
              activeTab === 'register_device'
                ? 'bg-white dark:bg-[#161D2B] text-[#0A1628] dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Register Device
          </button>
          {sessionState.needsInitialAdminSetup && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('setup_admin');
                setErrorMsg(null);
              }}
              className={`flex-1 py-1.5 px-2.5 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'setup_admin'
                  ? 'bg-white dark:bg-[#161D2B] text-[#0A1628] dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Admin Setup
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {infoMsg && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/60 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{infoMsg}</span>
          </div>
        )}

        {/* TAB 1: LOGIN */}
        {activeTab === 'login' && (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Username
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter your Chamber username"
                className="w-full px-3 py-2.5 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your Chamber password"
                className="w-full px-3 py-2.5 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg focus:outline-none focus:border-[#0A1628] dark:focus:border-[#C59B43]"
              />
            </div>

            {requiresTotp && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  2FA Authenticator Code (6 digits)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2.5 text-sm font-mono-tabular tracking-widest bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              {busy ? 'Verifying Credentials...' : 'Sign In to Chamber Draft'}
            </button>

            {regStatus.approvalStatus === 'unregistered' && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                New iPad or laptop? Switch to{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('register_device')}
                  className="font-semibold text-[#9A7020] dark:text-[#D4AE5D] hover:underline"
                >
                  Register Device
                </button>{' '}
                using an invitation code issued by your administrator.
              </p>
            )}
          </form>
        )}

        {/* TAB 2: REGISTER DEVICE */}
        {activeTab === 'register_device' && (
          <form onSubmit={handleRegisterDevice} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Administrator Invitation Code
              </label>
              <input
                type="text"
                required
                value={invitationCode}
                onChange={(e) => setInvitationCode(e.target.value.toUpperCase())}
                placeholder="CHMB-XXXX-XXXX-XXXX"
                className="w-full px-3 py-2 text-sm font-mono-tabular uppercase bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Device Name
                </label>
                <div className="relative">
                  <DeviceIcon className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="e.g., Junior Advocate iPad"
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Device Type
                </label>
                <select
                  value={deviceType}
                  onChange={(e) => setDeviceType(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                >
                  <option value="iPad / Tablet">iPad / Tablet</option>
                  <option value="Windows PC">Windows Laptop / PC</option>
                  <option value="Mac">MacBook / iMac</option>
                  <option value="iPhone">iPhone</option>
                  <option value="Android Tablet">Android Tablet</option>
                  <option value="Android Phone">Android Phone</option>
                  <option value="Desktop Browser">Desktop Browser</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Requested Chamber Username (Optional)
              </label>
              <input
                type="text"
                value={requestedUsername}
                onChange={(e) => setRequestedUsername(e.target.value)}
                placeholder="e.g., associate1"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 bg-[#B4882E] dark:bg-[#C59B43] hover:bg-[#9C7322] dark:hover:bg-[#D4AE5D] text-white dark:text-black text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              {busy ? 'Submitting Request...' : 'Request Device Authorization'}
            </button>
          </form>
        )}

        {/* TAB 3: INITIAL ADMIN SETUP */}
        {activeTab === 'setup_admin' && sessionState.needsInitialAdminSetup && (
          <form onSubmit={handleSetupAdmin} className="space-y-3.5">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0D1119] border border-slate-200 dark:border-[#1E2533] text-xs text-slate-600 dark:text-slate-400">
              Create the primary Administrator account for this Windows Chamber server. Passwords are hashed locally with <strong>Argon2id</strong>.
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Admin Username
                </label>
                <input
                  type="text"
                  required
                  value={adminUsername}
                  onChange={(e) => setAdminUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Advocate Display Name
                </label>
                <input
                  type="text"
                  required
                  value={adminDisplayName}
                  onChange={(e) => setAdminDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Password (min 8 chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={adminConfirm}
                  onChange={(e) => setAdminConfirm(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#0D1119] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-[#232B3A] rounded-lg"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 bg-[#0A1628] dark:bg-[#C59B43] hover:bg-[#132644] dark:hover:bg-[#D4AE5D] text-white dark:text-black text-sm font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors"
            >
              <UserPlus className="w-4 h-4" />
              Initialize Chamber Administrator &amp; Sign In
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
