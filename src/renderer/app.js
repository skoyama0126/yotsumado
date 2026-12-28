// ═══════════════════════════════════════════════════════
//  ヨツマド (Yotsumado) — renderer/app.js
//  Java20年の人向けコメント：各クラスの責務が明確になるよう設計
// ═══════════════════════════════════════════════════════

'use strict';

// ── 定数 ──────────────────────────────────────────────
const PANE_COUNT   = 4;
const TAB_COLORS = new Map([
  ['#e5484d', '赤'], ['#f58220', 'オレンジ'], ['#eab308', '黄'], ['#22a65a', '緑'],
  ['#12a6ac', '青緑'], ['#3485ef', '青'], ['#9463ec', '紫'], ['#e65398', 'ピンク'],
]);
const IMAGE_EXTS   = new Set(['jpg','jpeg','png','gif','webp','bmp','svg']);
const TEXT_EXTS    = new Set(['txt','md','js','ts','json','html','css','xml','csv','log','ini','cfg','bat','sh','py','java','c','cpp','h']);
const SPECIAL_DIRS = { downloads: null, desktop: null };

// ── 状態 ──────────────────────────────────────────────
let specialPaths = {};
function loadQuickAccess() {
  try {
    const saved = JSON.parse(localStorage.getItem('quickAccess') || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter(item => typeof item === 'string' || item?.path).map(item =>
      typeof item === 'string' ? { path: item, label: '' } : { path: item.path, label: item.label || '' });
  } catch (_) { return []; }
}
let quickAccess  = loadQuickAccess();
function saveQuickAccess() {
  localStorage.setItem('quickAccess', JSON.stringify(quickAccess));
}
let activePaneId = 0;
let previewOpen  = localStorage.getItem('previewOpen') !== 'false';
let previewRequest = 0;
let draggedPaths = null;
let marqueePointerDown = false;
let inlineRename = null;
function cancelRenameClick() {
  if (!inlineRename?.timer) return;
  clearTimeout(inlineRename.timer);
  endInlineRename(inlineRename);
}

function endInlineRename(edit) {
  if (inlineRename === edit) inlineRename = null;
  if (edit.refreshPending && edit.tab.path === edit.path) return reloadTab(edit.paneId, edit.tab);
}
let toolPaths    = JSON.parse(localStorage.getItem('toolPaths') || '{}'); // 外部ツールのexeパス（サクラエディタ等）
let hasFileClipboard = false;
let clipboardWrite = Promise.resolve();
let pasteRunning = false;
let activeTransferId = null;
let directoryRefreshTimer = null;
function copyEntries(entries, cut) {
  if (!entries.length) return;
  const paths = entries.map(entry => entry.fullPath);
  hasFileClipboard = true;
  const write = clipboardWrite.then(async () => {
    const result = await window.api.writeFileClipboard(paths, cut);
    if (result.error) throw new Error(result.error);
    return true;
  }).catch(error => {
    if (clipboardWrite === write) hasFileClipboard = false;
    alert('クリップボードに保存できませんでした: ' + error.message);
    return false;
  });
  clipboardWrite = write;
  return write;
}

/**
 * 1ペイン分の状態を管理
 * tabs: { id, path, label, customLabel, color, locked, history, historyIdx, entries, sortCol, sortDir, selectedIdx }[]
 */
class Pane {
  constructor(id) {
    this.id      = id;
    this.tabs    = [];
    this.activeTabId = 0;
    this._nextTabId  = 0;
    this.addTab('C:\\');
  }

  addTab(path) {
    const tab = {
      id: this._nextTabId++,
      path,
      label: labelOf(path),
      customLabel: '',
      color: '',
      locked: false,
      history: [path],
      historyIdx: 0,
      entries: [],
      sortCol: 'name',
      sortDir: 'asc',
      selectedIdx: -1,
      selectedPaths: new Set(),
      selectionAnchor: null,
      searchQuery: '',
      viewMode: 'details',
    };
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    return tab;
  }

  get activeTab() { return this.tabs.find(t => t.id === this.activeTabId); }

  closeTab(tabId) {
    const t = this.tabs.find(t => t.id === tabId);
    if (!t || t.locked) return false;
    const idx = this.tabs.indexOf(t);
    this.tabs.splice(idx, 1);
    if (this.tabs.length === 0) this.addTab('C:\\');
    else if (this.activeTabId === tabId) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this.activeTabId = next.id;
    }
    return true;
  }

  closeUnlockedTabs() {
    this.tabs = this.tabs.filter(t => t.locked);
    if (this.tabs.length === 0) this.addTab('C:\\');
    this.activeTabId = this.tabs[0].id;
  }
}

// ── グローバル状態 ───────────────────────────────────
const panes = Array.from({ length: PANE_COUNT }, (_, i) => new Pane(i));

// ── タブ状態の保存・復元 ────────────────────────────
function savePaneState() {
  const state = {
    activePaneId,
    panes: panes.map(pane => ({
      activeTabIndex: pane.tabs.findIndex(t => t.id === pane.activeTabId),
      tabs: pane.tabs.map(({ path, locked, viewMode, customLabel, color }) =>
        ({ path, locked, viewMode, customLabel, color })),
    })),
  };
  localStorage.setItem('paneState', JSON.stringify(state));
}

function restorePaneState() {
  const raw = localStorage.getItem('paneState');
  if (!raw) return;
  let saved;
  try { saved = JSON.parse(raw); } catch (_) { return; }
  if (!saved || !Array.isArray(saved.panes)) return;

  saved.panes.forEach((ps, i) => {
    const pane = panes[i];
    if (!pane || !Array.isArray(ps.tabs) || ps.tabs.length === 0) return;
    pane.tabs = [];
    pane._nextTabId = 0;
    ps.tabs.forEach(t => {
      const tab = pane.addTab(t.path);
      if (typeof t.customLabel === 'string') tab.customLabel = t.customLabel.trim();
      if (TAB_COLORS.has(t.color)) tab.color = t.color;
      tab.locked = !!t.locked;
      if (['details', 'list', 'large'].includes(t.viewMode)) tab.viewMode = t.viewMode;
    });
    const idx = Math.min(ps.activeTabIndex ?? 0, pane.tabs.length - 1);
    pane.activeTabId = pane.tabs[Math.max(idx, 0)].id;
  });

  if (typeof saved.activePaneId === 'number') activePaneId = saved.activePaneId;
}

// ── 起動 ──────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  specialPaths = await window.api.getSpecialPaths();
  SPECIAL_DIRS.downloads = specialPaths.downloads;
  SPECIAL_DIRS.desktop   = specialPaths.desktop;

  applyTheme(localStorage.getItem('theme') || 'light');
  setupThemeSwitcher();
  applyFontScale(Number(localStorage.getItem('fontScale')) || 1);
  setupFontScaleSwitcher();
  restoreColumnWidths();
  restorePaneState();
  renderSidebar();
  renderAllPanes();
  setupLayoutResizing();
  setupPreviewToggle();
  setupContextMenu();
  setupTransferPanel();
  document.addEventListener('click', closeCtxMenu);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('mousedown', cancelRenameClick, true);
  window.addEventListener('beforeunload', savePaneState);
  window.api.onTransferProgress(updateTransferProgress);
  window.api.onDirectoryChanged(changedPath => {
    clearTimeout(directoryRefreshTimer);
    directoryRefreshTimer = setTimeout(() => refreshChangedDirectory(changedPath), 180);
  });

  // 各ペイン初期ロード
  for (const pane of panes) {
    await navigateTo(pane.id, pane.activeTab.path, false);
  }
  syncDirectoryWatchers();
});

// ── ユーティリティ ──────────────────────────────────
function labelOf(p) {
  if (!p) return '?';
  const parts = p.replace(/[/\\]+$/, '').split(/[/\\]/);
  return parts[parts.length - 1] || p;
}

// パスを階層ごとのブレッドクラム配列に変換: [{ label, fullPath }]
// 例: 'C:\\Users\\foo' → [{label:'C:\\', fullPath:'C:\\'}, {label:'Users', fullPath:'C:\\Users'}, {label:'foo', fullPath:'C:\\Users\\foo'}]
function buildBreadcrumb(p) {
  if (!p) return [{ label: '?', fullPath: p }];
  const parts = p.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
  if (parts.length === 0) return [{ label: p, fullPath: p }];
  const segments = [{ label: `${parts[0]}\\`, fullPath: `${parts[0]}\\` }];
  let acc = `${parts[0]}\\`;
  for (let i = 1; i < parts.length; i++) {
    acc = acc.endsWith('\\') ? acc + parts[i] : `${acc}\\${parts[i]}`;
    segments.push({ label: parts[i], fullPath: acc });
  }
  return segments;
}

