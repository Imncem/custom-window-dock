const { app, BrowserWindow, ipcMain, shell, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec, execFile } = require('child_process');
const { Worker } = require('worker_threads');

// ---------------------------------------------------------------------------
// EDIT THIS VALUE:
// Replace YOUR_WINDOWS_USERNAME with your real Windows user folder name.
// Example: const WINDOWS_USERNAME = 'Alex';
// ---------------------------------------------------------------------------
const WINDOWS_USERNAME = 'YOUR_WINDOWS_USERNAME';

// App and folder paths used by the dock buttons.
// Change these paths if your programs are installed somewhere else.
const launcherPaths = {
  chrome: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  vscode: 'C:\\Users\\U S E R\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Visual Studio Code\\Visual Studio Code.lnk',
  laragon: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Laragon\\Laragon.lnk',
  opera: 'C:\\Users\\U S E R\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Opera GX Browser.lnk'
};

const taskbarApps = {
  chrome: ['chrome', 'chrome.exe'],
  vscode: ['code', 'code.exe'],
  opera: ['opera', 'opera.exe']
};

// Custom icons are loaded first when these files exist.
// If a custom icon is missing, the dock falls back to the Windows app/folder icon.
const customIconPaths = {
  chrome: path.join(__dirname, 'assets', 'icons', 'chrome.png'),
  vscode: path.join(__dirname, 'assets', 'icons', 'vscode.png'),
  laragon: path.join(__dirname, 'assets', 'icons', 'laragon.png'),
  opera: path.join(__dirname, 'assets', 'icons', 'opera.png')
};

const dockWindowSizes = {
  collapsed: { width: 150, height: 50 },
  expanded: { width: 1040, height: 230 }
};

let dockWindow;
let currentDockMode = 'collapsed';
let isChangingDockBounds = false;
let saveDockBoundsTimer = null;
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

function createDockWindow() {
  const { width, height, x, y } = getInitialCollapsedBounds();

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

  // Keep this dock above normal windows without replacing the real taskbar.
  dockWindow.setAlwaysOnTop(true, 'screen-saver');
  dockWindow.loadFile('index.html');

  dockWindow.once('ready-to-show', () => {
    dockWindow.show();
  });

  // The drag handle moves the frameless window. Save only collapsed bounds so
  // the next launch restores the small pill/handle where the user left it.
  dockWindow.on('move', () => {
    if (currentDockMode === 'collapsed' && !isChangingDockBounds) {
      scheduleSaveCollapsedBounds();
    }
  });
}

function getBottomCenterBounds(width, height) {
  // Keep the Electron window centered horizontally and pinned near the bottom.
  const { workArea } = screen.getPrimaryDisplay();

  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + workArea.height - height - 12)
  };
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

function isValidBounds(bounds) {
  return bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height);
}

function isBoundsOnAnyDisplay(bounds) {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapWidth = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const overlapHeight = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);

    return overlapWidth >= 40 && overlapHeight >= 30;
  });
}

function constrainBoundsToDisplay(bounds) {
  const centerPoint = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  };
  const { workArea } = screen.getDisplayNearestPoint(centerPoint);

  return {
    x: Math.min(Math.max(bounds.x, workArea.x), workArea.x + workArea.width - bounds.width),
    y: Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - bounds.height),
    width: bounds.width,
    height: bounds.height
  };
}

function getInitialCollapsedBounds() {
  const { width, height } = dockWindowSizes.collapsed;
  const savedBounds = readDockConfig().collapsedBounds;

  if (isValidBounds(savedBounds)) {
    const candidateBounds = {
      x: Math.round(savedBounds.x),
      y: Math.round(savedBounds.y),
      width,
      height
    };

    if (isBoundsOnAnyDisplay(candidateBounds)) {
      return constrainBoundsToDisplay(candidateBounds);
    }
  }

  return {
    ...getBottomCenterBounds(width, height),
    width,
    height
  };
}

function getBoundsForMode(mode) {
  const { width, height } = dockWindowSizes[mode];
  const currentBounds = dockWindow.getBounds();
  const nextBounds = {
    x: Math.round(currentBounds.x + currentBounds.width / 2 - width / 2),
    y: Math.round(currentBounds.y + currentBounds.height - height),
    width,
    height
  };

  return constrainBoundsToDisplay(nextBounds);
}

