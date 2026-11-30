import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import type { Socket } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type express from 'express';
import type {
  NetworkInterfaceInfo,
  ServerConfigState,
  ServerStatusSnapshot,
  TailscaleStatusInfo,
} from '../src/types/legal';
import type { ChamberDatabase } from './db.ts';
import type { ChamberStorageManager } from './storage.ts';

const execFileAsync = promisify(execFile);

function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  // Tailscale uses CGNAT range 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 10) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

export function detectNetworkInterfaces(port: number): NetworkInterfaceInfo[] {
  const raw = os.networkInterfaces();
  const list: NetworkInterfaceInfo[] = [];

  for (const [name, addrs] of Object.entries(raw)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.internal) continue;
      const family = String(addr.family);
      if (family !== 'IPv4' && family !== '4') continue;
      // Ignore APIPA 169.254.x.x link-local unless nothing else exists
      if (addr.address.startsWith('169.254.')) continue;

      const kind: NetworkInterfaceInfo['kind'] =
        isTailscaleIpv4(addr.address) || /tailscale/i.test(name)
          ? 'tailscale'
          : isPrivateLanIpv4(addr.address)
            ? 'lan'
            : 'other';

      list.push({
        name,
        address: addr.address,
        netmask: addr.netmask || '255.255.255.0',
        kind,
        url: `http://${addr.address}:${port}`,
      });
    }
  }

  // Sort LAN Wi-Fi/Ethernet adapters first
  const score = (i: NetworkInterfaceInfo) => {
    let s = i.kind === 'lan' ? 0 : i.kind === 'other' ? 10 : 20;
    if (/wi-?fi|wlan|ethernet|en0|eth0/i.test(i.name)) s -= 3;
    if (/vEthernet|virtual|vmware|vbox|docker|wsl/i.test(i.name)) s += 8;
    return s;
  };
  return list.sort((a, b) => score(a) - score(b));
}

export async function detectTailscaleStatus(
  port: number,
  interfaces: NetworkInterfaceInfo[]
): Promise<TailscaleStatusInfo> {
  const tsInterface = interfaces.find((i) => i.kind === 'tailscale');
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
      timeout: 2500,
    });
    const parsed = JSON.parse(stdout) as {
      BackendState?: string;
      Self?: { DNSName?: string; TailscaleIPs?: string[] };
      CurrentTailnet?: { Name?: string };
    };
    const running = parsed.BackendState === 'Running';
    const ipv4 =
      parsed.Self?.TailscaleIPs?.find((ip) => ip.includes('.')) || tsInterface?.address;
    const magicDnsName = parsed.Self?.DNSName
      ? parsed.Self.DNSName.replace(/\.$/, '')
      : undefined;

    return {
      installed: true,
      running,
      ipv4,
      magicDnsName,
      tailnetName: parsed.CurrentTailnet?.Name,
      accessUrl: magicDnsName
        ? `https://${magicDnsName}`
        : ipv4
          ? `http://${ipv4}:${port}`
          : undefined,
      note: running
        ? 'Tailscale VPN connected. Enable Remote Access below to allow authorized tailnet devices.'
        : `Tailscale installed (state: ${parsed.BackendState || 'Stopped'}). Start Tailscale on Windows to connect remotely.`,
    };
  } catch {
    if (tsInterface) {
      return {
        installed: true,
        running: true,
        ipv4: tsInterface.address,
        accessUrl: `http://${tsInterface.address}:${port}`,
        note: 'Tailscale network adapter detected via OS network interface.',
      };
    }
    return {
      installed: false,
      running: false,
      note: 'Tailscale not detected on this machine. Install free Tailscale on Windows & remote devices for encrypted remote access outside your LAN.',
    };
  }
}

export function checkPortAvailable(port: number, host = '0.0.0.0'): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(port, host);
  });
}

export function buildWindowsFirewallCommand(port: number): string {
  return `netsh advfirewall firewall add rule name="CHAMBER DRAFT Server (Port ${port})" dir=in action=allow protocol=TCP localport=${port}`;
}

export class ChamberServerController {
  private readonly storage: ChamberStorageManager;
  private readonly db: ChamberDatabase;
  private appHandler: express.Express | null = null;

  private config: ServerConfigState;
  private primaryControlPort: number;
  private primaryServer: http.Server | null = null;
  private secondaryLanServer: http.Server | null = null;
  private lanServerRunning = false;
  private startedAt: string = new Date().toISOString();
  private lastError: string | null = null;
  private activeSockets = new Set<Socket>();

  constructor(storage: ChamberStorageManager, db: ChamberDatabase, defaultPort = 3000) {
    this.storage = storage;
    this.db = db;
    this.primaryControlPort = defaultPort;
    this.config = storage.loadServerConfig(defaultPort);
    // In production/server mode, if hosting was enabled previously, mark running on boot
    this.lanServerRunning = this.config.networkHostingEnabled;
  }

  attachExpressApp(app: express.Express, primaryServer?: http.Server, primaryPort?: number): void {
    this.appHandler = app;
    if (primaryServer) {
      this.primaryServer = primaryServer;
      this.trackSockets(primaryServer);
    }
    if (typeof primaryPort === 'number' && primaryPort > 0) {
      this.primaryControlPort = primaryPort;
    }
  }

  private trackSockets(srv: http.Server): void {
    srv.on('connection', (socket: Socket) => {
      this.activeSockets.add(socket);
      socket.once('close', () => {
        this.activeSockets.delete(socket);
      });
    });
  }

