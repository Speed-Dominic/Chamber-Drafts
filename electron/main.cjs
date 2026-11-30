'use strict';
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  nativeImage,
  shell,
} = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const APP_NAME = 'CHAMBER DRAFT';
const PREFERRED_PORTS = [47831, 47832, 47833, 47834, 47835];
const ENV_TEMPLATE =
  '# CHAMBER DRAFT settings\n' +
  '# Paste your Gemini API key after the = sign, save, then restart the app.\n' +
  'GEMINI_API_KEY=\n';

// Minimal valid 16x16 dark-navy PNG fallback for Windows System Tray when icon.ico is not bundled
const FALLBACK_TRAY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR42mNgGGjACMR7gfg/EDMyMTH9J8QmwQ1Y0A34D8T/iXADsRqwAKkB/4FYkBg3EKsBC4g24D8QEx1sYg0gKtjEGkBUsIk1gKhgE2sAUcEm1gCAvQ8f/c8mXAAAAABJRU5ErkJggg==';

process.env.NODE_ENV = 'production';
app.setAppUserModelId('com.chamberdraft.app');

let mainWindow = null;
let tray = null;
let origin = '';
let localPort = 47831;
let userDataDir = '';
let chamberDataDir = '';
let envPath = '';
let logFile = null;
let isQuitting = false;
let serverModule = null;

function log(...args) {
  const line =
    '[' +
    new Date().toISOString() +
    '] ' +
    args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ');
  try {
    if (logFile) fs.appendFileSync(logFile, line + '\n');
  } catch (_) {}
  console.log(line);
}

function readServerConfig() {
  try {
    const cfgPath = path.join(chamberDataDir, '.chamber-config', 'server-config.json');
    if (fs.existsSync(cfgPath)) {
      return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch (_) {}
  return {
    networkHostingEnabled: false,
    keepRunningInBackground: true,
    autoStartWithWindows: false,
    port: 3000,
  };
}

function detectLanUrl(port) {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        return `http://${addr.address}:${port}`;
      }
    }
  }
  return `http://localhost:${port}`;
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function pickPort() {
  for (const p of PREFERRED_PORTS) {
    if (await portIsFree(p)) return p;
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 47831;
      srv.close(() => resolve(port));
    });
  });
}

function waitForServer(port, timeoutMs) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      let settled = false;
      const next = (ok) => {
        if (settled) return;
        settled = true;
        if (ok) return resolve();
        if (Date.now() - start > timeoutMs) {
          return reject(new Error('The local Chamber Draft server did not start in time.'));
        }
        setTimeout(attempt, 300);
      };
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/health', timeout: 2000 },
        (res) => {
          res.resume();
          next(res.statusCode === 200);
        }
      );
      req.on('error', () => next(false));
      req.on('timeout', () => {
        req.destroy();
        next(false);
      });
    };
    attempt();
  });
}

function openExternalSafe(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function openEnvInNotepad() {
  try {
    spawn('notepad.exe', [envPath], { detached: true, stdio: 'ignore' }).unref();
  } catch (_) {
    shell.showItemInFolder(envPath);
  }
}

function showOrCreateMainWindow() {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  createWindow();
}

function syncWindowsLoginSetting(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--background'],
    });
  } catch (err) {
    log('LoginItemSettings warning:', err);
  }
}

function buildTrayMenu() {
  const cfg = readServerConfig();
  const hostingActive = Boolean(cfg.networkHostingEnabled);
  const lanPort = Number(cfg.port || 3000);
  const lanUrl = detectLanUrl(lanPort);
  const loginItems = app.getLoginItemSettings ? app.getLoginItemSettings() : { openAtLogin: false };

  return Menu.buildFromTemplate([
    {
      label: hostingActive ? `Hosting Active (${lanUrl})` : 'Local Chamber Mode (LAN Hosting Off)',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Open Chamber Draft',
      click: () => showOrCreateMainWindow(),
    },
    {
      label: 'Copy LAN Access URL',
      enabled: hostingActive,
      click: () => clipboard.writeText(lanUrl),
    },
    {
      label: 'Open Chamber Draft Data Folder',
      click: () => shell.openPath(chamberDataDir),
    },
    { type: 'separator' },
    {
      label: 'Start in Background with Windows',
      type: 'checkbox',
      checked: Boolean(loginItems.openAtLogin),
      click: (item) => syncWindowsLoginSetting(item.checked),
    },
    {
      label: 'Restart Server & App',
      click: async () => {
        isQuitting = true;
        try {
          if (serverModule && typeof serverModule.shutdownChamberServer === 'function') {
            await serverModule.shutdownChamberServer();
          }
        } catch (_) {}
        app.relaunch();
        app.exit(0);
      },
    },
    { type: 'separator' },
    {
      label: 'Stop Server & Quit',
      click: async () => {
        isQuitting = true;
        try {
          if (serverModule && typeof serverModule.shutdownChamberServer === 'function') {
            await serverModule.shutdownChamberServer();
          }
        } catch (_) {}
        app.quit();
      },
    },
  ]);
}

