import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildTotpUri,
  generateTotpCode,
  generateTotpSecret,
  hashPasswordArgon2id,
  verifyPasswordArgon2id,
  verifyTotpCode,
} from './auth.ts';
import {
  canCopyDraft,
  canDeleteCase,
  canDeleteDraft,
  canEditCase,
  canEditDraft,
  canManageServerAndSecurity,
  canModifyMentionMemoFormat,
  canModifyMentionMemoRecord,
  canModifyOrDeleteDocument,
  canModifyProceedings,
  canModifyTemplates,
  canViewAuditLogs,
} from './permissions.ts';
import {
  ChamberStorageManager,
  ensureUniqueFilePath,
  resolveInsideDirectory,
  writeFileAtomic,
} from './storage.ts';
import type { ChamberUser } from '../src/types/legal.ts';

test('Argon2id password hashing and verification', async () => {
  const password = 'Chamber#2026!Secure';
  const hash = await hashPasswordArgon2id(password);
  assert.ok(hash.startsWith('$argon2id$'), 'Expected Argon2id PHC string format');
  assert.equal(await verifyPasswordArgon2id(hash, password), true);
  assert.equal(await verifyPasswordArgon2id(hash, 'WrongPassword123'), false);
  assert.equal(await verifyPasswordArgon2id('', password), false);
});

test('RFC 6238 TOTP generation, verification, and otpauth URI', () => {
  const secret = generateTotpSecret();
  assert.ok(secret.length >= 16);
  const now = Date.now();
  const code = generateTotpCode(secret, now);
  assert.match(code, /^\d{6}$/);
  assert.equal(verifyTotpCode(secret, code), true);
  assert.equal(verifyTotpCode(secret, '000000'), code === '000000');

  const uri = buildTotpUri(secret, 'advocate.sharma', 'CHAMBER DRAFT');
  assert.ok(uri.startsWith('otpauth://totp/CHAMBER%20DRAFT%3Aadvocate.sharma?'));
  assert.ok(uri.includes(`secret=${secret}`));
});

test('RBAC permission matrix enforces existing protection and remote ownership', () => {
  const admin: ChamberUser = {
    id: 'user-admin',
    username: 'chief',
    displayName: 'Chief Advocate',
    role: 'admin',
    isActive: true,
    totpEnabled: false,
    failedAttempts: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const remoteAdvocate: ChamberUser = {
    id: 'user-adv-1',
    username: 'junior1',
    displayName: 'Junior Advocate',
    role: 'advocate',
    isActive: true,
    totpEnabled: false,
    failedAttempts: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const otherAdvocate: ChamberUser = {
    id: 'user-adv-2',
    username: 'junior2',
    displayName: 'Other Junior',
    role: 'advocate',
    isActive: true,
    totpEnabled: false,
    failedAttempts: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const existingDraft = {
    origin: 'existing',
    isProtectedExisting: true,
    ownerUserId: admin.id,
  };
  const remoteOwnCopy = {
    origin: 'copied',
    isProtectedExisting: false,
    ownerUserId: remoteAdvocate.id,
  };

  // Admin full control
  assert.equal(canEditDraft(admin, existingDraft), true);
  assert.equal(canDeleteDraft(admin, existingDraft), true);
  assert.equal(canEditCase(admin, existingDraft), true);
  assert.equal(canDeleteCase(admin, existingDraft), true);
  assert.equal(canModifyOrDeleteDocument(admin, existingDraft), true);
  assert.equal(canModifyTemplates(admin), true);
  assert.equal(canModifyProceedings(admin), true);
  assert.equal(canModifyMentionMemoFormat(admin), true);
  assert.equal(canManageServerAndSecurity(admin), true);
  assert.equal(canViewAuditLogs(admin), true);

  // Remote advocate strictly restricted on existing chamber records & admin areas
  assert.equal(canEditDraft(remoteAdvocate, existingDraft), false);
  assert.equal(canDeleteDraft(remoteAdvocate, existingDraft), false);
  assert.equal(canEditCase(remoteAdvocate, existingDraft), false);
  assert.equal(canDeleteCase(remoteAdvocate, existingDraft), false);
  assert.equal(canModifyOrDeleteDocument(remoteAdvocate, existingDraft), false);
  assert.equal(canModifyOrDeleteDocument(remoteAdvocate, remoteOwnCopy), false);
  assert.equal(canModifyTemplates(remoteAdvocate), false);
  assert.equal(canModifyProceedings(remoteAdvocate), false);
  assert.equal(canModifyMentionMemoFormat(remoteAdvocate), false);
  assert.equal(canModifyMentionMemoRecord(remoteAdvocate, existingDraft), false);
  assert.equal(canManageServerAndSecurity(remoteAdvocate), false);
  assert.equal(canViewAuditLogs(remoteAdvocate), false);

  // Remote advocate can copy and edit/delete their own copy, while another remote user cannot
  assert.equal(canCopyDraft(remoteAdvocate), true);
  assert.equal(canEditDraft(remoteAdvocate, remoteOwnCopy), true);
  assert.equal(canDeleteDraft(remoteAdvocate, remoteOwnCopy), true);
  assert.equal(canEditCase(remoteAdvocate, remoteOwnCopy), true);
  assert.equal(canModifyMentionMemoRecord(remoteAdvocate, remoteOwnCopy), true);
  assert.equal(canEditDraft(otherAdvocate, remoteOwnCopy), false);
  assert.equal(canDeleteDraft(otherAdvocate, remoteOwnCopy), false);
});

test('Storage manager confines paths, writes atomically, and tracks subdirectories', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-storage-test-'));
  try {
    const storage = new ChamberStorageManager(tempRoot);

    assert.throws(
      () => resolveInsideDirectory(tempRoot, '..', '..', 'etc', 'passwd'),
      /Blocked unsafe file path/
    );
    assert.throws(
      () => resolveInsideDirectory(tempRoot, 'New Drafts', '../../../escape.txt'),
      /Blocked unsafe file path/
    );

    const target = resolveInsideDirectory(storage.paths.subdirectories['New Drafts'], 'sample.json');
    writeFileAtomic(target, '{"ok":true}');
    assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":true}');

    const unique1 = ensureUniqueFilePath(storage.paths.subdirectories['New Drafts'], 'sample.json');
    assert.notEqual(unique1, target);

    const stats = storage.getDirectoryStats();
    const newDraftStat = stats.find((s) => s.folder === 'New Drafts');
    assert.ok(newDraftStat);
    assert.equal(newDraftStat.fileCount, 1);
    assert.ok(newDraftStat.totalBytes >= 11);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
