const { app, BrowserWindow, ipcMain, shell, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const { Worker } = require('worker_threads');

const hasSingleInstanceLock = app.requestSingleInstanceLock();

function logStartup(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function execAsync(command, options = {}) {
  return new Promise((resolve) => {
    exec(command, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      resolve({ error, stdout, stderr });
    });
  });
}

function execPowerShell(command) {
  const encodedCommand = Buffer.from(command, 'utf16le').toString('base64');
  return execAsync(`powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand ${encodedCommand}`, {
    maxBuffer: 1024 * 1024
  });
}

// ---------------------------------------------------------------------------
// EDIT THIS VALUE:
// Replace YOUR_WINDOWS_USERNAME with your real Windows user folder name.
// Example: const WINDOWS_USERNAME = 'Alex';
// ---------------------------------------------------------------------------
const WINDOWS_USERNAME = 'YOUR_WINDOWS_USERNAME';
const explorerIconFallbackPath = 'C:\\Windows\\explorer.exe';

// App and folder paths used by the dock buttons.
// Change these paths if your programs are installed somewhere else.
const launcherPaths = {
  chrome: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  vscode: 'C:\\Users\\U S E R\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Visual Studio Code\\Visual Studio Code.lnk',
  files: 'Home',
  laragon: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Laragon\\Laragon.lnk',
  opera: 'C:\\Users\\U S E R\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Opera GX Browser.lnk'
};

const taskbarApps = {
  chrome: ['chrome', 'chrome.exe'],
  vscode: ['code', 'code.exe'],
  files: ['explorer', 'explorer.exe'],
  laragon: ['laragon', 'laragon.exe'],
  opera: ['opera', 'opera.exe']
};

const dockAppProcessNames = {
  chrome: ['chrome'],
  vscode: ['code'],
  files: ['explorer'],
  laragon: ['laragon'],
  opera: ['opera']
};

// Custom icons are loaded first when these files exist.
// If a custom icon is missing, the dock falls back to the Windows app/folder icon.
const customIconPaths = {
  chrome: path.join(__dirname, 'assets', 'icons', 'chrome.png'),
  vscode: path.join(__dirname, 'assets', 'icons', 'vscode.png'),
  files: [
    path.join(__dirname, 'assets', 'icons', 'folder.png'),
    path.join(__dirname, 'assets', 'icons', 'explorer.png')
  ],
  laragon: path.join(__dirname, 'assets', 'icons', 'laragon.png'),
  opera: path.join(__dirname, 'assets', 'icons', 'opera.png')
};

const dockWindowSizes = {
  horizontal: { width: 1200, height: 230 },
  // The visible vertical dock is narrow; extra transparent width gives room
  // for the hover window switcher beside the rail.
  vertical: { width: 330, height: 760 }
};

let dockWindow;
let currentDockPlacement = { edge: 'bottom', anchor: null, displayId: null };
let isChangingDockBounds = false;
let saveDockBoundsTimer = null;
let snapDockTimer = null;
let displayChangeTimer = null;
let isMousePassthroughEnabled = false;
let mousePassthroughTimer = null;
let forceMouseEventsUntil = 0;
let previousCpuTimes = getCpuTimes();
let mediaWorker = null;
let currentMediaState = {
  available: false,
  title: 'No media playing',
  artist: '',
  sourceAppId: '',
  isPlaying: false,
  playbackStatus: 0,
  error: ''
};
const lastFocusedWindowIndex = {
  chrome: -1,
  vscode: -1,
  files: -1,
  opera: -1
};

function getCpuTimes() {
  const cpus = os.cpus();

  return cpus.reduce(
    (totals, cpu) => {
      totals.idle += cpu.times.idle;
      totals.total +=
        cpu.times.user +
        cpu.times.nice +
        cpu.times.sys +
        cpu.times.idle +
        cpu.times.irq;

      return totals;
    },
    { idle: 0, total: 0 }
  );
}

function getCpuUsagePercent() {
  const currentCpuTimes = getCpuTimes();
  const idleDifference = currentCpuTimes.idle - previousCpuTimes.idle;
  const totalDifference = currentCpuTimes.total - previousCpuTimes.total;

  previousCpuTimes = currentCpuTimes;

  if (totalDifference <= 0) {
    return 0;
  }

  return Math.round((1 - idleDifference / totalDifference) * 100);
}

function getRamUsagePercent() {
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;

  return Math.round((usedMemory / totalMemory) * 100);
}

function normalizeProcessName(name) {
  return String(name || '').replace(/\.exe$/i, '').toLowerCase();
}

function getAppNameForProcess(processName) {
  const normalizedProcessName = normalizeProcessName(processName);

  return Object.entries(dockAppProcessNames).find(([_appName, processNames]) => (
    processNames.some((name) => normalizeProcessName(name) === normalizedProcessName)
  ))?.[0] || null;
}

async function getDockAppStatus() {
  const quotedProcessNames = Object.values(dockAppProcessNames)
    .flat()
    .map(normalizeProcessName)
    .filter(Boolean)
    .map((name) => `'${name.replace(/'/g, "''")}'`)
    .join(',');

  const command = `
    Add-Type -TypeDefinition @"
      using System;
      using System.Runtime.InteropServices;
      using System.Text;

      public static class ForegroundWindowTools {
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowTextLength(IntPtr hWnd);
      }
"@

    $targetNames = @(${quotedProcessNames}) | ForEach-Object { $_.ToLowerInvariant() } | Select-Object -Unique;
    $running = Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $targetNames -contains $_.ProcessName.ToLowerInvariant()
    } | Select-Object -ExpandProperty ProcessName -Unique;

    $foregroundProcessName = $null;
    $foregroundClassName = $null;
    $foregroundTitle = $null;
    $foregroundHandle = [ForegroundWindowTools]::GetForegroundWindow();
    if ($foregroundHandle -ne [IntPtr]::Zero) {
      [uint32]$foregroundProcessId = 0;
      [ForegroundWindowTools]::GetWindowThreadProcessId($foregroundHandle, [ref]$foregroundProcessId) | Out-Null;
      if ($foregroundProcessId -gt 0) {
        try {
          $foregroundProcessName = (Get-Process -Id $foregroundProcessId -ErrorAction Stop).ProcessName;
        } catch {}
      }

      $classNameBuilder = New-Object System.Text.StringBuilder 256;
      [ForegroundWindowTools]::GetClassName($foregroundHandle, $classNameBuilder, $classNameBuilder.Capacity) | Out-Null;
      $foregroundClassName = $classNameBuilder.ToString();

      $titleLength = [ForegroundWindowTools]::GetWindowTextLength($foregroundHandle);
      $titleBuilder = New-Object System.Text.StringBuilder ([Math]::Max($titleLength + 1, 1));
      [ForegroundWindowTools]::GetWindowText($foregroundHandle, $titleBuilder, $titleBuilder.Capacity) | Out-Null;
      $foregroundTitle = $titleBuilder.ToString();
    }

    [PSCustomObject]@{
      runningProcessNames = @($running);
      activeProcessName = $foregroundProcessName;
      activeClassName = $foregroundClassName;
      activeTitle = $foregroundTitle;
    } | ConvertTo-Json -Compress
  `;

  const fallback = {
    running: Object.fromEntries(Object.keys(dockAppProcessNames).map((appName) => [appName, false])),
    active: null
  };

  try {
    const { error, stdout } = await execPowerShell(command);

    if (error || !stdout.trim()) {
      return fallback;
    }

    const parsed = JSON.parse(stdout);
    const runningProcessNames = Array.isArray(parsed.runningProcessNames)
      ? parsed.runningProcessNames
      : [parsed.runningProcessNames].filter(Boolean);
    const runningNames = new Set(runningProcessNames.map(normalizeProcessName));
    let active = getAppNameForProcess(parsed.activeProcessName);

    const running = Object.fromEntries(Object.entries(dockAppProcessNames).map(([appName, processNames]) => [
        appName,
        processNames.some((name) => runningNames.has(normalizeProcessName(name)))
      ]));

    running.files = (await getSwitcherWindows('files')).length > 0;

    if (
      active === 'files' &&
      (
        !running.files ||
        !['CabinetWClass', 'ExploreWClass'].includes(parsed.activeClassName) ||
        !String(parsed.activeTitle || '').trim()
      )
    ) {
      active = null;
    }

    return {
      running,
      active
    };
  } catch (_error) {
    return fallback;
  }
}

function parseNetshWlanInterfaces(output) {
  const details = {
    state: 'unknown',
    connected: false,
    ssid: '',
    signal: null,
    interfaceName: '',
    localIp: '',
    available: false
  };

  output.split(/\r?\n/).forEach((line) => {
    const match = line.match(/^\s*([^:]+?)\s*:\s*(.*?)\s*$/);

    if (!match) {
      return;
    }

    const key = match[1].trim().toLowerCase();
    const value = match[2].trim();

    if (key === 'name') {
      details.interfaceName = value;
    } else if (key === 'state') {
      details.state = value || 'unknown';
      details.connected = /connected/i.test(value);
      details.available = true;
    } else if (key === 'ssid' && !key.includes('bssid')) {
      details.ssid = value;
    } else if (key === 'signal') {
      const signal = Number.parseInt(value, 10);
      details.signal = Number.isFinite(signal) ? signal : null;
    }
  });

  return details;
}

function parseIpConfigLocalIp(output, interfaceName) {
  if (!interfaceName) {
    return '';
  }

  const lines = output.split(/\r?\n/);
  const interfaceNeedle = interfaceName.toLowerCase();
  let insideTargetInterface = false;

  for (const line of lines) {
    const adapterMatch = line.match(/^(.+adapter\s+(.+):)\s*$/i);

    if (adapterMatch) {
      insideTargetInterface = adapterMatch[2].toLowerCase().includes(interfaceNeedle);
      continue;
    }

    if (!insideTargetInterface) {
      continue;
    }

    const ipMatch = line.match(/IPv4 Address[^:]*:\s*([0-9.]+)/i);

    if (ipMatch) {
      return ipMatch[1];
    }
  }

  return '';
}

async function getWifiStatus() {
  const fallback = {
    state: 'unknown',
    connected: false,
    ssid: '',
    signal: null,
    interfaceName: '',
    localIp: '',
    available: false
  };

  try {
    const { error: netshError, stdout: netshStdout } = await execAsync('netsh.exe wlan show interfaces');
    const status = netshError ? { ...fallback } : parseNetshWlanInterfaces(netshStdout || '');
    const { stdout: ipStdout } = await execAsync('ipconfig.exe');

    status.localIp = parseIpConfigLocalIp(ipStdout || '', status.interfaceName);
    return status;
  } catch (_error) {
    return fallback;
  }
}

function createDockWindow() {
  currentDockPlacement = getInitialDockPlacement();
  const { width, height, x, y } = getBoundsForPlacement(currentDockPlacement);

  dockWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  logStartup('window created');

  // Keep this dock above normal windows without replacing the real taskbar.
  dockWindow.setAlwaysOnTop(true, 'screen-saver');
  dockWindow.loadFile('index.html');
  startDockMousePassthroughMonitor();

  dockWindow.once('ready-to-show', () => {
    dockWindow.show();
    logStartup('window shown');
    sendPlacementToRenderer();
    scheduleDelayedMainStartupTasks();
  });

  // Always-visible dock behavior: dragging the safe handle moves the full dock,
  // and drag end snaps it back to the nearest screen edge while preserving orientation.
  dockWindow.on('move', () => {
    if (!isChangingDockBounds) {
      scheduleSnapAfterDrag();
    }
  });
}

function scheduleDelayedMainStartupTasks() {
  setTimeout(() => {
    try {
      startMediaMonitor();
    } catch (error) {
      console.error(`[${new Date().toISOString()}] media startup failed:`, error);
    }
  }, 1000);
}

function getEdgeOrientation(edge) {
  return edge === 'left' || edge === 'right' ? 'vertical' : 'horizontal';
}

function getSizeForEdge(edge = currentDockPlacement.edge) {
  return dockWindowSizes[getEdgeOrientation(edge)];
}

function getDockConfigPath() {
  return path.join(app.getPath('userData'), 'dock-config.json');
}

function readDockConfig() {
  try {
    return JSON.parse(fs.readFileSync(getDockConfigPath(), 'utf8'));
  } catch (_error) {
    return {};
  }
}

function writeDockConfig(config) {
  try {
    fs.writeFileSync(getDockConfigPath(), JSON.stringify(config, null, 2));
  } catch (_error) {
    // Ignore config write errors. The dock still works without persistence.
  }
}

function isValidPlacement(placement) {
  return placement &&
    ['bottom', 'top', 'left', 'right'].includes(placement.edge) &&
    Number.isFinite(placement.anchor);
}

function isValidBounds(bounds) {
  return bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height);
}

