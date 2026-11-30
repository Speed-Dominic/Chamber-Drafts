import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import type {
  ActiveSessionInfo,
  AuditLogCategory,
  AuditLogEntry,
  CaseMatter,
  ChamberUser,
  DeviceApprovalStatus,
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
  UserRole,
} from '../src/types/legal';
import {
  DEFAULT_SECURITY_SETTINGS,
  INITIAL_PROCEEDING_CATEGORIES,
  SAMPLE_CASES,
  SAMPLE_KNOWLEDGE_NOTES,
} from '../src/data/seedData';
import type { ChamberStorageManager } from './storage.ts';

export const MENTION_MEMO_FORMAT_STORE_ID = 'mention-memo-constant-format';

/**
 * Standard ANSI/PostgreSQL-compatible DDL reference for future PostgreSQL migration.
 * All queries in ChamberDatabase use parameterized placeholders and explicit ISO-8601 timestamps.
 */
export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'advocate', 'clerk')),
  password_hash TEXT NOT NULL,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_invitations (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  code_hint TEXT NOT NULL,
  label TEXT NOT NULL,
  assigned_user_id TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL,
  browser_info TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  registration_token_hash TEXT NOT NULL,
  invitation_id TEXT,
  requested_username TEXT,
  assigned_user_id TEXT,
  approval_status TEXT NOT NULL CHECK (approval_status IN ('pending', 'approved', 'rejected', 'suspended', 'revoked')),
  is_local_host INTEGER NOT NULL DEFAULT 0,
  registered_at TEXT NOT NULL,
  approved_at TEXT,
  approved_by TEXT,
  last_login_at TEXT,
  last_seen_at TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions(device_id);

CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  proceeding_name TEXT NOT NULL,
  court TEXT NOT NULL,
  case_number TEXT,
  status TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'existing',
  is_protected_existing INTEGER NOT NULL DEFAULT 1,
  owner_user_id TEXT,
  owner_username TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL,
  matter_title TEXT NOT NULL,
  proceeding_name TEXT NOT NULL,
  court TEXT NOT NULL,
  language TEXT NOT NULL,
  approval_status TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'existing',
  is_protected_existing INTEGER NOT NULL DEFAULT 1,
  owner_user_id TEXT,
  owner_username TEXT,
  copied_from_draft_id TEXT,
  storage_folder TEXT NOT NULL DEFAULT 'Existing Documents',
  file_disk_path TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drafts_matter ON drafts(matter_id);
CREATE INDEX IF NOT EXISTS idx_drafts_owner ON drafts(owner_user_id);

CREATE TABLE IF NOT EXISTS draft_versions (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  edited_by_user_id TEXT NOT NULL,
  edited_by_username TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_draft_versions_draft ON draft_versions(draft_id);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL,
  matter_title TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  format TEXT NOT NULL,
  approval_status TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'existing',
  is_protected_existing INTEGER NOT NULL DEFAULT 1,
  owner_user_id TEXT,
  owner_username TEXT,
  file_size_bytes INTEGER NOT NULL,
  disk_rel_path TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  proceeding_type_id TEXT,
  court TEXT NOT NULL,
  language TEXT NOT NULL,
  is_approved_master INTEGER NOT NULL DEFAULT 1,
  owner_user_id TEXT,
  disk_rel_path TEXT,
  data_json TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proceedings (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mention_memos (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('format', 'record')),
  owner_user_id TEXT,
  is_protected_existing INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  action TEXT NOT NULL,
  category TEXT NOT NULL,
  actor_user_id TEXT,
  actor_username TEXT,
  device_id TEXT,
  ip_address TEXT,
  resource_type TEXT,
  resource_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'success',
  details TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp DESC);
`;

export interface StoredUserRecord extends ChamberUser {
  passwordHash: string;
  totpSecret?: string | null;
}

export interface StoredDeviceRecord extends RegisteredDevice {
  registrationTokenHash: string;
  userAgent: string;
  invitationId?: string | null;
}

export interface StoredInvitationRecord extends DeviceInvitation {
  codeHash: string;
}

export interface StoredSessionRecord {
  id: string;
  tokenHash: string;
  csrfToken: string;
  userId: string;
  deviceId: string;
  ipAddress: string;
  userAgent: string;
  expiresAt: string;
  lastActivityAt: string;
  revokedAt?: string | null;
  createdAt: string;
}

export interface DraftDbRowMeta {
  id: string;
  origin: 'existing' | 'new' | 'copied';
  isProtectedExisting: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  copiedFromDraftId?: string;
  storageFolder: string;
  fileDiskPath?: string;
  draft: LegalDraft;
}

export interface DocumentDbRowMeta {
  id: string;
  origin: 'existing' | 'new' | 'copied';
  isProtectedExisting: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  diskRelPath?: string;
  doc: GeneratedDocument;
}

export interface CaseDbRowMeta {
  id: string;
  origin: 'existing' | 'new_remote' | 'copied';
  isProtectedExisting: boolean;
  ownerUserId?: string;
  ownerUsername?: string;
  matter: CaseMatter;
}

export class ChamberDatabase {
  readonly db: DatabaseSync;
  readonly storage: ChamberStorageManager;

  constructor(storage: ChamberStorageManager) {
    this.storage = storage;
    this.db = new DatabaseSync(storage.paths.databaseFile);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA_DDL);
    this.seedDefaultsIfEmpty();
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore if already closed
    }
  }

  private seedDefaultsIfEmpty(): void {
    const procCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM proceedings').get() as {
      cnt: number;
    };
    const settingsRow = this.db.prepare('SELECT id FROM settings WHERE id = ?').get('chamber-settings');

    if (procCount.cnt === 0 && !settingsRow) {
      const now = new Date().toISOString();
      const insertProc = this.db.prepare(
        'INSERT INTO proceedings (id, name, sort_order, data_json) VALUES (?, ?, ?, ?)'
      );
      INITIAL_PROCEEDING_CATEGORIES.forEach((cat, idx) => {
        insertProc.run(cat.id, cat.name, idx, JSON.stringify(cat));
      });

      const insertCase = this.db.prepare(
        `INSERT INTO cases (id, title, proceeding_name, court, case_number, status, origin, is_protected_existing, owner_user_id, owner_username, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'existing', 1, NULL, 'Chamber', ?, ?, ?)`
      );
      for (const matter of SAMPLE_CASES) {
        insertCase.run(
          matter.id,
          matter.title,
          matter.proceedingName,
          matter.court,
          matter.caseNumber || '',
          matter.status,
          JSON.stringify({ ...matter, origin: 'existing', isProtectedExisting: true }),
          matter.createdAt || now,
          matter.updatedAt || now
        );
      }

      const insertKnowledge = this.db.prepare(
        'INSERT INTO knowledge (id, title, type, data_json, updated_at) VALUES (?, ?, ?, ?, ?)'
      );
      for (const note of SAMPLE_KNOWLEDGE_NOTES) {
        insertKnowledge.run(note.id, note.title, note.type, JSON.stringify(note), note.updatedAt || now);
      }

      this.db
        .prepare('INSERT INTO settings (id, data_json, updated_at) VALUES (?, ?, ?)')
        .run('chamber-settings', JSON.stringify(DEFAULT_SECURITY_SETTINGS), now);

      this.appendAudit({
        action: 'Central Chamber Database Initialized',
        category: 'Server',
        details: 'SQLite central database and Chamber Draft storage folders initialized.',
        outcome: 'success',
      });
    }
  }

  // ==================== AUDIT LOGS (APPEND-ONLY) ====================
  appendAudit(input: {
    action: string;
    category: AuditLogCategory;
    details: string;
    actorUserId?: string;
    actorUsername?: string;
    deviceId?: string;
    ipAddress?: string;
    resourceType?: string;
    resourceId?: string;
    outcome?: 'success' | 'denied' | 'error';
  }): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      timestamp: new Date().toISOString(),
      action: input.action,
      category: input.category,
      details: input.details,
      actorUserId: input.actorUserId,
      actorUsername: input.actorUsername,
      deviceId: input.deviceId,
      ipAddress: input.ipAddress,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      outcome: input.outcome || 'success',
    };
    this.db
      .prepare(
        `INSERT INTO audit_logs
         (id, timestamp, action, category, actor_user_id, actor_username, device_id, ip_address, resource_type, resource_id, outcome, details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.timestamp,
        entry.action,
        entry.category,
        entry.actorUserId || null,
        entry.actorUsername || null,
        entry.deviceId || null,
        entry.ipAddress || null,
        entry.resourceType || null,
        entry.resourceId || null,
        entry.outcome || 'success',
        entry.details
      );
    this.storage.appendAuditLine(entry);
    return entry;
  }

  listAuditLogs(limit = 250, category?: string): AuditLogEntry[] {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    const rows = category
      ? (this.db
          .prepare('SELECT * FROM audit_logs WHERE category = ? ORDER BY timestamp DESC LIMIT ?')
          .all(category, safeLimit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?')
          .all(safeLimit) as Array<Record<string, unknown>>);

    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp),
      action: String(r.action),
      category: String(r.category) as AuditLogCategory,
      details: String(r.details),
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : undefined,
      actorUsername: r.actor_username ? String(r.actor_username) : undefined,
      deviceId: r.device_id ? String(r.device_id) : undefined,
      ipAddress: r.ip_address ? String(r.ip_address) : undefined,
      resourceType: r.resource_type ? String(r.resource_type) : undefined,
      resourceId: r.resource_id ? String(r.resource_id) : undefined,
      outcome: (r.outcome ? String(r.outcome) : 'success') as 'success' | 'denied' | 'error',
    }));
  }

  // ==================== USERS ====================
  private mapUserRow(r: Record<string, unknown>): StoredUserRecord {
    return {
      id: String(r.id),
      username: String(r.username),
      displayName: String(r.display_name),
      role: String(r.role) as UserRole,
      passwordHash: String(r.password_hash),
      totpSecret: r.totp_secret ? String(r.totp_secret) : null,
      totpEnabled: Boolean(r.totp_enabled),
      isActive: Boolean(r.is_active),
      failedAttempts: Number(r.failed_attempts || 0),
      lockedUntil: r.locked_until ? String(r.locked_until) : null,
      lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  toPublicUser(u: StoredUserRecord): ChamberUser {
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      totpEnabled: u.totpEnabled,
      isActive: u.isActive,
      failedAttempts: u.failedAttempts,
      lockedUntil: u.lockedUntil,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  }

  countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1")
      .get() as { cnt: number };
    return Number(row.cnt || 0);
  }

  listUsers(): ChamberUser[] {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toPublicUser(this.mapUserRow(r)));
  }

  getUserById(id: string): StoredUserRecord | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  getUserByUsername(username: string): StoredUserRecord | null {
    const normalized = username.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT * FROM users WHERE LOWER(username) = ?')
      .get(normalized) as Record<string, unknown> | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  createUser(input: {
    id?: string;
    username: string;
    displayName: string;
    role: UserRole;
    passwordHash: string;
  }): ChamberUser {
    const now = new Date().toISOString();
    const id = input.id || `usr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const cleanUsername = input.username.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, role, password_hash, totp_enabled, is_active, failed_attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 1, 0, ?, ?)`
      )
      .run(id, cleanUsername, input.displayName.trim(), input.role, input.passwordHash, now, now);
    return this.toPublicUser(this.getUserById(id)!);
  }

  updateUserPassword(userId: string, newPasswordHash: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
      )
      .run(newPasswordHash, now, userId);
  }

  updateUserLoginFailure(userId: string, failedAttempts: number, lockedUntil: string | null): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?')
      .run(failedAttempts, lockedUntil, now, userId);
  }

  updateUserLoginSuccess(userId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?'
      )
      .run(now, now, userId);
  }

  setUserActive(userId: string, isActive: boolean): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?')
      .run(isActive ? 1 : 0, now, userId);
    if (!isActive) {
      this.revokeSessionsByUser(userId);
    }
  }

  setUserTotp(userId: string, secret: string | null, enabled: boolean): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE users SET totp_secret = ?, totp_enabled = ?, updated_at = ? WHERE id = ?')
      .run(secret, enabled ? 1 : 0, now, userId);
  }

  // ==================== INVITATIONS ====================
  createInvitation(input: {
    codeHash: string;
    codeHint: string;
    label: string;
    assignedUserId?: string | null;
    maxUses: number;
    expiresAt: string;
    createdBy: string;
  }): DeviceInvitation {
    const now = new Date().toISOString();
    const id = `inv-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO device_invitations
         (id, code_hash, code_hint, label, assigned_user_id, max_uses, uses_count, expires_at, is_revoked, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.codeHash,
        input.codeHint,
        input.label,
        input.assignedUserId || null,
        input.maxUses,
        input.expiresAt,
        input.createdBy,
        now
      );
    return this.getInvitationById(id)!;
  }

  getInvitationById(id: string): StoredInvitationRecord | null {
    const r = this.db.prepare('SELECT * FROM device_invitations WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      codeHash: String(r.code_hash),
      codeHint: String(r.code_hint),
      label: String(r.label),
      assignedUserId: r.assigned_user_id ? String(r.assigned_user_id) : null,
      maxUses: Number(r.max_uses),
      usesCount: Number(r.uses_count),
      expiresAt: String(r.expires_at),
      isRevoked: Boolean(r.is_revoked),
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
    };
  }

  findInvitationByCodeHash(codeHash: string): StoredInvitationRecord | null {
    const r = this.db
      .prepare('SELECT * FROM device_invitations WHERE code_hash = ?')
      .get(codeHash) as Record<string, unknown> | undefined;
    return r ? this.getInvitationById(String(r.id)) : null;
  }

  incrementInvitationUse(id: string): void {
    this.db
      .prepare('UPDATE device_invitations SET uses_count = uses_count + 1 WHERE id = ?')
      .run(id);
  }

  revokeInvitation(id: string): void {
    this.db.prepare('UPDATE device_invitations SET is_revoked = 1 WHERE id = ?').run(id);
  }

  listInvitations(): DeviceInvitation[] {
    const rows = this.db
      .prepare('SELECT * FROM device_invitations ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      codeHint: String(r.code_hint),
      label: String(r.label),
      assignedUserId: r.assigned_user_id ? String(r.assigned_user_id) : null,
      maxUses: Number(r.max_uses),
      usesCount: Number(r.uses_count),
      expiresAt: String(r.expires_at),
      isRevoked: Boolean(r.is_revoked),
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
    }));
  }

  // ==================== DEVICES ====================
  private mapDeviceRow(r: Record<string, unknown>): StoredDeviceRecord {
    return {
      id: String(r.id),
      deviceName: String(r.device_name),
      deviceType: String(r.device_type),
      browserInfo: String(r.browser_info),
      ipAddress: String(r.ip_address),
      userAgent: String(r.user_agent),
      registrationTokenHash: String(r.registration_token_hash),
      invitationId: r.invitation_id ? String(r.invitation_id) : null,
      requestedUsername: r.requested_username ? String(r.requested_username) : null,
      assignedUserId: r.assigned_user_id ? String(r.assigned_user_id) : null,
      assignedUsername: r.assigned_username ? String(r.assigned_username) : null,
      assignedDisplayName: r.assigned_display_name ? String(r.assigned_display_name) : null,
      approvalStatus: String(r.approval_status) as DeviceApprovalStatus,
      isLocalHost: Boolean(r.is_local_host),
      registeredAt: String(r.registered_at),
      approvedAt: r.approved_at ? String(r.approved_at) : null,
      approvedBy: r.approved_by ? String(r.approved_by) : null,
      lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
      lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
      notes: r.notes ? String(r.notes) : null,
    };
  }

  registerDevice(input: {
    id?: string;
    deviceName: string;
    deviceType: string;
    browserInfo: string;
    userAgent: string;
    ipAddress: string;
    registrationTokenHash: string;
    invitationId?: string | null;
    requestedUsername?: string | null;
    assignedUserId?: string | null;
    approvalStatus: DeviceApprovalStatus;
    isLocalHost?: boolean;
    approvedBy?: string | null;
  }): StoredDeviceRecord {
    const now = new Date().toISOString();
    const id = input.id || `dev-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const approvedAt = input.approvalStatus === 'approved' ? now : null;
    this.db
      .prepare(
        `INSERT INTO devices
         (id, device_name, device_type, browser_info, user_agent, ip_address, registration_token_hash, invitation_id, requested_username, assigned_user_id, approval_status, is_local_host, registered_at, approved_at, approved_by, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.deviceName,
        input.deviceType,
        input.browserInfo,
        input.userAgent,
        input.ipAddress,
        input.registrationTokenHash,
        input.invitationId || null,
        input.requestedUsername || null,
        input.assignedUserId || null,
        input.approvalStatus,
        input.isLocalHost ? 1 : 0,
        now,
        approvedAt,
        input.approvedBy || null,
        now
      );
    return this.getDeviceById(id)!;
  }

  getDeviceById(id: string): StoredDeviceRecord | null {
    const row = this.db
      .prepare(
        `SELECT d.*, u.username AS assigned_username, u.display_name AS assigned_display_name
         FROM devices d
         LEFT JOIN users u ON u.id = d.assigned_user_id
         WHERE d.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapDeviceRow(row) : null;
  }

  getDeviceByTokenHash(tokenHash: string): StoredDeviceRecord | null {
    const row = this.db
      .prepare(
        `SELECT d.*, u.username AS assigned_username, u.display_name AS assigned_display_name
         FROM devices d
         LEFT JOIN users u ON u.id = d.assigned_user_id
         WHERE d.registration_token_hash = ?`
      )
      .get(tokenHash) as Record<string, unknown> | undefined;
    return row ? this.mapDeviceRow(row) : null;
  }

  listDevices(): RegisteredDevice[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, u.username AS assigned_username, u.display_name AS assigned_display_name
         FROM devices d
         LEFT JOIN users u ON u.id = d.assigned_user_id
         ORDER BY d.registered_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const mapped = this.mapDeviceRow(r);
      const { registrationTokenHash: _secret, userAgent: _ua, invitationId: _inv, ...pub } = mapped;
      return pub;
    });
  }

  updateDeviceStatus(
    deviceId: string,
    status: DeviceApprovalStatus,
    opts?: { assignedUserId?: string | null; approvedBy?: string | null; notes?: string | null }
  ): RegisteredDevice | null {
    const existing = this.getDeviceById(deviceId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const assignedUserId =
      opts?.assignedUserId !== undefined ? opts.assignedUserId : existing.assignedUserId;
    const approvedAt = status === 'approved' ? existing.approvedAt || now : existing.approvedAt;
    const approvedBy =
      status === 'approved' ? opts?.approvedBy || existing.approvedBy : existing.approvedBy;

    this.db
      .prepare(
        `UPDATE devices
         SET approval_status = ?, assigned_user_id = ?, approved_at = ?, approved_by = ?, notes = COALESCE(?, notes)
         WHERE id = ?`
      )
      .run(status, assignedUserId || null, approvedAt || null, approvedBy || null, opts?.notes ?? null, deviceId);

    if (status === 'revoked' || status === 'suspended' || status === 'rejected') {
      this.revokeSessionsByDevice(deviceId);
    }

    const updated = this.getDeviceById(deviceId);
    if (!updated) return null;
    const { registrationTokenHash: _s, userAgent: _ua, invitationId: _inv, ...pub } = updated;
    return pub;
  }

  touchDeviceLogin(deviceId: string, ipAddress: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE devices SET last_login_at = ?, last_seen_at = ?, ip_address = ? WHERE id = ?')
      .run(now, now, ipAddress, deviceId);
  }

  touchDeviceSeen(deviceId: string, ipAddress: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE devices SET last_seen_at = ?, ip_address = ? WHERE id = ?')
      .run(now, ipAddress, deviceId);
  }

  // ==================== SESSIONS ====================
  createSession(input: {
    tokenHash: string;
    csrfToken: string;
    userId: string;
    deviceId: string;
    ipAddress: string;
    userAgent: string;
    expiresAt: string;
  }): StoredSessionRecord {
    const now = new Date().toISOString();
    const id = `sess-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO sessions
         (id, token_hash, csrf_token, user_id, device_id, ip_address, user_agent, expires_at, last_activity_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.tokenHash,
        input.csrfToken,
        input.userId,
        input.deviceId,
        input.ipAddress,
        input.userAgent,
        input.expiresAt,
        now,
        now
      );
    return this.getSessionByTokenHash(input.tokenHash)!;
  }

  getSessionByTokenHash(tokenHash: string): StoredSessionRecord | null {
    const r = this.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tokenHash: String(r.token_hash),
      csrfToken: String(r.csrf_token),
      userId: String(r.user_id),
      deviceId: String(r.device_id),
      ipAddress: String(r.ip_address),
      userAgent: String(r.user_agent),
      expiresAt: String(r.expires_at),
      lastActivityAt: String(r.last_activity_at),
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      createdAt: String(r.created_at),
    };
  }

  touchSessionActivity(sessionId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?').run(now, sessionId);
  }

  revokeSessionById(sessionId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, sessionId);
  }

  revokeSessionsByDevice(deviceId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
      .run(now, deviceId);
  }

  revokeSessionsByUser(userId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(now, userId);
  }

  listActiveSessions(currentSessionId?: string): ActiveSessionInfo[] {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT s.*, u.username, u.display_name, u.role, d.device_name, d.device_type
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN devices d ON d.id = s.device_id
         WHERE s.revoked_at IS NULL AND s.expires_at > ? AND d.approval_status = 'approved' AND u.is_active = 1
         ORDER BY s.last_activity_at DESC`
      )
      .all(now) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      username: String(r.username),
      displayName: String(r.display_name),
      role: String(r.role) as UserRole,
      deviceId: String(r.device_id),
      deviceName: String(r.device_name),
      deviceType: String(r.device_type),
      ipAddress: String(r.ip_address),
      expiresAt: String(r.expires_at),
      lastActivityAt: String(r.last_activity_at),
      createdAt: String(r.created_at),
      isCurrent: currentSessionId ? String(r.id) === currentSessionId : false,
    }));
  }

  // ==================== CASES ====================
  listCases(): CaseDbRowMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM cases ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const matter = JSON.parse(String(r.data_json)) as CaseMatter;
      return {
        id: String(r.id),
        origin: String(r.origin) as 'existing' | 'new_remote' | 'copied',
        isProtectedExisting: Boolean(r.is_protected_existing),
        ownerUserId: r.owner_user_id ? String(r.owner_user_id) : undefined,
        ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
        matter: {
          ...matter,
          origin: String(r.origin) as 'existing' | 'new_remote' | 'copied',
          isProtectedExisting: Boolean(r.is_protected_existing),
          ownerUserId: r.owner_user_id ? String(r.owner_user_id) : undefined,
          ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
        },
      };
    });
  }

  getCaseMeta(id: string): CaseDbRowMeta | null {
    const r = this.db.prepare('SELECT * FROM cases WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    const matter = JSON.parse(String(r.data_json)) as CaseMatter;
    return {
      id: String(r.id),
      origin: String(r.origin) as 'existing' | 'new_remote' | 'copied',
      isProtectedExisting: Boolean(r.is_protected_existing),
      ownerUserId: r.owner_user_id ? String(r.owner_user_id) : undefined,
      ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
      matter: {
        ...matter,
        origin: String(r.origin) as 'existing' | 'new_remote' | 'copied',
        isProtectedExisting: Boolean(r.is_protected_existing),
        ownerUserId: r.owner_user_id ? String(r.owner_user_id) : undefined,
        ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
      },
    };
  }

  upsertCase(input: {
    matter: CaseMatter;
    origin: 'existing' | 'new_remote' | 'copied';
    isProtectedExisting: boolean;
    ownerUserId?: string;
    ownerUsername?: string;
  }): CaseDbRowMeta {
    const now = new Date().toISOString();
    const matter: CaseMatter = {
      ...input.matter,
      origin: input.origin,
      isProtectedExisting: input.isProtectedExisting,
      ownerUserId: input.ownerUserId,
      ownerUsername: input.ownerUsername,
      createdAt: input.matter.createdAt || now,
      updatedAt: input.matter.updatedAt || now,
    };
    this.db
      .prepare(
        `INSERT INTO cases
         (id, title, proceeding_name, court, case_number, status, origin, is_protected_existing, owner_user_id, owner_username, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           proceeding_name = excluded.proceeding_name,
           court = excluded.court,
           case_number = excluded.case_number,
           status = excluded.status,
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`
      )
      .run(
        matter.id,
        matter.title || 'Untitled Matter',
        matter.proceedingName || 'General Proceeding',
        matter.court || 'High Court of Madhya Pradesh at Jabalpur',
        matter.caseNumber || '',
        matter.status || 'Active',
        input.origin,
        input.isProtectedExisting ? 1 : 0,
        input.ownerUserId || null,
        input.ownerUsername || null,
        JSON.stringify(matter),
        matter.createdAt || now,
        matter.updatedAt || now
      );
    return this.getCaseMeta(matter.id)!;
  }

  deleteCase(id: string): void {
    this.db.prepare('DELETE FROM cases WHERE id = ?').run(id);
  }

  // ==================== DRAFTS & VERSION HISTORY ====================
  listDrafts(): DraftDbRowMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM drafts ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDraftRow(r));
  }

  private mapDraftRow(r: Record<string, unknown>): DraftDbRowMeta {
    const parsed = JSON.parse(String(r.data_json)) as LegalDraft;
    const origin = String(r.origin) as 'existing' | 'new' | 'copied';
    const isProtectedExisting = Boolean(r.is_protected_existing);
    const ownerUserId = r.owner_user_id ? String(r.owner_user_id) : undefined;
    const ownerUsername = r.owner_username ? String(r.owner_username) : undefined;
    const copiedFromDraftId = r.copied_from_draft_id ? String(r.copied_from_draft_id) : undefined;
    const storageFolder = String(r.storage_folder || 'Existing Documents');
    return {
      id: String(r.id),
      origin,
      isProtectedExisting,
      ownerUserId,
      ownerUsername,
      copiedFromDraftId,
      storageFolder,
      fileDiskPath: r.file_disk_path ? String(r.file_disk_path) : undefined,
      draft: {
        ...parsed,
        origin,
        isProtectedExisting,
        ownerUserId,
        ownerUsername,
        copiedFromDraftId,
        storageFolder,
      },
    };
  }

  getDraftMeta(id: string): DraftDbRowMeta | null {
    const r = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapDraftRow(r) : null;
  }

  upsertDraft(input: {
    draft: LegalDraft;
    origin: 'existing' | 'new' | 'copied';
    isProtectedExisting: boolean;
    ownerUserId?: string;
    ownerUsername?: string;
    copiedFromDraftId?: string;
    storageFolder: 'Existing Documents' | 'New Drafts' | 'User Documents';
    editedByUserId: string;
    editedByUsername: string;
    changeSummary: string;
  }): DraftDbRowMeta {
    const now = new Date().toISOString();
    const draft: LegalDraft = {
      ...input.draft,
      origin: input.origin,
      isProtectedExisting: input.isProtectedExisting,
      ownerUserId: input.ownerUserId,
      ownerUsername: input.ownerUsername,
      copiedFromDraftId: input.copiedFromDraftId,
      storageFolder: input.storageFolder,
      createdAt: input.draft.createdAt || now,
      updatedAt: input.draft.updatedAt || now,
    };

    const subFolders =
      input.storageFolder === 'User Documents' && input.ownerUsername
        ? [input.ownerUsername]
        : [];
    const fileDiskPath = this.storage.saveJsonSnapshot(
      input.storageFolder,
      subFolders,
      `${draft.id}.draft.json`,
      draft,
      input.storageFolder !== 'Existing Documents'
    );

    this.db
      .prepare(
        `INSERT INTO drafts
         (id, matter_id, matter_title, proceeding_name, court, language, approval_status, origin, is_protected_existing, owner_user_id, owner_username, copied_from_draft_id, storage_folder, file_disk_path, version, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           matter_id = excluded.matter_id,
           matter_title = excluded.matter_title,
           proceeding_name = excluded.proceeding_name,
           court = excluded.court,
           language = excluded.language,
           approval_status = excluded.approval_status,
           file_disk_path = excluded.file_disk_path,
           version = excluded.version,
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`
      )
      .run(
        draft.id,
        draft.matterId || '',
        draft.matterTitle || 'Untitled Draft',
        draft.proceedingName || 'General Proceeding',
        draft.court || 'High Court of Madhya Pradesh at Jabalpur',
        draft.language || 'English',
        draft.approvalStatus || 'Working Draft',
        input.origin,
        input.isProtectedExisting ? 1 : 0,
        input.ownerUserId || null,
        input.ownerUsername || null,
        input.copiedFromDraftId || null,
        input.storageFolder,
        fileDiskPath || null,
        draft.version || 1,
        JSON.stringify(draft),
        draft.createdAt || now,
        draft.updatedAt || now
      );

    const verId = `ver-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO draft_versions (id, draft_id, version, edited_by_user_id, edited_by_username, change_summary, snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        verId,
        draft.id,
        draft.version || 1,
        input.editedByUserId,
        input.editedByUsername,
        input.changeSummary,
        JSON.stringify(draft),
        now
      );

    return this.getDraftMeta(draft.id)!;
  }

  deleteDraft(id: string): void {
    this.db.prepare('DELETE FROM drafts WHERE id = ?').run(id);
  }

  listDraftVersions(draftId: string): DraftVersionEntry[] {
    const rows = this.db
      .prepare(
        'SELECT id, draft_id, version, edited_by_user_id, edited_by_username, change_summary, created_at FROM draft_versions WHERE draft_id = ? ORDER BY created_at DESC'
      )
      .all(draftId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      draftId: String(r.draft_id),
      version: Number(r.version),
      editedByUserId: String(r.edited_by_user_id),
      editedByUsername: String(r.edited_by_username),
      changeSummary: String(r.change_summary),
      createdAt: String(r.created_at),
    }));
  }

  // ==================== GENERATED DOCUMENTS ====================
  listDocuments(): DocumentDbRowMeta[] {
    const rows = this.db
      .prepare('SELECT * FROM documents ORDER BY last_accessed_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapDocumentRow(r));
  }

  private mapDocumentRow(r: Record<string, unknown>): DocumentDbRowMeta {
    const parsed = JSON.parse(String(r.data_json)) as GeneratedDocument;
    const origin = String(r.origin) as 'existing' | 'new' | 'copied';
    const isProtectedExisting = Boolean(r.is_protected_existing);
    const ownerUserId = r.owner_user_id ? String(r.owner_user_id) : undefined;
    const ownerUsername = r.owner_username ? String(r.owner_username) : undefined;
    return {
      id: String(r.id),
      origin,
      isProtectedExisting,
      ownerUserId,
      ownerUsername,
      diskRelPath: r.disk_rel_path ? String(r.disk_rel_path) : undefined,
      doc: {
        ...parsed,
        origin,
        isProtectedExisting,
        ownerUserId,
        ownerUsername,
      },
    };
  }

  getDocumentMeta(id: string): DocumentDbRowMeta | null {
    const r = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapDocumentRow(r) : null;
  }

  upsertDocument(input: {
    doc: GeneratedDocument;
    origin: 'existing' | 'new' | 'copied';
    isProtectedExisting: boolean;
    ownerUserId?: string;
    ownerUsername?: string;
    diskFolder?: 'Existing Documents' | 'Generated Documents' | 'User Documents';
  }): DocumentDbRowMeta {
    const now = new Date().toISOString();
    const doc: GeneratedDocument = {
      ...input.doc,
      origin: input.origin,
      isProtectedExisting: input.isProtectedExisting,
      ownerUserId: input.ownerUserId,
      ownerUsername: input.ownerUsername,
      createdAt: input.doc.createdAt || now,
      lastAccessedAt: input.doc.lastAccessedAt || now,
    };

    const existing = this.getDocumentMeta(doc.id);
    let diskRelPath = existing?.diskRelPath || '';
    if (!diskRelPath && doc.binaryBase64) {
      const targetFolder = input.diskFolder || (input.isProtectedExisting ? 'Existing Documents' : 'Generated Documents');
      const subFolders =
        targetFolder === 'User Documents' && input.ownerUsername
          ? [input.ownerUsername, doc.matterTitle || 'Matter']
          : [doc.matterTitle || 'Matter'];
      const bytes = Uint8Array.from(Buffer.from(doc.binaryBase64, 'base64'));
      diskRelPath = this.storage.saveDocumentBinary(
        targetFolder,
        subFolders,
        doc.fileName,
        bytes,
        false
      );
    }

    this.db
      .prepare(
        `INSERT INTO documents
         (id, matter_id, matter_title, draft_id, file_name, folder_path, format, approval_status, origin, is_protected_existing, owner_user_id, owner_username, file_size_bytes, disk_rel_path, data_json, created_at, last_accessed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           file_name = excluded.file_name,
           folder_path = excluded.folder_path,
           approval_status = excluded.approval_status,
           file_size_bytes = excluded.file_size_bytes,
           data_json = excluded.data_json,
           last_accessed_at = excluded.last_accessed_at`
      )
      .run(
        doc.id,
        doc.matterId || '',
        doc.matterTitle || 'Untitled Matter',
        doc.draftId || '',
        doc.fileName || 'document.docx',
        doc.folderPath || 'Chamber Documents',
        doc.format || 'DOCX',
        doc.approvalStatus || 'Working Draft',
        input.origin,
        input.isProtectedExisting ? 1 : 0,
        input.ownerUserId || null,
        input.ownerUsername || null,
        doc.fileSizeBytes ?? 0,
        diskRelPath || null,
        JSON.stringify(doc),
        doc.createdAt || now,
        doc.lastAccessedAt || now
      );
    return this.getDocumentMeta(doc.id)!;
  }

  touchDocumentAccessed(id: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE documents SET last_accessed_at = ? WHERE id = ?').run(now, id);
  }

  deleteDocument(id: string): void {
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
  }

  // ==================== TEMPLATES ====================
  listTemplates(): MasterTemplate[] {
    const rows = this.db
      .prepare('SELECT data_json FROM templates ORDER BY uploaded_at DESC')
      .all() as Array<{ data_json: string }>;
    return rows.map((r) => JSON.parse(r.data_json) as MasterTemplate);
  }

  getTemplate(id: string): MasterTemplate | null {
    const r = this.db.prepare('SELECT data_json FROM templates WHERE id = ?').get(id) as
      | { data_json: string }
      | undefined;
    return r ? (JSON.parse(r.data_json) as MasterTemplate) : null;
  }

  upsertTemplate(tpl: MasterTemplate, ownerUserId?: string): MasterTemplate {
    const now = new Date().toISOString();
    let diskRelPath = '';
    if (tpl.docxBinaryBase64) {
      const bytes = Uint8Array.from(Buffer.from(tpl.docxBinaryBase64, 'base64'));
      diskRelPath = this.storage.saveDocumentBinary(
        'Templates',
        [],
        `${tpl.id}_${tpl.fileName || 'template.docx'}`,
        bytes,
        true
      );
    }
    this.db
      .prepare(
        `INSERT INTO templates
         (id, name, proceeding_type_id, court, language, is_approved_master, owner_user_id, disk_rel_path, data_json, uploaded_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           proceeding_type_id = excluded.proceeding_type_id,
           court = excluded.court,
           language = excluded.language,
           is_approved_master = excluded.is_approved_master,
           disk_rel_path = COALESCE(NULLIF(excluded.disk_rel_path, ''), templates.disk_rel_path),
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`
      )
      .run(
        tpl.id,
        tpl.name || 'Untitled Template',
        tpl.proceedingTypeId || '',
        tpl.court || 'High Court of Madhya Pradesh at Jabalpur',
        tpl.language || 'English',
        tpl.isApprovedMaster ? 1 : 0,
        ownerUserId || null,
        diskRelPath || null,
        JSON.stringify(tpl),
        tpl.uploadedAt || now,
        tpl.updatedAt || now
      );
    return this.getTemplate(tpl.id)!;
  }

  deleteTemplate(id: string): void {
    this.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
  }

  // ==================== PROCEEDINGS, KNOWLEDGE, MENTION MEMOS, SETTINGS ====================
  listProceedings(): ProceedingCategory[] {
    const rows = this.db
      .prepare('SELECT data_json FROM proceedings ORDER BY sort_order ASC')
      .all() as Array<{ data_json: string }>;
    return rows.map((r) => JSON.parse(r.data_json) as ProceedingCategory);
  }

  replaceProceedings(categories: ProceedingCategory[]): void {
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM proceedings');
      const stmt = this.db.prepare(
        'INSERT INTO proceedings (id, name, sort_order, data_json) VALUES (?, ?, ?, ?)'
      );
      categories.forEach((cat, idx) => {
        stmt.run(cat.id, cat.name, idx, JSON.stringify(cat));
      });
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listKnowledge(): KnowledgeNote[] {
    const rows = this.db
      .prepare('SELECT data_json FROM knowledge ORDER BY updated_at DESC')
      .all() as Array<{ data_json: string }>;
    return rows.map((r) => JSON.parse(r.data_json) as KnowledgeNote);
  }

  upsertKnowledge(note: KnowledgeNote): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO knowledge (id, title, type, data_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           type = excluded.type,
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`
      )
      .run(note.id, note.title || 'Untitled Note', note.type || 'Legal Proposition', JSON.stringify(note), note.updatedAt || now);
  }

  getMentionMemoFormat(): MentionMemoFormat | null {
    const r = this.db
      .prepare("SELECT data_json FROM mention_memos WHERE id = ? AND kind = 'format'")
      .get(MENTION_MEMO_FORMAT_STORE_ID) as { data_json: string } | undefined;
    return r ? (JSON.parse(r.data_json) as MentionMemoFormat) : null;
  }

  saveMentionMemoFormat(format: MentionMemoFormat | null): void {
    if (!format) {
      this.db.prepare('DELETE FROM mention_memos WHERE id = ?').run(MENTION_MEMO_FORMAT_STORE_ID);
      return;
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mention_memos (id, kind, owner_user_id, is_protected_existing, data_json, updated_at)
         VALUES (?, 'format', NULL, 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`
      )
      .run(MENTION_MEMO_FORMAT_STORE_ID, JSON.stringify(format), format.updatedAt || now);
  }

  listMentionMemoRecords(): Array<{
    record: MentionMemoRecord;
    ownerUserId?: string;
    isProtectedExisting: boolean;
  }> {
    const rows = this.db
      .prepare("SELECT owner_user_id, is_protected_existing, data_json FROM mention_memos WHERE kind = 'record' ORDER BY updated_at DESC")
      .all() as Array<{ owner_user_id: string | null; is_protected_existing: number; data_json: string }>;
    return rows.map((r) => ({
      record: JSON.parse(r.data_json) as MentionMemoRecord,
      ownerUserId: r.owner_user_id || undefined,
      isProtectedExisting: Boolean(r.is_protected_existing),
    }));
  }

  getMentionMemoRecordMeta(id: string): {
    record: MentionMemoRecord;
    ownerUserId?: string;
    isProtectedExisting: boolean;
  } | null {
    const r = this.db
      .prepare("SELECT owner_user_id, is_protected_existing, data_json FROM mention_memos WHERE id = ? AND kind = 'record'")
      .get(id) as { owner_user_id: string | null; is_protected_existing: number; data_json: string } | undefined;
    if (!r) return null;
    return {
      record: JSON.parse(r.data_json) as MentionMemoRecord,
      ownerUserId: r.owner_user_id || undefined,
      isProtectedExisting: Boolean(r.is_protected_existing),
    };
  }

  upsertMentionMemoRecord(
    record: MentionMemoRecord,
    ownerUserId?: string,
    isProtectedExisting = false
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mention_memos (id, kind, owner_user_id, is_protected_existing, data_json, updated_at)
         VALUES (?, 'record', ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`
      )
      .run(record.id, ownerUserId || null, isProtectedExisting ? 1 : 0, JSON.stringify(record), record.updatedAt || now);
  }

  deleteMentionMemoRecord(id: string): void {
    this.db.prepare("DELETE FROM mention_memos WHERE id = ? AND kind = 'record'").run(id);
  }

  getSettings(): SecuritySettings {
    const r = this.db.prepare('SELECT data_json FROM settings WHERE id = ?').get('chamber-settings') as
      | { data_json: string }
      | undefined;
    if (!r) return DEFAULT_SECURITY_SETTINGS;
    return { ...DEFAULT_SECURITY_SETTINGS, ...(JSON.parse(r.data_json) as Partial<SecuritySettings>) };
  }

  saveSettings(next: SecuritySettings): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO settings (id, data_json, updated_at)
         VALUES ('chamber-settings', ?, ?)
         ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(next), now);
  }
}
