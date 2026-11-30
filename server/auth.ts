import crypto from 'node:crypto';
import type express from 'express';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import type { ChamberDatabase, StoredDeviceRecord, StoredUserRecord } from './db.ts';
import type { AuthSessionState, ServerConfigState } from '../src/types/legal';

export const SESSION_COOKIE_NAME = 'chamber_session';
export const DEVICE_CRED_COOKIE_NAME = 'chamber_device_cred';

const ARGON2ID_OPTIONS = {
  algorithm: 2,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export async function hashPasswordArgon2id(password: string): Promise<string> {
  return argon2Hash(password, ARGON2ID_OPTIONS);
}

export async function verifyPasswordArgon2id(hash: string, password: string): Promise<boolean> {
  if (!hash || !password) return false;
  try {
    return await argon2Verify(hash, password);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateOpaqueToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

export function generateInvitationCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let out = 'CHMB';
  for (let i = 0; i < 12; i++) {
    if (i % 4 === 0) out += '-';
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function maskInvitationCode(code: string): string {
  const cleaned = code.trim().toUpperCase();
  if (cleaned.length <= 8) return 'CHMB-****';
  return `${cleaned.slice(0, 9)}-••••-${cleaned.slice(-4)}`;
}

// ==================== RFC 6238 TOTP (2FA) ====================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpCode(secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, candidate: string, windowSteps = 1): boolean {
  const clean = String(candidate || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const now = Date.now();
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = generateTotpCode(secret, now + delta * 30_000);
    if (
      expected.length === clean.length &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))
    ) {
      return true;
    }
  }
  return false;
}

export function buildTotpUri(secret: string, username: string, issuer = 'CHAMBER DRAFT'): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ==================== COOKIE & REQUEST HELPERS ====================
export function parseCookies(req: express.Request): Record<string, string> {
  const header = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function isHttpsRequest(req: express.Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto === 'https');
}

export function appendSetCookie(
  res: express.Response,
  name: string,
  value: string,
  req: express.Request,
  maxAgeSeconds: number
): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (https) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  const existing = res.getHeader('Set-Cookie');
  const nextCookie = parts.join('; ');
  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, nextCookie]);
  } else if (typeof existing === 'string' && existing) {
    res.setHeader('Set-Cookie', [existing, nextCookie]);
  } else {
    res.setHeader('Set-Cookie', nextCookie);
  }
}

export function clearCookie(res: express.Response, name: string, req: express.Request): void {
  appendSetCookie(res, name, '', req, 0);
}

export function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  const raw = req.socket?.remoteAddress || req.ip || '127.0.0.1';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function isLoopbackIp(ip: string): boolean {
  const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

export function isDirectLoopbackHost(req: express.Request): boolean {
  const socketAddr = req.socket?.remoteAddress || '';
  const cleanSocket = socketAddr.startsWith('::ffff:') ? socketAddr.slice(7) : socketAddr;
  const hostHeader = String(req.headers.host || '').split(':')[0].toLowerCase();
  const hasProxyHeader = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);
  return (
    !hasProxyHeader &&
    (cleanSocket === '127.0.0.1' || cleanSocket === '::1') &&
    (hostHeader === 'localhost' || hostHeader === '127.0.0.1')
  );
}