function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const Y = d.getFullYear();
  const M = String(d.getMonth() + 1).padStart(2, '0');
  const D = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${Y}/${M}/${D} ${h}:${m}`;
}

function extOf(name) { return name.split('.').pop().toLowerCase(); }

function iconOf(entry) {
  if (entry.isDir) return '📁';
  const e = extOf(entry.name);
  if (IMAGE_EXTS.has(e)) return '🖼';
  if (TEXT_EXTS.has(e))  return '📄';
  if (['exe','msi'].includes(e)) return '⚙';
  if (['zip','7z','rar','tar','gz'].includes(e)) return '📦';
  if (['mp3','wav','flac','m4a'].includes(e)) return '🎵';
  if (['mp4','mov','avi','mkv'].includes(e)) return '🎬';
  if (['pdf'].includes(e)) return '📕';
  return '📃';
}

function typeOf(entry) {
  if (entry.isDir) return 'ファイル フォルダー';
  const extension = extOf(entry.name);
  const known = {
    txt: 'テキスト ドキュメント', md: 'Markdown ファイル', pdf: 'PDF ファイル',
    jpg: 'JPEG 画像', jpeg: 'JPEG 画像', png: 'PNG 画像', gif: 'GIF 画像', webp: 'WebP 画像',
    exe: 'アプリケーション', msi: 'Windows インストーラー', zip: 'ZIP アーカイブ',
    mp3: 'MP3 オーディオ', wav: 'WAV オーディオ', mp4: 'MP4 ビデオ',
  };
  return known[extension] || (extension ? `${extension.toUpperCase()} ファイル` : 'ファイル');
}

function applyNativeIcon(element, entry, viewMode) {
  element.textContent = iconOf(entry);
  window.api.getFileIcon(entry.fullPath, viewMode === 'large' ? 'large' : 'small').then(data => {
    if (!element.isConnected || !data) return;
    element.textContent = '';
    element.style.backgroundImage = `url("${data}")`;
    element.classList.add('native-file-icon');
  }).catch(() => {});
}

function sortEntries(entries, col, dir) {
  return [...entries].sort((a, b) => {
    // フォルダ優先
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let va, vb;
    if (col === 'name')  { va = a.name.toLowerCase(); vb = b.name.toLowerCase(); }
    else if (col === 'size')  { va = a.size ?? -1; vb = b.size ?? -1; }
    else if (col === 'mtime') { va = a.mtime ?? 0; vb = b.mtime ?? 0; }
    if (va < vb) return dir === 'asc' ? -1 : 1;
    if (va > vb) return dir === 'asc' ?  1 : -1;
    return 0;
  });
}

function visibleEntries(tab) {
  const sorted = sortEntries(tab.entries, tab.sortCol, tab.sortDir);
  const query = (tab.searchQuery || '').trim().toLocaleLowerCase();
  return query ? sorted.filter(entry => entry.name.toLocaleLowerCase().includes(query)) : sorted;
}

// ── ナビゲーション ──────────────────────────────────
async function navigateTo(paneId, newPath, pushHistory = true) {
  cancelRenameClick();
  const pane = panes[paneId];
  const tab  = pane.activeTab;

  if (newPath === '__TRASH__') {
    await window.api.openTrash();
    return;
  }

  if (tab.path !== newPath) { tab.scrollTop = 0; tab.searchQuery = ''; }
  tab.path = newPath;
  tab.label = labelOf(newPath);

  if (pushHistory) {
    tab.history = tab.history.slice(0, tab.historyIdx + 1);
    tab.history.push(newPath);
    tab.historyIdx = tab.history.length - 1;
  }

  const result = await window.api.readDir(newPath);
  if (result && result.error) {
    tab.entries = [];
    renderPane(paneId);
    return;
  }
  tab.entries = result || [];
  tab.selectedIdx = -1;
  tab.selectedPaths.clear();
  tab.selectionAnchor = null;
  autoFitUnlockedColumns();
  renderPane(paneId);
  syncDirectoryWatchers();
}

async function goBack(paneId) {
  const tab = panes[paneId].activeTab;
  if (tab.historyIdx <= 0) return;
  tab.historyIdx--;
  await navigateTo(paneId, tab.history[tab.historyIdx], false);
}

async function goForward(paneId) {
  const tab = panes[paneId].activeTab;
  if (tab.historyIdx >= tab.history.length - 1) return;
  tab.historyIdx++;
  await navigateTo(paneId, tab.history[tab.historyIdx], false);
}

async function refreshPane(paneId) {
  const tab = panes[paneId].activeTab;
  await reloadTab(paneId, tab);
}

// 自動更新で行を作り直すと、編集中の入力欄やクリック待ちのラベルが消える。
function deferRenameRefresh(tab) {
  if (inlineRename?.tab !== tab || inlineRename.path !== tab.path) return false;
  inlineRename.refreshPending = true;
  return true;
}

async function reloadTab(paneId, tab) {
  if (deferRenameRefresh(tab)) return;
  const path = tab.path;
  const result = await window.api.readDir(path);
  if (tab.path !== path || deferRenameRefresh(tab)) return;
  if (result?.error) return;
  tab.entries = result || [];
  const paths = new Set(tab.entries.map(entry => entry.fullPath));
  tab.selectedPaths = new Set([...tab.selectedPaths].filter(item => paths.has(item)));
  const entries = visibleEntries(tab);
  tab.selectedIdx = Math.min(tab.selectedIdx, entries.length - 1);
  if (panes[paneId].activeTab === tab) renderPane(paneId);
}

function syncDirectoryWatchers() {
  const paths = panes.map(pane => pane.activeTab?.path).filter(Boolean);
  window.api.watchDirectories(paths).catch(() => {});
}

async function refreshChangedDirectory(changedPath) {
  const jobs = [];
  panes.forEach((pane, paneId) => {
    pane.tabs.forEach(tab => {
      if (tab.path.toLocaleLowerCase() === changedPath.toLocaleLowerCase()) jobs.push(reloadTab(paneId, tab));
    });
  });
  await Promise.all(jobs);
}

async function pasteInto(paneId, destDir) {
  if (pasteRunning) return;
  pasteRunning = true;
  const pending = clipboardWrite;
  try {
    if (await pending === false) {
      if (clipboardWrite === pending) clipboardWrite = Promise.resolve();
      return;
    }
    const clipboard = await window.api.readFileClipboard();
    if (clipboard.error) { alert(`クリップボードを取得できませんでした: ${clipboard.error}`); return; }
    for (const source of clipboard.paths) {
      const result = await transferWithUi(source, destDir, clipboard.cut);
      if (result?.code === 'ECANCELED') break;
      if (result?.error) { alert(`貼り付けに失敗しました: ${result.error}`); break; }
    }
    if (clipboard.cut && clipboardWrite === pending) hasFileClipboard = false;
    await Promise.all(panes.map(pane => refreshPane(pane.id)));
  } finally {
    pasteRunning = false;
  }
}

function setupTransferPanel() {
  document.getElementById('transfer-cancel').addEventListener('click', () => {
    if (activeTransferId) window.api.cancelTransfer(activeTransferId);
  });
}

function updateTransferProgress(progress) {
  if (progress.id !== activeTransferId) return;
  const panel = document.getElementById('transfer-panel');
  const bar = document.getElementById('transfer-progress');
  const label = document.getElementById('transfer-status');
  panel.style.display = 'flex';
  const percent = progress.totalBytes > 0
    ? Math.min(100, Math.round(progress.completedBytes / progress.totalBytes * 100))
    : Math.min(100, Math.round(progress.completedItems / Math.max(progress.totalItems, 1) * 100));
  bar.value = percent;
  label.textContent = `${percent}% — ${progress.completedItems}/${progress.totalItems}項目`;
}

function showChoiceDialog(message, choices) {
  return new Promise(resolve => {
    const overlay = document.getElementById('choice-dialog-overlay');
    const messageEl = document.getElementById('choice-dialog-message');
    const buttons = document.getElementById('choice-dialog-buttons');
    messageEl.textContent = message;
    buttons.replaceChildren();
    const finish = value => { overlay.style.display = 'none'; resolve(value); };
    choices.forEach(choice => {
      const button = document.createElement('button');
      button.textContent = choice.label;
      button.addEventListener('click', () => finish(choice.value));
      buttons.appendChild(button);
    });
    overlay.style.display = 'flex';
  });
}

async function transferWithUi(source, destinationDirectory, move) {
  let conflict = 'error';
  for (;;) {
    const id = `transfer-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    activeTransferId = id;
    const panel = document.getElementById('transfer-panel');
    document.getElementById('transfer-progress').value = 0;
    document.getElementById('transfer-status').textContent = move ? '移動を準備中…' : 'コピーを準備中…';
    panel.style.display = 'flex';
    const result = await window.api.transferPath({ id, source, destinationDirectory, move, conflict });
    if (activeTransferId === id) {
      activeTransferId = null;
      panel.style.display = 'none';
    }
    if (result.code !== 'EEXIST') return result;
    conflict = await showChoiceDialog(
      `「${source.split(/[/\\]/).pop()}」は${move ? '移動' : 'コピー'}先に既にあります。`,
      [
        { label: '上書き', value: 'overwrite' },
        { label: '別名で保存', value: 'rename' },
        { label: 'スキップ', value: 'skip' },
      ],
    );
  }
}

function updateSelection(paneId, tab) {
  const entries = visibleEntries(tab);
  document.querySelectorAll(`#pane-${paneId} tbody tr`).forEach((row, i) => {
    const selected = tab.selectedPaths.has(entries[i].fullPath);
    row.classList.toggle('selected', selected);
    row.setAttribute('aria-selected', String(selected));
    const checkbox = row.querySelector('.entry-select');
    if (checkbox) checkbox.checked = selected;
  });
  updateSelectionControls(paneId, tab);
}

function updateSelectionControls(paneId, tab) {
  const pane = document.getElementById(`pane-${paneId}`);
  if (!pane) return;
  const count = selectedEntries(tab).length;
  const visible = visibleEntries(tab);
  const selectedVisible = visible.filter(entry => tab.selectedPaths.has(entry.fullPath)).length;
  const selectAll = pane.querySelector('.select-all');
  if (selectAll) {
    selectAll.checked = visible.length > 0 && selectedVisible === visible.length;
    selectAll.indeterminate = selectedVisible > 0 && selectedVisible < visible.length;
  }
  const deleteButton = pane.querySelector('.delete-selected');
  if (deleteButton) {
    deleteButton.disabled = count === 0;
    deleteButton.textContent = count > 0 ? `🗑 ${count}件を削除` : '🗑 削除';
    deleteButton.title = count > 0 ? `選択した${count}件をゴミ箱へ移動` : '削除する項目を選択してください';
  }
  const status = pane.querySelector('.pane-status-text');
  if (status) {
    const selected = selectedEntries(tab);
    const selectedBytes = selected.reduce((sum, entry) => sum + (entry.isDir ? 0 : entry.size || 0), 0);
    status.textContent = `${visible.length}${tab.searchQuery ? ` / ${tab.entries.length}` : ''}項目` +
      (selected.length ? ` ｜ ${selected.length}項目選択${selectedBytes ? ` (${formatSize(selectedBytes)})` : ''}` : '');
  }
}

function selectedEntries(tab) {
  return sortEntries(tab.entries, tab.sortCol, tab.sortDir).filter(entry => tab.selectedPaths.has(entry.fullPath));
}

