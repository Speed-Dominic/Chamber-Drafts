import crypto from 'node:crypto';
import express from 'express';
import {
  appendSetCookie,
  buildTotpUri,
  checkIpThrottle,
  clearCookie,
  clearIpFailure,
  detectDeviceMetaFromUserAgent,
  DEVICE_CRED_COOKIE_NAME,
  generateInvitationCode,
  generateOpaqueToken,
  generateTotpSecret,
  getClientIp,
  hashPasswordArgon2id,
  isDirectLoopbackHost,
  maskInvitationCode,
  parseDeviceCredentialFromRequest,
  recordIpFailure,
  resolveAuthContext,
  SESSION_COOKIE_NAME,
  sha256Hex,
  verifyCsrfForRequest,
  verifyPasswordArgon2id,
  verifyTotpCode,
  type ResolvedAuthContext,
} from './auth.ts';
import type { ChamberDatabase } from './db.ts';
import type { ChamberStorageManager } from './storage.ts';
import {
  buildWindowsFirewallCommand,
  type ChamberServerController,
} from './networkManager.ts';
import {
  canCopyDraft,
  canCreateCase,
  canCreateDocument,
  canCreateDraft,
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
import type {
  CaseMatter,
  GeneratedDocument,
  KnowledgeNote,
  LegalDraft,
  MasterTemplate,
  MentionMemoFormat,
  MentionMemoRecord,
  ProceedingCategory,
  SecuritySettings,
  UserRole,
} from '../src/types/legal';

declare global {
  namespace Express {
    interface Request {
      chamberAuth?: ResolvedAuthContext;
    }
  }
}

export interface CentralRouterDeps {
  db: ChamberDatabase;
  storage: ChamberStorageManager;
  serverController: ChamberServerController;
}

function isOriginAllowedForCookieMutation(req: express.Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
    return Boolean(host && originHost === host);
  } catch {
    return false;
  }
}

export function createAuthMiddleware(deps: CentralRouterDeps) {
  const requireAuth: express.RequestHandler = (req, res, next) => {
    const config = deps.serverController.getConfig();
    const auth = resolveAuthContext(req, deps.db, config);
    req.chamberAuth = auth;

    if (!auth.authenticated || !auth.user) {
      const status = auth.deviceStatus && auth.deviceStatus !== 'approved' && auth.deviceStatus !== 'unregistered'
        ? 403
        : 401;
      res.status(status).json({
        error: auth.deviceReason || 'Authentication and an approved device are required.',
        authRequired: true,
        deviceStatus: auth.deviceStatus,
      });
      return;
    }

    if (auth.usedCookieAuth) {
      const method = req.method.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        if (!isOriginAllowedForCookieMutation(req) || !verifyCsrfForRequest(req, auth)) {
          deps.db.appendAudit({
            action: 'CSRF / Origin Validation Failed',
            category: 'Security',
            actorUserId: auth.user.id,
            actorUsername: auth.user.username,
            deviceId: auth.device?.id,
            ipAddress: getClientIp(req),
            outcome: 'denied',
            details: `Blocked ${req.method} ${req.originalUrl} due to invalid CSRF token or origin mismatch.`,
          });
          res.status(403).json({ error: 'Invalid or missing CSRF token.' });
          return;
        }
      }
    }

    next();
  };

  const requireAdmin: express.RequestHandler = (req, res, next) => {
    requireAuth(req, res, () => {
      const auth = req.chamberAuth;
      if (!auth || !canManageServerAndSecurity(auth.user)) {
        deps.db.appendAudit({
          action: 'Unauthorized Admin Endpoint Attempt',
          category: 'Permission',
          actorUserId: auth?.user?.id,
          actorUsername: auth?.user?.username,
          deviceId: auth?.device?.id,
          ipAddress: getClientIp(req),
          resourceType: 'admin_endpoint',
          resourceId: req.originalUrl,
          outcome: 'denied',
          details: `Non-admin user attempted ${req.method} ${req.originalUrl}`,
        });
        res.status(403).json({ error: 'Administrator privileges required.' });
        return;
      }
      next();
    });
  };

  return { requireAuth, requireAdmin };
}