export function detectDeviceMetaFromUserAgent(ua: string): {
  deviceType: string;
  browserInfo: string;
} {
  const s = ua || '';
  let deviceType = 'Desktop Browser';
  if (/ipad/i.test(s) || (/macintosh/i.test(s) && /mobile/i.test(s))) {
    deviceType = 'iPad / Tablet';
  } else if (/iphone/i.test(s)) {
    deviceType = 'iPhone';
  } else if (/android/i.test(s)) {
    deviceType = /mobile/i.test(s) ? 'Android Phone' : 'Android Tablet';
  } else if (/windows/i.test(s)) {
    deviceType = 'Windows PC';
  } else if (/macintosh|mac os/i.test(s)) {
    deviceType = 'Mac';
  } else if (/linux/i.test(s)) {
    deviceType = 'Linux';
  }

  let browser = 'Browser';
  if (/edg\//i.test(s)) browser = 'Microsoft Edge';
  else if (/chrome|crios/i.test(s)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(s)) browser = 'Firefox';
  else if (/safari/i.test(s)) browser = 'Safari';

  return { deviceType, browserInfo: browser };
}

// ==================== PROGRESSIVE THROTTLING ====================
const ipFailureMap = new Map<string, { count: number; lockedUntilMs: number }>();

export function checkIpThrottle(ip: string): { blocked: boolean; retryAfterSeconds: number } {
  const rec = ipFailureMap.get(ip);
  if (!rec) return { blocked: false, retryAfterSeconds: 0 };
  const now = Date.now();
  if (rec.lockedUntilMs > now) {
    return { blocked: true, retryAfterSeconds: Math.ceil((rec.lockedUntilMs - now) / 1000) };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

export function recordIpFailure(ip: string, maxAttempts: number, lockoutMinutes: number): void {
  const prev = ipFailureMap.get(ip) || { count: 0, lockedUntilMs: 0 };
  const count = prev.count + 1;
  const lockedUntilMs =
    count >= maxAttempts * 2 ? Date.now() + lockoutMinutes * 60_000 : prev.lockedUntilMs;
  ipFailureMap.set(ip, { count, lockedUntilMs });
}

export function clearIpFailure(ip: string): void {
  ipFailureMap.delete(ip);
}

// ==================== AUTH CONTEXT RESOLUTION ====================
export interface ResolvedAuthContext {
  authenticated: boolean;
  authRequired: boolean;
  standaloneLocalMode: boolean;
  needsInitialAdminSetup: boolean;
  isLoopback: boolean;
  user: StoredUserRecord | null;
  device: StoredDeviceRecord | null;
  sessionId?: string;
  csrfToken?: string;
  usedCookieAuth: boolean;
  deviceStatus: AuthSessionState['deviceStatus'];
  deviceReason?: string;
}

export function parseDeviceCredentialFromRequest(req: express.Request): {
  deviceId: string;
  deviceSecret: string;
} | null {
  const cookies = parseCookies(req);
  const rawHeader = req.header('x-chamber-device-cred') || '';
  const raw = rawHeader.trim() || cookies[DEVICE_CRED_COOKIE_NAME] || '';
  if (!raw || !raw.includes(':')) return null;
  const colonIdx = raw.indexOf(':');
  const deviceId = raw.slice(0, colonIdx).trim();
  const deviceSecret = raw.slice(colonIdx + 1).trim();
  if (!deviceId || !deviceSecret) return null;
  return { deviceId, deviceSecret };
}

export function resolveAuthContext(
  req: express.Request,
  db: ChamberDatabase,
  config: ServerConfigState
): ResolvedAuthContext {
  const ip = getClientIp(req);
  const loopback = isDirectLoopbackHost(req);
  const adminCount = db.countAdmins();
  const needsInitialAdminSetup = adminCount === 0;

  const cookies = parseCookies(req);
  const bearerHeader = req.header('authorization') || '';
  const bearerToken = bearerHeader.toLowerCase().startsWith('bearer ')
    ? bearerHeader.slice(7).trim()
    : '';
  const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
  const sessionToken = bearerToken || cookieToken;
  const usedCookieAuth = Boolean(!bearerToken && cookieToken);

  // Inspect device credential (cookie or header)
  const devCred = parseDeviceCredentialFromRequest(req);
  let device: StoredDeviceRecord | null = null;
  let deviceStatus: AuthSessionState['deviceStatus'] = 'unregistered';
  let deviceReason: string | undefined;

  if (devCred) {
    const found = db.getDeviceById(devCred.deviceId);
    if (found && found.registrationTokenHash === sha256Hex(devCred.deviceSecret)) {
      device = found;
      deviceStatus = found.approvalStatus;
      if (found.approvalStatus === 'pending') {
        deviceReason = 'Device registration is pending administrator approval.';
      } else if (found.approvalStatus === 'rejected') {
        deviceReason = 'This device registration request was rejected by the administrator.';
      } else if (found.approvalStatus === 'suspended') {
        deviceReason = 'This device has been temporarily suspended by the administrator.';
      } else if (found.approvalStatus === 'revoked') {
        deviceReason = 'Access for this device has been revoked by the administrator.';
      }
      db.touchDeviceSeen(found.id, ip);
    } else {
      deviceReason = 'Invalid device credential.';
    }
  }

  // Check active session if sessionToken present
  if (sessionToken) {
    const sess = db.getSessionByTokenHash(sha256Hex(sessionToken));
    if (sess && !sess.revokedAt && new Date(sess.expiresAt).getTime() > Date.now()) {
      const user = db.getUserById(sess.userId);
      const sessDevice = db.getDeviceById(sess.deviceId);
      if (
        user &&
        user.isActive &&
        sessDevice &&
        sessDevice.approvalStatus === 'approved' &&
        (sessDevice.isLocalHost || (device && device.id === sessDevice.id))
      ) {
        db.touchSessionActivity(sess.id);
        return {
          authenticated: true,
          authRequired: true,
          standaloneLocalMode: false,
          needsInitialAdminSetup,
          isLoopback: loopback,
          user,
          device: sessDevice,
          sessionId: sess.id,
          csrfToken: sess.csrfToken,
          usedCookieAuth,
          deviceStatus: 'approved',
        };
      }
    }
  }

  // Standalone local Windows mode: when network hosting is disabled AND no admin auth is required yet
  // (preserves existing standalone Chamber Draft experience before multi-device server mode is activated)
  const allowStandalone =
    !config.networkHostingEnabled && !config.requireAuthOnLocalhost && needsInitialAdminSetup;

  if (allowStandalone) {
    const syntheticLocalAdmin: StoredUserRecord = {
      id: 'local-standalone-admin',
      username: 'chamber-local',
      displayName: 'Local Chamber Admin',
      role: 'admin',
      passwordHash: '',
      totpEnabled: false,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      authenticated: true,
      authRequired: false,
      standaloneLocalMode: true,
      needsInitialAdminSetup,
      isLoopback: loopback,
      user: syntheticLocalAdmin,
      device: {
        id: 'local-host-standalone',
        deviceName: 'Windows Chamber Host',
        deviceType: 'Windows PC',
        browserInfo: 'Local Standalone',
        ipAddress: ip,
        userAgent: String(req.headers['user-agent'] || ''),
        registrationTokenHash: '',
        approvalStatus: 'approved',
        isLocalHost: true,
        registeredAt: new Date().toISOString(),
      },
      usedCookieAuth: false,
      deviceStatus: 'approved',
    };
  }

  return {
    authenticated: false,
    authRequired: true,
    standaloneLocalMode: false,
    needsInitialAdminSetup,
    isLoopback: loopback,
    user: null,
    device,
    usedCookieAuth,
    deviceStatus,
    deviceReason,
  };
}

export function verifyCsrfForRequest(req: express.Request, auth: ResolvedAuthContext): boolean {
  if (!auth.usedCookieAuth) return true;
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const headerToken = (req.header('x-csrf-token') || '').trim();
  if (!auth.csrfToken || !headerToken) return false;
  if (headerToken.length !== auth.csrfToken.length) return false;
  return crypto.timingSafeEqual(Buffer.from(headerToken), Buffer.from(auth.csrfToken));
}