function isValidEdge(edge) {
  return ['bottom', 'top', 'left', 'right'].includes(edge);
}

function getDisplayForPlacement(placement) {
  const savedDisplay = screen.getAllDisplays().find((display) => display.id === placement.displayId);

  return savedDisplay || screen.getPrimaryDisplay();
}

function isDisplayAvailable(displayId) {
  return screen.getAllDisplays().some((display) => display.id === displayId);
}

function isBoundsInsideWorkArea(bounds, workArea) {
  return bounds.x >= workArea.x &&
    bounds.y >= workArea.y &&
    bounds.x + bounds.width <= workArea.x + workArea.width &&
    bounds.y + bounds.height <= workArea.y + workArea.height;
}

function areBoundsInsideAnyDisplay(bounds) {
  return screen.getAllDisplays().some((display) => isBoundsInsideWorkArea(bounds, display.workArea));
}

function constrainBoundsToDisplay(bounds, display = null) {
  const centerPoint = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  };
  const { workArea } = display || screen.getDisplayNearestPoint(centerPoint);

  return {
    x: Math.min(Math.max(bounds.x, workArea.x), Math.max(workArea.x, workArea.x + workArea.width - bounds.width)),
    y: Math.min(Math.max(bounds.y, workArea.y), Math.max(workArea.y, workArea.y + workArea.height - bounds.height)),
    width: bounds.width,
    height: bounds.height
  };
}

