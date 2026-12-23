// Run: node_modules/electron/dist/electron.exe tests/undo-renderer-smoke.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yotsumado-undo-ui-'));
app.setPath('userData', root);
let undoCalls = 0;
let copiedText = null;

ipcMain.handle('get-special-paths', () => ({}));
ipcMain.handle('get-drives', () => []);
ipcMain.handle('read-dir', () => []);
ipcMain.handle('watch-directories', () => ({ ok: true }));
ipcMain.handle('get-file-icon', () => null);
ipcMain.handle('copy-text', (_, text) => { copiedText = text; return { ok: true }; });
ipcMain.handle('undo-last-operation', () => {
  undoCalls++;
  return { ok: true, label: '移動' };
});

app.whenReady().then(async () => {
  let exitCode = 0;
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 700,
    webPreferences: {
      preload: path.resolve(__dirname, '../src/main/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'));
    await win.webContents.executeJavaScript(`(async () => {
      const wait = () => new Promise(resolve => setTimeout(resolve, 100));
      await wait();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await wait();
      if (!document.querySelector('#app-toast')?.textContent.includes('元に戻しました')) {
        throw new Error('Undo result toast was not shown');
      }
      const fontScale = document.querySelector('#font-scale-select');
      fontScale.value = '1.25';
      fontScale.dispatchEvent(new Event('change', { bubbles: true }));
      if (document.documentElement.dataset.fontScale !== '1.25' || localStorage.getItem('fontScale') !== '1.25') {
        throw new Error('Font scale was not applied and persisted');
      }
      document.querySelector('#pane-0 .copy-path').click();
      await wait();
      if (!document.querySelector('#app-toast')?.textContent.includes('パスをコピーしました')) {
        throw new Error('Copy path result toast was not shown');
      }
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await wait();
    })()`);
    if (undoCalls !== 1) throw new Error('Expected one undo IPC call, got ' + undoCalls);
    if (copiedText !== 'C:\\') throw new Error('Current path was not copied: ' + copiedText);
    console.log('PASS: Ctrl+Z, font scale and copy-current-path controls');
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    win.destroy();
    await new Promise(resolve => setTimeout(resolve, 100));
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
    app.exit(exitCode);
  }
});
