const { app, BrowserWindow, ipcMain, screen, shell, desktopCapturer } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');

const GSI_PORT = 43821;
const GSI_CFG_FILENAME = 'gamestate_integration_midway_codex.cfg';
const APP_ROOT = path.resolve(__dirname, '..');
const WATCHER_SCRIPT_PATH = path.join(APP_ROOT, 'scripts', 'dota_watcher.vbs');
const WATCHER_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const WATCHER_REG_NAME = 'MidwayAntiqueCodexWatcher';
const DOTA_POLL_INTERVAL_MS = 3000;

const isSmokeTest = process.argv.includes('--smoke-test');
const isSelfTest = process.argv.includes('--self-test');
const isTestMode = isSmokeTest || isSelfTest;

let mainWindow = null;
let highlightWindow = null;
let gsiServer = null;
let isCompactMode = process.argv.includes('--compact') || process.argv.includes('--overlay');
let isAlwaysOnTop = false;
let dotaPollTimer = null;
let wasDotaRunning = false;

// Persistent state file in Electron userData
function getStateFilePath() {
  return path.join(app.getPath('userData'), 'midway-codex-state.json');
}

const defaultPersistedState = {
  unlockedAntiques: [],
  autoUnlockFromGsi: true,
  startWithDota: true,
  closeWithDota: true,
  overlayOpacity: 0.94,
  lastSelectedHero: 'hoodwink',
  dotaPathOverride: '',
  companionBounds: { width: 1260, height: 840 },
  overlayBounds: null,
};

let persistedState = { ...defaultPersistedState };

function loadPersistedState() {
  try {
    const p = getStateFilePath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      persistedState = { ...defaultPersistedState, ...parsed };
    }
  } catch (err) {
    console.error('Failed to load state:', err);
  }
}

