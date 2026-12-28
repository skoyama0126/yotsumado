// Run: node_modules/electron/dist/electron.exe tests/electron-smoke.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yotsumado-ui-'));
app.setPath('userData', root);
const calls = [];
ipcMain.handle('copy-text', (_, value) => { calls.push(['copy-text', value]); return { ok: true }; });
const transferRequests = [];
const fileDrags = [];
ipcMain.handle('start-file-drag', (_, paths) => { fileDrags.push(paths); });
ipcMain.handle('delete-path', (_, file) => {
  calls.push(['delete-path', file]);
  return file.endsWith('folder-003') ? { error: 'test permission error' } : { ok: true };
});
let fileClipboard = { paths: [], cut: false };
ipcMain.handle('write-file-clipboard', async (_, paths, cut) => {
  await new Promise(resolve => setTimeout(resolve, 30));
  fileClipboard = { paths, cut };
  return { ok: true };
});
ipcMain.handle('read-file-clipboard', () => fileClipboard);
const menuActions = [];
ipcMain.handle('show-shell-menu', () => {
  const action = menuActions.shift();
  if (action === 'paste' && !fileClipboard.paths.length) throw Error('Menu opened before clipboard write');
  return { action };
});
ipcMain.handle('watch-directories', () => ({ ok: true }));
ipcMain.handle('transfer-path', (event, request) => {
  transferRequests.push(request);
  if (request.source.endsWith('conflict.txt') && request.conflict === 'error') {
    return { error: '同じ名前のファイルまたはフォルダが既にあります', code: 'EEXIST' };
  }
  calls.push([request.move ? 'move-path' : 'copy-path', request.source, request.destinationDirectory]);
  event.sender.send('transfer-progress', {
    id: request.id, totalBytes: 12, completedBytes: 12, totalItems: 1, completedItems: 1,
  });
  return { ok: true, destination: path.join(request.destinationDirectory, path.basename(request.source)) };
});
const entries = Array.from({ length: 110 }, (_, i) => ({
  name: `folder-${String(i).padStart(3, '0')}`, fullPath: `C:\\folder-${String(i).padStart(3, '0')}`,
  isDir: true, size: null, mtime: 0,
}));
entries.push({ name: 'sample.txt', fullPath: 'C:\\sample.txt', isDir: false, size: 12, mtime: 0 });
entries[0].name += '-長いファイル名'.repeat(45);
ipcMain.handle('get-special-paths', () => ({}));
ipcMain.handle('get-drives', () => []);
let readDirCalls = 0;
ipcMain.handle('read-dir', () => { readDirCalls++; return entries; });
ipcMain.handle('read-text', () => 'preview works');
ipcMain.handle('read-image', async () => {
  await new Promise(resolve => setTimeout(resolve, 200));
  return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
});
ipcMain.handle('get-file-icon', () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=');
ipcMain.handle('resolve-path', (_, value) => value.replace(/^"|"$/g, ''));
for (const channel of ['copy-path', 'move-path', 'rename-path']) {
  ipcMain.handle(channel, (_, ...args) => { calls.push([channel, ...args]); return { ok: true }; });
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1400, height: 900,
    webPreferences: { preload: path.resolve(__dirname, '../src/main/preload.js'), contextIsolation: true, nodeIntegration: false } });
  try {
    win.webContents.on('console-message', (_, level, message) => { if (level >= 2) console.error(message); });
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'));
    const result = await win.webContents.executeJavaScript(`(async () => {
      const check = (value, message) => { if (!value) throw Error(message); };
      const wait = () => new Promise(resolve => setTimeout(resolve, 100));
      await wait();
      let wrap = document.querySelector('#pane-0 .file-list-wrap');
      wrap.scrollTop = 2300;
      wrap.dispatchEvent(new Event('scroll'));
      const row = wrap.querySelectorAll('tbody tr')[95];
      row.click();
      check(row.isConnected, 'selection replaced the row');
      check(wrap.scrollTop === 2300, 'selection reset scrolling');
      row.click();
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await wait();
      check(panes[0].activeTab.path === 'C:\\\\folder-095', 'double click did not open folder');
      await navigateTo(0, 'C:\\\\');
      wrap = document.querySelector('#pane-0 .file-list-wrap');
      wrap.scrollTop = 2300;
      wrap.dispatchEvent(new Event('scroll'));
      renderPane(0);
      check(document.querySelector('#pane-0 .file-list-wrap').scrollTop === 2300, 'rerender reset scrolling');
      const textRow = document.querySelectorAll('#pane-0 tbody tr')[110];
      textRow.click();
      await wait();
      check(document.querySelector('#preview-content').textContent.includes('preview works'), 'text preview missing');
      check(document.querySelector('#preview-content').textContent.includes('場所'), 'preview details missing');
      const sidebar = document.querySelector('#sidebar').getBoundingClientRect();
      const preview = document.querySelector('#preview-panel').getBoundingClientRect();
      check(preview.left >= sidebar.left && preview.right <= sidebar.right && Math.abs(preview.bottom - sidebar.bottom) < 2, 'preview is not at sidebar bottom');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'F2',bubbles:true}));
      const field = document.querySelector('#input-dialog-field');
      check(field.value === 'sample.txt', 'rename does not include extension');
      field.value = 'renamed.md';
      document.querySelector('#input-dialog-ok').click();
      await wait();
      document.querySelectorAll('#pane-0 tbody tr')[110].click();
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'c',ctrlKey:true,bubbles:true}));
      setActivePane(1);
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'v',ctrlKey:true,bubbles:true}));
      await wait();
      const drag = new DataTransfer();
      // 合成イベントのDataTransferはnone固定なので、OSが許可する効果と選択結果を模擬する。
      Object.defineProperties(drag, {
        effectAllowed: {value:'copyMove',writable:true},
        dropEffect: {value:'none',writable:true},
      });
      const secondRow = document.querySelectorAll('#pane-0 tbody tr')[1];
      secondRow.dispatchEvent(new MouseEvent('click', {bubbles:true,ctrlKey:true}));
      const externalDrag = new DragEvent('dragstart', {dataTransfer:drag,bubbles:true,cancelable:true});
      secondRow.dispatchEvent(externalDrag);
      const hoverFolder = document.querySelectorAll('#pane-0 tbody tr')[2];
      const hover = flags => hoverFolder.dispatchEvent(new DragEvent('dragover', {dataTransfer:drag,bubbles:true,cancelable:true,...flags}));
      hover({});
      check(drag.dropEffect === 'move' && dragHint.textContent.includes('folder-002'), 'missing sibling folder feedback');
      hover({ctrlKey:true});
      check(drag.dropEffect === 'copy' && dragHint.textContent.includes('コピー'), 'Ctrl did not update drag feedback');
      drag.effectAllowed = 'copy';
      hover({});
      check(drag.dropEffect === 'copy' && dragHint.textContent.includes('移動'), 'copy-only native feedback missing');
      drag.effectAllowed = 'copyMove';
      hoverFolder.dispatchEvent(new DragEvent('dragleave', {dataTransfer:drag,bubbles:true}));
      check(!dragHint.isConnected && !document.querySelector('.drop-target'), 'drag leave left a hint');
      check(externalDrag.defaultPrevented, 'browser drag was not replaced by native drag');
      const background = document.querySelector('#pane-0 .file-list-wrap');
      const invalid = type => background.dispatchEvent(new DragEvent(type, {dataTransfer:drag,bubbles:true,cancelable:true}));
      invalid('dragover');
      check(drag.dropEffect === 'none' && !dragHint.isConnected && !document.querySelector('.drop-target'),
        'same-folder drop was advertised');
      invalid('drop');
      check(!draggedPaths, 'same-folder drop left the drag active');
      check(fileDropAction(['c:/Work/file.txt'], 'C:/WORK/', {ctrlKey:true}) === 'none' &&
        fileDropAction(['C:/work/foo'], 'C:/work/foo', {}) === 'none' &&
        fileDropAction(['C:/work/foo'], 'C:/work/foo/sub', {}) === 'none' &&
        fileDropAction(['C:/work/foo'], 'C:/work/foobar', {}) === 'move', 'invalid drop path checks');
      await wait();
      check(!draggedPaths, 'canceled native drag left a pending transfer');
      check(!document.querySelector('.drop-target'), 'drop highlight remained');
      document.querySelectorAll('#pane-0 tbody tr')[110].click();
      await navigateTo(2, 'D:/target');
      const dropFile = async (selector, action, modifiers = {}) => {
        const source = document.querySelectorAll('#pane-0 tbody tr')[110];
        const target = document.querySelector(selector);
        const options = {dataTransfer:drag,bubbles:true,cancelable:true,clientX:120,clientY:100,...modifiers};
        source.dispatchEvent(new DragEvent('dragstart', options));
        target.dispatchEvent(new DragEvent('dragover', options));
        const hint = document.querySelector('#file-drag-hint');
        check(drag.dropEffect === action && hint?.textContent.includes(action === 'move' ? '移動' : 'コピー'),
          'incorrect drop feedback: ' + JSON.stringify({action, effect:drag.dropEffect, allowed:drag.effectAllowed, hint:hint?.textContent, paths:draggedPaths}));
        target.dispatchEvent(new DragEvent('drop', options));
        check(!hint.isConnected && !document.querySelector('.drop-target'), 'drop feedback was not cleared');
        await wait();
      };
      const sibling = '#pane-0 tbody tr:nth-child(2) .file-name-text';
      await dropFile(sibling, 'move');
      await dropFile('#pane-2 .file-list-wrap', 'copy');
      await dropFile(sibling, 'copy', {ctrlKey:true});
      await dropFile('#pane-2 .file-list-wrap', 'move', {shiftKey:true});
      check(fileDropAction(['//server/share/a.txt'], '//SERVER/Share/sub', {}) === 'move' &&
        fileDropAction(['//server/share/a.txt'], '//server/share2', {}) === 'copy', 'UNC share comparison failed');
      const conflictTransfer = transferWithUi('C:\\\\conflict.txt', 'C:\\\\', false);
      await wait();
      check(document.querySelector('#choice-dialog-overlay').style.display === 'flex', 'conflict choices were not shown');
      document.querySelectorAll('#choice-dialog-buttons button')[1].click();
      const conflictResult = await conflictTransfer;
      check(conflictResult.ok, 'renamed conflict transfer failed');
      const panel = document.querySelector('#preview-panel');
      const title = document.querySelector('#preview-title');
      const previousTop = panel.getBoundingClientRect().top;
      const previousTitle = title.textContent;
      const previousContent = document.querySelector('#preview-content').innerHTML;
      const loading = showPreview({name:'pixel.png',fullPath:'C:\\\\pixel.png',isDir:false});
      await wait();
      check(panel.getBoundingClientRect().top === previousTop && title.textContent === previousTitle && document.querySelector('#preview-content').innerHTML === previousContent, 'preview flashed during image loading');
      await loading;
      await wait();
      check(document.querySelector('#preview-content img').naturalWidth === 1, 'image preview blocked');
      check(title.textContent === 'pixel.png', 'image and title did not update together');
      check(Math.abs(panel.getBoundingClientRect().bottom - sidebar.bottom) < 2, 'image preview is not bottom anchored');
      check(document.querySelector('.native-file-icon'), 'native file icon missing');
      return 'scroll, double click, sidebar preview, rename, keyboard copy, drag copy/move, image preview';
    })()`);
    if (fileDrags.length !== 5 || fileDrags[0].length !== 2 || !fileDrags[0].some(p => p.endsWith('sample.txt')) ||
        !fileDrags[0].some(p => p.endsWith('folder-001')) || fileDrags.slice(1).some(paths => paths.length !== 1)) {
      throw Error('Wrong native drag paths: ' + JSON.stringify(fileDrags));
    }
    const drops = transferRequests.slice(1, 5).map(r => [r.destinationDirectory, r.move]);
    const expectedDrops = [[entries[1].fullPath, true], ['D:/target', false], [entries[1].fullPath, false], ['D:/target', true]];
    if (JSON.stringify(drops) !== JSON.stringify(expectedDrops)) throw Error('Wrong drop targets or operations: ' + JSON.stringify(drops));
    console.log('PASS: native drag, same-drive move, cross-drive copy, Ctrl/Shift overrides and cursor hint');
    if (calls.filter(c => c[0] === 'copy-path').length !== 4 || calls.filter(c => c[0] === 'move-path').length !== 2 ||
        !calls.some(c => c[0] === 'rename-path' && c[2] === 'renamed.md')) throw Error('Incorrect IPC calls: ' + JSON.stringify(calls));
    if (!transferRequests.some(request => request.source.endsWith('conflict.txt') && request.conflict === 'rename')) {
      throw Error('Conflict rename choice was not sent');
    }
    const readsBeforeWatchEvent = readDirCalls;
    win.webContents.send('directory-changed', 'C:\\');
    await new Promise(resolve => setTimeout(resolve, 400));
    if (readDirCalls <= readsBeforeWatchEvent) throw Error('Directory watch event did not refresh panes');
    await win.webContents.executeJavaScript(`(async () => {
      const check = (v, m) => { if (!v) throw Error(m); };
      const rows = () => document.querySelectorAll('#pane-0 tbody tr');
      const click = (i, flags = {}) => rows()[i].dispatchEvent(new MouseEvent('click', {bubbles:true, ...flags}));
      const tab = panes[0].activeTab;
      const checkboxes = () => document.querySelectorAll('#pane-0 .entry-select');
      setActivePane(0);
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      document.querySelector('#pane-0 .file-list-wrap').scrollTop = 0;
      checkboxes()[0].click(); checkboxes()[2].click();
      check(selectedEntries(tab).length === 2, 'checkbox multiselect failed');
      check(document.querySelector('#pane-0 .delete-selected').textContent.includes('2件'), 'delete button count missing');
      document.querySelector('#pane-0 .select-all').click();
      check(selectedEntries(tab).length === tab.entries.length, 'header checkbox select all failed');
      document.querySelector('#pane-0 .select-all').click();
      check(selectedEntries(tab).length === 0, 'header checkbox clear failed');
      const wrap = document.querySelector('#pane-0 .file-list-wrap');
      const rowBounds = rows()[2].getBoundingClientRect();
      const dragStart = rows()[2].querySelector('.col-mtime');
      const dragStartBounds = dragStart.getBoundingClientRect();
      dragStart.dispatchEvent(new MouseEvent('mousedown', {
        button: 0, clientX: dragStartBounds.left + 2, clientY: rowBounds.top + 2, bubbles: true,
      }));
      document.dispatchEvent(new MouseEvent('mousemove', {
        buttons: 1, clientX: rowBounds.right - 2, clientY: rows()[4].getBoundingClientRect().bottom - 2, bubbles: true,
      }));
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
      check(selectedEntries(tab).length === 3, 'drag rectangle selection failed');
      await new Promise(resolve => setTimeout(resolve, 0));
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      click(1); click(3, {ctrlKey:true});
      check(selectedEntries(tab).length === 2, 'Ctrl multiselect failed');
      rows()[3].dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      check(selectedEntries(tab).length === 2 && document.querySelector('#ctx-menu').textContent.includes('2件'), 'right click collapsed selection');
      closeCtxMenu();
      click(3, {ctrlKey:true});
      check(selectedEntries(tab).length === 1, 'Ctrl deselect failed');
      click(1); click(5, {shiftKey:true});
      check(selectedEntries(tab).length === 5, 'Shift range failed');
      const paths = selectedEntries(tab).map(e => e.fullPath).sort().join();
      tab.sortDir = 'desc'; renderPane(0);
      check(selectedEntries(tab).map(e => e.fullPath).sort().join() === paths, 'sort changed selected files');
      tab.sortDir = 'asc'; renderPane(0);
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'a',ctrlKey:true,bubbles:true}));
      check(selectedEntries(tab).length === tab.entries.length, 'select all failed');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      check(selectedEntries(tab).length === 0, 'clear selection failed');
      const search = document.querySelector('#pane-0 .pane-search');
      search.value = 'sample';
      search.dispatchEvent(new Event('input', {bubbles:true}));
      check(rows().length === 1 && rows()[0].textContent.includes('sample.txt'), 'pane search failed');
      document.querySelector('#pane-0 .pane-search').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      check(rows().length === tab.entries.length && tab.searchQuery === '', 'search clear failed');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'End',bubbles:true}));
      check(tab.selectedIdx === tab.entries.length - 1 && selectedEntry(tab).name === 'sample.txt', 'End keyboard selection failed');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Home',bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown',shiftKey:true,bubbles:true}));
      check(selectedEntries(tab).length === 2, 'keyboard range selection failed');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      localStorage.setItem('quickAccess', JSON.stringify(['C:\\\\folder-001']));
      quickAccess = loadQuickAccess();
      check(quickAccess[0].path === 'C:\\\\folder-001' && quickAccess[0].label === '', 'quick access migration failed');
      renderQuickAccess();
      document.querySelector('#quick-list li').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      document.querySelector('#ctx-menu .ctx-item').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      document.querySelector('#input-dialog-field').value = '仕事用';
      document.querySelector('#input-dialog-ok').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      check(quickAccess[0].label === '仕事用' && document.querySelector('#quick-list').textContent.includes('仕事用'), 'quick access rename failed');
      quickAccess.push({path:'C:\\\\folder-002',label:'二番目'});
      renderQuickAccess();
      const quickItems = document.querySelectorAll('#quick-list li');
      const quickDrag = new DataTransfer();
      quickItems[1].dispatchEvent(new DragEvent('dragstart', {dataTransfer:quickDrag,bubbles:true}));
      quickItems[0].dispatchEvent(new DragEvent('drop', {dataTransfer:quickDrag,bubbles:true,cancelable:true}));
      check(quickAccess[0].label === '二番目', 'quick access reorder failed');
      const mode = document.querySelector('#pane-0 .view-mode-select');
      mode.value = 'list'; mode.dispatchEvent(new Event('change', {bubbles:true}));
      check(document.querySelector('#pane-0 .file-table').classList.contains('view-list'), 'list view failed');
      const nextMode = document.querySelector('#pane-0 .view-mode-select');
      nextMode.value = 'large'; nextMode.dispatchEvent(new Event('change', {bubbles:true}));
      check(document.querySelector('#pane-0 .file-table').classList.contains('view-large'), 'large icon view failed');
      const detailsMode = document.querySelector('#pane-0 .view-mode-select');
      detailsMode.value = 'details'; detailsMode.dispatchEvent(new Event('change', {bubbles:true}));
      check(!document.querySelector('.file-table .col-type'), 'unexpected type column');
      click(1); click(3, {ctrlKey:true});
      check(document.querySelector('#pane-0 .pane-status').textContent.includes('2項目選択'), 'pane status selection missing');
      window.confirm = () => false;
      document.querySelector('#pane-0 .delete-selected').click();
      await new Promise(resolve => setTimeout(resolve, 50));
      check(selectedEntries(tab).length === 2, 'cancel changed selection');
      let notice = '';
      window.alert = message => { notice = message; };
      window.confirm = message => { check(message.includes('2件') && message.includes('folder-001'), 'confirmation missing targets'); return true; };
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Delete',bubbles:true}));
      await new Promise(resolve => setTimeout(resolve, 200));
      check(notice.includes('失敗した1件') && notice.includes('folder-003'), 'partial failure missing');
    })()`);
    const deleted = calls.filter(c => c[0] === 'delete-path');
    if (deleted.length !== 2 || !deleted[0][1].endsWith('folder-001') || !deleted[1][1].endsWith('folder-003')) throw Error('Wrong deletion targets: ' + JSON.stringify(deleted));
    console.log('PASS: multiple selection, range, select all, sorting, right click, canceled deletion, partial failure');
    const beforePaste = transferRequests.length;
    await win.webContents.executeJavaScript(`(async () => {
      const rows = () => document.querySelectorAll('#pane-0 tbody tr');
      const key = key => document.dispatchEvent(new KeyboardEvent('keydown', {key,ctrlKey:true,bubbles:true}));
      const waitForPaste = async () => {
        for (let i = 0; pasteRunning && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20));
        if (pasteRunning) throw Error('paste timed out');
      };
      const choose = label => {
        const item = [...document.querySelectorAll('#ctx-menu .ctx-item')].find(el => el.textContent.includes(label));
        if (!item) throw Error('Missing clipboard menu item ' + label);
        item.click();
      };
      rows()[1].click();
      rows()[3].dispatchEvent(new MouseEvent('click', {ctrlKey:true,bubbles:true}));
      key('x');
      setActivePane(1);
      key('v');
      await waitForPaste();
      rows()[1].dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      choose('コピー');
      document.querySelector('#pane-2 .file-list-wrap').dispatchEvent(new MouseEvent('contextmenu', {altKey:true,bubbles:true,cancelable:true}));
      choose('貼り付け');
      await waitForPaste();
      rows()[3].dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}));
      choose('切り取り');
      setActivePane(3);
      key('v');
      await waitForPaste();
      setActivePane(0);
      key('c');
      setActivePane(1);
      key('v');
      await waitForPaste();
    })()`);
    const pasted = transferRequests.slice(beforePaste).map(r => [path.basename(r.source), r.move]);
    const expected = [true, false, true, false].flatMap(move => [['folder-001', move], ['folder-003', move]]);
    if (JSON.stringify(pasted) !== JSON.stringify(expected)) throw Error('Wrong clipboard transfers: ' + JSON.stringify(pasted));
    console.log('PASS: multi-file cut/copy and immediate paste via keyboard and context menu');
    const beforeSinglePaste = transferRequests.length;
    fileClipboard = { paths: [], cut: false };
    menuActions.push('cut', 'paste', 'copy', 'paste', 'paste');
    await win.webContents.executeJavaScript(`(async () => {
      const sourceTab = panes[0].activeTab;
      const destTab = panes[1].activeTab;
      const source = sourceTab.entries.find(e => e.name === 'sample.txt');
      const folder = destTab.entries.find(e => e.name === 'folder-002');
      const otherFile = destTab.entries.find(e => e.name === 'sample.txt');
      const menu = (id, tab, entry) => showFileSystemMenu({clientX:10, clientY:10}, id, tab, entry);
      selectEntry(0, sourceTab, visibleEntries(sourceTab).indexOf(source));
      await menu(0, sourceTab, source);
      await menu(1, destTab, null);
      await menu(0, sourceTab, source);
      await menu(1, destTab, folder);
      await menu(1, destTab, otherFile);
      setActivePane(0);
    })()`);
    const single = transferRequests.slice(beforeSinglePaste);
    if (menuActions.length || single.length !== 3 || single.some(r => r.source !== entries[110].fullPath) ||
        !single[0].move || single[1].move || single[2].move || single[0].destinationDirectory !== 'C:\\' ||
        single[1].destinationDirectory !== entries[2].fullPath || single[2].destinationDirectory !== 'C:\\') {
      throw Error('Incorrect single-file Windows menu paste: ' + JSON.stringify(single));
    }
    console.log('PASS: single-file Windows menu cut/copy and paste into background, folder and file row');
    await win.webContents.executeJavaScript(`(async () => {
      const check = (v, m) => { if (!v) throw Error(m); };
      const delay = () => new Promise(resolve => setTimeout(resolve, 700));
      const textRow = document.querySelectorAll('#pane-0 tbody tr')[110];
      textRow.click();
      textRow.querySelector('.file-name-text').dispatchEvent(new MouseEvent('click', {bubbles:true,detail:1}));
      await delay();
      const input = document.querySelector('.file-rename-input');
      check(input && input.value === 'sample.txt', 'rename click did not start inline editing');
      const before = panes[0].activeTab.path;
      input.dispatchEvent(new KeyboardEvent('keydown', {key:'Backspace',bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown', {key:'Delete',bubbles:true}));
      check(panes[0].activeTab.path === before && document.querySelector('.file-rename-input') === input, 'editing keys escaped input');
      input.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      check(!document.querySelector('.file-rename-input'), 'Escape did not cancel rename');
      textRow.querySelector('.file-name-text').dispatchEvent(new MouseEvent('click', {bubbles:true,detail:1}));
      await refreshChangedDirectory(before);
      await delay();
      const commit = document.querySelector('.file-rename-input');
      check(commit, 'refresh canceled pending rename');
      commit.value = '編集中.txt';
      commit.setSelectionRange(2, 2);
      await refreshChangedDirectory(before);
      check(commit.isConnected && document.activeElement === commit && commit.value === '編集中.txt' &&
        commit.selectionStart === 2, 'directory refresh interrupted inline rename');
      commit.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
      commit.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true,isComposing:true}));
      check(commit.isConnected, 'IME Enter submitted the filename');
      commit.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      check(commit.isConnected, 'IME Escape canceled the filename');
      commit.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}));
      commit.value = 'inline-renamed.txt';
      commit.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}));
      await delay();
      const quickRow = document.querySelectorAll('#pane-0 tbody tr')[110];
      quickRow.click();
      quickRow.querySelector('.file-name-text').dispatchEvent(new MouseEvent('click', {bubbles:true,detail:1}));
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Shift',shiftKey:true,bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'A',shiftKey:true,bubbles:true,cancelable:true}));
      const quick = document.querySelector('.file-rename-input');
      check(quick && quick.value === 'A.txt' && quick.selectionStart === 1, 'first character lost before rename timer');
      quick.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
      const folderRow = document.querySelectorAll('#pane-0 tbody tr')[95];
      folderRow.click();
      const label = folderRow.querySelector('.file-name-text');
      label.dispatchEvent(new MouseEvent('click', {bubbles:true,detail:1}));
      label.dispatchEvent(new MouseEvent('click', {bubbles:true,detail:2}));
      label.dispatchEvent(new MouseEvent('dblclick', {bubbles:true,detail:2}));
      await delay();
      check(!document.querySelector('.file-rename-input') && panes[0].activeTab.path.endsWith('folder-095'), 'double click conflicted with rename');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Backspace',bubbles:true}));
      await delay();
      check(panes[0].activeTab.path === before, 'Backspace did not return to previous folder');
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'l',ctrlKey:true,bubbles:true}));
      const address = document.querySelector('#pane-0 .addr-input');
      address.value = '"C:\\\\folder-001"';
      address.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}));
      await delay();
      check(panes[0].activeTab.path === 'C:\\\\folder-001', 'quoted address path was not resolved');
    })()`);
    if (!calls.some(c => c[0] === 'rename-path' && c[2] === 'inline-renamed.txt') || calls.filter(c => c[0] === 'delete-path').length !== 2) throw Error('Inline rename or editing key isolation failed');
    if (calls.filter(c => c[0] === 'rename-path').length !== 2) throw Error('Unexpected rename during editing');
    console.log('PASS: inline rename, IME, directory updates, early typing, double click and editing key isolation');
    win.setSize(900, 900);
    await new Promise(resolve => setTimeout(resolve, 150));
    await win.webContents.executeJavaScript(`(() => {
      const check = (v, m) => { if (!v) throw Error(m); };
      for (const pane of document.querySelectorAll('.pane')) {
        const paneBounds = pane.getBoundingClientRect();
        const tools = pane.querySelector('.pane-toolbar').getBoundingClientRect();
        const pathBox = pane.querySelector('.addr-breadcrumb').getBoundingClientRect();
        for (const field of pane.querySelectorAll('.view-mode-select, .pane-search')) {
          const gap = pathBox.top - field.getBoundingClientRect().bottom;
          check(gap >= 0 && gap <= 6, 'unexpected gap above path: ' + gap);
        }
        const copy = pane.querySelector('.copy-path').getBoundingClientRect();
        const remove = pane.querySelector('.pane-status .delete-selected').getBoundingClientRect();
        check(remove.top >= pane.querySelector('.file-list-wrap').getBoundingClientRect().bottom &&
          remove.bottom <= paneBounds.bottom + 1 && remove.right <= paneBounds.right + 1,
          'delete button must stay in the footer away from copy');
        check(pathBox.top >= tools.bottom && pathBox.left - paneBounds.left <= 10, 'path is not below toolbar');
        check(pathBox.width > paneBounds.width - 60 && copy.right <= paneBounds.right &&
          copy.left >= pathBox.right && copy.top < pathBox.bottom, 'path and copy button do not fill one row');
        const table = pane.querySelector('.file-table');
        const bounds = pane.querySelector('.file-list-wrap').getBoundingClientRect();
        check(table.getBoundingClientRect().right <= bounds.right + 1, 'long name expanded table');
        const cells = table.querySelectorAll('tbody tr:first-child td');
        check(cells.length === 4 && cells[3].classList.contains('col-mtime') &&
          cells[3].getBoundingClientRect().right <= bounds.right + 1, 'unexpected columns or date outside pane');
        const name = cells[1].querySelector('.file-name-text');
        check(name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis', 'long name is not truncated');
        check(name.title.includes('長いファイル名'), 'full filename tooltip missing');
      }
      const crumb = document.querySelector('#pane-0 .addr-breadcrumb');
      const pathWidth = crumb.offsetWidth;
      crumb.click();
      const edit = document.querySelector('#pane-0 .addr-input');
      check(edit.offsetWidth === pathWidth, 'manual address width mismatch');
      document.querySelector('#pane-0 .copy-path').click();
      edit.blur();
      const handle = document.querySelector('#pane-0 th .col-resize-handle');
      const before = document.querySelector('#pane-0 td.col-name').getBoundingClientRect().width;
      handle.dispatchEvent(new MouseEvent('mousedown', {clientX:100,bubbles:true}));
      document.dispatchEvent(new MouseEvent('mousemove', {clientX:75,bubbles:true}));
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
      check(document.querySelector('#pane-0 td.col-name').getBoundingClientRect().width < before, 'name divider did not resize');
      const divider = document.querySelector('.pane-divider-v');
      const dividerX = divider.getBoundingClientRect().left;
      divider.dispatchEvent(new MouseEvent('mousedown', {clientX:dividerX,bubbles:true}));
      document.dispatchEvent(new MouseEvent('mousemove', {clientX:dividerX + 30,bubbles:true}));
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
      check(localStorage.getItem('layout:vertical:0'), 'pane split was not persisted');
    })()`);
    if (!calls.some(c => c[0] === 'copy-text' && c[1].endsWith('folder-001'))) throw Error('Wrong copied path');
    console.log('PASS: full-width address row, copy path, long filename truncation and resizing at 900px');
    const image = await win.webContents.capturePage();
    fs.mkdirSync(path.resolve(__dirname, '../dist'), { recursive: true });
    fs.writeFileSync(path.resolve(__dirname, '../dist/ui-smoke.png'), image.toPNG());
    console.log('PASS: ' + result);
    win.destroy();
    app.exit(0);
  } catch (error) { console.error(error); win.destroy(); app.exit(1); }
});