function selectEntry(paneId, tab, index, modifiers = {}) {
  setActivePane(paneId);
  const entries = visibleEntries(tab);
  if (!entries[index]) return;
  const target = entries[index].fullPath;
  const anchor = entries.findIndex(entry => entry.fullPath === tab.selectionAnchor);
  if (modifiers.shiftKey && anchor >= 0) {
    if (!modifiers.ctrlKey) tab.selectedPaths.clear();
    entries.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).forEach(entry => tab.selectedPaths.add(entry.fullPath));
  } else if (modifiers.ctrlKey) {
    if (tab.selectedPaths.has(target)) tab.selectedPaths.delete(target);
    else tab.selectedPaths.add(target);
    tab.selectionAnchor = target;
  } else {
    tab.selectedPaths = new Set([target]);
    tab.selectionAnchor = target;
  }
  tab.selectedIdx = index;
  updateSelection(paneId, tab);
  document.querySelectorAll(`#pane-${paneId} tbody tr`)[index]?.scrollIntoView({ block: 'nearest' });
}

function setupMarqueeSelection(wrap, paneId, tab, sorted) {
  wrap.addEventListener('mousedown', event => {
    if (event.button !== 0 || event.target.closest('input, button, thead, .col-resize-handle')) return;

    const startRow = event.target.closest('tbody tr');
    if (startRow) {
      if (startRow.classList.contains('selected')) return;
      if (event.target.closest('.col-select, .file-icon, .file-name-text, .file-rename-input')) return;
      const nameCell = event.target.closest('.col-name');
      const nameContent = nameCell?.querySelector('.file-name-cell');
      if (nameContent && event.clientX <= nameContent.getBoundingClientRect().right) return;
    }

    setActivePane(paneId);
    const startX = event.clientX;
    const startY = event.clientY;
    const baseSelection = event.ctrlKey ? new Set(tab.selectedPaths) : new Set();
    const draggedSelection = new Set(baseSelection);
    let marquee = null;
    let dragging = false;
    let autoScrollTimer = null;
    let autoScrollDirection = 0;
    let lastPointer = null;
    marqueePointerDown = true;
    event.preventDefault();

    const updateMarquee = moveEvent => {
      lastPointer = { clientX: moveEvent.clientX, clientY: moveEvent.clientY };
      if (!dragging && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
      if (!dragging) {
        dragging = true;
        marquee = document.createElement('div');
        marquee.className = 'selection-marquee';
        document.body.appendChild(marquee);
      }

      const left = Math.min(startX, moveEvent.clientX);
      const top = Math.min(startY, moveEvent.clientY);
      const right = Math.max(startX, moveEvent.clientX);
      const bottom = Math.max(startY, moveEvent.clientY);
      const wrapBounds = wrap.getBoundingClientRect();
      autoScrollDirection = moveEvent.clientY < wrapBounds.top + 28 ? -1
        : moveEvent.clientY > wrapBounds.bottom - 28 ? 1 : 0;
      if (autoScrollDirection && !autoScrollTimer) {
        autoScrollTimer = setInterval(() => {
          wrap.scrollTop += autoScrollDirection * 20;
          if (lastPointer) updateMarquee({ ...lastPointer, preventDefault() {} });
        }, 50);
      } else if (!autoScrollDirection && autoScrollTimer) {
        clearInterval(autoScrollTimer);
        autoScrollTimer = null;
      }
      Object.assign(marquee.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      });

      wrap.querySelectorAll('tbody tr').forEach((row, index) => {
        const bounds = row.getBoundingClientRect();
        if (bounds.right >= left && bounds.left <= right && bounds.bottom >= top && bounds.top <= bottom) {
          draggedSelection.add(sorted[index].fullPath);
        }
      });
      tab.selectedPaths = new Set(draggedSelection);
      tab.selectionAnchor = selectedEntries(tab)[0]?.fullPath || null;
      updateSelection(paneId, tab);
      moveEvent.preventDefault();
    };

    const finishMarquee = () => {
      document.removeEventListener('mousemove', updateMarquee);
      document.removeEventListener('mouseup', finishMarquee);
      clearInterval(autoScrollTimer);
      marqueePointerDown = false;
      marquee?.remove();
      if (!dragging && !startRow && !event.ctrlKey) {
        tab.selectedPaths.clear();
        tab.selectionAnchor = null;
        updateSelection(paneId, tab);
      }
      if (dragging) {
        const suppressClick = clickEvent => {
          clickEvent.preventDefault();
          clickEvent.stopImmediatePropagation();
          wrap.removeEventListener('click', suppressClick, true);
        };
        wrap.addEventListener('click', suppressClick, true);
        setTimeout(() => wrap.removeEventListener('click', suppressClick, true), 0);
      }
    };

    document.addEventListener('mousemove', updateMarquee);
    document.addEventListener('mouseup', finishMarquee);
  });
}

function selectedEntry(tab) {
  const entries = selectedEntries(tab);
  return entries.length === 1 ? entries[0] : undefined;
}

async function renameEntry(paneId, entry) {
  // フルファイル名を入力欄へ渡し、拡張子を含めて編集できるようにする。
  const name = await showInputDialog('新しい名前（拡張子を含む）', entry.name);
  if (!name || name === entry.name) return;
  const result = await window.api.renamePath(entry.fullPath, name);
  if (result.error) alert(`名前の変更に失敗しました: ${result.error}`);
  await refreshPane(paneId);
}

function scheduleInlineRename(paneId, tab, entry, label, row) {
  const edit = { paneId, tab, path: tab.path, entry, label, row, refreshPending: false };
  edit.timer = setTimeout(() => startInlineRename(edit), 600);
  inlineRename = edit;
}

function startInlineRename(edit) {
  const { paneId, tab, entry, label, row } = edit;
  if (inlineRename !== edit) return;
  clearTimeout(edit.timer);
  edit.timer = null;
  if (!label.isConnected || tab.selectedPaths.size !== 1 || !tab.selectedPaths.has(entry.fullPath) || activePaneId !== paneId) {
    endInlineRename(edit);
    return;
  }
  const input = document.createElement('input');
  input.className = 'file-rename-input';
  input.value = entry.name;
  input.setAttribute('aria-label', '名前の変更（拡張子を含む）');
  row.draggable = false;
  label.replaceWith(input);
  let finished = false;
  let composing = false;
  const finish = async commit => {
    if (finished) return;
    finished = true;
    const name = input.value.trim();
    input.replaceWith(label);
    row.draggable = true;
    if (!commit || !name || name === entry.name) return endInlineRename(edit);
    try {
      const result = await window.api.renamePath(entry.fullPath, name);
      if (result.error) throw new Error(result.error);
      edit.refreshPending = true;
    } catch (error) {
      alert(`名前の変更に失敗しました: ${error.message}`);
    } finally {
      await endInlineRename(edit);
    }
  };
  ['click', 'dblclick', 'contextmenu', 'mousedown'].forEach(type => input.addEventListener(type, event => event.stopPropagation()));
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => {
    composing = false;
    if (document.activeElement !== input) finish(true);
  });
  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      finish(event.key === 'Enter');
    }
  });
  input.addEventListener('blur', () => { if (!composing) finish(true); });
  input.focus();
  const dot = entry.isDir ? -1 : entry.name.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
  return input;
}

// ドライブ文字または UNC のサーバー名＋共有名を比較する。不明な場合はコピー。
function driveRoot(filePath) {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  return normalized.match(/^(?:[a-z]:|\/\/[^/]+\/[^/]+)(?=\/|$)/i)?.[0].toLowerCase();
}

