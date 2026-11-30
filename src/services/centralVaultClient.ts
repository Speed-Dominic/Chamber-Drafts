import type {
  ActiveSessionInfo,
  AuditLogCategory,
  AuditLogEntry,
  AuthSessionState,
  CaseMatter,
  ChamberUser,
  DeviceInvitation,
  DraftVersionEntry,
  GeneratedDocument,
  KnowledgeNote,
  LegalDraft,
  MasterTemplate,
  MentionMemoFormat,
  MentionMemoRecord,
  ProceedingCategory,
  RegisteredDevice,
  SecuritySettings,
  ServerConfigState,
  ServerStatusSnapshot,
  UserRole,
} from '../types/legal';
import { getCurrentCsrfToken, setCurrentCsrfToken, setStoredGeminiApiKey } from './aiClient';
import type { VaultState } from './localVault';

async function apiRequest<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };
  const csrf = getCurrentCsrfToken();
  if (csrf && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers['X-CSRF-Token'] = csrf;
  }

  const resp = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  const text = await resp.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text || `Request failed (${resp.status})` };
  }

  if (!resp.ok) {
    const err = new Error(json?.error || `Request failed with status ${resp.status}`) as Error & {
      status?: number;
      payload?: any;
    };
    err.status = resp.status;
    err.payload = json;
    throw err;
  }
  return json as T;
}

// ==================== AUTH & DEVICE REGISTRATION ====================

export async function fetchSessionState(): Promise<AuthSessionState> {
  const data = await apiRequest<AuthSessionState>('/api/auth/session');
  if (data.csrfToken) {
    setCurrentCsrfToken(data.csrfToken);
  }
  return data;
}