function getDefaultDockPlacement() {
  const { workArea, id } = screen.getPrimaryDisplay();

  return {
    edge: 'bottom',
    anchor: Math.round(workArea.x + workArea.width / 2),
    displayId: id
  };
}

function getSafeDockPlacement(edge = 'bottom', display = screen.getPrimaryDisplay()) {
  const safeEdge = isValidEdge(edge) ? edge : 'bottom';
  const { workArea, id } = display;

  return {
    edge: safeEdge,
    anchor: safeEdge === 'left' || safeEdge === 'right'
      ? Math.round(workArea.y + workArea.height / 2)
      : Math.round(workArea.x + workArea.width / 2),
    displayId: id
  };
}

function getInitialDockPlacement() {
  const dockConfig = readDockConfig();
  const savedPlacement = dockConfig.placement;

  if (isValidPlacement(savedPlacement)) {
    const display = isDisplayAvailable(savedPlacement.displayId)
      ? getDisplayForPlacement(savedPlacement)
      : screen.getPrimaryDisplay();
    const placement = {
      edge: savedPlacement.edge,
      anchor: Math.round(savedPlacement.anchor),
      displayId: display.id
    };
    const bounds = getBoundsForPlacement(placement);

    if (areBoundsInsideAnyDisplay(bounds)) {
      const correctedPlacement = {
        ...placement,
        anchor: clampAnchorForEdge(placement.edge, placement.anchor, display, getSizeForEdge(placement.edge))
      };

      currentDockPlacement = correctedPlacement;
      saveDockPlacement();
      return correctedPlacement;
    }
  }

  if (isValidBounds(dockConfig.bounds) && areBoundsInsideAnyDisplay(dockConfig.bounds)) {
    const migratedPlacement = getPlacementFromBounds(dockConfig.bounds);

    currentDockPlacement = migratedPlacement;
    saveDockPlacement();
    return migratedPlacement;
  }

  const fallbackPlacement = getDefaultDockPlacement();

  currentDockPlacement = fallbackPlacement;
  saveDockPlacement();
  return fallbackPlacement;
}