function dropPathKey(filePath) {
  return filePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function fileDropAction(sources, destination, event) {
  // 元の場所、選択したフォルダ自身、その配下はドロップ先にしない。
  const target = dropPathKey(destination);
  if (sources.some(source => {
    const item = dropPathKey(source);
    return item.slice(0, item.lastIndexOf('/')) === target || item === target || target.startsWith(item + '/');
  })) return 'none';
  if (event.ctrlKey) return 'copy';
  if (event.shiftKey) return 'move';
  const root = driveRoot(destination);
  return root && sources.every(source => driveRoot(source) === root) ? 'move' : 'copy';
}

let fileDropTarget = null;
const dragHint = document.createElement('div');
dragHint.id = 'file-drag-hint';

function clearFileDropTarget() {
  fileDropTarget?.classList.remove('drop-target');
  fileDropTarget = null;
  dragHint.remove();
}

function clearFileDrag() {
  draggedPaths = null;
  clearFileDropTarget();
}

function setupFileDrop(element, paneId, destination) {
  element.addEventListener('dragover', event => {
    if (!draggedPaths) return;
    event.preventDefault();
    event.stopPropagation();
    const action = fileDropAction(draggedPaths, destination, event);
    if (action === 'none') {
      event.dataTransfer.dropEffect = 'none';
      clearFileDropTarget();
      return;
    }
    // Windowsのコピー専用ドラッグでもドロップを受け付け、実際の操作はヒントに表示する。
    const allowed = event.dataTransfer.effectAllowed;
    const copyOnly = allowed === 'copy' || allowed === 'copyLink';
    event.dataTransfer.dropEffect = copyOnly ? 'copy' : action;
    if (fileDropTarget !== element) {
      fileDropTarget?.classList.remove('drop-target');
      fileDropTarget = element;
      element.classList.add('drop-target');
      document.body.appendChild(dragHint);
    }
    if (dragHint.dataset.action !== action || dragHint.dataset.path !== destination) {
      dragHint.dataset.action = action;
      dragHint.dataset.path = destination;
      dragHint.textContent = (action === 'move' ? '→ 移動' : '＋ コピー') + ' ｜ ' + labelOf(destination);
    }
    const { offsetWidth: width, offsetHeight: height } = dragHint;
    const left = event.clientX + 16 + width > innerWidth ? event.clientX - width - 12 : event.clientX + 16;
    const top = event.clientY + 24 + height > innerHeight ? event.clientY - height - 12 : event.clientY + 24;
    dragHint.style.left = Math.max(0, left) + 'px';
    dragHint.style.top = Math.max(0, top) + 'px';
  });
  element.addEventListener('dragleave', event => {
    if (fileDropTarget === element && !element.contains(event.relatedTarget)) clearFileDropTarget();
  });
  element.addEventListener('drop', async event => {
    if (!draggedPaths) return;
    event.preventDefault();
    event.stopPropagation();
    const sources = draggedPaths;
    const action = fileDropAction(sources, destination, event);
    clearFileDrag();
    if (action === 'none') return;
    for (const source of sources) {
      const result = await transferWithUi(source, destination, action === 'move');
      if (result.code === 'ESAMEPATH') continue;
      if (result.code === 'ECANCELED') break;
      if (result.error) { alert(`操作に失敗しました: ${result.error}`); break; }
    }
    setActivePane(paneId);
    await Promise.all(panes.map(pane => refreshPane(pane.id)));
  });
}

async function deleteEntry(paneId, entry) {
  await deleteEntries(paneId, [entry]);
}

let deletionRunning = false;
async function deleteEntries(paneId, entries) {
  if (deletionRunning || !entries.length) return;
  const targets = [...entries];
  const names = targets.slice(0, 5).map(entry => entry.name).join('\n');
  const extra = targets.length > 5 ? `\nほか${targets.length - 5}件` : '';
  if (!confirm(`${targets.length}件をゴミ箱に移動しますか？\n\n${names}${extra}`)) return;
  deletionRunning = true;
  const groupId = `delete-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const failures = [];
  try {
    for (const entry of targets) {
      try {
        const result = await window.api.deletePath(entry.fullPath, groupId);
        if (result?.error) failures.push(`${entry.name}: ${result.error}`);
      } catch (error) { failures.push(`${entry.name}: ${error.message}`); }
    }
    await Promise.all(panes.map(pane => refreshPane(pane.id)));
    if (failures.length) alert(`${targets.length - failures.length}件をゴミ箱へ移動しました。\n失敗した${failures.length}件:\n${failures.join('\n')}`);
  } finally { deletionRunning = false; }
}

let toastTimer = null;
function showToast(message) {
  let toast = document.getElementById('app-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'app-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2200);
}

let undoRunning = false;
async function undoLastOperation() {
  if (undoRunning) return;
  undoRunning = true;
  try {
    const result = await window.api.undoLastOperation();
    if (result?.error) { alert(`元に戻せませんでした: ${result.error}`); return; }
    if (result?.empty) { showToast('元に戻せる操作はありません'); return; }
    await Promise.all(panes.map(pane => refreshPane(pane.id)));
    showToast(`${result.label || '操作'}を元に戻しました`);
  } catch (error) { alert(`元に戻せませんでした: ${error.message}`); }
  finally { undoRunning = false; }
}

// ── 外部ツール連携（サクラエディタ・TortoiseGitなど） ──
// 一度選んだexeパスはlocalStorageに記憶し、次回以降は聞かない
async function getToolPath(key, autoFind) {
  if (toolPaths[key]) return toolPaths[key];
  if (autoFind) {
    const found = await autoFind();
    if (found) {
      toolPaths[key] = found;
      localStorage.setItem('toolPaths', JSON.stringify(toolPaths));
      return found;
    }
  }
  const picked = await window.api.pickExePath();
  if (picked) {
    toolPaths[key] = picked;
    localStorage.setItem('toolPaths', JSON.stringify(toolPaths));
  }
  return picked;
}

async function openWithSakura(entry) {
  const exe = await getToolPath('sakura');
  if (!exe) return;
  const res = await window.api.runExe(exe, [entry.fullPath]);
  if (res && res.error) alert(`サクラエディタの起動に失敗しました: ${res.error}`);
}

async function runTortoiseGit(command, targetPath) {
  const exe = await getToolPath('tortoiseGitProc', () => window.api.findTortoiseGit());
  if (!exe) return;
  const res = await window.api.runExe(exe, [`/command:${command}`, `/path:${targetPath}`]);
  if (res && res.error) alert(`TortoiseGitの起動に失敗しました: ${res.error}`);
}

// Electronでは window.prompt() が使えないため、カスタムダイアログを使う
function showInputDialog(label, defaultValue) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('input-dialog-overlay');
    const field   = document.getElementById('input-dialog-field');
    const labelEl = document.getElementById('input-dialog-label');
    const btnOk   = document.getElementById('input-dialog-ok');
    const btnCcl  = document.getElementById('input-dialog-cancel');

    labelEl.textContent = label;
    field.value = defaultValue;
    overlay.style.display = 'flex';
    field.focus();
    field.select();

    function finish(value) {
      overlay.style.display = 'none';
      btnOk.removeEventListener('click', onOk);
      btnCcl.removeEventListener('click', onCancel);
      field.removeEventListener('keydown', onKey);
      resolve(value);
    }
    function onOk()     { finish(field.value.trim() || null); }
    function onCancel() { finish(null); }
    function onKey(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter')  { e.preventDefault(); finish(field.value.trim() || null); }
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    }
    btnOk.addEventListener('click', onOk);
    btnCcl.addEventListener('click', onCancel);
    field.addEventListener('keydown', onKey);
  });
}

async function createNewFolder(paneId, currentPath) {
  const name = await showInputDialog('フォルダ名を入力してください', '新しいフォルダ');
  if (!name) return;
  const newPath = currentPath.replace(/[/\\]+$/, '') + '\\' + name;
  const res = await window.api.createDir(newPath);
  if (res && res.error) { alert(`フォルダ作成に失敗しました: ${res.error}`); return; }
  await navigateTo(paneId, currentPath, false);
}

async function createNewTextFile(paneId, currentPath) {
  const name = await showInputDialog('ファイル名を入力してください', '新しいテキスト.txt');
  if (!name) return;
  const newPath = currentPath.replace(/[/\\]+$/, '') + '\\' + name;
  const res = await window.api.createFile(newPath);
  if (res && res.error) { alert(`ファイル作成に失敗しました: ${res.error}`); return; }
  await navigateTo(paneId, currentPath, false);
}

// 空白・ファイル行は現在のフォルダ、フォルダ行はその中に貼り付ける。
async function showFileSystemMenu(event, paneId, tab, entry) {
  closeCtxMenu();
  const destination = entry?.isDir ? entry.fullPath : tab.path;
  const selection = selectedEntries(tab);
  if (entry && selection.length > 1) {
    showCtxMenu(event.clientX, event.clientY, [
      { label: '📋 コピー', action: () => copyEntries(selection, false) },
      { label: '✂ 切り取り', action: () => copyEntries(selection, true) },
      { sep: true },
      { label: `${selection.length}件をゴミ箱へ移動`, action: () => deleteEntries(paneId, selection) },
      { label: '選択を解除', action: () => { tab.selectedPaths.clear(); tab.selectionAnchor = null; updateSelection(paneId, tab); } },
    ]);
    return;
  }
  // Alt+右クリックでは従来のヨツマド用メニューを表示する。
  const fallback = () => showCtxMenu(event.clientX, event.clientY,
    entry ? buildFileCtxMenuItems(paneId, tab, entry) : buildEmptyAreaCtxMenuItems(paneId, tab));
  if (event.altKey) { fallback(); return; }
  try {
    // Ctrl+X直後でもWindowsメニューが書き込み済みのクリップボードを参照できるようにする。
    await clipboardWrite;
    const result = await window.api.showShellMenu(entry ? entry.fullPath : tab.path, !entry);
    if (result.error) throw new Error(result.error);
    if (result.canceled) return;
    if (result.action === 'paste') {
      await pasteInto(paneId, destination);
      return;
    }
    if ((result.action === 'copy' || result.action === 'cut') && entry) {
      await copyEntries([entry], result.action === 'cut');
      return;
    }
    if (result.action === 'rename' && entry) {
      await renameEntry(paneId, entry);
    } else if (result.action === 'open' && entry) {
      await navigateTo(paneId, entry.fullPath);
    }
    await Promise.all(panes.map(pane => refreshPane(pane.id)));
  } catch (error) {
    alert(`Windowsメニューを表示できませんでした: ${error.message}\nヨツマド用メニューを表示します。`);
    fallback();
  }
}

function buildEmptyAreaCtxMenuItems(paneId, tab) {
  return [
    { label: '📌 貼り付け', disabled: !hasFileClipboard, action: () => pasteInto(paneId, tab.path) },
    { sep: true },
    { label: '📁 フォルダ新規作成', action: () => createNewFolder(paneId, tab.path) },
    { label: '📄 テキストファイル新規作成', action: () => createNewTextFile(paneId, tab.path) },
    { sep: true },
    { label: '🌳 Git コミット...', action: () => runTortoiseGit('commit', tab.path) },
    { label: '🌳 Git ログ', action: () => runTortoiseGit('log', tab.path) },
    { label: '🌳 Git 差分', action: () => runTortoiseGit('diff', tab.path) },
    { label: '🌳 Git Pull', action: () => runTortoiseGit('pull', tab.path) },
    { label: '🌳 Git Push', action: () => runTortoiseGit('push', tab.path) },
    { label: '🌳 Git 同期', action: () => runTortoiseGit('sync', tab.path) },
  ];
}

// ファイル行の右クリックメニュー項目（行そのもの／選択中アイテムへの空白部分右クリックの両方で使う）
function buildFileCtxMenuItems(paneId, tab, entry) {
  const isText = !entry.isDir && TEXT_EXTS.has(extOf(entry.name));
  const items = [];
  if (isText) {
    items.push({ label: '📝 サクラエディタで開く', action: () => openWithSakura(entry) });
    items.push({ sep: true });
  }
  items.push(
    { label: '名前の変更（拡張子を含む）', action: () => renameEntry(paneId, entry) },
    { label: '📋 コピー', action: () => copyEntries([entry], false) },
    { label: '✂ 切り取り', action: () => copyEntries([entry], true) },
    { sep: true },
    { label: '📌 貼り付け', disabled: !hasFileClipboard, action: () => pasteInto(paneId, entry.isDir ? entry.fullPath : tab.path) },
    { sep: true },
    { label: '🗑 削除', action: () => deleteEntry(paneId, entry) },
    { sep: true },
    { label: '🌳 Git コミット...', action: () => runTortoiseGit('commit', entry.fullPath) },
    { label: '🌳 Git ログ', action: () => runTortoiseGit('log', entry.fullPath) },
    { label: '🌳 Git 差分', action: () => runTortoiseGit('diff', entry.fullPath) },
    { label: '🌳 Git Pull', action: () => runTortoiseGit('pull', entry.fullPath) },
    { label: '🌳 Git Push', action: () => runTortoiseGit('push', entry.fullPath) },
    { label: '🌳 Git 同期', action: () => runTortoiseGit('sync', entry.fullPath) },
  );
  return items;
}

async function goUp(paneId) {
  const tab = panes[paneId].activeTab;
  const parts = tab.path.replace(/[/\\]+$/, '').split(/[/\\]/);
  if (parts.length <= 1) return;
  parts.pop();
  const up = parts.join('\\') || tab.path[0] + ':\\';
  await navigateTo(paneId, up);
}

// ── サイドバー ──────────────────────────────────────
// ── テーマ切替 ──────────────────────────────────────
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('theme', theme);
  document.querySelectorAll('.theme-swatch').forEach(el => {
    el.classList.toggle('active', el.dataset.themeValue === theme);
  });
}

function setupThemeSwitcher() {
  document.querySelectorAll('.theme-swatch').forEach(el => {
    el.addEventListener('click', () => applyTheme(el.dataset.themeValue));
  });
}

const FONT_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
function applyFontScale(scale) {
  const selected = FONT_SCALES.includes(scale) ? scale : 1;
  window.api.setZoomFactor(selected);
  document.documentElement.dataset.fontScale = String(selected);
  localStorage.setItem('fontScale', String(selected));
  const select = document.getElementById('font-scale-select');
  if (select) select.value = String(selected);
}

function setupFontScaleSwitcher() {
  const select = document.getElementById('font-scale-select');
  select?.addEventListener('change', () => applyFontScale(Number(select.value)));
}

// ── ウィンドウ内レイアウトの保存・リサイズ ─────────
function setupLayoutResizing() {
  const sidebar = document.getElementById('sidebar');
  const sidebarWidth = Number(localStorage.getItem('layout:sidebarWidth'));
  if (sidebarWidth >= 140) sidebar.style.width = `${sidebarWidth}px`;
  const sidebarDivider = document.getElementById('sidebar-divider');
  sidebarDivider.addEventListener('mousedown', event => {
    const startX = event.clientX;
    const startWidth = sidebar.getBoundingClientRect().width;
    const move = e => { sidebar.style.width = `${Math.max(140, Math.min(420, startWidth + e.clientX - startX))}px`; };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      localStorage.setItem('layout:sidebarWidth', Math.round(sidebar.getBoundingClientRect().width));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  document.querySelectorAll('.pane-divider-v').forEach((divider, index) => {
    const row = divider.parentElement;
    const first = divider.previousElementSibling;
    const second = divider.nextElementSibling;
    const key = `layout:vertical:${index}`;
    const saved = Number(localStorage.getItem(key));
    const apply = percent => {
      first.style.flex = `0 0 calc(${percent}% - 2px)`;
      second.style.flex = '1 1 0';
    };
    if (saved >= 20 && saved <= 80) apply(saved);
    divider.addEventListener('mousedown', () => {
      const move = e => {
        const bounds = row.getBoundingClientRect();
        apply(Math.max(20, Math.min(80, (e.clientX - bounds.left) / bounds.width * 100)));
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const bounds = row.getBoundingClientRect();
        localStorage.setItem(key, (first.getBoundingClientRect().width / bounds.width * 100).toFixed(2));
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  });

  const horizontal = document.querySelector('.pane-divider-h');
  const area = document.getElementById('pane-area');
  const top = horizontal.previousElementSibling;
  const bottom = horizontal.nextElementSibling;
  const savedHorizontal = Number(localStorage.getItem('layout:horizontal'));
  const applyHorizontal = percent => {
    top.style.flex = `0 0 calc(${percent}% - 2px)`;
    bottom.style.flex = '1 1 0';
  };
  if (savedHorizontal >= 20 && savedHorizontal <= 80) applyHorizontal(savedHorizontal);
  horizontal.addEventListener('mousedown', () => {
    const move = e => {
      const bounds = area.getBoundingClientRect();
      applyHorizontal(Math.max(20, Math.min(80, (e.clientY - bounds.top) / bounds.height * 100)));
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      const bounds = area.getBoundingClientRect();
      localStorage.setItem('layout:horizontal', (top.getBoundingClientRect().height / bounds.height * 100).toFixed(2));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}

// ── 列幅の復元・ドラッグリサイズ ────────────────────
const COL_WIDTH_VARS = ['--col-size-w', '--col-mtime-w'];

function restoreColumnWidths() {
  COL_WIDTH_VARS.forEach(varName => {
    const saved = localStorage.getItem(`colWidth:${varName}`);
    if (saved) document.documentElement.style.setProperty(varName, `${saved}px`);
  });
}

function setColumnWidth(varName, px, persist = true) {
  document.documentElement.style.setProperty(varName, `${px}px`);
  if (persist) localStorage.setItem(`colWidth:${varName}`, px);
}

function hasCustomColumnWidth(varName) {
  return localStorage.getItem(`colWidth:${varName}`) !== null;
}

function startColumnResize(e, varName, direction = 1) {
  const startX = e.clientX;
  const header = e.target.closest('th');
  const widthHeader = direction === -1 ? header.nextElementSibling : header;
  const startWidth = widthHeader.getBoundingClientRect().width;
  const handle = e.target;
  handle.classList.add('resizing');

  function onMove(ev) {
    const newWidth = Math.max(50, startWidth + direction * (ev.clientX - startX));
    document.documentElement.style.setProperty(varName, `${newWidth}px`);
  }
  function onUp() {
    handle.classList.remove('resizing');
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    const finalWidth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(varName));
    setColumnWidth(varName, finalWidth);
  }
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// 列の内容に合わせて幅を自動調整（ヘッダーのリサイズハンドルをダブルクリック）
let _measureCtx = null;
function textWidth(text, font) {
  if (!_measureCtx) _measureCtx = document.createElement('canvas').getContext('2d');
  _measureCtx.font = font;
  return _measureCtx.measureText(text).width;
}

const COL_PADDING = 24; // 左右パディング16px + 余白

function measureColumnWidth(col, entriesList) {
  const headerFont = "600 11px 'Segoe UI', 'Yu Gothic UI', sans-serif";
  const bodyFont   = "11px Consolas, monospace";
  const headerLabel = col === 'size' ? 'サイズ' : '更新日時';

  let maxW = textWidth(headerLabel, headerFont);
  entriesList.forEach(entry => {
    const text = col === 'size' ? (entry.isDir ? '' : formatSize(entry.size))
      : formatDate(entry.mtime);
    const w = textWidth(text, bodyFont);
    if (w > maxW) maxW = w;
  });
  return Math.max(50, Math.ceil(maxW + COL_PADDING));
}

// 手動リサイズ時（ハンドルのダブルクリック）: 該当ペインの内容に合わせて幅を確定し、以後は自動調整しない
function autoFitColumn(paneId, col, varName) {
  const tab = panes[paneId].activeTab;
  setColumnWidth(varName, measureColumnWidth(col, tab.entries));
}

// ナビゲーション時の自動調整: ユーザーが手動調整していない列だけ、全ペインの表示内容に合わせて幅を更新
function autoFitUnlockedColumns() {
  [{ col: 'size', varName: '--col-size-w' }, { col: 'mtime', varName: '--col-mtime-w' }]
    .forEach(({ col, varName }) => {
      if (hasCustomColumnWidth(varName)) return;
      let maxW = 50;
      panes.forEach(pane => {
        const tab = pane.activeTab;
        if (tab) maxW = Math.max(maxW, measureColumnWidth(col, tab.entries));
      });
      setColumnWidth(varName, maxW, false);
    });
}

async function renderSidebar() {
  // ドライブ
  const drives = await window.api.getDrives();
  const driveList = document.getElementById('drive-list');
  driveList.innerHTML = '';
  for (const d of drives) {
    const li = document.createElement('li');
    li.textContent = `💾 ${d.label}`;
    li.addEventListener('click', () => navigateTo(activePaneId, d.path));
    driveList.appendChild(li);
  }

  // クイックアクセス
  renderQuickAccess();

  // 特殊
  document.querySelectorAll('#special-list li').forEach(li => {
    li.addEventListener('click', () => {
      const s = li.dataset.special;
      if (s === 'trash') navigateTo(activePaneId, '__TRASH__');
      else if (SPECIAL_DIRS[s]) navigateTo(activePaneId, SPECIAL_DIRS[s]);
    });
  });

  // クイック追加ボタン
  document.getElementById('quick-add-btn').addEventListener('click', () => {
    const tab = panes[activePaneId].activeTab;
    if (!quickAccess.some(item => item.path.toLocaleLowerCase() === tab.path.toLocaleLowerCase())) {
      quickAccess.push({ path: tab.path, label: '' });
      saveQuickAccess();
      renderQuickAccess();
    }
  });
}

function renderQuickAccess() {
  const ul = document.getElementById('quick-list');
  ul.innerHTML = '';
  let draggedQuickIndex = null;
  quickAccess.forEach((item, idx) => {
    const li = document.createElement('li');
    li.draggable = true;
    li.addEventListener('dragstart', event => {
      draggedQuickIndex = idx;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(idx));
    });
    li.addEventListener('dragover', event => {
      if (draggedQuickIndex === null || draggedQuickIndex === idx) return;
      event.preventDefault();
      li.classList.add('quick-drag-over');
    });
    li.addEventListener('dragleave', () => li.classList.remove('quick-drag-over'));
    li.addEventListener('drop', event => {
      event.preventDefault();
      li.classList.remove('quick-drag-over');
      if (draggedQuickIndex === null || draggedQuickIndex === idx) return;
      const [moved] = quickAccess.splice(draggedQuickIndex, 1);
      quickAccess.splice(idx, 0, moved);
      draggedQuickIndex = null;
      saveQuickAccess();
      renderQuickAccess();
    });
    li.addEventListener('dragend', () => {
      draggedQuickIndex = null;
      document.querySelectorAll('#quick-list .quick-drag-over').forEach(element => element.classList.remove('quick-drag-over'));
    });
    const span = document.createElement('span');
    span.className = 'file-name-text';
    span.textContent = `⭐ ${item.label || labelOf(item.path)}`;
    span.title = item.path;
    const rm = document.createElement('span');
    rm.className = 'remove-quick';
    rm.textContent = '✕';
    rm.addEventListener('click', (e) => {
      e.stopPropagation();
      quickAccess.splice(idx, 1);
      saveQuickAccess();
      renderQuickAccess();
    });
    li.appendChild(span);
    li.appendChild(rm);
    li.addEventListener('click', () => navigateTo(activePaneId, item.path));
    li.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      showCtxMenu(e.clientX, e.clientY, [
        {
          label: '表示名を変更',
          action: async () => {
            const label = await showInputDialog('クイックアクセスの表示名', item.label || labelOf(item.path));
            if (label === null) return;
            item.label = label === labelOf(item.path) ? '' : label;
            saveQuickAccess();
            renderQuickAccess();
          },
        },
        {
          label: '表示名を元に戻す',
          disabled: !item.label,
          action: () => { item.label = ''; saveQuickAccess(); renderQuickAccess(); },
        },
        { sep: true },
        {
          label: 'クイックアクセスから削除',
          action: () => { quickAccess.splice(idx, 1); saveQuickAccess(); renderQuickAccess(); },
        },
      ]);
    });
    ul.appendChild(li);
  });
}

// ── 全ペイン描画 ─────────────────────────────────────
function renderAllPanes() {
  for (let i = 0; i < PANE_COUNT; i++) renderPane(i);
}

// ── 1ペイン描画 ──────────────────────────────────────
function renderPane(paneId) {
  if (inlineRename?.paneId === paneId) cancelRenameClick();
  const pane    = panes[paneId];
  const el      = document.getElementById(`pane-${paneId}`);
  const tab     = pane.activeTab;
  const focused = paneId === activePaneId;
  el.className  = `pane${focused ? ' focused' : ''}${tab.color ? ' tinted' : ''}`;
  // 色なしのタブに切り替えたときはテーマ既定の配色に戻す。
  el.style.setProperty('--pane-color', tab.color);
  el.innerHTML  = '';

  // ─ タブバー ─
  const tabBar = document.createElement('div');
  tabBar.className = 'tab-bar';
  const number = document.createElement('span');
  number.className = 'pane-number';
  number.textContent = String(paneId + 1);
  number.title = `ペイン${paneId + 1}（${paneId + 1}キーで切替）`;
  tabBar.appendChild(number);

  pane.tabs.forEach(t => {
    const tabEl = document.createElement('div');
    tabEl.className = `tab${t.id === pane.activeTabId ? ' active' : ''}`;
    tabEl.title = t.path;
    if (t.color) tabEl.style.setProperty('--tab-color', t.color);

    const labelEl = document.createElement('span');
    labelEl.className = 'tab-label';
    labelEl.textContent = t.customLabel || t.label;

    tabEl.appendChild(labelEl);

    if (t.locked) {
      const lockEl = document.createElement('span');
      lockEl.className = 'tab-lock';
      lockEl.textContent = '🔒';
      tabEl.appendChild(lockEl);
    }

    // タブクリック → アクティブ切替
    tabEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      pane.activeTabId = t.id;
      setActivePane(paneId);
      renderPane(paneId);
      if (t.entries.length === 0) await navigateTo(paneId, t.path);
      else syncDirectoryWatchers();
    });

    // タブ右クリックメニュー
    tabEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showTabCtxMenu(e, paneId, t.id);
    });

    tabBar.appendChild(tabEl);
  });

  // ＋ボタン
  const addBtn = document.createElement('div');
  addBtn.className = 'tab-add';
  addBtn.textContent = '+';
  addBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    setActivePane(paneId);
    const t = pane.addTab(pane.activeTab.path);
    await navigateTo(paneId, t.path);
  });
  tabBar.appendChild(addBtn);

  // ロック以外削除ボタン
  const delBtn = document.createElement('div');
  delBtn.className = 'tab-actions';
  const delUnlocked = document.createElement('div');
  delUnlocked.className = 'tab-del-unlocked';
  delUnlocked.textContent = '🗂 ロック以外削除';
  delUnlocked.title = 'ロックされていないタブを全て閉じる';
  delUnlocked.addEventListener('click', async (e) => {
    e.stopPropagation();
    pane.closeUnlockedTabs();
    renderPane(paneId);
    await navigateTo(paneId, pane.activeTab.path);
    syncDirectoryWatchers();
  });
  delBtn.appendChild(delUnlocked);
  tabBar.appendChild(delBtn);

  el.appendChild(tabBar);

  // ─ 操作バー ─
  const toolbar = document.createElement('div');
  toolbar.className = 'pane-toolbar';

  const btnBack    = makeBtn('◀', () => goBack(paneId));
  const btnFwd     = makeBtn('▶', () => goForward(paneId));
  const btnUp      = makeBtn('↑', () => goUp(paneId));
  const btnRefresh   = makeBtn('⟳', () => refreshPane(paneId));
  const btnNewFolder = makeBtn('＋', () => createNewFolder(paneId, tab.path));
  let copyTimer;
  function setCopied(copied) {
    btnCopyPath.textContent = copied ? '✓' : '⧉';
    btnCopyPath.classList.toggle('copied', copied);
  }
  const btnCopyPath = makeBtn('⧉', async () => {
    try {
      const result = await window.api.copyText(tab.path);
      if (result?.error) throw new Error(result.error);
      showToast('現在のパスをコピーしました');
      setCopied(true);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => setCopied(false), 1200);
    } catch (error) {
      setCopied(false);
      alert(`パスをコピーできませんでした: ${error.message}`);
    }
  });
  btnCopyPath.className = 'copy-path';
  // パス編集中のblurによる再描画で、コピーのクリックが消えないようにする。
  btnCopyPath.addEventListener('mousedown', event => event.preventDefault());
  btnCopyPath.title = '現在のパスをコピー';
  btnCopyPath.setAttribute('aria-label', '現在のパスをコピー');
  btnBack.disabled = tab.historyIdx <= 0;
  btnFwd.disabled  = tab.historyIdx >= tab.history.length - 1;
  btnRefresh.title   = '更新';
  btnNewFolder.title = 'フォルダ新規作成';

  const input = document.createElement('input');
  input.className = 'addr-input';
  input.type = 'text';
  input.setAttribute('list', `path-suggestions-${paneId}`);
  input.style.display = 'none';
  input.value = tab.path;
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const resolved = await window.api.resolvePath(input.value);
      if (resolved) await navigateTo(paneId, resolved);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renderPane(paneId);
    }
  });
  input.addEventListener('blur', () => renderPane(paneId));
  const pathSuggestions = document.createElement('datalist');
  pathSuggestions.id = `path-suggestions-${paneId}`;
  [...new Set([...tab.history, ...quickAccess.map(item => item.path)])].forEach(pathValue => {
    const option = document.createElement('option');
    option.value = pathValue;
    pathSuggestions.appendChild(option);
  });

  const searchInput = document.createElement('input');
  searchInput.className = 'pane-search';
  searchInput.type = 'search';
  searchInput.placeholder = '検索';
  searchInput.setAttribute('aria-label', '現在のフォルダを検索');
  searchInput.value = tab.searchQuery || '';
  searchInput.addEventListener('click', e => e.stopPropagation());
  searchInput.addEventListener('input', () => {
    tab.searchQuery = searchInput.value;
    tab.selectedIdx = -1;
    renderPane(paneId);
    const replacement = document.querySelector(`#pane-${paneId} .pane-search`);
    replacement.focus();
    replacement.setSelectionRange(replacement.value.length, replacement.value.length);
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      tab.searchQuery = '';
      renderPane(paneId);
    }
  });

  const viewSelect = document.createElement('select');
  viewSelect.className = 'view-mode-select';
  viewSelect.title = '表示モード';
  [['details', '詳細'], ['list', '一覧'], ['large', '大アイコン']].forEach(([value, label]) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    viewSelect.appendChild(option);
  });
  viewSelect.value = tab.viewMode;
  viewSelect.addEventListener('change', () => {
    tab.viewMode = viewSelect.value;
    tab.scrollTop = 0;
    renderPane(paneId);
  });

  // パスのブレッドクラム表示。クリックでその階層へ移動、背面クリックで手入力モードへ
  const breadcrumb = document.createElement('div');
  breadcrumb.className = 'addr-breadcrumb';
  breadcrumb.title = tab.path;
  buildBreadcrumb(tab.path).forEach((seg, i, arr) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.className = 'addr-sep';
      sep.textContent = '›';
      breadcrumb.appendChild(sep);
    }
    const span = document.createElement('span');
    span.className = 'addr-segment';
    span.textContent = seg.label;
    span.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (i !== arr.length - 1) await navigateTo(paneId, seg.fullPath);
    });
    breadcrumb.appendChild(span);
  });
  breadcrumb.addEventListener('click', () => {
    breadcrumb.style.display = 'none';
    input.style.display = '';
    input.focus();
    input.select();
  });

  toolbar.append(btnBack, btnFwd, btnUp, btnRefresh, btnNewFolder, viewSelect, searchInput);

  // ─ パスとコピーを専用の行に配置 ─
  const addr = document.createElement('div');
  addr.className = 'addr-bar';
  addr.append(breadcrumb, input, pathSuggestions, btnCopyPath);
  el.append(toolbar, addr);

  // ─ ファイルリスト ─
  const wrap = document.createElement('div');
  wrap.className = 'file-list-wrap';
  wrap.addEventListener('scroll', () => { tab.scrollTop = wrap.scrollTop; });
  setupFileDrop(wrap, paneId, tab.path);

  const sorted = visibleEntries(tab);
  setupMarqueeSelection(wrap, paneId, tab, sorted);

  const table = document.createElement('table');
  table.className = `file-table view-${tab.viewMode}`;

  // thead
  const thead = document.createElement('thead');
  const hrow  = document.createElement('tr');
  const selectTh = document.createElement('th');
  selectTh.className = 'col-select';
  const selectAll = document.createElement('input');
  selectAll.type = 'checkbox';
  selectAll.className = 'select-all';
  selectAll.setAttribute('aria-label', 'このペインの項目をすべて選択');
  selectAll.title = 'すべて選択／選択解除';
  selectAll.addEventListener('click', event => event.stopPropagation());
  selectAll.addEventListener('change', () => {
    setActivePane(paneId);
    if (selectAll.checked) sorted.forEach(entry => tab.selectedPaths.add(entry.fullPath));
    else sorted.forEach(entry => tab.selectedPaths.delete(entry.fullPath));
    tab.selectionAnchor = selectAll.checked ? sorted[0]?.fullPath || null : null;
    updateSelection(paneId, tab);
  });
  selectTh.appendChild(selectAll);
  hrow.appendChild(selectTh);
  [
    { col: 'name', label: 'ファイル名', resizeVar: '--col-size-w' },
    { col: 'size',  label: 'サイズ', resizeVar: '--col-size-w' },
    { col: 'mtime', label: '更新日時', resizeVar: '--col-mtime-w' },
  ].forEach(({ col, label, resizeVar }) => {
    const th = document.createElement('th');
    if (resizeVar) th.classList.add(`col-${col}`); // 本文セルと同じ幅クラスをヘッダーにも適用
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    th.appendChild(labelSpan);
    if (tab.sortCol === col) th.classList.add(`sort-${tab.sortDir}`);
    th.addEventListener('click', () => {
      if (tab.sortCol === col) tab.sortDir = tab.sortDir === 'asc' ? 'desc' : 'asc';
      else { tab.sortCol = col; tab.sortDir = 'asc'; }
      renderPane(paneId);
    });
    if (resizeVar) {
      th.classList.add('resizable');
      const handle = document.createElement('span');
      handle.className = 'col-resize-handle';
      handle.title = 'ドラッグで幅調整／ダブルクリックで自動調整';
      handle.addEventListener('click', (e) => e.stopPropagation());
      handle.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        startColumnResize(e, resizeVar, col === 'name' ? -1 : 1);
      });
      handle.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (col === 'name') {
          COL_WIDTH_VARS.forEach(key => localStorage.removeItem(`colWidth:${key}`));
          autoFitUnlockedColumns();
        } else autoFitColumn(paneId, col, resizeVar);
      });
      th.appendChild(handle);
    }
    hrow.appendChild(th);
  });
  thead.appendChild(hrow);
  table.appendChild(thead);

  // tbody
  const tbody = document.createElement('tbody');
  sorted.forEach((entry, idx) => {
    const tr = document.createElement('tr');
    if (tab.selectedPaths.has(entry.fullPath)) tr.classList.add('selected');
    tr.setAttribute('aria-selected', String(tab.selectedPaths.has(entry.fullPath)));

    // 選択チェックボックス
    const tdSelect = document.createElement('td');
    tdSelect.className = 'col-select';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'entry-select';
    checkbox.checked = tab.selectedPaths.has(entry.fullPath);
    checkbox.setAttribute('aria-label', `${entry.name}を選択`);
    checkbox.addEventListener('click', event => event.stopPropagation());
    checkbox.addEventListener('dragstart', event => event.preventDefault());
    checkbox.addEventListener('change', async () => {
      setActivePane(paneId);
      if (checkbox.checked) tab.selectedPaths.add(entry.fullPath);
      else tab.selectedPaths.delete(entry.fullPath);
      tab.selectionAnchor = entry.fullPath;
      tab.selectedIdx = idx;
      updateSelection(paneId, tab);
      if (checkbox.checked) await showPreview(entry);
    });
    tdSelect.appendChild(checkbox);

    // 名前セル
    const tdName = document.createElement('td');
    tdName.className = 'col-name';
    const icon = document.createElement('span');
    icon.className = 'file-icon';
    applyNativeIcon(icon, entry, tab.viewMode);
    const name = document.createElement('span');
    name.className = 'file-name-text';
    name.textContent = entry.name;
    name.title = entry.name;
    const nameCell = document.createElement('div');
    nameCell.className = 'file-name-cell';
    nameCell.append(icon, name);
    tdName.appendChild(nameCell);

    // サイズ
    const tdSize = document.createElement('td');
    tdSize.className = 'col-size';
    tdSize.textContent = entry.isDir ? '' : formatSize(entry.size);

    // 更新日時
    const tdMtime = document.createElement('td');
    tdMtime.className = 'col-mtime';
    tdMtime.textContent = formatDate(entry.mtime);

    tr.appendChild(tdSelect);
    tr.appendChild(tdName);
    tr.appendChild(tdSize);
    tr.appendChild(tdMtime);

    // クリック
    tr.addEventListener('click', async (e) => {
      e.stopPropagation();
      cancelRenameClick();
      const renameClick = tab.selectedPaths.size === 1 && tab.selectedPaths.has(entry.fullPath) &&
        e.target === name && e.detail === 1 && !e.ctrlKey && !e.shiftKey && !e.altKey;
      selectEntry(paneId, tab, idx, e);
      if (renameClick) {
        scheduleInlineRename(paneId, tab, entry, name, tr);
        return;
      }
      await showPreview(entry);
    });

    // ダブルクリック
    tr.addEventListener('dblclick', async (e) => {
      e.stopPropagation();
      cancelRenameClick();
      if (entry.isDir) await navigateTo(paneId, entry.fullPath);
      else await window.api.openFile(entry.fullPath);
    });

    // 右クリックメニュー（コピー・切り取り・貼り付け・削除・外部ツール）
    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!tab.selectedPaths.has(entry.fullPath)) selectEntry(paneId, tab, idx);
      else setActivePane(paneId);
      showFileSystemMenu(e, paneId, tab, entry);
    });

    tr.draggable = true;
    tr.addEventListener('dragstart', async event => {
      event.preventDefault();
      if (marqueePointerDown) return;
      cancelRenameClick();
      if (!tab.selectedPaths.has(entry.fullPath)) selectEntry(paneId, tab, idx);
      else setActivePane(paneId);
      const paths = selectedEntries(tab).map(item => item.fullPath);
      draggedPaths = paths;
      try {
        await window.api.startFileDrag(paths);
      } catch (error) {
        alert(`ドラッグを開始できませんでした: ${error.message}`);
      } finally {
        // OS側でドロップ／キャンセルした場合、DOMのdragendは発生しない。
        if (draggedPaths === paths) clearFileDrag();
      }
    });
    if (entry.isDir) setupFileDrop(tr, paneId, entry.fullPath);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  if (sorted.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = tab.searchQuery ? '一致する項目がありません' : 'フォルダが空です';
    wrap.appendChild(empty);
  } else {
    wrap.appendChild(table);
  }

  // 空白部分の右クリック → 常に空白エリアメニュー（新規作成・貼り付け・TortoiseGit）
  wrap.addEventListener('contextmenu', (e) => {
    if (e.target.closest('tr')) return; // 行はtr側のハンドラに任せる
    e.preventDefault();
    e.stopPropagation();
    setActivePane(paneId);
    showFileSystemMenu(e, paneId, tab, null);
  });

  el.appendChild(wrap);
  const status = document.createElement('div');
  status.className = 'pane-status';
  const statusText = document.createElement('span');
  statusText.className = 'pane-status-text';
  const btnDeleteSelected = makeBtn('🗑 削除', () => deleteEntries(paneId, selectedEntries(tab)));
  btnDeleteSelected.className = 'delete-selected';
  status.append(statusText, btnDeleteSelected);
  el.appendChild(status);
  wrap.scrollTop = tab.scrollTop || 0;
  updateSelectionControls(paneId, tab);

  // クリックの伝播を止める操作ボタンでも、操作先のペインを明示する。
  el.onpointerdown = () => setActivePane(paneId);
  el.onclick = () => setActivePane(paneId);

  savePaneState();
}