function savePersistedState() {
  try {
    const p = getStateFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(persistedState, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save state:', err);
  }
}

// Auto-detect Dota 2 installation path via common paths & Steam libraryfolders.vdf
function detectDotaGamePath() {
  if (persistedState.dotaPathOverride && fs.existsSync(persistedState.dotaPathOverride)) {
    return persistedState.dotaPathOverride;
  }
  const candidates = [
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\dota 2 beta\\game\\dota',
    'C:\\Program Files\\Steam\\steamapps\\common\\dota 2 beta\\game\\dota',
    'D:\\SteamLibrary\\steamapps\\common\\dota 2 beta\\game\\dota',
    'E:\\SteamLibrary\\steamapps\\common\\dota 2 beta\\game\\dota',
    'D:\\Steam\\steamapps\\common\\dota 2 beta\\game\\dota',
  ];

  const vdfPaths = [
    'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf',
    'C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf',
  ];
  for (const vp of vdfPaths) {
    try {
      if (fs.existsSync(vp)) {
        const txt = fs.readFileSync(vp, 'utf8');
        const re = /"path"\s+"([^"]+)"/g;
        let m;
        while ((m = re.exec(txt)) !== null) {
          const lib = m[1].replace(/\\\\/g, '\\');
          candidates.unshift(path.join(lib, 'steamapps', 'common', 'dota 2 beta', 'game', 'dota'));
        }
      }
    } catch (_) {}
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function getGsiStatus() {
  const dotaPath = detectDotaGamePath();
  if (!dotaPath) {
    return {
      dotaFound: false,
      dotaPath: null,
      cfgInstalled: false,
      cfgPath: null,
      port: GSI_PORT,
      serverListening: Boolean(gsiServer && gsiServer.listening),
    };
  }
  const cfgPath = path.join(dotaPath, 'cfg', 'gamestate_integration', GSI_CFG_FILENAME);
  return {
    dotaFound: true,
    dotaPath,
    cfgInstalled: fs.existsSync(cfgPath),
    cfgPath,
    port: GSI_PORT,
    serverListening: Boolean(gsiServer && gsiServer.listening),
  };
}

function installGsiConfig() {
  const status = getGsiStatus();
  if (!status.dotaFound || !status.dotaPath) {
    return { ok: false, error: 'Could not locate Dota 2 installation folder automatically.' };
  }
  const dir = path.join(status.dotaPath, 'cfg', 'gamestate_integration');
  const cfgPath = path.join(dir, GSI_CFG_FILENAME);
  const content = `"Midway of Madness Antique Codex Integration"
{
    "uri"           "http://127.0.0.1:${GSI_PORT}/"
    "timeout"       "5.0"
    "buffer"        "0.1"
    "throttle"      "0.2"
    "heartbeat"     "10.0"
    "data"
    {
        "provider"      "1"
        "map"           "1"
        "player"        "1"
        "hero"          "1"
        "abilities"     "0"
        "items"         "1"
        "events"        "0"
        "buildings"     "0"
        "league"        "0"
        "draft"         "1"
    }
}
`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cfgPath, content, 'utf8');
    return { ok: true, status: getGsiStatus() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function removeGsiConfig() {
  const status = getGsiStatus();
  if (status.cfgPath && fs.existsSync(status.cfgPath)) {
    try {
      fs.unlinkSync(status.cfgPath);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  return { ok: true, status: getGsiStatus() };
}

// Normalize Dota 2 / Dark Carnival hero names (e.g. npc_dota_hero_hoodwink_dc -> hoodwink)
function normalizeHeroId(rawName) {
  if (!rawName || typeof rawName !== 'string') return null;
  let h = rawName.trim().toLowerCase();
  h = h.replace(/^npc_dota_hero_/, '');
  h = h.replace(/_dc$/, '');
  if (!h || h === 'none' || h === 'empty') return null;
  return h;
}

// Live GSI Telemetry State
let liveGsi = {
  connected: false,
  lastHeartbeatAt: 0,
  dotaProcessRunning: false,
  heroId: null,
  rawHeroName: null,
  heroLevel: 0,
  gold: null,
  gameState: null,
  customGameName: null,
  inventory: [], // array of item names in slot0..slot8 + stash
  isSimulated: false,
};

function parseGsiPayload(payload) {
  if (!payload || typeof payload !== 'object') return;

  const isSim = Boolean(payload._simulated);
  const rawHero = payload?.hero?.name || null;
  const heroId = normalizeHeroId(rawHero);
  const heroLevel = typeof payload?.hero?.level === 'number' ? payload.hero.level : 0;
  const gold = typeof payload?.player?.gold === 'number' ? payload.player.gold : null;
  const gameState = payload?.map?.game_state || null;
  const customGameName = payload?.map?.customgamename || payload?.map?.name || null;

  const inv = [];
  if (payload.items && typeof payload.items === 'object') {
    // Check active inventory (slot0..slot5), backpack (slot6..slot8), neutral/teleport, and stash
    for (const [slotKey, slotVal] of Object.entries(payload.items)) {
      if (slotKey.startsWith('slot') || slotKey.startsWith('stash') || slotKey.startsWith('neutral')) {
        const itemName = slotVal?.name;
        if (itemName && itemName !== 'empty') {
          inv.push({
            slot: slotKey,
            name: itemName,
            charges: slotVal.charges || 0,
          });
        }
      }
    }
  }

  liveGsi = {
    connected: true,
    lastHeartbeatAt: Date.now(),
    dotaProcessRunning: liveGsi.dotaProcessRunning || !isSim,
    heroId,
    rawHeroName: rawHero,
    heroLevel,
    gold,
    gameState,
    customGameName,
    inventory: inv,
    isSimulated: isSim,
  };

  // Auto-unlock detection when an Antique appears in inventory
  const newlyUnlocked = [];
  if (persistedState.autoUnlockFromGsi && inv.length > 0) {
    const codexData = require('./data/codexData.js');
    const unlockedSet = new Set(persistedState.unlockedAntiques);
    for (const slotItem of inv) {
      let itemId = slotItem.name;
      // Handle Treads of Ermacor attribute variants if Dota emits str/agi/int suffix
      if (itemId.startsWith('item_treads_of_ermacor')) itemId = 'item_treads_of_ermacor';
      if (itemId.startsWith('item_dc_vambrace')) itemId = 'item_dc_vambrace';
      if (codexData.antiques[itemId] && !unlockedSet.has(itemId)) {
        unlockedSet.add(itemId);
        newlyUnlocked.push(itemId);
      }
    }
    if (newlyUnlocked.length > 0) {
      persistedState.unlockedAntiques = Array.from(unlockedSet);
      savePersistedState();
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gsi:update', {
      liveGsi,
      newlyUnlocked,
      unlockedAntiques: persistedState.unlockedAntiques,
    });
  }
}

function startGsiServer() {
  gsiServer = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
        if (body.length > 1024 * 512) req.destroy();
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          parseGsiPayload(parsed);
        } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
      });
    } else if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, gsi: getGsiStatus(), liveGsi }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Midway of Madness Antique Codex GSI Listener');
    }
  });

  gsiServer.on('error', err => {
    console.error('GSI Server error:', err.message);
  });

  gsiServer.listen(GSI_PORT, '127.0.0.1');
}