function clampAnchorForEdge(edge, anchor, display, size) {
  const { workArea } = display;

  if (getEdgeOrientation(edge) === 'horizontal') {
    return Math.min(
      Math.max(anchor, workArea.x + size.width / 2),
      workArea.x + workArea.width - size.width / 2
    );
  }

  return Math.min(
    Math.max(anchor, workArea.y + size.height / 2),
    workArea.y + workArea.height - size.height / 2
  );
}

function getBoundsForPlacement(placement) {
  const edge = placement.edge;
  const size = getSizeForEdge(edge);
  const display = getDisplayForPlacement(placement);
  const { workArea } = display;
  const edgeGap = 12;
  const anchor = clampAnchorForEdge(edge, placement.anchor, display, size);
  let x;
  let y;

  switch (edge) {
    case 'top':
      x = Math.round(anchor - size.width / 2);
      y = workArea.y + edgeGap;
      break;
    case 'left':
      x = workArea.x + edgeGap;
      y = Math.round(anchor - size.height / 2);
      break;
    case 'right':
      x = workArea.x + workArea.width - size.width - edgeGap;
      y = Math.round(anchor - size.height / 2);
      break;
    case 'bottom':
    default:
      x = Math.round(anchor - size.width / 2);
      y = workArea.y + workArea.height - size.height - edgeGap;
      break;
  }

  return constrainBoundsToDisplay({ x, y, ...size }, display);
}

function normalizeDockPlacementForDisplays() {
  const edge = isValidEdge(currentDockPlacement.edge) ? currentDockPlacement.edge : 'bottom';
  const hasSavedDisplay = isDisplayAvailable(currentDockPlacement.displayId);
  const display = hasSavedDisplay ? getDisplayForPlacement(currentDockPlacement) : screen.getPrimaryDisplay();
  const safePlacement = getSafeDockPlacement(edge, display);
  const size = getSizeForEdge(edge);
  const anchor = hasSavedDisplay && Number.isFinite(currentDockPlacement.anchor)
    ? clampAnchorForEdge(edge, currentDockPlacement.anchor, display, size)
    : safePlacement.anchor;
  const placement = {
    edge,
    anchor,
    displayId: display.id
  };
  const bounds = getBoundsForPlacement(placement);

  if (areBoundsInsideAnyDisplay(bounds)) {
    return placement;
  }

  return getSafeDockPlacement(edge, screen.getPrimaryDisplay());
}

function ensureDockWindowOnVisibleDisplay({ focus = false } = {}) {
  if (!dockWindow || dockWindow.isDestroyed()) {
    return;
  }

  currentDockPlacement = normalizeDockPlacementForDisplays();
  const nextBounds = getBoundsForPlacement(currentDockPlacement);

  isChangingDockBounds = true;
  dockWindow.setBounds(nextBounds, true);
  dockWindow.setAlwaysOnTop(true, 'screen-saver');

  if (focus) {
    if (dockWindow.isMinimized()) {
      dockWindow.restore();
    }

    dockWindow.show();
    dockWindow.focus();
  }

  sendPlacementToRenderer();
  saveDockPlacement();

  setTimeout(() => {
    isChangingDockBounds = false;
  }, 100);
}

function scheduleDisplayRecovery() {
  if (displayChangeTimer) {
    clearTimeout(displayChangeTimer);
  }

  displayChangeTimer = setTimeout(() => {
    ensureDockWindowOnVisibleDisplay();
  }, 250);
}