function makeBtn(label, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return b;
}

function setActivePane(paneId) {
  activePaneId = paneId;
  for (let i = 0; i < PANE_COUNT; i++) {
    const el = document.getElementById(`pane-${i}`);
    if (el) {
      if (i === paneId) el.classList.add('focused');
      else el.classList.remove('focused');
    }
  }
}

// ── タブ右クリックメニュー ──────────────────────────
function showTabCtxMenu(e, paneId, tabId) {
  const pane = panes[paneId];
  const tab  = pane.tabs.find(t => t.id === tabId);
  if (!tab) return;

  const palette = document.createElement('div');
  palette.className = 'tab-palette';
  palette.setAttribute('role', 'group');
  palette.setAttribute('aria-label', 'タブの色');
  palette.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') closeCtxMenu();
  });
  for (const [color, label] of [...TAB_COLORS, ['', '色なし']]) {
    const swatch = makeBtn(color ? '' : '×', () => {
      closeCtxMenu();
      tab.color = color;
      renderPane(paneId);
    });
    swatch.title = label;
    swatch.setAttribute('aria-label', label);
    swatch.setAttribute('aria-pressed', String(color === tab.color));
    if (color) swatch.style.backgroundColor = color;
    palette.appendChild(swatch);
  }

  showCtxMenu(e.clientX, e.clientY, [
    { content: palette },
    {
      label: '表示名を変更…',
      action: async () => {
        const name = await showInputDialog('タブの表示名', tab.customLabel || tab.label);
        if (!name) return;
        tab.customLabel = name;
        renderPane(paneId);
      }
    },
    {
      label: '表示名を元に戻す',
      disabled: !tab.customLabel,
      action: () => { tab.customLabel = ''; renderPane(paneId); }
    },
    { sep: true },
    {
      label: tab.locked ? '🔓 ロック解除' : '🔒 ロック',
      action: () => {
        tab.locked = !tab.locked;
        renderPane(paneId);
      }
    },
    { sep: true },
    {
      label: '✕ このタブを閉じる',
      disabled: tab.locked,
      action: () => {
        if (!tab.locked) {
          pane.closeTab(tabId);
          renderPane(paneId);
        }
      }
    },
    {
      label: '🗂 ロック以外を全て閉じる',
      action: () => {
        pane.closeUnlockedTabs();
        renderPane(paneId);
      }
    },
    { sep: true },
    {
      label: '➕ 新しいタブ',
      action: async () => {
        pane.addTab(tab.path);
        await navigateTo(paneId, pane.activeTab.path);
      }
    },
  ]);
}

