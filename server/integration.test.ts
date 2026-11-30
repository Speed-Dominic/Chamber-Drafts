import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApiApp } from './app.ts';
import type { ChamberServerController } from './networkManager.ts';

class HttpClient {
  private cookies = new Map<string, string>();
  csrfToken: string | null = null;
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private updateCookies(res: Response) {
    const setCookies =
      typeof (res.headers as any).getSetCookie === 'function'
        ? ((res.headers as any).getSetCookie() as string[])
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];

    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0];
      const eq = firstPart.indexOf('=');
      if (eq === -1) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (!val || raw.toLowerCase().includes('max-age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  async request(
    method: string,
    pathname: string,
    body?: unknown,
    options?: { skipCsrf?: boolean; origin?: string }
  ): Promise<{ status: number; data: any }> {
    const headers: Record<string, string> = {};
    if (this.cookies.size > 0) {
      headers['Cookie'] = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (
      !options?.skipCsrf &&
      this.csrfToken &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS'
    ) {
      headers['X-CSRF-Token'] = this.csrfToken;
    }
    if (options?.origin) {
      headers['Origin'] = options.origin;
    }

    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.updateCookies(res);
    const data = await res.json().catch(() => ({}));
    if (data && typeof data.csrfToken === 'string') {
      this.csrfToken = data.csrfToken;
    }
    return { status: res.status, data };
  }
}

const freePort = await new Promise<number>((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const addr = probe.address();
    const port = addr && typeof addr === 'object' ? addr.port : 3981;
    probe.close(() => resolve(port));
  });
});

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-int-test-'));
const app = createApiApp({ dataDir: tempDataDir, defaultPort: freePort });
const runtime = app.locals.chamberRuntime as {
  serverController: ChamberServerController;
};

let server: http.Server;
let baseUrl = '';

await new Promise<void>((resolve) => {
  server = http.createServer(app);
  server.listen(freePort, '127.0.0.1', () => {
    runtime.serverController.attachExpressApp(app, server, freePort);
    baseUrl = `http://127.0.0.1:${freePort}`;
    resolve();
  });
});