function getPlacementFromBounds(bounds) {
  const centerPoint = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  };
  const display = screen.getDisplayNearestPoint(centerPoint);
  const { workArea } = display;
  const distances = {
    top: Math.abs(bounds.y - workArea.y),
    bottom: Math.abs(workArea.y + workArea.height - (bounds.y + bounds.height)),
    left: Math.abs(bounds.x - workArea.x),
    right: Math.abs(workArea.x + workArea.width - (bounds.x + bounds.width))
  };
  const edge = Object.entries(distances)
    .sort((first, second) => first[1] - second[1])[0][0];

  return {
    edge,
    anchor: edge === 'left' || edge === 'right' ? centerPoint.y : centerPoint.x,
    displayId: display.id
  };
}

function saveDockPlacement() {
  const config = readDockConfig();

  config.placement = currentDockPlacement;
  if (dockWindow && !dockWindow.isDestroyed()) {
    config.bounds = dockWindow.getBounds();
  }

  writeDockConfig(config);
}

function scheduleSaveDockPlacement() {
  if (saveDockBoundsTimer) {
    clearTimeout(saveDockBoundsTimer);
  }

  saveDockBoundsTimer = setTimeout(saveDockPlacement, 250);
}

function sendPlacementToRenderer() {
  if (!dockWindow || dockWindow.webContents.isDestroyed()) {
    return;
  }

  dockWindow.webContents.send('dock:placement-updated', {
    edge: currentDockPlacement.edge,
    orientation: getEdgeOrientation(currentDockPlacement.edge)
  });
}

function setDockMousePassthrough(shouldPassthrough) {
  if (!dockWindow || dockWindow.isDestroyed() || isMousePassthroughEnabled === shouldPassthrough) {
    return;
  }

  isMousePassthroughEnabled = shouldPassthrough;
  // The BrowserWindow is intentionally larger than the visible dock so hover
  // effects and switchers are not clipped. Transparent pixels should not block
  // desktop clicks, so the renderer toggles pass-through from pointer hit tests.
  dockWindow.setIgnoreMouseEvents(shouldPassthrough, { forward: true });
}

function getVisibleDockBounds() {
  if (!dockWindow || dockWindow.isDestroyed()) {
    return null;
  }

  const bounds = dockWindow.getBounds();
  const edge = currentDockPlacement.edge;
  const margin = 10;

  if (getEdgeOrientation(edge) === 'vertical') {
    const dockWidth = 82;
    const dockHeight = 720;
    const dockX = edge === 'right'
      ? bounds.x + bounds.width - dockWidth
      : bounds.x;
    const dockY = bounds.y + Math.round((bounds.height - dockHeight) / 2);

    return {
      x: dockX - margin,
      y: dockY - margin,
      width: dockWidth + margin * 2,
      height: dockHeight + margin * 2
    };
  }

  const dockWidth = 1180;
  const dockHeight = 64;
  const dockX = bounds.x + Math.round((bounds.width - dockWidth) / 2);
  const dockY = edge === 'top'
    ? bounds.y
    : bounds.y + bounds.height - dockHeight - 8;

  return {
    x: dockX - margin,
    y: dockY - margin,
    width: dockWidth + margin * 2,
    height: dockHeight + margin * 2
  };
}

function isPointInsideBounds(point, bounds) {
  return bounds &&
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height;
}

function updateDockMousePassthroughFromCursor() {
  if (!dockWindow || dockWindow.isDestroyed()) {
    return;
  }

  if (Date.now() < forceMouseEventsUntil) {
    setDockMousePassthrough(false);
    return;
  }

  setDockMousePassthrough(!isPointInsideBounds(screen.getCursorScreenPoint(), getVisibleDockBounds()));
}

function startDockMousePassthroughMonitor() {
  if (mousePassthroughTimer) {
    clearInterval(mousePassthroughTimer);
  }

  setDockMousePassthrough(false);
  mousePassthroughTimer = setInterval(updateDockMousePassthroughFromCursor, 60);
}

function scheduleSnapAfterDrag() {
  if (snapDockTimer) {
    clearTimeout(snapDockTimer);
  }

  snapDockTimer = setTimeout(() => {
    if (!dockWindow) {
      return;
    }

    currentDockPlacement = getPlacementFromBounds(dockWindow.getBounds());
    snapDockToCurrentPlacement();
    scheduleSaveDockPlacement();
    sendPlacementToRenderer();
  }, 500);
}

function snapDockToCurrentPlacement() {
  if (!dockWindow) {
    return;
  }

  currentDockPlacement = normalizeDockPlacementForDisplays();
  const nextBounds = getBoundsForPlacement(currentDockPlacement);

  isChangingDockBounds = true;
  dockWindow.setBounds(nextBounds, true);
  dockWindow.setAlwaysOnTop(true, 'screen-saver');
  sendPlacementToRenderer();

  setTimeout(() => {
    isChangingDockBounds = false;
    saveDockPlacement();
  }, 100);
}