export function mountCentralRoutes(app: express.Express, deps: CentralRouterDeps): {
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
} {
  const { db, storage, serverController } = deps;
  const { requireAuth, requireAdmin } = createAuthMiddleware(deps);

  // ==================== NETWORK HOSTING & TAILSCALE ACCESS GATE ====================
  app.use((req, res, next) => {
    // Only gate API / app traffic when coming from an actual external LAN/VPN socket
    const socketAddr = req.socket?.remoteAddress || '';
    const cleanSocket = socketAddr.startsWith('::ffff:') ? socketAddr.slice(7) : socketAddr;
    const isDirectLoopbackSocket = cleanSocket === '127.0.0.1' || cleanSocket === '::1';

    if (!isDirectLoopbackSocket) {
      const config = serverController.getConfig();
      if (!serverController.isLanAccessAllowedOnPrimaryPort()) {
        res.status(403).json({
          error: 'Network hosting is currently disabled on the Chamber Draft host.',
        });
        return;
      }
      const parts = cleanSocket.split('.').map(Number);
      const isTailscaleSocket =
        parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
      if (isTailscaleSocket && !config.remoteAccessEnabled) {
        res.status(403).json({
          error: 'Remote Tailscale access is disabled by the Chamber Draft administrator.',
        });
        return;
      }
    }
    next();
  });

  // ==================== AUTH & DEVICE REGISTRATION ROUTES ====================
  app.get('/api/auth/session', (req, res) => {
    const config = serverController.getConfig();
    const auth = resolveAuthContext(req, db, config);
    res.json({
      authenticated: auth.authenticated,
      authRequired: auth.authRequired,
      standaloneLocalMode: auth.standaloneLocalMode,
      needsInitialAdminSetup: auth.needsInitialAdminSetup,
      networkHostingEnabled: config.networkHostingEnabled,
      isLoopbackRequest: auth.isLoopback,
      csrfToken: auth.csrfToken,
      currentUser: auth.user ? db.toPublicUser(auth.user) : null,
      currentDevice: auth.device
        ? {
            id: auth.device.id,
            deviceName: auth.device.deviceName,
            deviceType: auth.device.deviceType,
            approvalStatus: auth.device.approvalStatus,
            isLocalHost: auth.device.isLocalHost,
          }
        : null,
      deviceStatus: auth.deviceStatus,
      deviceReason: auth.deviceReason,
    });
  });

  app.post('/api/auth/setup-admin', async (req, res) => {
    if (db.countAdmins() > 0) {
      res.status(409).json({
        error: 'An administrator account already exists. Sign in with administrator credentials.',
      });
      return;
    }

    const { username, displayName, password } = req.body || {};
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanDisplay = String(displayName || username || 'Chief Advocate').trim();
    const rawPassword = String(password || '');

    if (cleanUsername.length < 3 || !/^[a-z0-9._-]+$/.test(cleanUsername)) {
      res.status(400).json({
        error: 'Username must be at least 3 characters (letters, numbers, ., _, -).',
      });
      return;
    }
    if (rawPassword.length < 8) {
      res.status(400).json({ error: 'Administrator password must be at least 8 characters.' });
      return;
    }

    const passwordHash = await hashPasswordArgon2id(rawPassword);
    const adminUser = db.createUser({
      username: cleanUsername,
      displayName: cleanDisplay,
      role: 'admin',
      passwordHash,
    });

    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || '');
    const meta = detectDeviceMetaFromUserAgent(ua);
    const deviceSecret = generateOpaqueToken(32);
    const hostDevice = db.registerDevice({
      deviceName: isDirectLoopbackHost(req) ? 'Primary Windows Chamber Host' : `Admin ${meta.deviceType}`,
      deviceType: meta.deviceType,
      browserInfo: meta.browserInfo,
      userAgent: ua,
      ipAddress: ip,
      registrationTokenHash: sha256Hex(deviceSecret),
      requestedUsername: adminUser.username,
      assignedUserId: adminUser.id,
      approvalStatus: 'approved',
      isLocalHost: isDirectLoopbackHost(req),
      approvedBy: adminUser.username,
    });

    const config = serverController.getConfig();
    const sessionToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(24);
    const expiresAt = new Date(Date.now() + config.sessionTtlMinutes * 60_000).toISOString();

    db.createSession({
      tokenHash: sha256Hex(sessionToken),
      csrfToken,
      userId: adminUser.id,
      deviceId: hostDevice.id,
      ipAddress: ip,
      userAgent: ua,
      expiresAt,
    });
    db.updateUserLoginSuccess(adminUser.id);
    db.touchDeviceLogin(hostDevice.id, ip);

    appendSetCookie(res, DEVICE_CRED_COOKIE_NAME, `${hostDevice.id}:${deviceSecret}`, req, 365 * 86400);
    appendSetCookie(res, SESSION_COOKIE_NAME, sessionToken, req, config.sessionTtlMinutes * 60);

    db.appendAudit({
      action: 'Initial Administrator Account Created',
      category: 'Auth',
      actorUserId: adminUser.id,
      actorUsername: adminUser.username,
      deviceId: hostDevice.id,
      ipAddress: ip,
      outcome: 'success',
      details: `Administrator "${adminUser.username}" initialized with Argon2id credentials.`,
    });

    res.status(201).json({
      authenticated: true,
      user: adminUser,
      device: {
        id: hostDevice.id,
        deviceName: hostDevice.deviceName,
        deviceType: hostDevice.deviceType,
        approvalStatus: hostDevice.approvalStatus,
        isLocalHost: hostDevice.isLocalHost,
      },
      csrfToken,
    });
  });

  app.post('/api/devices/register', (req, res) => {
    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || '');
    const { invitationCode, deviceName, deviceType, requestedUsername } = req.body || {};

    const cleanCode = String(invitationCode || '').trim().toUpperCase();
    const cleanName = String(deviceName || '').trim();
    if (!cleanCode || !cleanName) {
      res.status(400).json({ error: 'Device name and administrator invitation code are required.' });
      return;
    }

    const inv = db.findInvitationByCodeHash(sha256Hex(cleanCode));
    if (!inv || inv.isRevoked) {
      db.appendAudit({
        action: 'Invalid Device Registration Attempt',
        category: 'Device',
        ipAddress: ip,
        outcome: 'denied',
        details: `Rejected device registration "${cleanName}" — invalid or revoked invitation code.`,
      });
      res.status(403).json({ error: 'Invalid or revoked device invitation credential.' });
      return;
    }
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      res.status(403).json({ error: 'This device invitation credential has expired.' });
      return;
    }
    if (inv.usesCount >= inv.maxUses) {
      res.status(403).json({ error: 'This device invitation credential has already been used.' });
      return;
    }

    const uaMeta = detectDeviceMetaFromUserAgent(ua);
    const deviceSecret = generateOpaqueToken(32);
    const registered = db.registerDevice({
      deviceName: cleanName.slice(0, 80),
      deviceType: String(deviceType || uaMeta.deviceType).slice(0, 40),
      browserInfo: uaMeta.browserInfo,
      userAgent: ua,
      ipAddress: ip,
      registrationTokenHash: sha256Hex(deviceSecret),
      invitationId: inv.id,
      requestedUsername: requestedUsername ? String(requestedUsername).trim().toLowerCase() : null,
      assignedUserId: inv.assignedUserId || null,
      approvalStatus: 'pending',
      isLocalHost: false,
    });
    db.incrementInvitationUse(inv.id);

    appendSetCookie(res, DEVICE_CRED_COOKIE_NAME, `${registered.id}:${deviceSecret}`, req, 365 * 86400);

    db.appendAudit({
      action: 'Device Registration Submitted',
      category: 'Device',
      deviceId: registered.id,
      ipAddress: ip,
      resourceType: 'device',
      resourceId: registered.id,
      outcome: 'success',
      details: `Device "${registered.deviceName}" (${registered.deviceType} / ${registered.browserInfo}) requested approval (invitation ${inv.codeHint}).`,
    });

    res.status(201).json({
      registered: true,
      deviceId: registered.id,
      deviceName: registered.deviceName,
      deviceType: registered.deviceType,
      browserInfo: registered.browserInfo,
      approvalStatus: registered.approvalStatus,
      registeredAt: registered.registeredAt,
    });
  });

  app.get('/api/devices/registration-status', (req, res) => {
    const cred = parseDeviceCredentialFromRequest(req);
    if (!cred) {
      res.json({ registered: false, approvalStatus: 'unregistered' });
      return;
    }
    const found = db.getDeviceById(cred.deviceId);
    if (!found || found.registrationTokenHash !== sha256Hex(cred.deviceSecret)) {
      res.json({ registered: false, approvalStatus: 'unregistered' });
      return;
    }
    res.json({
      registered: true,
      deviceId: found.id,
      deviceName: found.deviceName,
      deviceType: found.deviceType,
      browserInfo: found.browserInfo,
      approvalStatus: found.approvalStatus,
      assignedUsername: found.assignedUsername || null,
      registeredAt: found.registeredAt,
    });
  });

  app.post('/api/auth/login', async (req, res) => {
    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || '');
    const config = serverController.getConfig();

    const throttle = checkIpThrottle(ip);
    if (throttle.blocked) {
      res.status(429).json({
        error: `Too many failed login attempts from this address. Try again in ${throttle.retryAfterSeconds} seconds.`,
      });
      return;
    }

    const { username, password, totpCode } = req.body || {};
    const cleanUsername = String(username || '').trim().toLowerCase();
    const rawPassword = String(password || '');
    if (!cleanUsername || !rawPassword) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const user = db.getUserByUsername(cleanUsername);
    if (!user || !user.isActive) {
      recordIpFailure(ip, config.maxFailedLoginAttempts, config.lockoutMinutes);
      db.appendAudit({
        action: 'Failed Login Attempt',
        category: 'Auth',
        actorUsername: cleanUsername,
        ipAddress: ip,
        outcome: 'denied',
        details: `Login failed for unknown or inactive user "${cleanUsername}".`,
      });
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
      const remainingSec = Math.ceil((new Date(user.lockedUntil).getTime() - Date.now()) / 1000);
      db.appendAudit({
        action: 'Locked Account Login Attempt',
        category: 'Auth',
        actorUserId: user.id,
        actorUsername: user.username,
        ipAddress: ip,
        outcome: 'denied',
        details: `Account "${user.username}" is temporarily locked (${remainingSec}s remaining).`,
      });
      res.status(429).json({
        error: `Account temporarily locked after repeated failed attempts. Retry in ${Math.ceil(remainingSec / 60)} minute(s).`,
      });
      return;
    }

    const passwordValid = await verifyPasswordArgon2id(user.passwordHash, rawPassword);
    if (!passwordValid) {
      const nextFailures = (user.failedAttempts || 0) + 1;
      const shouldLock = nextFailures >= config.maxFailedLoginAttempts;
      const lockedUntil = shouldLock
        ? new Date(Date.now() + config.lockoutMinutes * 60_000).toISOString()
        : null;
      db.updateUserLoginFailure(user.id, nextFailures, lockedUntil);
      recordIpFailure(ip, config.maxFailedLoginAttempts, config.lockoutMinutes);

      db.appendAudit({
        action: 'Failed Login Attempt',
        category: 'Auth',
        actorUserId: user.id,
        actorUsername: user.username,
        ipAddress: ip,
        outcome: 'denied',
        details: shouldLock
          ? `Invalid password for "${user.username}". Account locked for ${config.lockoutMinutes} minutes.`
          : `Invalid password for "${user.username}" (attempt ${nextFailures}/${config.maxFailedLoginAttempts}).`,
      });

      res.status(401).json({
        error: shouldLock
          ? `Account locked for ${config.lockoutMinutes} minutes due to repeated failed attempts.`
          : 'Invalid username or password.',
      });
      return;
    }

    // Optional Two-Factor Authentication (TOTP)
    if (user.totpEnabled && user.totpSecret) {
      if (!totpCode) {
        res.status(200).json({ requiresTotp: true, authenticated: false });
        return;
      }
      if (!verifyTotpCode(user.totpSecret, String(totpCode))) {
        db.appendAudit({
          action: 'Failed 2FA Verification',
          category: 'Auth',
          actorUserId: user.id,
          actorUsername: user.username,
          ipAddress: ip,
          outcome: 'denied',
          details: `Invalid two-factor authentication code for "${user.username}".`,
        });
        res.status(401).json({ error: 'Invalid two-factor authentication code.', requiresTotp: true });
        return;
      }
    }

    // Verify device registration & approval
    const devCred = parseDeviceCredentialFromRequest(req);
    let device = devCred ? db.getDeviceById(devCred.deviceId) : null;
    if (device && (!devCred || device.registrationTokenHash !== sha256Hex(devCred.deviceSecret))) {
      device = null;
    }

    // If Admin logs in directly from the local Windows PC host and has no host device cookie yet, issue one
    if (!device && user.role === 'admin' && isDirectLoopbackHost(req)) {
      const uaMeta = detectDeviceMetaFromUserAgent(ua);
      const secret = generateOpaqueToken(32);
      device = db.registerDevice({
        deviceName: 'Primary Windows Chamber Host',
        deviceType: uaMeta.deviceType,
        browserInfo: uaMeta.browserInfo,
        userAgent: ua,
        ipAddress: ip,
        registrationTokenHash: sha256Hex(secret),
        assignedUserId: user.id,
        approvalStatus: 'approved',
        isLocalHost: true,
        approvedBy: user.username,
      });
      appendSetCookie(res, DEVICE_CRED_COOKIE_NAME, `${device.id}:${secret}`, req, 365 * 86400);
    }

    if (!device) {
      db.appendAudit({
        action: 'Unregistered Device Login Denied',
        category: 'Device',
        actorUserId: user.id,
        actorUsername: user.username,
        ipAddress: ip,
        outcome: 'denied',
        details: `Login rejected for "${user.username}" from unregistered device.`,
      });
      res.status(403).json({
        error: 'This device is not registered with Chamber Draft. Submit a device registration request using an administrator invitation code.',
        deviceStatus: 'unregistered',
      });
      return;
    }

    if (device.approvalStatus !== 'approved') {
      db.appendAudit({
        action: 'Unapproved Device Login Denied',
        category: 'Device',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: device.id,
        ipAddress: ip,
        outcome: 'denied',
        details: `Login rejected for "${user.username}" — device "${device.deviceName}" status is ${device.approvalStatus}.`,
      });
      res.status(403).json({
        error: `Device access denied (status: ${device.approvalStatus}). Contact the Chamber Draft administrator.`,
        deviceStatus: device.approvalStatus,
      });
      return;
    }

    // Enforce device -> assigned user binding for non-admin users
    if (user.role !== 'admin' && device.assignedUserId && device.assignedUserId !== user.id) {
      db.appendAudit({
        action: 'Device-User Assignment Mismatch',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: device.id,
        ipAddress: ip,
        outcome: 'denied',
        details: `User "${user.username}" attempted to log in on device "${device.deviceName}" assigned to another user.`,
      });
      res.status(403).json({
        error: 'This device is assigned to a different authorized Chamber user.',
      });
      return;
    }

    clearIpFailure(ip);
    db.updateUserLoginSuccess(user.id);
    db.touchDeviceLogin(device.id, ip);

    const sessionToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(24);
    const expiresAt = new Date(Date.now() + config.sessionTtlMinutes * 60_000).toISOString();
    db.createSession({
      tokenHash: sha256Hex(sessionToken),
      csrfToken,
      userId: user.id,
      deviceId: device.id,
      ipAddress: ip,
      userAgent: ua,
      expiresAt,
    });

    appendSetCookie(res, SESSION_COOKIE_NAME, sessionToken, req, config.sessionTtlMinutes * 60);

    db.appendAudit({
      action: 'Successful Login',
      category: 'Auth',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: device.id,
      ipAddress: ip,
      outcome: 'success',
      details: `User "${user.username}" (${user.role}) signed in from device "${device.deviceName}".`,
    });

    res.json({
      authenticated: true,
      user: db.toPublicUser(user),
      device: {
        id: device.id,
        deviceName: device.deviceName,
        deviceType: device.deviceType,
        approvalStatus: device.approvalStatus,
        isLocalHost: device.isLocalHost,
      },
      csrfToken,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const config = serverController.getConfig();
    const auth = resolveAuthContext(req, db, config);
    if (auth.sessionId) {
      db.revokeSessionById(auth.sessionId);
      db.appendAudit({
        action: 'User Logged Out',
        category: 'Auth',
        actorUserId: auth.user?.id,
        actorUsername: auth.user?.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        outcome: 'success',
        details: `Session ended for "${auth.user?.username || 'user'}".`,
      });
    }
    clearCookie(res, SESSION_COOKIE_NAME, req);
    res.json({ ok: true });
  });

  app.post('/api/auth/change-password', requireAuth, async (req, res) => {
    const auth = req.chamberAuth!;
    if (auth.standaloneLocalMode || !auth.user) {
      res.status(400).json({ error: 'Create an administrator account first.' });
      return;
    }
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) {
      res.status(400).json({ error: 'Current password and new password (8+ chars) are required.' });
      return;
    }
    const valid = await verifyPasswordArgon2id(auth.user.passwordHash, String(currentPassword));
    if (!valid) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const newHash = await hashPasswordArgon2id(String(newPassword));
    db.updateUserPassword(auth.user.id, newHash);
    db.appendAudit({
      action: 'Password Changed',
      category: 'Auth',
      actorUserId: auth.user.id,
      actorUsername: auth.user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
      details: `User "${auth.user.username}" updated their Argon2id password.`,
    });
    res.json({ ok: true });
  });

  app.post('/api/auth/totp-setup', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (auth.standaloneLocalMode || !auth.user) {
      res.status(400).json({ error: 'Create a user account first.' });
      return;
    }
    const secret = generateTotpSecret();
    db.setUserTotp(auth.user.id, secret, false);
    res.json({
      secret,
      otpauthUri: buildTotpUri(secret, auth.user.username),
    });
  });

  app.post('/api/auth/totp-verify', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const code = String(req.body?.code || '');
    const user = auth.user ? db.getUserById(auth.user.id) : null;
    if (!user || !user.totpSecret) {
      res.status(400).json({ error: 'Generate a 2FA secret first.' });
      return;
    }
    if (!verifyTotpCode(user.totpSecret, code)) {
      res.status(400).json({ error: 'Invalid 6-digit verification code.' });
      return;
    }
    db.setUserTotp(user.id, user.totpSecret, true);
    db.appendAudit({
      action: 'Two-Factor Authentication Enabled',
      category: 'Auth',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
      details: `TOTP 2FA enabled for "${user.username}".`,
    });
    res.json({ ok: true, totpEnabled: true });
  });

  app.post('/api/auth/totp-disable', requireAuth, async (req, res) => {
    const auth = req.chamberAuth!;
    const password = String(req.body?.password || '');
    if (!auth.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const valid = await verifyPasswordArgon2id(auth.user.passwordHash, password);
    if (!valid) {
      res.status(401).json({ error: 'Password verification failed.' });
      return;
    }
    db.setUserTotp(auth.user.id, null, false);
    db.appendAudit({
      action: 'Two-Factor Authentication Disabled',
      category: 'Auth',
      actorUserId: auth.user.id,
      actorUsername: auth.user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
      details: `TOTP 2FA disabled for "${auth.user.username}".`,
    });
    res.json({ ok: true, totpEnabled: false });
  });

  // ==================== CENTRALIZED VAULT BOOTSTRAP & IMPORT ====================
  app.get('/api/vault/bootstrap', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const isAdmin = user.role === 'admin';

    const cases = db.listCases().map((row) => ({
      ...row.matter,
      canEdit: canEditCase(user, row),
      canDelete: canDeleteCase(user, row),
    }));

    const drafts = db.listDrafts().map((row) => ({
      ...row.draft,
      canEdit: canEditDraft(user, row),
      canDelete: canDeleteDraft(user, row),
    }));

    const documents = db.listDocuments().map((row) => ({
      ...row.doc,
      canEdit: canModifyOrDeleteDocument(user, row),
      canDelete: canModifyOrDeleteDocument(user, row),
    }));

    const templates = db.listTemplates().filter((t) => isAdmin || t.isApprovedMaster);
    const proceedings = db.listProceedings();
    const knowledge = db.listKnowledge();
    const rawSettings = db.getSettings();
    const safeSettings: SecuritySettings = isAdmin
      ? rawSettings
      : {
          ...rawSettings,
          passcodeHash: undefined,
          customGeminiApiKey: undefined,
        };
    const mentionMemoFormat = db.getMentionMemoFormat();
    const mentionMemos = db.listMentionMemoRecords().map((m) => ({
      ...m.record,
      isProtectedExisting: m.isProtectedExisting,
      ownerUserId: m.ownerUserId,
      canEdit: canModifyMentionMemoRecord(user, m),
      canDelete: canModifyMentionMemoRecord(user, m),
    }));
    const auditLog = canViewAuditLogs(user) ? db.listAuditLogs(250) : [];

    res.json({
      cases,
      drafts,
      templates,
      documents,
      proceedings,
      knowledge,
      auditLog,
      settings: safeSettings,
      mentionMemoFormat,
      mentionMemos,
    });
  });

  app.post('/api/vault/import-local', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    const payload = req.body || {};
    const existingCaseIds = new Set(db.listCases().map((c) => c.id));
    const existingDraftIds = new Set(db.listDrafts().map((d) => d.id));
    const existingTplIds = new Set(db.listTemplates().map((t) => t.id));
    const existingDocIds = new Set(db.listDocuments().map((d) => d.id));
    const existingKnowledgeIds = new Set(db.listKnowledge().map((k) => k.id));

    let importedCount = 0;

    if (Array.isArray(payload.cases)) {
      for (const c of payload.cases as CaseMatter[]) {
        if (c?.id && !existingCaseIds.has(c.id)) {
          db.upsertCase({
            matter: c,
            origin: 'existing',
            isProtectedExisting: true,
            ownerUserId: auth.user?.id,
            ownerUsername: auth.user?.username,
          });
          importedCount++;
        }
      }
    }

    if (Array.isArray(payload.drafts)) {
      for (const d of payload.drafts as LegalDraft[]) {
        if (d?.id && !existingDraftIds.has(d.id)) {
          db.upsertDraft({
            draft: d,
            origin: 'existing',
            isProtectedExisting: true,
            ownerUserId: auth.user?.id,
            ownerUsername: auth.user?.username,
            storageFolder: 'Existing Documents',
            editedByUserId: auth.user!.id,
            editedByUsername: auth.user!.username,
            changeSummary: 'Imported existing draft into central database',
          });
          importedCount++;
        }
      }
    }

    if (Array.isArray(payload.templates)) {
      for (const t of payload.templates as MasterTemplate[]) {
        if (t?.id && !existingTplIds.has(t.id)) {
          db.upsertTemplate(t, auth.user?.id);
          importedCount++;
        }
      }
    }

    if (Array.isArray(payload.documents)) {
      for (const doc of payload.documents as GeneratedDocument[]) {
        if (doc?.id && !existingDocIds.has(doc.id)) {
          db.upsertDocument({
            doc,
            origin: 'existing',
            isProtectedExisting: true,
            ownerUserId: auth.user?.id,
            ownerUsername: auth.user?.username,
            diskFolder: 'Existing Documents',
          });
          importedCount++;
        }
      }
    }

    if (Array.isArray(payload.knowledge)) {
      for (const k of payload.knowledge as KnowledgeNote[]) {
        if (k?.id && !existingKnowledgeIds.has(k.id)) {
          db.upsertKnowledge(k);
          importedCount++;
        }
      }
    }

    if (payload.mentionMemoFormat && !db.getMentionMemoFormat()) {
      db.saveMentionMemoFormat(payload.mentionMemoFormat as MentionMemoFormat);
      importedCount++;
    }

    if (Array.isArray(payload.mentionMemos)) {
      const existingIds = new Set(db.listMentionMemoRecords().map((r) => r.record.id));
      for (const m of payload.mentionMemos as MentionMemoRecord[]) {
        if (m?.id && !existingIds.has(m.id)) {
          db.upsertMentionMemoRecord(m, auth.user?.id, true);
          importedCount++;
        }
      }
    }

    db.appendAudit({
      action: 'Imported Local Chamber Vault to Central Server',
      category: 'Server',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
      details: `Imported ${importedCount} existing local record(s) into SQLite & Chamber Draft/Existing Documents.`,
    });

    res.json({ ok: true, importedCount });
  });

  // ==================== CASES (MATTERS) ====================
  app.post('/api/cases', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const matter = req.body as CaseMatter;
    if (!matter || !matter.id || !matter.title) {
      res.status(400).json({ error: 'Case id and title are required.' });
      return;
    }

    const existing = db.getCaseMeta(matter.id);
    if (existing) {
      if (!canEditCase(user, existing)) {
        db.appendAudit({
          action: 'Blocked Unauthorized Case Edit',
          category: 'Permission',
          actorUserId: user.id,
          actorUsername: user.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          resourceType: 'case',
          resourceId: matter.id,
          outcome: 'denied',
          details: `User "${user.username}" attempted to modify protected existing case "${existing.matter.title}".`,
        });
        res.status(403).json({
          error: 'Existing chamber cases are read-only for remote users.',
        });
        return;
      }
      const saved = db.upsertCase({
        matter,
        origin: existing.origin,
        isProtectedExisting: existing.isProtectedExisting,
        ownerUserId: existing.ownerUserId,
        ownerUsername: existing.ownerUsername,
      });
      res.json({
        caseMatter: {
          ...saved.matter,
          canEdit: canEditCase(user, saved),
          canDelete: canDeleteCase(user, saved),
        },
      });
      return;
    }

    if (!canCreateCase(user)) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const isAdmin = user.role === 'admin';
    const saved = db.upsertCase({
      matter,
      origin: isAdmin ? 'existing' : 'new_remote',
      isProtectedExisting: isAdmin,
      ownerUserId: user.id,
      ownerUsername: user.username,
    });
    db.appendAudit({
      action: 'Created Case Matter',
      category: 'Case',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'case',
      resourceId: saved.id,
      outcome: 'success',
      details: `Created case "${saved.matter.title}".`,
    });
    res.status(201).json({
      caseMatter: {
        ...saved.matter,
        canEdit: canEditCase(user, saved),
        canDelete: canDeleteCase(user, saved),
      },
    });
  });

  app.put('/api/cases/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existing = db.getCaseMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Case matter not found.' });
      return;
    }
    if (!canEditCase(user, existing)) {
      db.appendAudit({
        action: 'Blocked Unauthorized Case Modification',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'case',
        resourceId: existing.id,
        outcome: 'denied',
        details: `Remote user "${user.username}" attempted PUT /api/cases/${existing.id}.`,
      });
      res.status(403).json({ error: 'Protected existing case cannot be modified by remote user.' });
      return;
    }
    const matter = { ...(req.body as CaseMatter), id: existing.id };
    const saved = db.upsertCase({
      matter,
      origin: existing.origin,
      isProtectedExisting: existing.isProtectedExisting,
      ownerUserId: existing.ownerUserId,
      ownerUsername: existing.ownerUsername,
    });
    res.json({
      caseMatter: {
        ...saved.matter,
        canEdit: canEditCase(user, saved),
        canDelete: canDeleteCase(user, saved),
      },
    });
  });

  app.delete('/api/cases/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existing = db.getCaseMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Case matter not found.' });
      return;
    }
    if (!canDeleteCase(user, existing)) {
      db.appendAudit({
        action: 'Blocked Unauthorized Case Deletion',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'case',
        resourceId: existing.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted DELETE /api/cases/${existing.id}.`,
      });
      res.status(403).json({ error: 'Only administrator can delete case matters.' });
      return;
    }
    db.deleteCase(existing.id);
    db.appendAudit({
      action: 'Deleted Case Matter',
      category: 'Case',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'case',
      resourceId: existing.id,
      outcome: 'success',
      details: `Deleted case "${existing.matter.title}".`,
    });
    res.json({ ok: true });
  });

  // ==================== DRAFTS (STRICT RBAC + COPY FROM EXISTING) ====================
  app.post('/api/drafts', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const draft = req.body as LegalDraft;
    if (!draft || !draft.id || !draft.matterTitle) {
      res.status(400).json({ error: 'Draft id and matterTitle are required.' });
      return;
    }

    const existing = db.getDraftMeta(draft.id);
    if (existing) {
      if (!canEditDraft(user, existing)) {
        db.appendAudit({
          action: 'Permission Violation: Edit Existing Draft Blocked',
          category: 'Permission',
          actorUserId: user.id,
          actorUsername: user.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          resourceType: 'draft',
          resourceId: existing.id,
          outcome: 'denied',
          details: `Remote user "${user.username}" attempted to overwrite protected draft "${existing.draft.matterTitle}" (${existing.id}).`,
        });
        res.status(403).json({
          error:
            'Existing drafts are protected and cannot be modified. Use "CREATE NEW DRAFT FROM EXISTING DOCUMENT" to create an editable copy.',
        });
        return;
      }

      const saved = db.upsertDraft({
        draft: { ...draft, version: Math.max(draft.version || 1, existing.draft.version || 1) },
        origin: existing.origin,
        isProtectedExisting: existing.isProtectedExisting,
        ownerUserId: existing.ownerUserId,
        ownerUsername: existing.ownerUsername,
        copiedFromDraftId: existing.copiedFromDraftId,
        storageFolder: (existing.storageFolder as 'Existing Documents' | 'New Drafts' | 'User Documents') || 'New Drafts',
        editedByUserId: user.id,
        editedByUsername: user.username,
        changeSummary: 'Updated permitted draft',
      });
      db.appendAudit({
        action: 'Modified Draft',
        category: 'Draft',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'draft',
        resourceId: saved.id,
        outcome: 'success',
        details: `Updated draft "${saved.draft.matterTitle}" (v${saved.draft.version}).`,
      });
      res.json({
        draft: {
          ...saved.draft,
          canEdit: canEditDraft(user, saved),
          canDelete: canDeleteDraft(user, saved),
        },
      });
      return;
    }

    if (!canCreateDraft(user)) {
      res.status(403).json({ error: 'Not authorized to create drafts.' });
      return;
    }

    const isAdmin = user.role === 'admin';
    // When Admin creates a draft on the central server, mark existing/protected if in standalone/admin chamber,
    // while remote users create new drafts in New Drafts/.
    const saved = db.upsertDraft({
      draft,
      origin: isAdmin ? 'existing' : 'new',
      isProtectedExisting: isAdmin,
      ownerUserId: user.id,
      ownerUsername: user.username,
      storageFolder: isAdmin ? 'Existing Documents' : 'New Drafts',
      editedByUserId: user.id,
      editedByUsername: user.username,
      changeSummary: 'Created new draft',
    });

    db.appendAudit({
      action: 'Created New Draft',
      category: 'Draft',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'draft',
      resourceId: saved.id,
      outcome: 'success',
      details: `Created draft "${saved.draft.matterTitle}" in ${saved.storageFolder}/.`,
    });

    res.status(201).json({
      draft: {
        ...saved.draft,
        canEdit: canEditDraft(user, saved),
        canDelete: canDeleteDraft(user, saved),
      },
    });
  });

  app.put('/api/drafts/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existing = db.getDraftMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Draft not found.' });
      return;
    }
    if (!canEditDraft(user, existing)) {
      db.appendAudit({
        action: 'Permission Violation: Edit Existing Draft Blocked',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'draft',
        resourceId: existing.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted PUT /api/drafts/${existing.id} on protected draft "${existing.draft.matterTitle}".`,
      });
      res.status(403).json({
        error:
          'Existing drafts cannot be edited by remote users. Use "CREATE NEW DRAFT FROM EXISTING DOCUMENT" instead.',
      });
      return;
    }

    const incoming = req.body as LegalDraft;
    const saved = db.upsertDraft({
      draft: { ...incoming, id: existing.id },
      origin: existing.origin,
      isProtectedExisting: existing.isProtectedExisting,
      ownerUserId: existing.ownerUserId,
      ownerUsername: existing.ownerUsername,
      copiedFromDraftId: existing.copiedFromDraftId,
      storageFolder: (existing.storageFolder as 'Existing Documents' | 'New Drafts' | 'User Documents') || 'New Drafts',
      editedByUserId: user.id,
      editedByUsername: user.username,
      changeSummary: 'Edited draft content',
    });

    db.appendAudit({
      action: 'Modified Draft',
      category: 'Draft',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'draft',
      resourceId: saved.id,
      outcome: 'success',
      details: `Updated draft "${saved.draft.matterTitle}" (v${saved.draft.version}).`,
    });

    res.json({
      draft: {
        ...saved.draft,
        canEdit: canEditDraft(user, saved),
        canDelete: canDeleteDraft(user, saved),
      },
    });
  });

  app.delete('/api/drafts/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existing = db.getDraftMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Draft not found.' });
      return;
    }
    if (!canDeleteDraft(user, existing)) {
      db.appendAudit({
        action: 'Permission Violation: Delete Existing Draft Blocked',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'draft',
        resourceId: existing.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted DELETE /api/drafts/${existing.id} on protected draft "${existing.draft.matterTitle}".`,
      });
      res.status(403).json({
        error: 'Existing drafts cannot be deleted.',
      });
      return;
    }

    db.deleteDraft(existing.id);
    db.appendAudit({
      action: 'Deleted Draft',
      category: 'Draft',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'draft',
      resourceId: existing.id,
      outcome: 'success',
      details: `Deleted draft "${existing.draft.matterTitle}" (${existing.id}).`,
    });
    res.json({ ok: true });
  });

  // PART 6C: CREATE NEW DRAFT FROM EXISTING DOCUMENT
  app.post('/api/drafts/:id/copy', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    if (!canCopyDraft(user)) {
      res.status(403).json({ error: 'Not authorized to copy draft.' });
      return;
    }

    const original = db.getDraftMeta(req.params.id);
    if (!original) {
      res.status(404).json({ error: 'Original draft not found.' });
      return;
    }

    const now = new Date().toISOString();
    const newDraftId = `draft-copy-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const customTitle = String(req.body?.newTitle || '').trim();
    const clonedDraft: LegalDraft = {
      ...JSON.parse(JSON.stringify(original.draft)),
      id: newDraftId,
      matterTitle: customTitle || `${original.draft.matterTitle} (Copy)`,
      approvalStatus: 'Working Draft',
      approvedBy: undefined,
      approvedAt: undefined,
      version: 1,
      origin: 'copied',
      isProtectedExisting: false,
      ownerUserId: user.id,
      ownerUsername: user.username,
      copiedFromDraftId: original.id,
      storageFolder: 'New Drafts',
      createdAt: now,
      updatedAt: now,
    };

    const saved = db.upsertDraft({
      draft: clonedDraft,
      origin: 'copied',
      isProtectedExisting: false,
      ownerUserId: user.id,
      ownerUsername: user.username,
      copiedFromDraftId: original.id,
      storageFolder: 'New Drafts',
      editedByUserId: user.id,
      editedByUsername: user.username,
      changeSummary: `Created independent copy from existing draft ${original.id}`,
    });

    db.appendAudit({
      action: 'Document Duplicated (Create New Draft from Existing Document)',
      category: 'Draft',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'draft',
      resourceId: saved.id,
      outcome: 'success',
      details: `User "${user.username}" created editable copy ${saved.id} from existing draft ${original.id} ("${original.draft.matterTitle}"). Original left unchanged.`,
    });

    res.status(201).json({
      draft: {
        ...saved.draft,
        canEdit: canEditDraft(user, saved),
        canDelete: canDeleteDraft(user, saved),
      },
      originalDraftId: original.id,
    });
  });

  app.get('/api/drafts/:id/versions', requireAuth, (req, res) => {
    const existing = db.getDraftMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Draft not found.' });
      return;
    }
    res.json({ versions: db.listDraftVersions(existing.id) });
  });

  // ==================== GENERATED DOCUMENTS ====================
  app.post('/api/documents', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const doc = req.body as GeneratedDocument;
    if (!doc || !doc.id || !doc.fileName) {
      res.status(400).json({ error: 'Document id and fileName are required.' });
      return;
    }

    const existingDoc = db.getDocumentMeta(doc.id);
    if (existingDoc) {
      if (!canModifyOrDeleteDocument(user, existingDoc)) {
        db.appendAudit({
          action: 'Permission Violation: Overwrite Existing Document Blocked',
          category: 'Permission',
          actorUserId: user.id,
          actorUsername: user.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          resourceType: 'document',
          resourceId: existingDoc.id,
          outcome: 'denied',
          details: `Remote user "${user.username}" attempted to overwrite existing document "${existingDoc.doc.fileName}".`,
        });
        res.status(403).json({
          error: 'Existing documents cannot be overwritten, renamed, or replaced.',
        });
        return;
      }
    }

    const linkedDraft = doc.draftId ? db.getDraftMeta(doc.draftId) : null;
    if (!canCreateDocument(user, linkedDraft)) {
      db.appendAudit({
        action: 'Permission Violation: Unauthorized Document Generation',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'document',
        resourceId: doc.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted to attach a new document to a protected draft (${doc.draftId}).`,
      });
      res.status(403).json({
        error: 'Cannot generate/save a document directly onto a protected existing draft. Copy the draft first.',
      });
      return;
    }

    const isAdmin = user.role === 'admin';
    const saved = db.upsertDocument({
      doc,
      origin: existingDoc ? existingDoc.origin : isAdmin ? 'existing' : 'new',
      isProtectedExisting: existingDoc ? existingDoc.isProtectedExisting : isAdmin,
      ownerUserId: existingDoc ? existingDoc.ownerUserId : user.id,
      ownerUsername: existingDoc ? existingDoc.ownerUsername : user.username,
      diskFolder: isAdmin ? 'Generated Documents' : 'User Documents',
    });

    db.appendAudit({
      action: 'Generated Document Stored',
      category: 'Document',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'document',
      resourceId: saved.id,
      outcome: 'success',
      details: `Saved ${saved.doc.format} "${saved.doc.fileName}" (${saved.doc.fileSizeBytes} bytes).`,
    });

    res.status(existingDoc ? 200 : 201).json({
      document: {
        ...saved.doc,
        canEdit: canModifyOrDeleteDocument(user, saved),
        canDelete: canModifyOrDeleteDocument(user, saved),
      },
    });
  });

  app.put('/api/documents/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existingDoc = db.getDocumentMeta(req.params.id);
    if (!existingDoc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (!canModifyOrDeleteDocument(user, existingDoc)) {
      db.appendAudit({
        action: 'Permission Violation: Modify/Rename Existing Document Blocked',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'document',
        resourceId: existingDoc.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted PUT /api/documents/${existingDoc.id} ("${existingDoc.doc.fileName}").`,
      });
      res.status(403).json({
        error: 'Existing documents cannot be modified, renamed, or replaced by remote users.',
      });
      return;
    }
    const saved = db.upsertDocument({
      doc: { ...(req.body as GeneratedDocument), id: existingDoc.id },
      origin: existingDoc.origin,
      isProtectedExisting: existingDoc.isProtectedExisting,
      ownerUserId: existingDoc.ownerUserId,
      ownerUsername: existingDoc.ownerUsername,
    });
    res.json({
      document: {
        ...saved.doc,
        canEdit: true,
        canDelete: true,
      },
    });
  });

  app.delete('/api/documents/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existingDoc = db.getDocumentMeta(req.params.id);
    if (!existingDoc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (!canModifyOrDeleteDocument(user, existingDoc)) {
      db.appendAudit({
        action: 'Permission Violation: Delete Existing Document Blocked',
        category: 'Permission',
        actorUserId: user.id,
        actorUsername: user.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'document',
        resourceId: existingDoc.id,
        outcome: 'denied',
        details: `User "${user.username}" attempted DELETE /api/documents/${existingDoc.id} ("${existingDoc.doc.fileName}").`,
      });
      res.status(403).json({
        error: 'Existing documents cannot be deleted by remote users.',
      });
      return;
    }
    db.deleteDocument(existingDoc.id);
    db.appendAudit({
      action: 'Deleted Document',
      category: 'Document',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'document',
      resourceId: existingDoc.id,
      outcome: 'success',
      details: `Deleted document "${existingDoc.doc.fileName}".`,
    });
    res.json({ ok: true });
  });

  app.post('/api/documents/:id/access', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const existingDoc = db.getDocumentMeta(req.params.id);
    if (!existingDoc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const mode = req.body?.mode === 'download' ? 'download' : 'view';
    db.touchDocumentAccessed(existingDoc.id);
    db.appendAudit({
      action: mode === 'download' ? 'Document Downloaded' : 'Document Viewed',
      category: 'Document',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'document',
      resourceId: existingDoc.id,
      outcome: 'success',
      details: `${mode === 'download' ? 'Downloaded' : 'Opened'} "${existingDoc.doc.fileName}" (${existingDoc.doc.format}).`,
    });
    res.json({ ok: true });
  });

  app.post('/api/documents/:id/copy-draft', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const docMeta = db.getDocumentMeta(req.params.id);
    if (!docMeta) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const linkedDraft = docMeta.doc.draftId ? db.getDraftMeta(docMeta.doc.draftId) : null;
    const now = new Date().toISOString();
    const newDraftId = `draft-copy-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    const baseDraft: LegalDraft = linkedDraft
      ? JSON.parse(JSON.stringify(linkedDraft.draft))
      : {
          id: newDraftId,
          matterId: docMeta.doc.matterId,
          matterTitle: docMeta.doc.matterTitle,
          proceedingName: 'Copied Document Draft',
          court: 'High Court of Madhya Pradesh at Jabalpur',
          language: 'English',
          parts: docMeta.doc.htmlPreview
            ? [
                {
                  id: 'part-memo',
                  title: 'Memo of Petition',
                  role: 'memo',
                  isOptional: false,
                  enabled: true,
                  startOnNewPage: false,
                  htmlContent: docMeta.doc.htmlPreview,
                },
              ]
            : [],
          content: {
            causeTitle: '',
            synopsisAndDates: '',
            factsSection: docMeta.doc.textPreview || '',
            groundsSection: '',
            prayerSection: '',
            verificationAndAffidavit: '',
          },
          renderedFullText: docMeta.doc.textPreview || '',
          approvalStatus: 'Working Draft',
          missingInformationChecklist: [],
          unverifiedAuthoritiesAlert: [],
          transitionalLawNote: '',
          generationSource: 'Manual Edit',
          version: 1,
          createdAt: now,
          updatedAt: now,
        };

    const copiedDraft: LegalDraft = {
      ...baseDraft,
      id: newDraftId,
      matterTitle: `${baseDraft.matterTitle} (Copy)`,
      approvalStatus: 'Working Draft',
      approvedBy: undefined,
      approvedAt: undefined,
      version: 1,
      origin: 'copied',
      isProtectedExisting: false,
      ownerUserId: user.id,
      ownerUsername: user.username,
      copiedFromDraftId: linkedDraft?.id || docMeta.id,
      storageFolder: 'New Drafts',
      createdAt: now,
      updatedAt: now,
    };

    const saved = db.upsertDraft({
      draft: copiedDraft,
      origin: 'copied',
      isProtectedExisting: false,
      ownerUserId: user.id,
      ownerUsername: user.username,
      copiedFromDraftId: linkedDraft?.id || docMeta.id,
      storageFolder: 'New Drafts',
      editedByUserId: user.id,
      editedByUsername: user.username,
      changeSummary: `Created independent editable draft copy from document ${docMeta.doc.fileName}`,
    });

    db.appendAudit({
      action: 'Document Duplicated (Create New Draft from Existing Document)',
      category: 'Draft',
      actorUserId: user.id,
      actorUsername: user.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'document',
      resourceId: docMeta.id,
      outcome: 'success',
      details: `Created editable draft copy ${saved.id} from existing document "${docMeta.doc.fileName}". Original unchanged.`,
    });

    res.status(201).json({
      draft: {
        ...saved.draft,
        canEdit: canEditDraft(user, saved),
        canDelete: canDeleteDraft(user, saved),
      },
    });
  });

  // ==================== MASTER TEMPLATES (ADMIN ONLY MUTATION) ====================
  app.post('/api/templates', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (!canModifyTemplates(auth.user)) {
      db.appendAudit({
        action: 'Permission Violation: Modify Master Template Blocked',
        category: 'Permission',
        actorUserId: auth.user?.id,
        actorUsername: auth.user?.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'template',
        resourceId: req.body?.id,
        outcome: 'denied',
        details: `Non-admin "${auth.user?.username}" attempted to create/modify master template.`,
      });
      res.status(403).json({ error: 'Only administrator can create or modify master templates.' });
      return;
    }
    const tpl = req.body as MasterTemplate;
    if (!tpl || !tpl.id || !tpl.name) {
      res.status(400).json({ error: 'Template id and name are required.' });
      return;
    }
    const saved = db.upsertTemplate(tpl, auth.user?.id);
    db.appendAudit({
      action: 'Saved Master Template',
      category: 'Template',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'template',
      resourceId: saved.id,
      outcome: 'success',
      details: `Saved master template "${saved.name}".`,
    });
    res.json({ template: saved });
  });

  app.delete('/api/templates/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (!canModifyTemplates(auth.user)) {
      db.appendAudit({
        action: 'Permission Violation: Delete Master Template Blocked',
        category: 'Permission',
        actorUserId: auth.user?.id,
        actorUsername: auth.user?.username,
        deviceId: auth.device?.id,
        ipAddress: getClientIp(req),
        resourceType: 'template',
        resourceId: req.params.id,
        outcome: 'denied',
        details: `Non-admin "${auth.user?.username}" attempted to delete master template ${req.params.id}.`,
      });
      res.status(403).json({ error: 'Only administrator can delete master templates.' });
      return;
    }
    db.deleteTemplate(req.params.id);
    db.appendAudit({
      action: 'Deleted Master Template',
      category: 'Template',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'template',
      resourceId: req.params.id,
      outcome: 'success',
      details: `Removed master template ${req.params.id}.`,
    });
    res.json({ ok: true });
  });

  // ==================== PROCEEDINGS, KNOWLEDGE, MENTION MEMOS, SETTINGS ====================
  app.put('/api/proceedings', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (!canModifyProceedings(auth.user)) {
      res.status(403).json({ error: 'Only administrator can modify the Proceeding Library.' });
      return;
    }
    const categories = req.body?.proceedings as ProceedingCategory[];
    if (!Array.isArray(categories)) {
      res.status(400).json({ error: 'proceedings array is required.' });
      return;
    }
    db.replaceProceedings(categories);
    res.json({ ok: true });
  });

  app.post('/api/knowledge', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const note = req.body as KnowledgeNote;
    if (!note || !note.id || !note.title) {
      res.status(400).json({ error: 'Knowledge note id and title are required.' });
      return;
    }
    db.upsertKnowledge(note);
    db.appendAudit({
      action: 'Saved Knowledge Note',
      category: 'Case',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'knowledge',
      resourceId: note.id,
      outcome: 'success',
      details: `Saved knowledge note "${note.title}".`,
    });
    res.json({ note });
  });

  app.put('/api/mention-memos/format', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (!canModifyMentionMemoFormat(auth.user)) {
      res.status(403).json({ error: 'Only administrator can modify the master Mention Memo format.' });
      return;
    }
    const format = (req.body?.format as MentionMemoFormat | null) || null;
    db.saveMentionMemoFormat(format);
    res.json({ ok: true });
  });

  app.post('/api/mention-memos', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const record = req.body as MentionMemoRecord;
    if (!record || !record.id) {
      res.status(400).json({ error: 'Mention memo id is required.' });
      return;
    }
    const existing = db.getMentionMemoRecordMeta(record.id);
    if (existing && !canModifyMentionMemoRecord(user, existing)) {
      res.status(403).json({ error: 'Cannot modify another user or protected Mention Memo.' });
      return;
    }
    db.upsertMentionMemoRecord(
      record,
      existing ? existing.ownerUserId : user.id,
      existing ? existing.isProtectedExisting : user.role === 'admin'
    );
    res.json({ record });
  });

  app.delete('/api/mention-memos/:id', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const user = auth.user!;
    const existing = db.getMentionMemoRecordMeta(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Mention memo not found.' });
      return;
    }
    if (!canModifyMentionMemoRecord(user, existing)) {
      res.status(403).json({ error: 'Cannot delete protected Mention Memo.' });
      return;
    }
    db.deleteMentionMemoRecord(req.params.id);
    res.json({ ok: true });
  });

  app.put('/api/settings', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    if (!canManageServerAndSecurity(auth.user)) {
      res.status(403).json({ error: 'Only administrator can modify central Chamber settings.' });
      return;
    }
    const next = req.body as SecuritySettings;
    db.saveSettings(next);
    db.appendAudit({
      action: 'Updated Chamber Settings',
      category: 'Security',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
      details: 'Administrator updated Chamber settings.',
    });
    res.json({ settings: db.getSettings() });
  });

  app.post('/api/audit-client', requireAuth, (req, res) => {
    const auth = req.chamberAuth!;
    const { action, category, details } = req.body || {};
    if (!action || !details) {
      res.status(400).json({ error: 'action and details required.' });
      return;
    }
    const entry = db.appendAudit({
      action: String(action).slice(0, 120),
      category: (category || 'Security') as any,
      details: String(details).slice(0, 500),
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      outcome: 'success',
    });
    res.json({ entry });
  });

  // ==================== ADMIN SERVER, DEVICE, USER & AUDIT MANAGEMENT ====================
  app.get('/api/admin/server-status', requireAdmin, async (_req, res) => {
    const snapshot = await serverController.getStatusSnapshot();
    res.json({
      status: snapshot,
      firewallCommand: buildWindowsFirewallCommand(snapshot.port),
    });
  });

  app.post('/api/admin/server/control', requireAdmin, async (req, res) => {
    const auth = req.chamberAuth!;
    const { action, port, configPatch } = req.body || {};
    try {
      let snapshot;
      if (action === 'enable_hosting' || action === 'start') {
        snapshot = await serverController.startLanServer();
        db.appendAudit({
          action: 'Network Server Started',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: `Network hosting enabled on 0.0.0.0:${snapshot.port}.`,
        });
      } else if (action === 'disable_hosting' || action === 'stop') {
        snapshot = await serverController.stopLanServer(action === 'disable_hosting');
        db.appendAudit({
          action: action === 'disable_hosting' ? 'Network Hosting Disabled' : 'Network Server Stopped',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: 'Network LAN access stopped.',
        });
      } else if (action === 'restart') {
        snapshot = await serverController.restartLanServer();
        db.appendAudit({
          action: 'Network Server Restarted',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: `Server restarted cleanly on port ${snapshot.port}.`,
        });
      } else if (action === 'set_port') {
        const numericPort = Number(port);
        snapshot = await serverController.updatePort(numericPort);
        db.appendAudit({
          action: 'Updated Server Port',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: `Configured HTTP port to ${numericPort}.`,
        });
      } else if (action === 'update_config') {
        const allowedPatch = configPatch || {};
        serverController.updateConfigFields({
          remoteAccessEnabled:
            typeof allowedPatch.remoteAccessEnabled === 'boolean'
              ? allowedPatch.remoteAccessEnabled
              : undefined,
          tailscaleHttpsUrl:
            typeof allowedPatch.tailscaleHttpsUrl === 'string'
              ? allowedPatch.tailscaleHttpsUrl.trim()
              : undefined,
          sessionTtlMinutes:
            typeof allowedPatch.sessionTtlMinutes === 'number' &&
            allowedPatch.sessionTtlMinutes >= 15 &&
            allowedPatch.sessionTtlMinutes <= 10080
              ? allowedPatch.sessionTtlMinutes
              : undefined,
          maxFailedLoginAttempts:
            typeof allowedPatch.maxFailedLoginAttempts === 'number' &&
            allowedPatch.maxFailedLoginAttempts >= 3 &&
            allowedPatch.maxFailedLoginAttempts <= 20
              ? allowedPatch.maxFailedLoginAttempts
              : undefined,
          lockoutMinutes:
            typeof allowedPatch.lockoutMinutes === 'number' &&
            allowedPatch.lockoutMinutes >= 1 &&
            allowedPatch.lockoutMinutes <= 1440
              ? allowedPatch.lockoutMinutes
              : undefined,
          requireTwoFactorForRemote:
            typeof allowedPatch.requireTwoFactorForRemote === 'boolean'
              ? allowedPatch.requireTwoFactorForRemote
              : undefined,
          requireAuthOnLocalhost:
            typeof allowedPatch.requireAuthOnLocalhost === 'boolean'
              ? allowedPatch.requireAuthOnLocalhost
              : undefined,
          autoStartOnBoot:
            typeof allowedPatch.autoStartOnBoot === 'boolean'
              ? allowedPatch.autoStartOnBoot
              : undefined,
          keepRunningInBackground:
            typeof allowedPatch.keepRunningInBackground === 'boolean'
              ? allowedPatch.keepRunningInBackground
              : undefined,
          firewallConfigured:
            typeof allowedPatch.firewallConfigured === 'boolean'
              ? allowedPatch.firewallConfigured
              : undefined,
        });
        snapshot = await serverController.getStatusSnapshot();
        db.appendAudit({
          action: 'Updated Server Security Configuration',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: 'Updated server remote access / session / lockout settings.',
        });
      } else if (action === 'backup_now') {
        const backup = storage.createDatabaseBackupSnapshot(storage.paths.databaseFile, 'admin');
        snapshot = await serverController.getStatusSnapshot();
        db.appendAudit({
          action: 'Central Database Backup Created',
          category: 'Server',
          actorUserId: auth.user?.id,
          actorUsername: auth.user?.username,
          deviceId: auth.device?.id,
          ipAddress: getClientIp(req),
          outcome: 'success',
          details: `Created backup ${backup.fileName} (${backup.sizeBytes} bytes).`,
        });
        res.json({
          status: snapshot,
          backup,
          firewallCommand: buildWindowsFirewallCommand(snapshot.port),
        });
        return;
      } else {
        res.status(400).json({ error: 'Unknown server control action.' });
        return;
      }

      res.json({
        status: snapshot,
        firewallCommand: buildWindowsFirewallCommand(snapshot.port),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Server control operation failed.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/admin/devices', requireAdmin, (_req, res) => {
    res.json({
      devices: db.listDevices(),
      invitations: db.listInvitations(),
    });
  });

  app.post('/api/admin/invitations', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    const { label, assignedUserId, maxUses, expiresInHours } = req.body || {};
    const cleanLabel = String(label || 'Authorized Device').trim().slice(0, 80);
    const rawCode = generateInvitationCode();
    const hours = Math.max(1, Math.min(720, Number(expiresInHours) || 24));
    const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString();
    const inv = db.createInvitation({
      codeHash: sha256Hex(rawCode),
      codeHint: maskInvitationCode(rawCode),
      label: cleanLabel,
      assignedUserId: assignedUserId ? String(assignedUserId) : null,
      maxUses: Math.max(1, Math.min(50, Number(maxUses) || 1)),
      expiresAt,
      createdBy: auth.user!.username,
    });
    db.appendAudit({
      action: 'Issued Device Invitation Credential',
      category: 'Device',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'invitation',
      resourceId: inv.id,
      outcome: 'success',
      details: `Issued invitation "${inv.label}" (${inv.codeHint}, maxUses=${inv.maxUses}).`,
    });
    res.status(201).json({
      invitation: inv,
      rawInvitationCode: rawCode,
    });
  });

  app.delete('/api/admin/invitations/:id', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    db.revokeInvitation(req.params.id);
    db.appendAudit({
      action: 'Revoked Device Invitation',
      category: 'Device',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'invitation',
      resourceId: req.params.id,
      outcome: 'success',
      details: `Revoked invitation ${req.params.id}.`,
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/devices/:id/:decision', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    const { id, decision } = req.params;
    const { assignedUserId, notes } = req.body || {};

    const statusMap: Record<string, 'approved' | 'rejected' | 'suspended' | 'revoked'> = {
      approve: 'approved',
      activate: 'approved',
      reject: 'rejected',
      suspend: 'suspended',
      revoke: 'revoked',
    };
    const nextStatus = statusMap[decision];
    if (!nextStatus) {
      res.status(400).json({ error: 'Invalid device action.' });
      return;
    }

    const updated = db.updateDeviceStatus(id, nextStatus, {
      assignedUserId: assignedUserId !== undefined ? assignedUserId : undefined,
      approvedBy: auth.user?.username,
      notes: typeof notes === 'string' ? notes : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }

    const actionLabels: Record<string, string> = {
      approve: 'Device Approved',
      activate: 'Device Reactivated',
      reject: 'Device Rejected',
      suspend: 'Device Suspended',
      revoke: 'Device Revoked',
    };

    db.appendAudit({
      action: actionLabels[decision],
      category: 'Device',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'device',
      resourceId: updated.id,
      outcome: 'success',
      details: `${actionLabels[decision]}: "${updated.deviceName}" (${updated.id})${
        updated.assignedUsername ? ` assigned to ${updated.assignedUsername}` : ''
      }.`,
    });

    res.json({ device: updated });
  });

  app.get('/api/admin/sessions', requireAdmin, (req, res) => {
    res.json({ sessions: db.listActiveSessions(req.chamberAuth?.sessionId) });
  });

  app.delete('/api/admin/sessions/:id', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    db.revokeSessionById(req.params.id);
    db.appendAudit({
      action: 'Terminated Active Session',
      category: 'Security',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'session',
      resourceId: req.params.id,
      outcome: 'success',
      details: `Administrator terminated session ${req.params.id}.`,
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/users', requireAdmin, (_req, res) => {
    res.json({ users: db.listUsers() });
  });

  app.post('/api/admin/users', requireAdmin, async (req, res) => {
    const auth = req.chamberAuth!;
    const { username, displayName, role, password } = req.body || {};
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanDisplay = String(displayName || '').trim();
    const cleanRole: UserRole =
      role === 'admin' || role === 'advocate' || role === 'clerk' ? role : 'advocate';
    const rawPassword = String(password || '');

    if (cleanUsername.length < 3 || !/^[a-z0-9._-]+$/.test(cleanUsername)) {
      res.status(400).json({ error: 'Username must be at least 3 characters (letters, numbers, ., _, -).' });
      return;
    }
    if (!cleanDisplay) {
      res.status(400).json({ error: 'Display name is required.' });
      return;
    }
    if (rawPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    if (db.getUserByUsername(cleanUsername)) {
      res.status(409).json({ error: `Username "${cleanUsername}" already exists.` });
      return;
    }

    const passwordHash = await hashPasswordArgon2id(rawPassword);
    const created = db.createUser({
      username: cleanUsername,
      displayName: cleanDisplay,
      role: cleanRole,
      passwordHash,
    });

    db.appendAudit({
      action: 'Created Chamber User Account',
      category: 'Auth',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'user',
      resourceId: created.id,
      outcome: 'success',
      details: `Created user "${created.username}" (${created.role}).`,
    });
    res.status(201).json({ user: created });
  });

  app.post('/api/admin/users/:id/reset-password', requireAdmin, async (req, res) => {
    const auth = req.chamberAuth!;
    const target = db.getUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const passwordHash = await hashPasswordArgon2id(newPassword);
    db.updateUserPassword(target.id, passwordHash);
    db.revokeSessionsByUser(target.id);
    db.appendAudit({
      action: 'Administrator Reset User Password',
      category: 'Auth',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'user',
      resourceId: target.id,
      outcome: 'success',
      details: `Administrator reset password for "${target.username}" and revoked active sessions.`,
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/users/:id/toggle-active', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    const target = db.getUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (target.id === auth.user?.id) {
      res.status(400).json({ error: 'Cannot deactivate your own active administrator account.' });
      return;
    }
    const nextActive = !target.isActive;
    db.setUserActive(target.id, nextActive);
    db.appendAudit({
      action: nextActive ? 'Activated User Account' : 'Deactivated User Account',
      category: 'Auth',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'user',
      resourceId: target.id,
      outcome: 'success',
      details: `Set "${target.username}" active=${nextActive}.`,
    });
    res.json({ ok: true, isActive: nextActive });
  });

  app.post('/api/admin/users/:id/totp-disable', requireAdmin, (req, res) => {
    const auth = req.chamberAuth!;
    const target = db.getUserById(req.params.id);
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    db.setUserTotp(target.id, null, false);
    db.appendAudit({
      action: 'Administrator Disabled User 2FA',
      category: 'Auth',
      actorUserId: auth.user?.id,
      actorUsername: auth.user?.username,
      deviceId: auth.device?.id,
      ipAddress: getClientIp(req),
      resourceType: 'user',
      resourceId: target.id,
      outcome: 'success',
      details: `Disabled TOTP 2FA for "${target.username}".`,
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/audit-logs', requireAdmin, (req, res) => {
    const limit = Number(req.query.limit) || 300;
    const category = typeof req.query.category === 'string' && req.query.category !== 'ALL'
      ? req.query.category
      : undefined;
    res.json({ auditLogs: db.listAuditLogs(limit, category) });
  });

  return { requireAuth, requireAdmin };
}
