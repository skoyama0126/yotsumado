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
      const copy = document.querySelector('#pane-0 .copy-path');
      if (copy.textContent !== '✓') throw Error('Copy success checkmark missing');
      if (!document.querySelector('#app-toast')?.textContent.includes('パスをコピーしました')) {
        throw new Error('Copy path result toast was not shown');
      }
      const input = document.createElement('input');
      await new Promise(resolve => setTimeout(resolve, 1250));
      if (copy.textContent !== '⧉') throw Error('Copy button did not reset');
      document.body.appendChild(input);
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      await wait();
    })()`);
    if (undoCalls !== 1) throw new Error('Expected one undo IPC call, got ' + undoCalls);
    if (copiedText !== 'C:\\') throw new Error('Current path was not copied: ' + copiedText);
    console.log('PASS: Ctrl+Z, font scale and copy-current-path controls');
    await win.webContents.executeJavaScript(`(async () => {
      const openMenu = () => document.querySelector('#pane-0 .tab.active').dispatchEvent(
        new MouseEvent('contextmenu', {bubbles:true,cancelable:true,clientX:innerWidth-5,clientY:innerHeight-5}));
      openMenu();
      const menu = document.querySelector('#ctx-menu');
      const colors = menu.querySelectorAll('.tab-palette button');
      if (colors.length !== 9 || menu.getBoundingClientRect().right > innerWidth) throw Error('Palette size or position');
      colors[5].click();
      openMenu();
      [...menu.querySelectorAll('.ctx-item')].find(el => el.textContent.includes('表示名を変更')).click();
      document.querySelector('#input-dialog-field').value = '検証用';
      document.querySelector('#input-dialog-ok').click();
      await Promise.resolve();
      await navigateTo(0, 'C:/work/src');
      document.querySelector('#pane-0 .tab-add').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      const tabs = document.querySelectorAll('#pane-0 .tab');
      if (tabs.length !== 2 || tabs[1].style.getPropertyValue('--tab-color') || tabs[1].textContent !== 'src') {
        throw Error('New tab inherited another tab’s settings');
      }
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'3',bubbles:true}));
      if (document.querySelectorAll('.pane.focused').length !== 1 ||
          document.querySelector('.pane.focused .pane-number')?.textContent !== '3') throw Error('Pane shortcut focus');
    })()`);
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'));
    await win.webContents.executeJavaScript(`(async () => {
      await new Promise(resolve => setTimeout(resolve, 150));
      const first = () => document.querySelector('#pane-0 .tab');
      if (first().textContent !== '検証用' || first().title !== 'C:/work/src' ||
          !first().style.getPropertyValue('--tab-color')) throw Error('Tab settings lost on reload');
      const menu = document.querySelector('#ctx-menu');
      const openMenu = () => first().dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      const bg = (pane, selector) => getComputedStyle(document.querySelector('#pane-' + pane + ' ' + selector)).backgroundColor;
      const header = ['.tab-bar', '.tab.active', '.pane-toolbar', '.pane-search', '.view-mode-select',
        '.addr-bar', '.addr-breadcrumb', '.addr-input'];
      const originalTheme = document.documentElement.dataset.theme;
      for (const theme of ['light', 'gray', 'dark']) {
        applyTheme(theme);
        first().click();
        const focused = document.querySelector('.pane.focused');
        if (getComputedStyle(focused, '::after').content !== 'none' ||
            bg(0, '.pane-number') === bg(1, '.pane-number') ||
            getComputedStyle(first()).borderBottomColor === getComputedStyle(document.querySelector('#pane-1 .tab.active')).borderBottomColor) {
          throw Error(theme + ' focus should be indicated on the tab and number only');
        }
        const divider = document.querySelector('.pane-divider-h');
        const line = getComputedStyle(divider).backgroundColor;
        if (divider.offsetHeight !== 4 || line === 'rgba(0, 0, 0, 0)' ||
            [...document.querySelectorAll('.pane-divider-v')].some(v => v.offsetWidth !== 4 || getComputedStyle(v).backgroundColor !== line)) {
          throw Error(theme + ' inconsistent pane dividers');
        }
        if (line === bg(1, '.tab-bar') || line === bg(1, '.pane-status')) throw Error(theme + ' invisible pane divider');
        for (const part of header) {
          if (bg(0, part) === bg(1, part)) throw Error(theme + ' missing tint: ' + part);
        }
        if (bg(0, '.file-list-wrap') !== bg(1, '.file-list-wrap')) throw Error('Tint reached file list');
        document.querySelectorAll('#pane-0 .tab')[1].click();
        if (header.some(part => bg(0, part) !== bg(1, part))) throw Error(theme + ' tint leaked to plain tab');
      }
      applyTheme(originalTheme);
      first().click();
      openMenu();
      menu.querySelector('.tab-palette [aria-label="色なし"]').click();
      if (header.some(part => bg(0, part) !== bg(1, part))) throw Error('Pane tint was not reset');
      openMenu();
      [...menu.querySelectorAll('.ctx-item')].find(el => el.textContent.includes('表示名を元に戻す')).click();
      if (first().textContent !== 'src' || first().style.getPropertyValue('--tab-color')) throw Error('Tab reset failed');
      document.querySelector('#pane-1 .pane-search').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
      if (document.querySelector('.pane.focused .pane-number').textContent !== '2') throw Error('Pointer focus');
    })()`);
    console.log('PASS: tab colors, aliases, navigation, persistence, reset and pane numbers');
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