function sendMediaStateToRenderer() {
  if (!dockWindow || dockWindow.webContents.isDestroyed()) {
    return;
  }

  dockWindow.webContents.send('dock:media-updated', currentMediaState);
}

function startMediaMonitor() {
  if (mediaWorker) {
    return;
  }

  try {
    const workerPath = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'mediaWorker.js')
      : path.join(__dirname, 'mediaWorker.js');

    mediaWorker = new Worker(workerPath);

    mediaWorker.on('message', (message) => {
      if (message.type !== 'media-state') {
        return;
      }

      currentMediaState = message.payload;
      sendMediaStateToRenderer();
    });

    mediaWorker.on('error', (error) => {
      currentMediaState = {
        available: false,
        title: 'No media playing',
        artist: '',
        sourceAppId: '',
        isPlaying: false,
        playbackStatus: 0,
        error: error.message
      };
      sendMediaStateToRenderer();
    });
    logStartup('media loaded');
  } catch (error) {
    currentMediaState.error = error.message;
    console.error(`[${new Date().toISOString()}] media startup failed:`, error);
  }
}

function sendMediaKey(virtualKeyCode) {
  const command = `
    Add-Type -TypeDefinition '
      using System;
      using System.Runtime.InteropServices;
      public static class MediaKeys {
        [DllImport("user32.dll")]
        public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
        public static void Press(byte key) {
          keybd_event(key, 0, 0, UIntPtr.Zero);
          keybd_event(key, 0, 2, UIntPtr.Zero);
        }
      }
    ';
    [MediaKeys]::Press(${virtualKeyCode});
  `;

  execPowerShell(command).then(({ error }) => {
    if (error) {
      showError(`Could not control media:\n\n${error.message}`);
    }
  });
}

