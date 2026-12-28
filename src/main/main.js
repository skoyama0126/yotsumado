const { app, BrowserWindow, ipcMain, shell, Menu, dialog, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const APP_ID = 'com.myexplorer.app';
const { transferPath } = require('./file-transfer');
const { UndoHistory } = require('./undo-history');

// 改名前の保存先を維持し、クイックアクセス・タブ・テーマの設定を引き継ぐ。
app.setPath('userData', path.join(app.getPath('appData'), 'myexplorer'));
const windowStatePath = path.join(app.getPath('userData'), 'window-state.json');
const fileIconCache = new Map();
const dragIcon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.ico')).resize({ width: 32, height: 32 });
const undoHistory = new UndoHistory(target => shell.trashItem(target));

// shell.trashItemは復元先を返さないため、操作前後の$Iメタデータ差分から
// このアプリがゴミ箱へ移した実体（$R）を特定する。
function recycleInfoFiles(targetPath) {
  if (process.platform !== 'win32') return new Map();
  const recycleRoot = path.join(path.parse(targetPath).root, '$Recycle.Bin');
  const result = new Map();
  try {
    for (const owner of fs.readdirSync(recycleRoot)) {
      const ownerDirectory = path.join(recycleRoot, owner);
      let names = [];
      try { names = fs.readdirSync(ownerDirectory); } catch (_) { continue; }
      for (const name of names) {
        if (!name.toUpperCase().startsWith('$I')) continue;
        const infoPath = path.join(ownerDirectory, name);
        try { result.set(infoPath, fs.statSync(infoPath).mtimeMs); } catch (_) {}
      }
    }
  } catch (_) {}
  return result;
}

function findRecycledItem(originalPath, before) {
  const original = path.resolve(originalPath).toLowerCase();
  const candidates = [...recycleInfoFiles(originalPath)]
    .filter(([infoPath]) => !before.has(infoPath))
    .sort((a, b) => b[1] - a[1]);
  for (const [infoPath] of candidates) {
    try {
      const metadata = fs.readFileSync(infoPath).toString('utf16le').toLowerCase();
      const dataPath = path.join(path.dirname(infoPath), `$R${path.basename(infoPath).slice(2)}`);
      if (metadata.includes(original) && fs.existsSync(dataPath)) return { original: originalPath, infoPath, dataPath };
    } catch (_) {}
  }
  return null;
}

// 既定の英語メニューバー（File/Edit/View/Window/Help）は使わない。独自UIで操作するため非表示にする。
Menu.setApplicationMenu(null);

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

function createWindow() {
  let savedBounds = {};
  try { savedBounds = JSON.parse(fs.readFileSync(windowStatePath, 'utf8')); } catch (_) {}
  const win = new BrowserWindow({
    width: savedBounds.width || 1400,
    height: savedBounds.height || 900,
    x: Number.isFinite(savedBounds.x) ? savedBounds.x : undefined,
    y: Number.isFinite(savedBounds.y) ? savedBounds.y : undefined,
    minWidth: 900,
    minHeight: 600,
    frame: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: `ヨツマド (ver.${app.getVersion()})`,
    icon: path.join(__dirname, '../../build/icon.ico'),
  });
  win.removeMenu();
  // index.html のタイトルでバージョン付きのウィンドウ名が上書きされるのを防ぐ。
  win.on('page-title-updated', event => event.preventDefault());
  if (savedBounds.maximized) win.maximize();
  win.on('close', () => {
    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    try { fs.writeFileSync(windowStatePath, JSON.stringify({ ...bounds, maximized: win.isMaximized() })); } catch (_) {}
  });

  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// Windows Shellのメニューを別プロセスで表示する（7-Zipなどの拡張にも対応）。
let shellMenuRunning = false;
const transferOperations = new Map();
const directoryWatchers = new Map();
const watchedSenders = new Set();
function clipboardHelper(mode, paths = []) {
  const helper = app.isPackaged
    ? path.join(process.resourcesPath, 'native', 'Yotsumado.ShellMenu.exe')
    : path.join(__dirname, '../../build/native/Yotsumado.ShellMenu.exe');
  // 大量選択でもWindowsのコマンドライン長の上限を超えないよう標準入力で渡す。
  const input = paths.map(file => Buffer.from(file, 'utf8').toString('base64')).join('\n');
  return new Promise((resolve, reject) => {
    const child = execFile(helper, [mode], { windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => error
        ? reject(new Error(stderr.trim() || error.message))
        : resolve(stdout.replace(/^\uFEFF/, '').trim()));
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}
ipcMain.handle('write-file-clipboard', async (_, paths, cut) => {
  if (!Array.isArray(paths) || !paths.length ||
      !paths.every(file => typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0'))) {
    return { error: 'クリップボードに保存するパスが不正です' };
  }
  try { await clipboardHelper(cut ? 'clipboard-cut' : 'clipboard-copy', paths); return { ok: true }; }
  catch (error) { return { error: error.message }; }
});
ipcMain.handle('read-file-clipboard', async () => {
  try {
    const lines = (await clipboardHelper('clipboard-read')).split(/\r?\n/);
    return { cut: lines[0] === 'cut', paths: lines.slice(1).filter(Boolean).map(line => Buffer.from(line, 'base64').toString('utf8')) };
  } catch (error) { return { error: error.message }; }
});
ipcMain.handle('show-shell-menu', async (_, targetPath, background) => {
  if (shellMenuRunning) return { canceled: true };
  if (process.platform !== 'win32') return { error: 'Windows専用の機能です。' };
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || !fs.existsSync(targetPath)) {
    return { error: '対象のファイルまたはフォルダが見つかりません。' };
  }
  const helper = app.isPackaged
    ? path.join(process.resourcesPath, 'native', 'Yotsumado.ShellMenu.exe')
    : path.join(__dirname, '../../build/native/Yotsumado.ShellMenu.exe');
  shellMenuRunning = true;
  try {
    return await new Promise(resolve => {
      execFile(helper, [background ? 'background' : 'item', targetPath],
        { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
          if (error) {
            resolve({ error: stderr.trim() || error.message });
            return;
          }
          const action = stdout.replace(/^\uFEFF/, '').trim();
          if (action === 'properties') {
            // The property sheet has its own lifetime and must not lock the menu.
            execFile(helper, ['properties', targetPath], { windowsHide: true, encoding: 'utf8' },
              (propertyError, _, propertyStderr) => {
                if (propertyError) dialog.showErrorBox('プロパティを表示できませんでした', propertyStderr.trim() || propertyError.message);
              });
          }
          resolve({ action });
        });
    });
  } finally { shellMenuRunning = false; }
});

ipcMain.handle('rename-path', async (_, source, name) => {
  try {
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('パスが不正です');
    if (typeof name !== 'string' || !name || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('使えない名前です');
    const destination = path.join(path.dirname(source), name);
    if (destination === source) return { ok: true };
    if (fs.existsSync(destination) && destination.toLowerCase() !== source.toLowerCase()) {
      throw new Error('同じ名前のファイルまたはフォルダが既にあります');
    }
    fs.renameSync(source, destination);
    undoHistory.record({ type: 'rename', source: destination, destination: source, label: '名前の変更' });
    return { ok: true };
  } catch (error) { return { error: error.message }; }
});

// ─── IPC handlers ────────────────────────────────────────────────────────────

// フォルダ内一覧取得
ipcMain.handle('read-dir', async (_, dirPath) => {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries.map(e => {
      const fullPath = path.join(dirPath, e.name);
      let size = null;
      let mtime = null;
      // dirent.isDirectory()はシンボリックリンク/ジャンクションの場合追跡せずfalseを返すため、
      // statSync（リンク先を追跡する）の結果を優先する。Application Data等のジャンクションが
      // ファイル扱いになり開けなくなる不具合を防ぐ。
      let isDir = e.isDirectory();
      try {
        const stat = fs.statSync(fullPath);
        isDir = stat.isDirectory();
        size = isDir ? null : stat.size;
        mtime = stat.mtimeMs;
      } catch (_) {
        // アクセス権がないジャンクション等。シンボリックリンクならフォルダとして扱う。
        if (e.isSymbolicLink()) isDir = true;
      }
      return { name: e.name, isDir, size, mtime, fullPath };
    });
  } catch (err) {
    return { error: err.message };
  }
});

// ドライブ一覧（Windows専用）
ipcMain.handle('get-drives', async () => {
  if (process.platform !== 'win32') return [{ path: '/', label: 'Root' }];
  const drives = [];
  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c);
    const drivePath = `${letter}:\\`;
    try {
      fs.accessSync(drivePath);
      drives.push({ path: drivePath, label: `${letter}:` });
    } catch (_) {}
  }
  return drives;
});

// 特殊フォルダ
ipcMain.handle('get-special-paths', async () => ({
  downloads: path.join(os.homedir(), 'Downloads'),
  desktop:   path.join(os.homedir(), 'Desktop'),
  trash:     null, // ゴミ箱はshell.openPathで対応
}));

// ファイルを既定アプリで開く
ipcMain.handle('open-file', async (_, filePath) => {
  await shell.openPath(filePath);
});

// ゴミ箱を開く（Windows）
ipcMain.handle('open-trash', async () => {
  shell.openPath('shell:RecycleBinFolder');
});

// プレビュー用：テキスト読み込み（最大100KB）
ipcMain.handle('read-text', async (_, filePath) => {
  try {
    const buf = Buffer.alloc(102400);
    const fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, 102400, 0);
    fs.closeSync(fd);
    return buf.slice(0, bytesRead).toString('utf8');
  } catch (err) {
    return { error: err.message };
  }
});

// プレビュー用：画像をbase64で返す
ipcMain.handle('read-image', async (_, filePath) => {
  try {
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().slice(1);
    const mime = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', bmp: 'bmp', svg: 'svg+xml' };
    return `data:image/${mime[ext] || 'png'};base64,${data.toString('base64')}`;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('get-file-icon', async (_, filePath, size = 'small') => {
  try {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('パスが不正です');
    const stat = fs.statSync(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const cacheKey = `${size}:${stat.isDirectory() ? '<folder>' : ['.exe', '.lnk', '.ico'].includes(extension) ? filePath : extension || '<file>'}`;
    if (!fileIconCache.has(cacheKey)) {
      // 最初に表示したフォルダ固有のアイコンを全フォルダへ流用しない。
      // desktop.ini等を持たないuserDataフォルダからWindows標準フォルダアイコンを取得する。
      const iconPath = stat.isDirectory() ? app.getPath('userData') : filePath;
      const icon = await app.getFileIcon(iconPath, { size: size === 'large' ? 'large' : 'small' });
      fileIconCache.set(cacheKey, icon.toDataURL());
    }
    return fileIconCache.get(cacheKey);
  } catch (_) { return null; }
});

ipcMain.handle('start-file-drag', (event, paths) => {
  if (!Array.isArray(paths) || !paths.length ||
      !paths.every(file => typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0'))) {
    throw new Error('ドラッグするパスが不正です');
  }
  event.sender.startDrag({ file: paths[0], files: paths, icon: dragIcon });
});

ipcMain.handle('copy-text', (_, text) => {
  if (typeof text !== 'string') return { error: 'コピーする文字列が不正です' };
  clipboard.writeText(text);
  return { ok: true };
});

ipcMain.handle('resolve-path', (_, input) => {
  if (typeof input !== 'string') return null;
  const unquoted = input.trim().replace(/^(["'])(.*)\1$/, '$2');
  const expanded = unquoted.replace(/%([^%]+)%/g, (match, name) => process.env[name] || process.env[name.toUpperCase()] || match);
  return path.resolve(expanded);
});

// コピー（ファイル・フォルダ再帰対応）
ipcMain.handle('copy-path', async (_, srcPath, destDir) => {
  try {
    const result = await transferPath(srcPath, destDir);
    if (!result.skipped) undoHistory.record({ type: 'copy', destination: result.destination, label: 'コピー' });
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// 移動（同ドライブはrename、跨ぐ場合はcopy+delete）
ipcMain.handle('move-path', async (_, srcPath, destDir) => {
  try {
    const result = await transferPath(srcPath, destDir, true);
    if (!result.skipped) undoHistory.record({ type: 'move', source: result.destination, destination: srcPath, label: '移動' });
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('transfer-path', async (event, request) => {
  const id = request?.id;
  if (typeof id !== 'string' || !id) return { error: '操作IDが不正です' };
  const operation = { canceled: false };
  transferOperations.set(id, operation);
  try {
    const result = await transferPath(request.source, request.destinationDirectory, !!request.move, {
      conflict: request.conflict || 'error',
      isCancelled: () => operation.canceled,
      onProgress: progress => {
        if (!event.sender.isDestroyed()) event.sender.send('transfer-progress', { id, ...progress });
      },
    });
    if (!result.skipped) {
      undoHistory.record(request.move
        ? { type: 'move', source: result.destination, destination: request.source, label: '移動' }
        : { type: 'copy', destination: result.destination, label: 'コピー' });
    }
    return { ok: true, ...result };
  } catch (error) {
    return { error: error.message, code: error.code, destination: error.destination };
  } finally {
    transferOperations.delete(id);
  }
});

ipcMain.on('cancel-transfer', (_, id) => {
  const operation = transferOperations.get(id);
  if (operation) operation.canceled = true;
});

function closeDirectoryWatchers(senderId) {
  const watchers = directoryWatchers.get(senderId) || [];
  watchers.forEach(watcher => watcher.close());
  directoryWatchers.delete(senderId);
}

ipcMain.handle('watch-directories', (event, directories) => {
  const sender = event.sender;
  closeDirectoryWatchers(sender.id);
  const watchers = [];
  for (const directory of new Set(Array.isArray(directories) ? directories : [])) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || !fs.existsSync(directory)) continue;
    try {
      let timer = null;
      const watcher = fs.watch(directory, { persistent: false }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!sender.isDestroyed()) sender.send('directory-changed', directory);
        }, 150);
      });
      watcher.on('error', () => {});
      watchers.push(watcher);
    } catch (_) {}
  }
  directoryWatchers.set(sender.id, watchers);
  if (!watchedSenders.has(sender.id)) {
    watchedSenders.add(sender.id);
    sender.once('destroyed', () => {
      closeDirectoryWatchers(sender.id);
      watchedSenders.delete(sender.id);
    });
  }
  return { ok: true, count: watchers.length };
});

// 削除（ゴミ箱へ）
ipcMain.handle('delete-path', async (_, targetPath, groupId) => {
  try {
    if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) throw new Error('パスが不正です');
    const before = recycleInfoFiles(targetPath);
    await shell.trashItem(targetPath);
    const item = findRecycledItem(targetPath, before);
    undoHistory.record({
      type: 'delete',
      items: item ? [item] : [],
      unavailable: item ? [] : [targetPath],
      label: '削除',
    }, groupId);
    return { ok: true, undoable: !!item };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('undo-last-operation', () => undoHistory.undo());

// 外部ツール（サクラエディタ・TortoiseGitなど）の実行ファイルを選択
ipcMain.handle('pick-exe-path', async () => {
  const result = await dialog.showOpenDialog({
    title: '実行ファイルを選択',
    filters: [{ name: '実行ファイル', extensions: ['exe'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// 任意の外部exeをバックグラウンドで起動（右クリックメニューの「○○で開く」用）
ipcMain.handle('run-exe', async (_, exePath, args) => {
  try {
    spawn(exePath, args, { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// フォルダ新規作成
ipcMain.handle('create-dir', async (_, dirPath) => {
  try {
    fs.mkdirSync(dirPath, { recursive: false });
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// ファイル新規作成（既存の場合はエラー）
ipcMain.handle('create-file', async (_, filePath) => {
  try {
    fs.writeFileSync(filePath, '', { flag: 'wx' });
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// TortoiseGitProc.exeをよくあるインストール先から探す
ipcMain.handle('find-tortoisegit', async () => {
  const candidates = [
    'C:\\Program Files\\TortoiseGit\\bin\\TortoiseGitProc.exe',
    'C:\\Program Files (x86)\\TortoiseGit\\bin\\TortoiseGitProc.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
});