  getConfig(): ServerConfigState {
    return { ...this.config };
  }

  isLanAccessAllowedOnPrimaryPort(): boolean {
    return this.config.networkHostingEnabled && this.lanServerRunning;
  }

  private async closeSecondaryLanServer(): Promise<void> {
    if (!this.secondaryLanServer) return;
    const srv = this.secondaryLanServer;
    this.secondaryLanServer = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      setTimeout(() => resolve(), 1500);
    });
  }

  async startLanServer(): Promise<ServerStatusSnapshot> {
    this.lastError = null;
    if (!this.config.networkHostingEnabled) {
      this.config = this.storage.saveServerConfig({
        ...this.config,
        networkHostingEnabled: true,
        bindAddress: '0.0.0.0',
      });
    }

    if (this.config.port === this.primaryControlPort) {
      // Primary server is already bound to 0.0.0.0:primaryControlPort (in server.ts)
      // or in Electron if control port is 47831, config.port (3000) != primaryControlPort!
      this.lanServerRunning = true;
      this.startedAt = new Date().toISOString();
    } else {
      await this.closeSecondaryLanServer();
      if (!this.appHandler) {
        throw new Error('Express app handler not attached to server controller.');
      }
      const free = await checkPortAvailable(this.config.port, '0.0.0.0');
      if (!free) {
        this.lastError = `Port ${this.config.port} is already in use by another application.`;
        this.lanServerRunning = false;
        throw new Error(this.lastError);
      }

      await new Promise<void>((resolve, reject) => {
        const srv = http.createServer(this.appHandler!);
        this.trackSockets(srv);
        srv.once('error', (err) => {
          this.lastError = err.message;
          reject(err);
        });
        srv.listen(this.config.port, '0.0.0.0', () => {
          this.secondaryLanServer = srv;
          this.lanServerRunning = true;
          this.startedAt = new Date().toISOString();
          resolve();
        });
      });
    }

    return this.getStatusSnapshot();
  }

  async stopLanServer(disableHosting = false): Promise<ServerStatusSnapshot> {
    await this.closeSecondaryLanServer();
    this.lanServerRunning = false;
    if (disableHosting) {
      this.config = this.storage.saveServerConfig({
        ...this.config,
        networkHostingEnabled: false,
        bindAddress: '127.0.0.1',
      });
    }
    return this.getStatusSnapshot();
  }

  async restartLanServer(): Promise<ServerStatusSnapshot> {
    await this.stopLanServer(false);
    return this.startLanServer();
  }

  async updatePort(newPort: number): Promise<ServerStatusSnapshot> {
    if (!Number.isInteger(newPort) || newPort < 1024 || newPort > 65535) {
      throw new Error('Port must be an integer between 1024 and 65535.');
    }
    const wasRunning = this.lanServerRunning;
    if (wasRunning && this.config.port !== newPort) {
      await this.closeSecondaryLanServer();
    }
    this.config = this.storage.saveServerConfig({
      ...this.config,
      port: newPort,
    });
    if (wasRunning && this.config.networkHostingEnabled) {
      return this.startLanServer();
    }
    return this.getStatusSnapshot();
  }

  updateConfigFields(partial: Partial<ServerConfigState>): ServerConfigState {
    this.config = this.storage.saveServerConfig({
      ...this.config,
      ...partial,
      port: this.config.port,
      networkHostingEnabled:
        partial.networkHostingEnabled !== undefined
          ? partial.networkHostingEnabled
          : this.config.networkHostingEnabled,
    });
    return this.getConfig();
  }

  async getStatusSnapshot(): Promise<ServerStatusSnapshot> {
    const port = this.config.port;
    const interfaces = detectNetworkInterfaces(port);
    const tailscale = await detectTailscaleStatus(port, interfaces);
    const lanIfaces = interfaces.filter((i) => i.kind === 'lan');
    const lanUrls = lanIfaces.map((i) => i.url);
    const primaryLanUrl = lanUrls[0] || interfaces[0]?.url || null;

    const devices = this.db.listDevices();
    const sessions = this.db.listActiveSessions();
    const pendingCount = devices.filter((d) => d.approvalStatus === 'pending').length;

    const startedMs = new Date(this.startedAt).getTime();
    const uptimeSeconds = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));

    return {
      running: this.lanServerRunning,
      mode: this.config.networkHostingEnabled ? 'server' : 'standalone',
      hostingEnabled: this.config.networkHostingEnabled,
      boundHost: this.config.networkHostingEnabled ? '0.0.0.0' : '127.0.0.1',
      port,
      pid: process.pid,
      startedAt: this.startedAt,
      uptimeSeconds,
      localUrl: `http://localhost:${this.config.networkHostingEnabled ? port : this.primaryControlPort}`,
      primaryLanUrl,
      lanUrls,
      interfaces,
      tailscale,
      activeSocketCount: this.activeSockets.size,
      activeSessionCount: sessions.length,
      registeredDeviceCount: devices.length,
      pendingApprovalCount: pendingCount,
      storageRoot: this.storage.paths.rootDir,
      storageStats: this.storage.getDirectoryStats(),
      config: this.getConfig(),
      lastError: this.lastError,
    };
  }

  async shutdown(): Promise<void> {
    await this.closeSecondaryLanServer();
    if (this.primaryServer) {
      await new Promise<void>((resolve) => {
        this.primaryServer!.close(() => resolve());
        setTimeout(() => resolve(), 1500);
      });
    }
    this.db.close();
  }
}