async function getTaskbarWindows(appName) {
  const processNames = taskbarApps[appName];

  if (!processNames) {
    return [];
  }

  const quotedProcessNames = processNames
    .map((name) => name.replace(/\.exe$/i, ''))
    .map((name) => `'${name.replace(/'/g, "''")}'`)
    .join(',');
  const command = `
    $targetNames = @(${quotedProcessNames}) | ForEach-Object { $_.ToLowerInvariant() } | Select-Object -Unique;
    $matchedWindows = Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $targetNames -contains $_.processName.ToLowerInvariant()
    } | Where-Object {
      $_.MainWindowHandle -ne 0 -and -not [string]::IsNullOrWhiteSpace($_.MainWindowTitle)
    } | ForEach-Object {
      [PSCustomObject]@{
        id = $_.Id
        processName = $_.ProcessName
        title = $_.MainWindowTitle
        handle = $_.MainWindowHandle.ToInt64()
      }
    } | Sort-Object processName, handle;

    $matchedWindows | ConvertTo-Json -Compress
  `;

  try {
    const { error, stdout } = await execPowerShell(command);

    if (error || !stdout.trim()) {
      return [];
    }

    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (_error) {
    return [];
  }
}

function focusWindowByHandle(handle) {
  const command = `
    Add-Type -TypeDefinition '
      using System;
      using System.Runtime.InteropServices;
      public static class WindowTools {
        [DllImport("user32.dll")]
        public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);
      }
    ';
    $handle = [IntPtr]${handle};
    [WindowTools]::ShowWindowAsync($handle, 9) | Out-Null;
    [WindowTools]::SetForegroundWindow($handle) | Out-Null;
  `;

  return execPowerShell(command).then(({ error }) => !error).catch(() => false);
}

async function getSwitcherWindows(appName) {
  const processNames = taskbarApps[appName];

  if (!processNames) {
    return [];
  }

  const quotedProcessNames = processNames
    .map((name) => name.replace(/\.exe$/i, ''))
    .map((name) => `'${name.replace(/'/g, "''")}'`)
    .join(',');
  const command = `
    Add-Type -TypeDefinition @"
      using System;
      using System.Collections.Generic;
      using System.Diagnostics;
      using System.Runtime.InteropServices;
      using System.Text;

      public class SwitcherWindowInfo {
        public string title;
        public string processName;
        public long handle;
        public bool isVisible;
        public bool isMinimized;
        public bool isToolWindow;
        public string className;
        public int width;
        public int height;
      }

      public static class SwitcherWindowLister {
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT {
          public int Left;
          public int Top;
          public int Right;
          public int Bottom;
        }

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetWindowLong(IntPtr hWnd, int index);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

        public static List<SwitcherWindowInfo> GetWindows() {
          var windows = new List<SwitcherWindowInfo>();

          EnumWindows((hWnd, lParam) => {
            uint processId;
            GetWindowThreadProcessId(hWnd, out processId);

            Process process = null;
            try {
              process = Process.GetProcessById((int)processId);
            } catch {
              return true;
            }

            int titleLength = GetWindowTextLength(hWnd);
            var titleBuilder = new StringBuilder(Math.Max(titleLength + 1, 1));
            GetWindowText(hWnd, titleBuilder, titleBuilder.Capacity);

            RECT rect;
            GetWindowRect(hWnd, out rect);

            int exStyle = GetWindowLong(hWnd, -20);
            var classNameBuilder = new StringBuilder(256);
            GetClassName(hWnd, classNameBuilder, classNameBuilder.Capacity);

            windows.Add(new SwitcherWindowInfo {
              title = titleBuilder.ToString(),
              processName = process.ProcessName,
              handle = hWnd.ToInt64(),
              isVisible = IsWindowVisible(hWnd),
              isMinimized = IsIconic(hWnd),
              isToolWindow = (exStyle & 0x80) != 0,
              className = classNameBuilder.ToString(),
              width = rect.Right - rect.Left,
              height = rect.Bottom - rect.Top
            });

            return true;
          }, IntPtr.Zero);

          return windows;
        }
      }
"@

    $targetNames = @(${quotedProcessNames}) | ForEach-Object { $_.ToLowerInvariant() } | Select-Object -Unique;
    $windows = [SwitcherWindowLister]::GetWindows() | Where-Object {
      $targetNames -contains $_.processName.ToLowerInvariant()
    } | Where-Object {
      $_.isVisible -and
      -not $_.isToolWindow -and
      -not [string]::IsNullOrWhiteSpace($_.title) -and
      ('${String(appName).replace(/'/g, "''")}' -ne 'files' -or @('CabinetWClass', 'ExploreWClass') -contains $_.className) -and
      ($_.isMinimized -or ($_.width -gt 0 -and $_.height -gt 0))
    } | Sort-Object title, handle | ForEach-Object {
      [PSCustomObject]@{
        title = $_.title
        processName = $_.processName
        handle = $_.handle
        className = $_.className
        isMinimized = $_.isMinimized
      }
    };

    $windows | ConvertTo-Json -Compress
  `;

  try {
    const { error, stdout } = await execPowerShell(command);

    if (error || !stdout.trim()) {
      return [];
    }

    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (_error) {
    return [];
  }
}

async function focusOrLaunchApp(appName) {
  const windows = appName === 'files'
    ? await getSwitcherWindows(appName)
    : await getTaskbarWindows(appName);

  if (windows.length === 0) {
    if (appName === 'files') {
      await openExplorerHome();
      return;
    }

    runExecutable(launcherPaths[appName]);
    return;
  }

  const nextIndex = (lastFocusedWindowIndex[appName] + 1) % windows.length;
  lastFocusedWindowIndex[appName] = nextIndex;
  await focusWindowByHandle(windows[nextIndex].handle);
}

async function openExplorerHome() {
  exec('explorer.exe shell:Home', { windowsHide: true }, () => {
    // Explorer can report a command failure after handing off to the shell.
    // Do not fallback to plain explorer.exe, because that opens Documents.
  });
}

function showError(message) {
  dialog.showErrorBox('Custom Dock', message);
}

function runExecutable(filePath) {
  if (!fs.existsSync(filePath)) {
    showError(`This app path does not exist:\n\n${filePath}\n\nEdit the path in main.js.`);
    return;
  }

  if (path.extname(filePath).toLowerCase() === '.lnk') {
    openShortcut(filePath);
    return;
  }

  // The quoted command supports paths that contain spaces.
  exec(`"${filePath}"`, (error) => {
    if (error) {
      showError(`Could not open:\n\n${filePath}\n\n${error.message}`);
    }
  });
}

async function openShortcut(shortcutPath) {
  const errorMessage = await shell.openPath(shortcutPath);
  if (errorMessage) {
    showError(`Could not open shortcut:\n\n${shortcutPath}\n\n${errorMessage}`);
  }
}

async function openFolder(folderPath) {
  if (!fs.existsSync(folderPath)) {
    showError(`This folder path does not exist:\n\n${folderPath}\n\nEdit the path in main.js.`);
    return;
  }

  const errorMessage = await shell.openPath(folderPath);
  if (errorMessage) {
    showError(`Could not open folder:\n\n${folderPath}\n\n${errorMessage}`);
  }
}

async function openUrl(url) {
  try {
    await shell.openExternal(url);
  } catch (error) {
    showError(`Could not open URL:\n\n${url}\n\n${error.message}`);
  }
}

async function getIconForPath(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const icon = await app.getFileIcon(filePath, { size: 'large' });
  return icon.toDataURL();
}

function getCustomIcon(iconPathOrPaths) {
  const iconPaths = Array.isArray(iconPathOrPaths) ? iconPathOrPaths : [iconPathOrPaths];
  const iconPath = iconPaths.find((candidatePath) => candidatePath && fs.existsSync(candidatePath));

  if (!iconPath) {
    return null;
  }

  const extension = path.extname(iconPath).toLowerCase();
  const mimeType = extension === '.webp' ? 'image/webp' : 'image/png';
  const iconData = fs.readFileSync(iconPath).toString('base64');

  return `data:${mimeType};base64,${iconData}`;
}

async function getDockIcon(target, fallbackPath) {
  const customIcon = getCustomIcon(customIconPaths[target]);

  if (customIcon) {
    return customIcon;
  }

  if (!fallbackPath) {
    return null;
  }

  return getIconForPath(fallbackPath);
}

async function confirmAndShutdown() {
  const result = await dialog.showMessageBox(dockWindow, {
    type: 'warning',
    buttons: ['Cancel', 'Shutdown'],
    defaultId: 0,
    cancelId: 0,
    title: 'Confirm shutdown',
    message: 'Shut down Windows now?',
    detail: 'This will run the Windows shutdown command.'
  });

  if (result.response !== 1) {
    return;
  }

  exec('shutdown /s /t 0', (error) => {
    if (error) {
      showError(`Shutdown command failed:\n\n${error.message}`);
    }
  });
}

async function startWorkMode() {
  runExecutable(launcherPaths.vscode);
  runExecutable(launcherPaths.chrome);
  runExecutable(launcherPaths.laragon);
  await openUrl('http://localhost:8000');
}

// Handle button clicks sent from the renderer process.
ipcMain.handle('dock:launch', async (_event, target) => {
  switch (target) {
    case 'chrome':
      await focusOrLaunchApp('chrome');
      break;
    case 'vscode':
      await focusOrLaunchApp('vscode');
      break;
    case 'files':
      await focusOrLaunchApp('files');
      break;
    case 'laragon':
      runExecutable(launcherPaths.laragon);
      break;
    case 'opera':
      await focusOrLaunchApp('opera');
      break;
    case 'workMode':
      await startWorkMode();
      break;
    case 'shutdown':
      await confirmAndShutdown();
      break;
    default:
      showError(`Unknown dock target: ${target}`);
  }
});

// Get real Windows icons for apps, shortcuts, and folders.
ipcMain.handle('dock:get-icons', async () => ({
  chrome: await getDockIcon('chrome', launcherPaths.chrome),
  vscode: await getDockIcon('vscode', launcherPaths.vscode),
  files: await getDockIcon('files', explorerIconFallbackPath),
  laragon: await getDockIcon('laragon', launcherPaths.laragon),
  opera: await getDockIcon('opera', launcherPaths.opera)
}));

// Return basic system stats to the renderer without exposing Node.js there.
ipcMain.handle('dock:get-system-stats', () => ({
  cpu: getCpuUsagePercent(),
  ram: getRamUsagePercent()
}));

ipcMain.handle('dock:get-app-status', async () => getDockAppStatus());

ipcMain.handle('dock:get-wifi-status', async () => getWifiStatus());

ipcMain.on('dock:set-mouse-passthrough', (_event, shouldPassthrough) => {
  if (!shouldPassthrough) {
    forceMouseEventsUntil = Date.now() + 1200;
  }

  setDockMousePassthrough(Boolean(shouldPassthrough));
});

ipcMain.handle('dock:get-placement', () => ({
  edge: currentDockPlacement.edge,
  orientation: getEdgeOrientation(currentDockPlacement.edge)
}));

ipcMain.handle('dock:get-app-windows', async (_event, appName) => getSwitcherWindows(appName));

ipcMain.handle('dock:focus-window', async (_event, handle) => {
  if (!Number.isFinite(Number(handle))) {
    return false;
  }

  return focusWindowByHandle(Number(handle));
});

ipcMain.handle('dock:get-media-state', () => currentMediaState);

ipcMain.handle('dock:media-control', (_event, action) => {
  switch (action) {
    case 'previous':
      sendMediaKey(0xB1);
      break;
    case 'playPause':
      sendMediaKey(0xB3);
      break;
    case 'next':
      sendMediaKey(0xB0);
      break;
    default:
      showError(`Unknown media control: ${action}`);
  }

  if (mediaWorker) {
    mediaWorker.postMessage({ type: 'refresh' });
  }
});

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    ensureDockWindowOnVisibleDisplay({ focus: true });
  });

  app.whenReady().then(() => {
    logStartup('app ready');

    try {
      createDockWindow();
    } catch (error) {
      console.error(`[${new Date().toISOString()}] window startup failed:`, error);
      throw error;
    }

    try {
      screen.on('display-added', scheduleDisplayRecovery);
      screen.on('display-removed', scheduleDisplayRecovery);
      screen.on('display-metrics-changed', scheduleDisplayRecovery);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] display recovery startup failed:`, error);
    }
  });

  app.on('window-all-closed', () => {
    // Quit normally on Windows when the dock window is closed.
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createDockWindow();
      return;
    }

    ensureDockWindowOnVisibleDisplay({ focus: true });
  });

  app.on('before-quit', () => {
    if (mousePassthroughTimer) {
      clearInterval(mousePassthroughTimer);
    }

    if (mediaWorker) {
      mediaWorker.terminate();
    }
  });
}
