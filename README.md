# Custom Windows Dock

A beginner-friendly Electron dock/launcher for Windows. It creates a floating, always-on-top dock near the bottom center of the screen.

This app does **not** remove, edit, hide, or replace the real Windows taskbar. It is only a separate transparent Electron window.

## Install

Install Node.js first, then run this command in the project folder:

```bash
npm install
```

## Run

Run the dock in development with:

```bash
npm start
```

## Build Windows App

Build the portable Windows app with:

```bash
npm run build
```

The generated `.exe` will be in the `dist` folder. Double-click the portable `.exe` to run the dock without opening VS Code or running `npm start`.

## Edit App Paths

Open `main.js` and find this clearly marked section:

```js
const WINDOWS_USERNAME = 'YOUR_WINDOWS_USERNAME';
```

Replace `YOUR_WINDOWS_USERNAME` with your actual Windows username. For example:

```js
const WINDOWS_USERNAME = 'Alex';
```

Also edit any app paths in `launcherPaths` if your programs are installed somewhere else.

The default launch paths are:

- Chrome: `C:\Program Files\Google\Chrome\Application\chrome.exe`
- VS Code: `C:\Users\U S E R\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Visual Studio Code\Visual Studio Code.lnk`
- Laragon: `C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Laragon\Laragon.lnk`
- Opera: `C:\Users\U S E R\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Opera GX Browser.lnk`

If a path does not exist, the dock will show an error message instead of failing silently.

The dock buttons use Windows icons loaded from these same paths. If an icon does not appear, check that the matching path in `main.js` exists.

## Custom Icons

An `assets/icons` folder is included for custom dock icons. Put your icon images there using names like `chrome.png`, `vscode.png`, `laragon.png`, and `opera.png`.

The dock loads custom icons first. If a custom icon is missing, it falls back to the Windows-generated icon for that app or folder.

## System Monitor

The right side of the dock shows live system stats:

- CPU usage percentage
- RAM usage percentage
- Battery percentage
- Charging status
- Current time

CPU and RAM are read through Node.js in `main.js` and exposed safely to the UI through `preload.js`. Battery status uses the browser Battery API when Windows and Electron expose it. If battery data is unavailable, the dock shows `BAT N/A` and the launcher still works normally.

## Media Widget

The dock includes a compact Windows media widget that reads the current system media session through `@coooookies/windows-smtc-monitor`.

It can show media from apps that publish metadata to Windows Global Media Controls, such as YouTube in a browser or Spotify:

- Track title
- Artist, when available
- Source app, when available
- Playing indicator
- Previous, play/pause, and next controls

If Windows does not report an active media session, the widget shows `No media playing` and disables the controls. The media monitor runs in a Worker thread so the dock UI stays responsive.

## Auto Shrink Dock

The dock starts as a small pill at the bottom center of the screen. Hover over the pill to expand the full dock. When the cursor leaves the dock, it waits briefly and shrinks back into the pill.

Collapsed mode also has a small drag handle beside the pill. Drag the handle to move the dock without expanding it. When movement stops, the dock snaps to the nearest screen edge and saves that edge placement for the next launch.

The dock adapts to the snapped edge:

- Top or bottom: horizontal pill and horizontal expanded dock
- Left or right: vertical pill and vertical expanded dock

The shrink/expand behavior only changes the custom Electron dock window. It does not change the real Windows taskbar.

## Work Mode

The Work Mode button opens your common development tools together:

- VS Code
- Chrome
- Laragon
- `http://localhost:8000`

The app paths come from `launcherPaths` in `main.js`. The localhost page opens with Electron's `shell.openExternal`.

## Windows Taskbar Auto-Hide

This dock does not replace the real taskbar. If you want more room at the bottom of the screen, enable Windows taskbar auto-hide manually:

1. Open Windows Settings.
2. Go to **Personalization**.
3. Open **Taskbar**.
4. Expand **Taskbar behaviors**.
5. Enable **Automatically hide the taskbar**.

## Future Upgrade Ideas

- App icons
- Search bar