// ── 汎用コンテキストメニュー ────────────────────────
let ctxMenuEl = null;

function setupContextMenu() {
  ctxMenuEl = document.createElement('div');
  ctxMenuEl.id = 'ctx-menu';
  ctxMenuEl.style.display = 'none';
  document.body.appendChild(ctxMenuEl);
}

function showCtxMenu(x, y, items) {
  ctxMenuEl.innerHTML = '';
  ctxMenuEl.scrollTop = 0;
  items.forEach(item => {
    if (item.content) {
      ctxMenuEl.appendChild(item.content);
    } else if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      ctxMenuEl.appendChild(sep);
    } else {
      const el = document.createElement('div');
      el.className = 'ctx-item';
      el.textContent = item.label;
      if (item.disabled) {
        el.style.opacity = '0.4';
        el.style.cursor = 'default';
      } else {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          closeCtxMenu();
          item.action();
        });
      }
      ctxMenuEl.appendChild(el);
    }
  });

  ctxMenuEl.style.display = 'block';
  ctxMenuEl.style.left = `${Math.max(0, Math.min(x, window.innerWidth - ctxMenuEl.offsetWidth - 8))}px`;
  ctxMenuEl.style.top  = `${Math.max(0, Math.min(y, window.innerHeight - ctxMenuEl.offsetHeight - 10))}px`;
}

