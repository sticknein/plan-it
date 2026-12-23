// Plan-It — Electron main process
// Starts the local hook-event server, then opens the visualizer window.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { startServer, accessToken } = require('./server');

// The packaged desktop app runs on its own port so it can coexist with a
// dev server (npm run server / npm start) on 4477.
const PORT = app.isPackaged ? 4478 : 4477;

// Coexisting takes a second userData dir too: the single-instance lock lives in
// there, and macOS's case-insensitive filesystem otherwise collapses the dev
// app's "plan-it" onto the packaged "Plan-It" — the packaged app would find the
// lock held and quit on launch without a word. Must precede the lock request.
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Plan-It (dev)'));
}

const PAGE = path.join(__dirname, 'renderer', 'index.html');

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: '#0a0918',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      contextIsolation: true,
      sandbox: true
    }
  });
  // The page is the whole app: it never navigates and never opens windows.
  const pageUrl = pathToFileURL(PAGE).href;
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('?')[0] !== pageUrl) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(PAGE, {
    // which server is ours, and the token that lets the page connect to it
    query: { port: String(PORT), token: accessToken() }
  });
}

// One Plan-It at a time: launching a second copy just focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    } else {
      createWindow();
    }
  });

  app.whenReady().then(() => {
    startServer(PORT);
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