export async function setupInitialAdmin(payload: {
  username: string;
  displayName: string;
  password: string;
}): Promise<{
  authenticated: boolean;
  user: ChamberUser;
  csrfToken: string;
}> {
  const res = await apiRequest<{
    authenticated: boolean;
    user: ChamberUser;
    csrfToken: string;
  }>('/api/auth/setup-admin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (res.csrfToken) setCurrentCsrfToken(res.csrfToken);
  return res;
}

export async function loginToChamber(payload: {
  username: string;
  password: string;
  totpCode?: string;
}): Promise<{
  authenticated: boolean;
  requiresTotp?: boolean;
  user?: ChamberUser;
  csrfToken?: string;
}> {
  const res = await apiRequest<{
    authenticated: boolean;
    requiresTotp?: boolean;
    user?: ChamberUser;
    csrfToken?: string;
  }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (res.csrfToken) setCurrentCsrfToken(res.csrfToken);
  return res;
}

export async function logoutFromChamber(): Promise<void> {
  await apiRequest('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
  setCurrentCsrfToken('');
}

export async function registerRemoteDevice(payload: {
  invitationCode: string;
  deviceName: string;
  deviceType?: string;
  requestedUsername?: string;
}): Promise<{
  registered: boolean;
  deviceId: string;
  deviceName: string;
  deviceType: string;
  browserInfo: string;
  approvalStatus: RegisteredDevice['approvalStatus'];
  registeredAt: string;
}> {
  return apiRequest('/api/devices/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function checkDeviceRegistrationStatus(): Promise<{
  registered: boolean;
  deviceId?: string;
  deviceName?: string;
  deviceType?: string;
  browserInfo?: string;
  approvalStatus: RegisteredDevice['approvalStatus'] | 'unregistered';
  assignedUsername?: string | null;
  registeredAt?: string;
}> {
  return apiRequest('/api/devices/registration-status');
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  await apiRequest('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export async function setupOwnTotp(): Promise<{ secret: string; otpauthUri: string }> {
  return apiRequest('/api/auth/totp-setup', { method: 'POST', body: JSON.stringify({}) });
}

export async function verifyOwnTotp(code: string): Promise<{ ok: boolean; totpEnabled: boolean }> {
  return apiRequest('/api/auth/totp-verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function disableOwnTotp(password: string): Promise<{ ok: boolean; totpEnabled: boolean }> {
  return apiRequest('/api/auth/totp-disable', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

// ==================== CENTRAL VAULT CRUD ====================

export async function fetchCentralBootstrap(): Promise<VaultState> {
  const data = await apiRequest<VaultState>('/api/vault/bootstrap');
  if (data.settings?.customGeminiApiKey) {
    setStoredGeminiApiKey(data.settings.customGeminiApiKey);
  }
  return data;
}

export async function importLocalVaultToServer(vault: Partial<VaultState>): Promise<{
  ok: boolean;
  importedCount: number;
}> {
  return apiRequest('/api/vault/import-local', {
    method: 'POST',
    body: JSON.stringify(vault),
  });
}

export async function saveCentralCase(matter: CaseMatter): Promise<CaseMatter> {
  const res = await apiRequest<{ caseMatter: CaseMatter }>('/api/cases', {
    method: 'POST',
    body: JSON.stringify(matter),
  });
  return res.caseMatter;
}

export async function deleteCentralCase(id: string): Promise<void> {
  await apiRequest(`/api/cases/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function saveCentralDraft(draft: LegalDraft): Promise<LegalDraft> {
  const res = await apiRequest<{ draft: LegalDraft }>('/api/drafts', {
    method: 'POST',
    body: JSON.stringify(draft),
  });
  return res.draft;
}

export async function deleteCentralDraft(id: string): Promise<void> {
  await apiRequest(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function copyDraftFromExisting(
  draftId: string,
  newTitle?: string
): Promise<LegalDraft> {
  const res = await apiRequest<{ draft: LegalDraft }>(
    `/api/drafts/${encodeURIComponent(draftId)}/copy`,
    {
      method: 'POST',
      body: JSON.stringify({ newTitle }),
    }
  );
  return res.draft;
}

export async function fetchDraftVersions(draftId: string): Promise<DraftVersionEntry[]> {
  const res = await apiRequest<{ versions: DraftVersionEntry[] }>(
    `/api/drafts/${encodeURIComponent(draftId)}/versions`
  );
  return res.versions;
}

export async function saveCentralDocument(doc: GeneratedDocument): Promise<GeneratedDocument> {
  const res = await apiRequest<{ document: GeneratedDocument }>('/api/documents', {
    method: 'POST',
    body: JSON.stringify(doc),
  });
  return res.document;
}

export async function deleteCentralDocument(id: string): Promise<void> {
  await apiRequest(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function copyDocumentAsNewDraft(docId: string): Promise<LegalDraft> {
  const res = await apiRequest<{ draft: LegalDraft }>(
    `/api/documents/${encodeURIComponent(docId)}/copy-draft`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
  return res.draft;
}

export async function recordDocumentAccess(
  docId: string,
  mode: 'view' | 'download'
): Promise<void> {
  await apiRequest(`/api/documents/${encodeURIComponent(docId)}/access`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
}

export async function saveCentralTemplate(tpl: MasterTemplate): Promise<MasterTemplate> {
  const res = await apiRequest<{ template: MasterTemplate }>('/api/templates', {
    method: 'POST',
    body: JSON.stringify(tpl),
  });
  return res.template;
}

export async function deleteCentralTemplate(id: string): Promise<void> {
  await apiRequest(`/api/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function saveCentralProceedings(proceedings: ProceedingCategory[]): Promise<void> {
  await apiRequest('/api/proceedings', {
    method: 'PUT',
    body: JSON.stringify({ proceedings }),
  });
}

export async function saveCentralKnowledge(note: KnowledgeNote): Promise<KnowledgeNote> {
  const res = await apiRequest<{ note: KnowledgeNote }>('/api/knowledge', {
    method: 'POST',
    body: JSON.stringify(note),
  });
  return res.note;
}

export async function saveCentralSettings(settings: SecuritySettings): Promise<SecuritySettings> {
  const res = await apiRequest<{ settings: SecuritySettings }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  });
  return res.settings;
}

export async function saveCentralMentionMemoFormat(format: MentionMemoFormat | null): Promise<void> {
  await apiRequest('/api/mention-memos/format', {
    method: 'PUT',
    body: JSON.stringify({ format }),
  });
}

export async function saveCentralMentionMemoRecord(
  record: MentionMemoRecord
): Promise<MentionMemoRecord> {
  const res = await apiRequest<{ record: MentionMemoRecord }>('/api/mention-memos', {
    method: 'POST',
    body: JSON.stringify(record),
  });
  return res.record;
}

export async function deleteCentralMentionMemoRecord(id: string): Promise<void> {
  await apiRequest(`/api/mention-memos/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function logCentralAudit(
  action: string,
  category: AuditLogCategory,
  details: string
): Promise<AuditLogEntry> {
  const res = await apiRequest<{ entry: AuditLogEntry }>('/api/audit-client', {
    method: 'POST',
    body: JSON.stringify({ action, category, details }),
  });
  return res.entry;
}

// ==================== ADMIN SERVER, DEVICES, USERS, SESSIONS & AUDIT ====================

export async function fetchAdminServerStatus(): Promise<{
  status: ServerStatusSnapshot;
  firewallCommand: string;
}> {
  return apiRequest('/api/admin/server-status');
}

export async function controlAdminServer(payload: {
  action:
    | 'enable_hosting'
    | 'disable_hosting'
    | 'start'
    | 'stop'
    | 'restart'
    | 'set_port'
    | 'update_config'
    | 'backup_now';
  port?: number;
  configPatch?: Partial<ServerConfigState>;
}): Promise<{
  status: ServerStatusSnapshot;
  firewallCommand: string;
  backup?: { fileName: string; filePath: string; sizeBytes: number };
}> {
  return apiRequest('/api/admin/server/control', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminDevicesAndInvitations(): Promise<{
  devices: RegisteredDevice[];
  invitations: DeviceInvitation[];
}> {
  return apiRequest('/api/admin/devices');
}

export async function createAdminInvitation(payload: {
  label: string;
  assignedUserId?: string | null;
  maxUses?: number;
  expiresInHours?: number;
}): Promise<{
  invitation: DeviceInvitation;
  rawInvitationCode: string;
}> {
  return apiRequest('/api/admin/invitations', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revokeAdminInvitation(id: string): Promise<void> {
  await apiRequest(`/api/admin/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function decideAdminDevice(
  id: string,
  decision: 'approve' | 'activate' | 'reject' | 'suspend' | 'revoke',
  options?: { assignedUserId?: string | null; notes?: string }
): Promise<RegisteredDevice> {
  const res = await apiRequest<{ device: RegisteredDevice }>(
    `/api/admin/devices/${encodeURIComponent(id)}/${decision}`,
    {
      method: 'POST',
      body: JSON.stringify(options || {}),
    }
  );
  return res.device;
}

export async function fetchAdminSessions(): Promise<ActiveSessionInfo[]> {
  const res = await apiRequest<{ sessions: ActiveSessionInfo[] }>('/api/admin/sessions');
  return res.sessions;
}

export async function terminateAdminSession(id: string): Promise<void> {
  await apiRequest(`/api/admin/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchAdminUsers(): Promise<ChamberUser[]> {
  const res = await apiRequest<{ users: ChamberUser[] }>('/api/admin/users');
  return res.users;
}

export async function createAdminUser(payload: {
  username: string;
  displayName: string;
  role: UserRole;
  password: string;
}): Promise<ChamberUser> {
  const res = await apiRequest<{ user: ChamberUser }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.user;
}

export async function resetAdminUserPassword(id: string, newPassword: string): Promise<void> {
  await apiRequest(`/api/admin/users/${encodeURIComponent(id)}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  });
}

export async function toggleAdminUserActive(id: string): Promise<boolean> {
  const res = await apiRequest<{ ok: boolean; isActive: boolean }>(
    `/api/admin/users/${encodeURIComponent(id)}/toggle-active`,
    { method: 'POST', body: JSON.stringify({}) }
  );
  return res.isActive;
}

export async function disableAdminUserTotp(id: string): Promise<void> {
  await apiRequest(`/api/admin/users/${encodeURIComponent(id)}/totp-disable`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function fetchAdminAuditLogs(
  limit = 300,
  category?: string
): Promise<AuditLogEntry[]> {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (category && category !== 'ALL') qs.set('category', category);
  const res = await apiRequest<{ auditLogs: AuditLogEntry[] }>(
    `/api/admin/audit-logs?${qs.toString()}`
  );
  return res.auditLogs;
}