after(async () => {
  await runtime.serverController.shutdown();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Multi-device server lifecycle, device approval, strict RBAC, copy flow, audit logging, and revocation', async () => {
  const adminClient = new HttpClient(baseUrl);
  const remoteClient = new HttpClient(baseUrl);

  // 1. Initial loopback session runs in standaloneLocalMode before admin setup
  const initialSession = await adminClient.request('GET', '/api/auth/session');
  assert.equal(initialSession.status, 200);
  assert.equal(initialSession.data.standaloneLocalMode, true);
  assert.equal(initialSession.data.needsInitialAdminSetup, true);

  // 2. Setup initial Admin account (Argon2id + host device cookie + session + CSRF)
  const setupRes = await adminClient.request('POST', '/api/auth/setup-admin', {
    username: 'chief.adv',
    displayName: 'Advocate Chief',
    password: 'StrongPassword#2026',
  });
  assert.equal(setupRes.status, 201);
  assert.equal(setupRes.data.authenticated, true);
  assert.equal(setupRes.data.user.role, 'admin');
  assert.ok(adminClient.csrfToken);

  // 3. Verify CSRF protection rejects cookie-authenticated mutation without X-CSRF-Token
  const missingCsrfRes = await adminClient.request(
    'POST',
    '/api/knowledge',
    {
      id: 'k-csrf-test',
      title: 'CSRF Test Note',
      category: 'Citation',
      content: 'Should fail without CSRF token',
      tags: [],
      createdAt: new Date().toISOString(),
    },
    { skipCsrf: true }
  );
  assert.equal(missingCsrfRes.status, 403);

  // 4. Enable network hosting, run backup, and verify real server status + storage stats
  const hostOnRes = await adminClient.request('POST', '/api/admin/server/control', {
    action: 'enable_hosting',
  });
  assert.equal(hostOnRes.status, 200);
  assert.equal(hostOnRes.data.status.hostingEnabled, true);
  assert.equal(hostOnRes.data.status.boundHost, '0.0.0.0');

  const backupRes = await adminClient.request('POST', '/api/admin/server/control', {
    action: 'backup_now',
  });
  assert.equal(backupRes.status, 200);
  assert.ok(backupRes.data.backup.fileName.startsWith('chamber_backup_admin_'));
  assert.ok(backupRes.data.backup.sizeBytes > 0);
  assert.ok(
    backupRes.data.status.storageStats.some(
      (s: any) => s.folder === 'Backups' && s.fileCount >= 1
    )
  );

  // 5. Seed protected existing case, draft, generated document, and master template as Admin
  const now = new Date().toISOString();
  const caseRes = await adminClient.request('POST', '/api/cases', {
    id: 'case-existing-1',
    title: 'State Bank Petition',
    caseNumber: 'WP/101/2026',
    proceedingId: 'wp-226',
    proceedingName: 'Writ Petition under Art. 226',
    court: 'High Court of Madhya Pradesh at Jabalpur',
    language: 'English',
    petitioners: [{ name: 'Ramesh Verma', age: '42', address: 'Jabalpur' }],
    respondents: [{ name: 'State of MP', designation: 'Collector' }],
    policeStation: '',
    crimeNumber: '',
    firDate: '',
    factsChronology: 'Existing facts chronology.',
    groundsSummary: 'Existing grounds.',
    interimRelief: 'Stay order',
    prayer: 'Allow petition',
    annexures: [],
    createdAt: now,
    updatedAt: now,
  });
  assert.equal(caseRes.status, 201);

  const draftRes = await adminClient.request('POST', '/api/drafts', {
    id: 'draft-existing-1',
    matterId: 'case-existing-1',
    matterTitle: 'WP 101 Original Chamber Draft',
    proceedingName: 'Writ Petition under Art. 226',
    court: 'High Court of Madhya Pradesh at Jabalpur',
    language: 'English',
    parts: [
      {
        id: 'part-1',
        title: 'Memo of Petition',
        role: 'memo',
        isOptional: false,
        enabled: true,
        startOnNewPage: false,
        htmlContent: '<p>Original protected chamber pleading text.</p>',
      },
    ],
    content: {
      causeTitle: 'Ramesh Verma vs State of MP',
      synopsisAndDates: '01.01.2026 Order passed',
      factsSection: 'Original facts body',
      groundsSection: 'Original grounds body',
      prayerSection: 'Original prayer',
      verificationAndAffidavit: 'Verified at Jabalpur',
    },
    renderedFullText: 'Original protected chamber pleading text.',
    approvalStatus: 'Approved for Filing',
    missingInformationChecklist: [],
    unverifiedAuthoritiesAlert: [],
    transitionalLawNote: '',
    generationSource: 'Manual Edit',
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  assert.equal(draftRes.status, 201);

  const docRes = await adminClient.request('POST', '/api/documents', {
    id: 'doc-existing-1',
    draftId: 'draft-existing-1',
    matterId: 'case-existing-1',
    matterTitle: 'WP 101 Original Chamber Draft',
    fileName: 'WP_101_Original.docx',
    format: 'DOCX',
    htmlPreview: '<p>Original Document HTML</p>',
    textPreview: 'Original Document Text',
    fileSizeBytes: 2048,
    generatedBy: 'chief.adv',
    createdAt: now,
  });
  assert.equal(docRes.status, 201);

  const tplRes = await adminClient.request('POST', '/api/templates', {
    id: 'tpl-master-1',
    name: 'HC MP Approved Writ Format',
    court: 'High Court of Madhya Pradesh at Jabalpur',
    proceedingName: 'Writ Petition',
    language: 'English',
    sections: ['Cause Title', 'Facts', 'Grounds', 'Prayer'],
    isApprovedMaster: true,
    createdAt: now,
  });
  assert.equal(tplRes.status, 200);

  // 6. Admin creates remote advocate user + device invitation credential
  const userRes = await adminClient.request('POST', '/api/admin/users', {
    username: 'junior.adv',
    displayName: 'Advocate Junior',
    role: 'advocate',
    password: 'JuniorPass#2026',
  });
  assert.equal(userRes.status, 201);
  const remoteUserId = userRes.data.user.id;

  const invRes = await adminClient.request('POST', '/api/admin/invitations', {
    label: 'Junior iPad Safari',
    assignedUserId: remoteUserId,
    maxUses: 1,
    expiresInHours: 12,
  });
  assert.equal(invRes.status, 201);
  const rawInvitationCode = invRes.data.rawInvitationCode as string;

  // 7. Unregistered remote browser is denied access to vault data
  const unauthBootstrap = await remoteClient.request('GET', '/api/vault/bootstrap');
  assert.equal(unauthBootstrap.status, 401);

  // Invalid invitation fails with 403
  const badReg = await remoteClient.request('POST', '/api/devices/register', {
    deviceName: 'Rogue Tablet',
    invitationCode: 'CHMB-FAKE-CODE-0000',
  });
  assert.equal(badReg.status, 403);

  // Valid invitation registers device in pending state
  const regRes = await remoteClient.request('POST', '/api/devices/register', {
    deviceName: 'Chamber iPad Pro',
    deviceType: 'iPad / Tablet',
    requestedUsername: 'junior.adv',
    invitationCode: rawInvitationCode,
  });
  assert.equal(regRes.status, 201);
  assert.equal(regRes.data.approvalStatus, 'pending');
  const remoteDeviceId = regRes.data.deviceId as string;

  // Pending device login is rejected with 403
  const pendingLogin = await remoteClient.request('POST', '/api/auth/login', {
    username: 'junior.adv',
    password: 'JuniorPass#2026',
  });
  assert.equal(pendingLogin.status, 403);
  assert.equal(pendingLogin.data.deviceStatus, 'pending');

  // Admin approves device and remote advocate logs in successfully
  const approveRes = await adminClient.request(
    'POST',
    `/api/admin/devices/${remoteDeviceId}/approve`,
    { assignedUserId: remoteUserId }
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.device.approvalStatus, 'approved');

  const remoteLogin = await remoteClient.request('POST', '/api/auth/login', {
    username: 'junior.adv',
    password: 'JuniorPass#2026',
  });
  assert.equal(remoteLogin.status, 200);
  assert.equal(remoteLogin.data.authenticated, true);
  assert.equal(remoteLogin.data.user.role, 'advocate');

  // 8. Remote user reads shared chamber vault & logs document view access
  const remoteBoot = await remoteClient.request('GET', '/api/vault/bootstrap');
  assert.equal(remoteBoot.status, 200);
  const existingDraftBoot = remoteBoot.data.drafts.find((d: any) => d.id === 'draft-existing-1');
  const existingDocBoot = remoteBoot.data.documents.find((d: any) => d.id === 'doc-existing-1');
  assert.ok(existingDraftBoot);
  assert.equal(existingDraftBoot.canEdit, false);
  assert.equal(existingDraftBoot.canDelete, false);
  assert.ok(existingDocBoot);
  assert.equal(existingDocBoot.canEdit, false);

  const viewAccessRes = await remoteClient.request('POST', '/api/documents/doc-existing-1/access', {
    mode: 'view',
  });
  assert.equal(viewAccessRes.status, 200);

  // 9. Remote user is STRICTLY BLOCKED (HTTP 403) from modifying/deleting existing data or admin routes
  const editExistingDraftRes = await remoteClient.request('PUT', '/api/drafts/draft-existing-1', {
    ...existingDraftBoot,
    renderedFullText: 'TAMPERED',
  });
  assert.equal(editExistingDraftRes.status, 403);

  const delExistingDraftRes = await remoteClient.request('DELETE', '/api/drafts/draft-existing-1');
  assert.equal(delExistingDraftRes.status, 403);

  const overwriteDocRes = await remoteClient.request('PUT', '/api/documents/doc-existing-1', {
    ...existingDocBoot,
    fileName: 'RENAMED.docx',
  });
  assert.equal(overwriteDocRes.status, 403);

  const delDocRes = await remoteClient.request('DELETE', '/api/documents/doc-existing-1');
  assert.equal(delDocRes.status, 403);

  const modifyTemplateRes = await remoteClient.request('POST', '/api/templates', {
    id: 'tpl-unauthorized',
    name: 'Unauthorized Template',
  });
  assert.equal(modifyTemplateRes.status, 403);

  const adminControlAttempt = await remoteClient.request('POST', '/api/admin/server/control', {
    action: 'stop',
  });
  assert.equal(adminControlAttempt.status, 403);

  // 10. CREATE NEW DRAFT FROM EXISTING DOCUMENT (must copy cleanly without touching original)
  const copyDocRes = await remoteClient.request(
    'POST',
    '/api/documents/doc-existing-1/copy-draft',
    {}
  );
  assert.equal(copyDocRes.status, 201);
  const copiedDraft = copyDocRes.data.draft;
  assert.notEqual(copiedDraft.id, 'draft-existing-1');
  assert.equal(copiedDraft.canEdit, true);
  assert.equal(copiedDraft.canDelete, true);
  assert.equal(copiedDraft.storageFolder, 'New Drafts');

  // Remote user can edit their own copied draft
  const editCopiedRes = await remoteClient.request('PUT', `/api/drafts/${copiedDraft.id}`, {
    ...copiedDraft,
    renderedFullText: 'Updated by remote advocate on independent copy.',
  });
  assert.equal(editCopiedRes.status, 200);
  assert.equal(
    editCopiedRes.data.draft.renderedFullText,
    'Updated by remote advocate on independent copy.'
  );

  // Original existing draft remains 100% untouched
  const adminBootCheck = await adminClient.request('GET', '/api/vault/bootstrap');
  const untouchedOriginal = adminBootCheck.data.drafts.find(
    (d: any) => d.id === 'draft-existing-1'
  );
  assert.equal(untouchedOriginal.renderedFullText, 'Original protected chamber pleading text.');

  // Remote user can delete their own copied draft
  const delCopiedRes = await remoteClient.request('DELETE', `/api/drafts/${copiedDraft.id}`);
  assert.equal(delCopiedRes.status, 200);

  // 11. Verify denied permission attempts appear in Admin Audit Logs
  const auditRes = await adminClient.request('GET', '/api/admin/audit-logs?category=Permission');
  assert.equal(auditRes.status, 200);
  assert.ok(
    auditRes.data.auditLogs.some(
      (entry: any) =>
        entry.outcome === 'denied' &&
        entry.actorUsername === 'junior.adv' &&
        entry.resourceId === 'draft-existing-1'
    )
  );

  // 12. Revoking remote device immediately terminates remote user's active session
  const revokeDeviceRes = await adminClient.request(
    'POST',
    `/api/admin/devices/${remoteDeviceId}/revoke`,
    {}
  );
  assert.equal(revokeDeviceRes.status, 200);
  assert.equal(revokeDeviceRes.data.device.approvalStatus, 'revoked');

  const afterRevokeBoot = await remoteClient.request('GET', '/api/vault/bootstrap');
  assert.ok(afterRevokeBoot.status === 401 || afterRevokeBoot.status === 403);

  // 13. Progressive IP throttling + account lockout triggers after max failed logins (5)
  for (let i = 0; i < 5; i++) {
    const failLogin = await remoteClient.request('POST', '/api/auth/login', {
      username: 'junior.adv',
      password: 'WrongPasswordAttempt',
    });
    assert.ok(failLogin.status === 401 || failLogin.status === 429);
  }
  const throttledRes = await remoteClient.request('POST', '/api/auth/login', {
    username: 'junior.adv',
    password: 'WrongPasswordAttempt',
  });
  assert.equal(throttledRes.status, 429);
});