function closeCtxMenu() {
  if (ctxMenuEl) ctxMenuEl.style.display = 'none';
}

// ── プレビュー ───────────────────────────────────────
async function showPreview(entry) {
  const request = ++previewRequest;
  // 閉じているときは開かない。内容だけ裏で更新する
  const titleEl   = document.getElementById('preview-title');
  const contentEl = document.getElementById('preview-content');
  const ext = extOf(entry.name);
  const message = text => {
    const el = document.createElement('div');
    el.className = 'preview-nopreview';
    el.textContent = text;
    return el;
  };
  let next;
  // 読み込み中は現在の内容と高さを保つ。画像のデコード完了後にまとめて差し替える。
  try {
    if (entry.isDir) {
      next = message('📁 フォルダ');
    } else if (IMAGE_EXTS.has(ext)) {
      const data = await window.api.readImage(entry.fullPath);
      if (request !== previewRequest) return;
      if (typeof data !== 'string' || !data.startsWith('data:')) throw new Error('Image read failed');
      const img = document.createElement('img');
      img.src = data;
      img.alt = entry.name;
      await img.decode();
      next = img;
    } else if (TEXT_EXTS.has(ext)) {
      const text = await window.api.readText(entry.fullPath);
      if (request !== previewRequest) return;
      if (typeof text !== 'string') throw new Error('Text read failed');
      const pre = document.createElement('pre');
      pre.textContent = text.length > 50000 ? text.slice(0, 50000) + '\n...(省略)' : text;
      next = pre;
    } else {
      next = message(`プレビュー非対応 .${ext}`);
    }
  } catch (_) {
    next = message('読み込み失敗');
  }
  if (request !== previewRequest) return;
  const wrapper = document.createElement('div');
  wrapper.className = 'preview-wrapper';
  const details = document.createElement('dl');
  details.className = 'preview-details';
  const properties = [
    ['種類', typeOf(entry)],
    ['サイズ', entry.isDir ? '—' : formatSize(entry.size)],
    ['更新日時', formatDate(entry.mtime) || '—'],
    ['場所', entry.fullPath],
  ];
  properties.forEach(([label, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    dd.title = value;
    details.append(dt, dd);
  });
  const body = document.createElement('div');
  body.className = 'preview-body';
  body.appendChild(next);
  wrapper.append(details, body);
  contentEl.replaceChildren(wrapper);
  titleEl.textContent = entry.name;
}

function setupPreviewToggle() {
  document.getElementById('preview-close').addEventListener('click', () => togglePreview());
  document.getElementById('preview-toggle-btn').addEventListener('click', () => togglePreview());
  applyPreviewState();
}

function applyPreviewState() {
  const panel = document.getElementById('preview-panel');
  const toggleBtn = document.getElementById('preview-toggle-btn');
  panel.classList.toggle('hidden', !previewOpen);
  toggleBtn.classList.toggle('visible', !previewOpen);
}

function togglePreview() {
  previewOpen = !previewOpen;
  localStorage.setItem('previewOpen', String(previewOpen));
  applyPreviewState();
}

// ── キーボードショートカット ──────────────────────
function onKeyDown(e) {
  const editingInput = e.target.matches?.('input:not([type="checkbox"]), textarea, [contenteditable="true"]');
  if (editingInput ||
      document.getElementById('input-dialog-overlay').style.display !== 'none') return;
  // ダブルクリック判定中に入力が始まったら、最初の文字から編集欄に渡す。
  if (inlineRename?.timer && e.key === 'Shift') return;
  if (inlineRename?.timer && !e.ctrlKey && !e.altKey && !e.metaKey &&
      ((e.key.length === 1 && e.key !== ' ') || e.key === 'Process')) {
    const input = startInlineRename(inlineRename);
    if (input && e.key !== 'Process') {
      e.preventDefault();
      input.setRangeText(e.key, input.selectionStart, input.selectionEnd, 'end');
    }
    return;
  }
  cancelRenameClick();
  const pane = panes[activePaneId];
  const tab  = pane?.activeTab;
  if (!tab) return;
  const key = e.key.toLowerCase();
  const entries = visibleEntries(tab);
  if (e.ctrlKey && !e.shiftKey && key === 'z') { e.preventDefault(); undoLastOperation(); return; }
  if (e.key === 'F5') { e.preventDefault(); refreshPane(activePaneId); return; }
  if ((e.ctrlKey && key === 'l') || (e.altKey && key === 'd')) {
    e.preventDefault();
    const address = document.querySelector(`#pane-${activePaneId} .addr-input`);
    const breadcrumb = document.querySelector(`#pane-${activePaneId} .addr-breadcrumb`);
    if (address) { breadcrumb.style.display = 'none'; address.style.display = ''; address.focus(); address.select(); }
    return;
  }
  if (e.ctrlKey && key === 'e') {
    e.preventDefault();
    const search = document.querySelector(`#pane-${activePaneId} .pane-search`);
    search?.focus();
    search?.select();
    return;
  }
  if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    if (!e.repeat) goBack(activePaneId);
    return;
  }
  if (e.ctrlKey && key === 'a') {
    e.preventDefault();
    entries.forEach(entry => tab.selectedPaths.add(entry.fullPath));
    tab.selectionAnchor = entries[0]?.fullPath || null;
    tab.selectedIdx = entries.length ? 0 : -1;
    updateSelection(activePaneId, tab);
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key) && entries.length) {
    e.preventDefault();
    const wrap = document.querySelector(`#pane-${activePaneId} .file-list-wrap`);
    const rowHeight = document.querySelector(`#pane-${activePaneId} tbody tr`)?.getBoundingClientRect().height || 24;
    const page = Math.max(1, Math.floor((wrap?.clientHeight || rowHeight) / rowHeight) - 1);
    let index = tab.selectedIdx >= 0 ? tab.selectedIdx : (e.key === 'ArrowUp' ? entries.length : -1);
    if (e.key === 'ArrowUp') index--;
    if (e.key === 'ArrowDown') index++;
    if (e.key === 'Home') index = 0;
    if (e.key === 'End') index = entries.length - 1;
    if (e.key === 'PageUp') index -= page;
    if (e.key === 'PageDown') index += page;
    index = Math.max(0, Math.min(entries.length - 1, index));
    selectEntry(activePaneId, tab, index, { shiftKey: e.shiftKey, ctrlKey: e.ctrlKey && e.shiftKey });
    showPreview(entries[index]);
    return;
  }
  if (e.key === ' ' && entries.length) {
    e.preventDefault();
    const index = tab.selectedIdx >= 0 ? tab.selectedIdx : 0;
    selectEntry(activePaneId, tab, index, { ctrlKey: true });
    return;
  }
  if (e.key === 'Enter') {
    const entry = entries[tab.selectedIdx] || selectedEntry(tab);
    if (entry) {
      e.preventDefault();
      if (entry.isDir) navigateTo(activePaneId, entry.fullPath);
      else window.api.openFile(entry.fullPath);
    }
    return;
  }
  if (e.key === 'Delete') { e.preventDefault(); deleteEntries(activePaneId, selectedEntries(tab)); return; }
  if (e.key === 'Escape') {
    tab.selectedPaths.clear(); tab.selectionAnchor = null;
    updateSelection(activePaneId, tab); closeCtxMenu(); return;
  }
  if (e.ctrlKey && (key === 'c' || key === 'x')) {
    e.preventDefault();
    copyEntries(selectedEntries(tab), key === 'x');
    return;
  }
  if (e.ctrlKey && key === 'v') { e.preventDefault(); pasteInto(activePaneId, tab.path); return; }
  if (e.key === 'F2') {
    e.preventDefault();
    const entry = selectedEntry(tab);
    if (entry) renameEntry(activePaneId, entry);
    return;
  }

  // Alt+左右 = 戻る/進む
  if (e.altKey && e.key === 'ArrowLeft')  { e.preventDefault(); goBack(activePaneId); return; }
  if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(activePaneId); return; }
  if (e.altKey && e.key === 'ArrowUp')    { e.preventDefault(); goUp(activePaneId); return; }

  // Ctrl+T = 新タブ
  if (e.ctrlKey && e.key === 't') {
    e.preventDefault();
    const t = pane.addTab(tab.path);
    navigateTo(activePaneId, t.path);
    return;
  }

  // Ctrl+W = タブ閉じる
  if (e.ctrlKey && e.key === 'w') {
    e.preventDefault();
    if (!tab.locked) {
      pane.closeTab(tab.id);
      renderPane(activePaneId);
    }
    return;
  }

  // Ctrl+P = プレビュー開閉
  if (e.ctrlKey && e.key === 'p') {
    e.preventDefault();
    togglePreview();
    return;
  }

  // 数字キー1〜4 = ペイン切替
  if (!e.ctrlKey && !e.altKey && ['1','2','3','4'].includes(e.key)) {
    const idx = parseInt(e.key) - 1;
    setActivePane(idx);
    return;
  }
}
