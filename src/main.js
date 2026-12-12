'use strict';
const { app, BrowserWindow, ipcMain, session, shell, net, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const log = require('electron-log');
const { autoUpdater } = require('electron-updater');

const KEYCHRON_VID = 0x3434;

// ---------- Настройки, которые нужны до запуска окна ----------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; }
}
function writeSettings(next) {
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 1)); } catch (e) { log.warn('settings write failed', e); }
}
const settings = readSettings();
// Аппаратное ускорение по умолчанию выключено: на некоторых видеокартах окно двоится
const gpuEnabled = settings.gpu === true;
if (!gpuEnabled) app.disableHardwareAcceleration();
let win = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: '#16181d',
    title: 'Keychron Configurator',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const ses = win.webContents.session;

  // WebHID: разрешаем доступ только к устройствам Keychron.
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'hid');
  ses.setDevicePermissionHandler((details) =>
    details.deviceType === 'hid' && details.device.vendorId === KEYCHRON_VID);

  // Окно выбора устройства: отдаём список в интерфейс, пользователь выбирает сам.
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const list = (details.deviceList || []).filter((d) => d.vendorId === KEYCHRON_VID);
    if (list.length <= 1) return callback(list[0] ? list[0].deviceId : '');
    const id = `pick-${Date.now()}`;
    ipcMain.once(id, (_e, deviceId) => callback(deviceId || ''));
    send('hid:pick', { id, devices: list.map((d) => ({ deviceId: d.deviceId, name: d.name, productId: d.productId })) });
  });

  // Подсветка «Как на экране»: отдаём основной монитор без системного окна выбора
  ses.setDisplayMediaRequestHandler((_req, callback) => {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then((sources) => {
      const primary = String(screen.getPrimaryDisplay().id);
      const src = sources.find((x) => x.display_id === primary) || sources[0];
      if (src) callback({ video: src });
      else callback({});
    }).catch(() => callback({}));
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// ---------- Встроенные описания клавиатур (работают без интернета) ----------
ipcMain.handle('defs:list', () => {
  const dir = path.join(__dirname, '..', 'definitions');
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    } catch (e) {
      log.warn('bad definition', f, e);
    }
  }
  return out;
});

ipcMain.handle('app:version', () => app.getVersion());

ipcMain.on('bg:throttle', (_e, on) => {
  if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!!on);
});

ipcMain.handle('gpu:get', () => gpuEnabled);
ipcMain.handle('gpu:set', (_e, on) => {
  writeSettings({ ...readSettings(), gpu: !!on });
  app.relaunch();
  app.exit(0);
});

// ---------- Последняя версия прошивки (сервер Keychron Launcher) ----------
ipcMain.handle('fw:latest', async (_e, vpid) => {
  const id = Number(vpid);
  if (!Number.isFinite(id)) return { error: 'bad id' };
  let lastErr = 'no answer';
  for (const host of ['https://launcher.keychron.com', 'https://launcher.keychron.cn']) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const r = await net.fetch(`${host}/vapi/v2/product/${id}`, { headers: { Client: 'launcher', Accept: 'application/json' }, signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) { lastErr = `HTTP ${r.status}`; continue; }
      const j = await r.json();
      const last = j && j.data && j.data.firmware && j.data.firmware.lasted;
      if (!last || !last.version) { lastErr = 'no firmware info'; continue; }
      return { version: String(last.version), date: last.updateTime || null, host };
    } catch (err) { lastErr = String(err && err.message || err); }
  }
  return { error: lastErr };
});

// ---------- Автообновление через GitHub Releases ----------
function setupUpdater() {
  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => send('update:status', { state: 'checking' }));
  autoUpdater.on('update-available', (i) => send('update:status', { state: 'available', version: i.version }));
  autoUpdater.on('update-not-available', () => send('update:status', { state: 'none' }));
  autoUpdater.on('download-progress', (p) => send('update:status', { state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => send('update:status', { state: 'ready', version: i.version }));
  autoUpdater.on('error', (e) => send('update:status', { state: 'error', message: String(e && e.message || e) }));

  const check = () => {
    if (!app.isPackaged) return send('update:status', { state: 'dev' });
    autoUpdater.checkForUpdates().catch((e) => log.warn('update check failed', e));
  };
  ipcMain.handle('update:check', () => check());
  // Сначала закрываем окна (и связь с клавиатурой), потом ставим обновление тихо и перезапускаем программу
  ipcMain.handle('update:install', () => {
    setImmediate(() => {
      app.removeAllListeners('window-all-closed');
      BrowserWindow.getAllWindows().forEach((w) => w.destroy());
      autoUpdater.quitAndInstall(true, true);
    });
  });

  setTimeout(check, 3000);
  setInterval(check, 4 * 60 * 60 * 1000);
}

// Только одна копия программы: повторный запуск открывает уже запущенное окно
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

app.whenReady().then(() => {
  if (!app.hasSingleInstanceLock()) return;
  createWindow();
  setupUpdater();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