function saveCollapsedBounds() {
  if (!dockWindow) {
    return;
  }

  const bounds = dockWindow.getBounds();
  const config = readDockConfig();

  config.collapsedBounds = {
    x: bounds.x,
    y: bounds.y
  };

  writeDockConfig(config);
}

function scheduleSaveCollapsedBounds() {
  if (saveDockBoundsTimer) {
    clearTimeout(saveDockBoundsTimer);
  }

  saveDockBoundsTimer = setTimeout(saveCollapsedBounds, 250);
}

function setDockMode(mode) {
  if (!dockWindow || !dockWindowSizes[mode]) {
    return;
  }

  currentDockMode = mode;
  const nextBounds = getBoundsForMode(mode);

  isChangingDockBounds = true;
  dockWindow.setBounds(nextBounds, true);
  dockWindow.setAlwaysOnTop(true, 'screen-saver');

  setTimeout(() => {
    isChangingDockBounds = false;

    if (currentDockMode === 'collapsed') {
      saveCollapsedBounds();
    }
  }, 100);
}

function sendMediaStateToRenderer() {
  if (!dockWindow || dockWindow.webContents.isDestroyed()) {
    return;
  }

  dockWindow.webContents.send('dock:media-updated', currentMediaState);
}

function startMediaMonitor() {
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
  } catch (error) {
    currentMediaState.error = error.message;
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

  execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', command], (error) => {
    if (error) {
      showError(`Could not control media:\n\n${error.message}`);
    }
  });
}

function getTaskbarWindows(appName) {
  const processNames = taskbarApps[appName];

  if (!processNames) {
    return Promise.resolve([]);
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

  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', command], (error, stdout) => {
      if (error || !stdout.trim()) {
        resolve([]);
        return;
      }

      try {
        const parsed = JSON.parse(stdout);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (_error) {
        resolve([]);
      }
    });
  });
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

  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', command], (error) => {
      if (error) {
        resolve(false);
        return;
      }

      resolve(true);
    });
  });
}

function getSwitcherWindows(appName) {
  const processNames = taskbarApps[appName];

  if (!processNames) {
    return Promise.resolve([]);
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

            windows.Add(new SwitcherWindowInfo {
              title = titleBuilder.ToString(),
              processName = process.ProcessName,
              handle = hWnd.ToInt64(),
              isVisible = IsWindowVisible(hWnd),
              isMinimized = IsIconic(hWnd),
              isToolWindow = (exStyle & 0x80) != 0,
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
      ($_.isMinimized -or ($_.width -gt 0 -and $_.height -gt 0))
    } | Sort-Object title, handle | ForEach-Object {
      [PSCustomObject]@{
        title = $_.title
        processName = $_.processName
        handle = $_.handle
        isMinimized = $_.isMinimized
      }
    };

    $windows | ConvertTo-Json -Compress
  `;

  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', command], (error, stdout) => {
      if (error || !stdout.trim()) {
        resolve([]);
        return;
      }

      try {
        const parsed = JSON.parse(stdout);
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (_error) {
        resolve([]);
      }
    });
  });
}

async function focusOrLaunchApp(appName) {
  const windows = await getTaskbarWindows(appName);

  if (windows.length === 0) {
    runExecutable(launcherPaths[appName]);
    return;
  }

  const nextIndex = (lastFocusedWindowIndex[appName] + 1) % windows.length;
  lastFocusedWindowIndex[appName] = nextIndex;
  await focusWindowByHandle(windows[nextIndex].handle);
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

function getCustomIcon(iconPath) {
  if (!fs.existsSync(iconPath)) {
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
  laragon: await getDockIcon('laragon', launcherPaths.laragon),
  opera: await getDockIcon('opera', launcherPaths.opera)
}));

// Return basic system stats to the renderer without exposing Node.js there.
ipcMain.handle('dock:get-system-stats', () => ({
  cpu: getCpuUsagePercent(),
  ram: getRamUsagePercent()
}));

ipcMain.handle('dock:set-mode', (_event, mode) => {
  setDockMode(mode);
});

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

app.whenReady().then(() => {
  startMediaMonitor();
  createDockWindow();
});

app.on('window-all-closed', () => {
  // Quit normally on Windows when the dock window is closed.
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createDockWindow();
  }
});

app.on('before-quit', () => {
  if (mediaWorker) {
    mediaWorker.terminate();
  }
});