function ensureTray() {
  if (tray) {
    tray.setContextMenu(buildTrayMenu());
    return;
  }
  let trayImage = null;
  const icoPath = path.join(__dirname, 'build', 'icon.ico');
  if (fs.existsSync(icoPath)) {
    trayImage = nativeImage.createFromPath(icoPath);
  }
  if (!trayImage || trayImage.isEmpty()) {
    trayImage = nativeImage.createFromBuffer(Buffer.from(FALLBACK_TRAY_PNG_BASE64, 'base64'));
  }
  tray = new Tray(trayImage);
  tray.setToolTip('CHAMBER DRAFT — Central Legal Drafting Server');
  tray.setContextMenu(buildTrayMenu());
  tray.on('double-click', () => showOrCreateMainWindow());
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Edit Gemini API key (.env)', click: openEnvInNotepad },
        { label: 'Open Chamber Draft Data Folder', click: () => shell.openPath(chamberDataDir) },
        { label: 'Open App Logs Folder', click: () => shell.openPath(userDataDir) },
        {
          label: 'Restart app',
          click: () => {
            isQuitting = true;
            app.relaunch();
            app.exit(0);
          },
        },
        { type: 'separator' },
        {
          label: 'Hide to System Tray',
          click: () => {
            if (mainWindow) mainWindow.hide();
          },
        },
        {
          label: 'Stop Server & Quit',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    backgroundColor: '#F6F7F9',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());
  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) mainWindow.show();
  }, 5000);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: 'allow' };
    openExternalSafe(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    const cfg = readServerConfig();
    if (cfg.networkHostingEnabled || cfg.keepRunningInBackground) {
      event.preventDefault();
      mainWindow.hide();
      ensureTray();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(origin);
}

function fatal(err) {
  log('FATAL', err);
  try {
    dialog.showErrorBox(
      APP_NAME + ' failed to start',
      String((err && err.message) || err) + '\n\nLog file:\n' + (logFile || '(not available)')
    );
  } catch (_) {}
  app.exit(1);
}

async function boot() {
  userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  chamberDataDir = path.join(app.getPath('documents'), 'Chamber Draft');
  fs.mkdirSync(chamberDataDir, { recursive: true });

  logFile = path.join(userDataDir, 'chamber-draft.log');
  envPath = path.join(userDataDir, '.env');
  if (!fs.existsSync(envPath)) fs.writeFileSync(envPath, ENV_TEMPLATE, 'utf8');

  process.chdir(userDataDir);

  localPort = await pickPort();
  process.env.PORT = String(localPort);
  process.env.CHAMBER_BIND_HOST = '127.0.0.1';
  process.env.CHAMBER_LAN_PORT = String(readServerConfig().port || 3000);
  process.env.CHAMBER_DATA_DIR = chamberDataDir;

  origin = 'http://127.0.0.1:' + localPort;
  log('Starting Chamber Draft local origin:', origin, 'dataDir:', chamberDataDir);

  buildMenu();
  serverModule = await import(pathToFileURL(path.join(__dirname, 'server.mjs')).href);
  await waitForServer(localPort, 30000);
  log('Server is ready');

  ensureTray();
  setInterval(() => {
    if (tray) tray.setContextMenu(buildTrayMenu());
  }, 15000);

  const launchInBackground = process.argv.includes('--background');
  if (!launchInBackground) {
    createWindow();
  }
}

process.on('uncaughtException', (err) => log('uncaughtException', err));
process.on('unhandledRejection', (err) => log('unhandledRejection', err));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showOrCreateMainWindow();
  });
  app.on('before-quit', async () => {
    isQuitting = true;
    try {
      if (serverModule && typeof serverModule.shutdownChamberServer === 'function') {
        await serverModule.shutdownChamberServer();
      }
    } catch (_) {}
  });
  app.on('window-all-closed', () => {
    const cfg = readServerConfig();
    if (!isQuitting && (cfg.networkHostingEnabled || cfg.keepRunningInBackground)) {
      ensureTray();
      return;
    }
    app.quit();
  });
  app.whenReady().then(boot).catch(fatal);
}
