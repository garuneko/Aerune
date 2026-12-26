const { app, BrowserWindow, clipboard, ipcMain, safeStorage, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const videoCompressor = require('./video-compressor.js');
const { safeExternalUrl } = require('./external-links.js');
const { createSessionStore } = require('./session-store.js');

const INDEX_PATH = path.join(__dirname, 'index.html');
const INDEX_URL = pathToFileURL(INDEX_PATH).toString();

let sessionStore;
let mainWindow;
let boundsPath;

function openExternal(value) {
  const url = safeExternalUrl(value);
  if (!url) return false;
  shell.openExternal(url).catch(e => console.warn('openExternal:', e?.message || e));
  return true;
}

function createWindow() {
  sessionStore = createSessionStore(path.join(app.getPath('userData'), 'session.json'), safeStorage, {
    allowPlainText: process.platform === 'linux'
  });
  boundsPath = path.join(app.getPath('userData'), 'bounds.json');

  // 前回終了時のウィンドウサイズを読み込む
  let bounds = { width: 1000, height: 800 };
  try { if (fs.existsSync(boundsPath)) bounds = JSON.parse(fs.readFileSync(boundsPath)); } catch(e) {}

  mainWindow = new BrowserWindow({
    ...bounds, // 読み込んだサイズ・座標を適用
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  mainWindow.loadFile(INDEX_PATH);

  // アプリ終了時にサイズと座標を保存
  mainWindow.on('close', () => {
    try { fs.writeFileSync(boundsPath, JSON.stringify(mainWindow.getBounds())); } catch(e) {}
  });
}

// アプリの窓では自分の画面だけを開く。リンクは既定のブラウザへ渡す。
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', event => {
    if (event.url !== INDEX_URL) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
});

app.whenReady().then(() => {
  // 画面が使う権限は、動画の全画面表示だけ
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'fullscreen');
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen');
  createWindow();
  videoCompressor.removeLeftovers().catch(e => console.warn('video leftovers:', e?.message || e));
});

// 動画の圧縮が残っていたら、止めて一時ファイルを消してから終わる
let cleanedUp = false;
app.on('will-quit', event => {
  if (cleanedUp || !videoCompressor.hasWork()) return;
  event.preventDefault();
  const timeLimit = new Promise(resolve => setTimeout(resolve, 5000));
  Promise.race([videoCompressor.cleanupAll(), timeLimit])
    .catch(e => console.warn('video cleanup:', e?.message || e))
    .finally(() => { cleanedUp = true; app.quit(); });
});

// 自分の画面からの呼び出しだけを受け付ける
function handle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || frame.url.split('#')[0] !== INDEX_URL) {
      throw new Error('Unexpected sender.');
    }
    return handler(event, ...args);
  });
}

handle('save-session', async (_event, sessionData) => {
  try {
    await sessionStore.save(sessionData);
    return true;
  } catch (e) {
    console.warn('save-session:', e?.message || e);
    return false;
  }
});

handle('load-session', () => sessionStore.load());

handle('clear-cache', async () => {
  try {
    await session.defaultSession.clearCache();
    return true;
  } catch {
    return false;
  }
});

handle('open-external', (_event, url) => openExternal(url));
handle('copy-text', (_event, text) => clipboard.writeText(String(text ?? '')));

handle('video-supported', () => videoCompressor.isSupported());
handle('video-register', (_event, source) => videoCompressor.registerInput(source));
handle('video-release', (_event, inputId) => videoCompressor.releaseInput(inputId));
handle('video-probe', (_event, inputId) => videoCompressor.probeVideo(inputId));
handle('video-compress-start', (event, options) => videoCompressor.compressVideo(event.sender, options));
handle('video-compress-cancel', (_event, jobId) => videoCompressor.cancelCompression(jobId));
