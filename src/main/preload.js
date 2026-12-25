const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('api', {
  writeFileClipboard: (paths, cut) => ipcRenderer.invoke('write-file-clipboard', paths, cut),
  readFileClipboard: () => ipcRenderer.invoke('read-file-clipboard'),
  showShellMenu: (p, background) => ipcRenderer.invoke('show-shell-menu', p, background),
  renamePath: (p, name) => ipcRenderer.invoke('rename-path', p, name),
  readDir:       (p) => ipcRenderer.invoke('read-dir', p),
  getDrives:     ()  => ipcRenderer.invoke('get-drives'),
  getSpecialPaths: () => ipcRenderer.invoke('get-special-paths'),
  openFile:      (p) => ipcRenderer.invoke('open-file', p),
  openTrash:     ()  => ipcRenderer.invoke('open-trash'),
  readText:      (p) => ipcRenderer.invoke('read-text', p),
  readImage:     (p) => ipcRenderer.invoke('read-image', p),
  getFileIcon:   (p, size) => ipcRenderer.invoke('get-file-icon', p, size),
  startFileDrag: paths => ipcRenderer.invoke('start-file-drag', paths),
  copyText:      text => ipcRenderer.invoke('copy-text', text),
  setZoomFactor: factor => webFrame.setZoomFactor(factor),
  resolvePath:   input => ipcRenderer.invoke('resolve-path', input),
  copyPath:      (src, destDir) => ipcRenderer.invoke('copy-path', src, destDir),
  movePath:      (src, destDir) => ipcRenderer.invoke('move-path', src, destDir),
  transferPath: request => ipcRenderer.invoke('transfer-path', request),
  cancelTransfer: id => ipcRenderer.send('cancel-transfer', id),
  onTransferProgress: callback => {
    const listener = (_, progress) => callback(progress);
    ipcRenderer.on('transfer-progress', listener);
    return () => ipcRenderer.removeListener('transfer-progress', listener);
  },
  watchDirectories: paths => ipcRenderer.invoke('watch-directories', paths),
  onDirectoryChanged: callback => {
    const listener = (_, changedPath) => callback(changedPath);
    ipcRenderer.on('directory-changed', listener);
    return () => ipcRenderer.removeListener('directory-changed', listener);
  },
  deletePath:    (p, groupId) => ipcRenderer.invoke('delete-path', p, groupId),
  undoLastOperation: () => ipcRenderer.invoke('undo-last-operation'),
  pickExePath:   () => ipcRenderer.invoke('pick-exe-path'),
  runExe:        (exePath, args) => ipcRenderer.invoke('run-exe', exePath, args),
  findTortoiseGit: () => ipcRenderer.invoke('find-tortoisegit'),
  createDir:  (p) => ipcRenderer.invoke('create-dir', p),
  createFile: (p) => ipcRenderer.invoke('create-file', p),
});