function getWatcherCommand() {
  return `wscript.exe //B "${WATCHER_SCRIPT_PATH}"`;
}

function cleanupLegacyElectronLoginItem() {
  if (process.platform !== 'win32' || isTestMode) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: false,
      path: process.execPath,
      args: [APP_ROOT, '--watch-dota'],
    });
  } catch (_) {}
  try {
    const out = execFileSync('reg.exe', ['query', WATCHER_REG_KEY, '/v', 'electron.app.Electron'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (out && out.toLowerCase().includes('midway-antique-codex')) {
      execFileSync('reg.exe', ['delete', WATCHER_REG_KEY, '/v', 'electron.app.Electron', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    }
  } catch (_) {}
}

function getLoginItemStatus() {
  if (process.platform !== 'win32') {
    return { supported: false, openAtLogin: false };
  }
  try {
    const out = execFileSync('reg.exe', ['query', WATCHER_REG_KEY, '/v', WATCHER_REG_NAME], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const registered = Boolean(out && out.toLowerCase().includes('dota_watcher.vbs'));
    return { supported: true, openAtLogin: registered };
  } catch (_) {
    return { supported: true, openAtLogin: false };
  }
}

function startBackgroundWatcherProcess() {
  if (process.platform !== 'win32' || isTestMode || !fs.existsSync(WATCHER_SCRIPT_PATH)) return;
  try {
    const child = spawn('wscript.exe', ['//B', WATCHER_SCRIPT_PATH], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch (err) {
    console.error('Failed to start Dota 2 watcher:', err);
  }
}

function stopBackgroundWatcherProcess() {
  if (process.platform !== 'win32' || isTestMode) return;
  execFile(
    'powershell.exe',
    [
      '-NoProfile',
      '-WindowStyle', 'Hidden',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='wscript.exe'\" | Where-Object { $_.CommandLine -like '*dota_watcher.vbs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    ],
    { windowsHide: true },
    () => {}
  );
}

function syncWindowsWatcher() {
  if (process.platform !== 'win32' || isTestMode) {
    return getLoginItemStatus();
  }
  cleanupLegacyElectronLoginItem();
  try {
    if (persistedState.startWithDota) {
      execFileSync(
        'reg.exe',
        ['add', WATCHER_REG_KEY, '/v', WATCHER_REG_NAME, '/t', 'REG_SZ', '/d', getWatcherCommand(), '/f'],
        { windowsHide: true, stdio: 'ignore' }
      );
      startBackgroundWatcherProcess();
    } else {
      try {
        execFileSync('reg.exe', ['delete', WATCHER_REG_KEY, '/v', WATCHER_REG_NAME, '/f'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch (_) {}
      stopBackgroundWatcherProcess();
    }
  } catch (err) {
    console.error('Failed to sync Dota 2 watcher:', err);
  }
  return getLoginItemStatus();
}

function pollDotaProcess() {
  if (process.platform !== 'win32') return;
  execFile('tasklist.exe', ['/FI', 'IMAGENAME eq dota2.exe', '/NH', '/FO', 'CSV'], { windowsHide: true }, (err, stdout) => {
    if (err) return;
    const running = typeof stdout === 'string' && stdout.toLowerCase().includes('dota2.exe');
    const stale = liveGsi.connected && !liveGsi.isSimulated && (Date.now() - liveGsi.lastHeartbeatAt > 25000);
    if (stale) liveGsi.connected = false;

    const justClosed = !running && wasDotaRunning;
    wasDotaRunning = running;

    if (running !== liveGsi.dotaProcessRunning || stale) {
      liveGsi.dotaProcessRunning = running;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('gsi:process', {
          dotaProcessRunning: running,
          connected: liveGsi.connected,
        });
      }
    }

    if (justClosed && !isTestMode) {
      if (!liveGsi.isSimulated) liveGsi.connected = false;
      destroyHighlightWindow();

      if (persistedState.closeWithDota) {
        app.quit();
      }
    }
  });
}

function getActiveDisplay() {
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch (_) {
    return screen.getPrimaryDisplay();
  }
}

function forceShowWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.moveTop();
  mainWindow.focus();
}

function applyWindowMode(compactMode) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isCompactMode = Boolean(compactMode);
  const activeDisplay = getActiveDisplay();
  const workArea = activeDisplay.workArea;

  if (isCompactMode) {
    mainWindow.setMinimumSize(380, 480);
    const w = persistedState.overlayBounds?.width || 430;
    const h = persistedState.overlayBounds?.height || 720;
    const x = persistedState.overlayBounds?.x ?? (workArea.x + workArea.width - w - 24);
    const y = persistedState.overlayBounds?.y ?? (workArea.y + 48);
    mainWindow.setBounds({ x, y, width: w, height: h });
  } else {
    mainWindow.setMinimumSize(960, 660);
    const w = persistedState.companionBounds?.width || 1260;
    const h = persistedState.companionBounds?.height || 840;
    const x = Math.round(workArea.x + (workArea.width - w) / 2);
    const y = Math.round(workArea.y + (workArea.height - h) / 2);
    mainWindow.setBounds({ x, y, width: w, height: h });
  }

  mainWindow.webContents.send('window:modeChanged', {
    isOverlayMode: isCompactMode,
    isAlwaysOnTop,
  });
}

function createMainWindow() {
  const activeDisplay = getActiveDisplay();
  const workArea = activeDisplay.workArea;
  const initW = isCompactMode ? 430 : (persistedState.companionBounds?.width || 1260);
  const initH = isCompactMode ? 720 : (persistedState.companionBounds?.height || 840);
  const initX = isCompactMode
    ? (workArea.x + workArea.width - initW - 24)
    : Math.round(workArea.x + (workArea.width - initW) / 2);
  const initY = isCompactMode
    ? (workArea.y + 48)
    : Math.round(workArea.y + (workArea.height - initH) / 2);

  mainWindow = new BrowserWindow({
    x: initX,
    y: initY,
    width: initW,
    height: initH,
    minWidth: isCompactMode ? 380 : 960,
    minHeight: isCompactMode ? 480 : 660,
    frame: false,
    transparent: false,
    backgroundColor: '#10121C',
    hasShadow: true,
    skipTaskbar: false,
    alwaysOnTop: false,
    show: false,
    title: 'Midway of Madness — Antique Codex',
    icon: path.join(__dirname, '..', 'assets', 'items', 'item_dc_spell_prism.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    // Bypass Win32 STARTUPINFO SW_HIDE inheritance when spawned from background runner
    mainWindow.minimize();
    mainWindow.restore();
    forceShowWindow();
    if (process.argv.includes('--smoke-test')) {
      setTimeout(() => {
        console.log('SMOKE_TEST_OK');
        app.quit();
      }, 1500);
    }
    const selfTestIdx = process.argv.indexOf('--self-test');
    if (selfTestIdx !== -1 && process.argv[selfTestIdx + 1]) {
      runSelfTest(process.argv[selfTestIdx + 1]);
    }
  });

  mainWindow.on('resize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    if (isCompactMode) persistedState.overlayBounds = b;
    else persistedState.companionBounds = { width: b.width, height: b.height };
    savePersistedState();
  });

  mainWindow.on('moved', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (isCompactMode) {
      persistedState.overlayBounds = mainWindow.getBounds();
      savePersistedState();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    destroyHighlightWindow();
  });
}

// IPC Handlers — Pure standalone window (no global hotkeys)
ipcMain.handle('app:getInitState', () => ({
  persistedState,
  gsiStatus: getGsiStatus(),
  loginItemStatus: getLoginItemStatus(),
  liveGsi,
  windowState: {
    isOverlayMode: isCompactMode,
    isAlwaysOnTop,
    isClickThrough: false,
  },
}));

ipcMain.handle('state:updateUnlocked', (_, unlockedList) => {
  persistedState.unlockedAntiques = Array.isArray(unlockedList) ? unlockedList : [];
  savePersistedState();
  return { ok: true, unlockedAntiques: persistedState.unlockedAntiques };
});

ipcMain.handle('state:updateSettings', (_, partial) => {
  persistedState = { ...persistedState, ...partial };
  savePersistedState();
  const loginItemStatus = syncWindowsWatcher();
  return { ok: true, persistedState, loginItemStatus };
});

ipcMain.handle('gsi:getStatus', () => getGsiStatus());
ipcMain.handle('gsi:installConfig', () => installGsiConfig());
ipcMain.handle('gsi:removeConfig', () => removeGsiConfig());
ipcMain.handle('gsi:simulatePayload', (_, payload) => {
  parseGsiPayload({ ...payload, _simulated: true });
  return { ok: true };
});
ipcMain.handle('gsi:clearSimulation', () => {
  liveGsi = {
    connected: false,
    lastHeartbeatAt: 0,
    dotaProcessRunning: liveGsi.dotaProcessRunning,
    heroId: null,
    rawHeroName: null,
    heroLevel: 0,
    gold: null,
    gameState: null,
    customGameName: null,
    inventory: [],
    isSimulated: false,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gsi:update', {
      liveGsi,
      newlyUnlocked: [],
      unlockedAntiques: persistedState.unlockedAntiques,
    });
  }
  return { ok: true };
});

ipcMain.handle('window:setMode', (_, compact) => {
  applyWindowMode(Boolean(compact));
  return { isOverlayMode: isCompactMode, isAlwaysOnTop, isClickThrough: false };
});

ipcMain.handle('window:setAlwaysOnTop', (_, pin) => {
  if (!mainWindow || mainWindow.isDestroyed()) return {};
  isAlwaysOnTop = Boolean(pin);
  mainWindow.setAlwaysOnTop(isAlwaysOnTop);
  return { isAlwaysOnTop };
});

ipcMain.handle('window:setClickThrough', () => ({ isClickThrough: false }));
ipcMain.on('window:hoverInteractiveZone', () => {});

ipcMain.on('window:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.on('window:maximizeToggle', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

ipcMain.on('window:close', () => {
  app.quit();
});

ipcMain.on('app:quitCompletely', () => {
  app.quit();
});

ipcMain.on('shell:openPath', (_, targetPath) => {
  if (targetPath && fs.existsSync(targetPath)) {
    shell.showItemInFolder(targetPath);
  }
});

// ============================================================================
// VAC-SAFE LIVE SHOP SCANNER & CLICK-THROUGH HIGHLIGHT OVERLAY WINDOW
// ============================================================================
function destroyHighlightWindow() {
  if (highlightWindow && !highlightWindow.isDestroyed()) {
    highlightWindow.close();
  }
  highlightWindow = null;
}

function ensureHighlightWindow(display) {
  const target = display || screen.getPrimaryDisplay();
  const b = target.bounds;

  if (highlightWindow && !highlightWindow.isDestroyed()) {
    highlightWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    highlightWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    if (!highlightWindow.isVisible()) highlightWindow.showInactive();
    return highlightWindow;
  }

  highlightWindow = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'highlightPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Permanently click-through & excluded from Windows Desktop Capture (WDA_EXCLUDEFROMCAPTURE)
  // so our own golden boxes NEVER trigger a self-capture feedback loop!
  highlightWindow.setContentProtection(true);
  highlightWindow.setIgnoreMouseEvents(true);
  highlightWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  highlightWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  highlightWindow.loadFile(path.join(__dirname, 'renderer', 'highlight.html'));
  highlightWindow.once('ready-to-show', () => {
    if (highlightWindow && !highlightWindow.isDestroyed()) {
      highlightWindow.showInactive();
    }
  });
  highlightWindow.on('closed', () => {
    highlightWindow = null;
  });

  return highlightWindow;
}

ipcMain.handle('scanner:getDisplays', async () => {
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  let sources = [];
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
  } catch (err) {
    console.error('desktopCapturer error:', err);
  }

  return displays.map((d, idx) => {
    // Match desktopCapturer source by display_id (string) or fallback by index
    const matched = sources.find(s => String(s.display_id) === String(d.id)) || sources[idx] || sources[0];
    return {
      id: String(d.id),
      index: idx + 1,
      isPrimary: d.id === primaryId,
      label: `Display ${idx + 1} (${d.bounds.width}×${d.bounds.height})${d.id === primaryId ? ' · Primary' : ''}`,
      bounds: d.bounds,
      sourceId: matched ? matched.id : null,
    };
  });
});

ipcMain.handle('scanner:setOverlay', (_, { enabled, displayId }) => {
  if (!enabled) {
    destroyHighlightWindow();
    return { ok: true, active: false };
  }
  const displays = screen.getAllDisplays();
  const target = displays.find(d => String(d.id) === String(displayId)) || screen.getPrimaryDisplay();
  ensureHighlightWindow(target);
  return { ok: true, active: true, bounds: target.bounds };
});

ipcMain.on('scanner:pushHits', (_, hits) => {
  if (highlightWindow && !highlightWindow.isDestroyed()) {
    highlightWindow.webContents.send('highlight:updateHits', Array.isArray(hits) ? hits : []);
  }
});

function runSelfTest(outDir) {
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  (async () => {
    try {
      fs.mkdirSync(outDir, { recursive: true });
      await wait(900);

      // Test real HTTP POST to GSI server on 127.0.0.1:43821
      const gsiSample = JSON.stringify({
        provider: { name: 'Dota 2', appid: 570 },
        map: { name: 'dark_carnival', customgamename: 'dark_carnival', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
        player: { gold: 2450 },
        hero: { name: 'npc_dota_hero_lina_dc', level: 14 },
        items: {
          slot0: { name: 'item_phase_boots' },
          slot1: { name: 'item_dc_enchanted_quiver' },
          slot2: { name: 'item_dragon_lance' },
          slot3: { name: 'item_mystic_staff' },
        },
      });

      await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: GSI_PORT,
          path: '/',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(gsiSample) },
        }, res => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
        req.write(gsiSample);
        req.end();
      });

      await wait(700);
      const img1 = await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, '1_companion_tracker.png'), img1.toPNG());

      // Switch to Planner tab
      await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-tab="planner"]').click()`);
      await wait(400);

      // Switch back to Tracker, open Shop Scanner drawer, and run synthetic ZNCC vision accuracy test!
      await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-tab="tracker"]').click()`);
      await wait(250);
      await mainWindow.webContents.executeJavaScript(`document.getElementById('btnShopScanner').click()`);
      await wait(350);

      const scannerTest = await mainWindow.webContents.executeJavaScript(`(async () => {
        const sc = new window.ShopVisionScanner();
        const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
        const shot = await loadImg('../../assets/textures/_test_shot.jpg');

        // 1. Auto-detect active viewport (letterbox removal!)
        const probeW = 480;
        const probeH = Math.round((shot.naturalHeight / shot.naturalWidth) * probeW);
        const pc = document.createElement('canvas'); pc.width = probeW; pc.height = probeH;
        const pctx = pc.getContext('2d'); pctx.drawImage(shot, 0, 0, probeW, probeH);
        const vp = window.ShopVisionScanner.detectActiveViewport(pctx.getImageData(0, 0, probeW, probeH).data, probeW, probeH);

        const sx = Math.floor((vp.x / probeW) * shot.naturalWidth);
        const sy = Math.floor((vp.y / probeH) * shot.naturalHeight);
        const sw = Math.max(1, Math.floor((vp.w / probeW) * shot.naturalWidth));
        const sh = Math.max(1, Math.floor((vp.h / probeH) * shot.naturalHeight));
        const vpMap = { nx: vp.x / probeW, ny: vp.y / probeH, nw: vp.w / probeW, nh: vp.h / probeH };

        const normH = 540;
        const normW = Math.round((sw / sh) * normH);
        const fc = document.createElement('canvas'); fc.width = normW; fc.height = normH;
        const fctx = fc.getContext('2d'); fctx.drawImage(shot, sx, sy, sw, sh, 0, 0, normW, normH);
        const rgba = fctx.getImageData(0, 0, normW, normH).data;

        const kunkkaItems = [
          'item_bracer', 'item_chasm_stone', 'item_ring_of_health', 'item_pers',
          'item_sange', 'item_vanguard', 'item_wind_lace', 'item_mithril_hammer',
          'item_reaver', 'item_ogre_axe', 'item_phase_boots', 'item_mask_of_madness',
          'item_talisman_of_evasion', 'item_desolator', 'item_helm_of_iron_will',
          'item_broom_handle', 'item_broadsword', 'item_relic', 'item_vampire_fangs',
          'item_ultimate_orb', 'item_dc_fairy_trinket', 'item_mystic_staff', 'item_power_treads'
        ];
        const tpls = [];
        for (const id of kunkkaItems) {
          const t = await sc.loadTemplate(id, '../../assets/items/' + id + '.png');
          tpls.push({ ...t, itemId: id, itemName: id, forAntiques: ['Test'], isRecipeScroll: false, isReadyAntique: false });
        }

        sc.matchFrameImageData(rgba, normW, normH, tpls, true, vpMap);
        const res = sc.matchFrameImageData(rgba, normW, normH, tpls, true, vpMap);
        return {
          shotSize: [shot.naturalWidth, shot.naturalHeight],
          detectedViewport: { sx, sy, sw, sh, vpMap },
          elapsedMs: res.elapsedMs,
          matches: res.matches.map(m => ({ id: m.itemId, score: Number(m.score.toFixed(3)), mae: Math.round(m.mae), scale: m.scaleName, nx: Number(m.nx.toFixed(3)), ny: Number(m.ny.toFixed(3)) })),
        };
      })()`);

      await wait(300);
      const imgScanner = await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, '4_shop_scanner.png'), imgScanner.toPNG());

      const domCheck = await mainWindow.webContents.executeJavaScript(`({
        heroTitle: document.getElementById('activeHeroName').textContent,
        cardsCount: document.querySelectorAll('#trackerCardsContainer .antique-card').length,
        readyCards: document.querySelectorAll('#trackerCardsContainer .antique-card.ready-to-roll').length,
        brokenImgs: Array.from(document.images).filter(i => !i.complete || i.naturalWidth === 0).map(i => i.src)
      })`);
      fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ domCheck, scannerTest }, null, 2));
    } catch (err) {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'error.txt'), String(err.stack || err));
    } finally {
      app.quit();
    }
  })();
}

const gotSingleInstanceLock = isTestMode ? true : app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_, argv) => {
    if (argv.includes('--compact') || argv.includes('--overlay')) {
      isCompactMode = true;
    }
    forceShowWindow();
  });

  app.whenReady().then(() => {
    loadPersistedState();
    syncWindowsWatcher();
    startGsiServer();
    createMainWindow();
    pollDotaProcess();
    dotaPollTimer = setInterval(pollDotaProcess, DOTA_POLL_INTERVAL_MS);
  });
}

app.on('will-quit', () => {
  destroyHighlightWindow();
  if (dotaPollTimer) clearInterval(dotaPollTimer);
  if (gsiServer) gsiServer.close();
});

app.on('window-all-closed', () => {
  destroyHighlightWindow();
  app.quit();
});
