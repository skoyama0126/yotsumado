'use strict';
const fs = require('fs');
const path = require('path');

async function moveExact(source, destination) {
  if (!fs.existsSync(source)) throw new Error('元に戻す対象が見つかりません');
  const caseOnlyRename = process.platform === 'win32' && source.toLowerCase() === destination.toLowerCase();
  if (!caseOnlyRename && fs.existsSync(destination)) throw new Error(`戻し先に同名の項目があります: ${destination}`);
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  try { await fs.promises.rename(source, destination); }
  catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.promises.cp(source, destination, { recursive: true, errorOnExist: true });
    await fs.promises.rm(source, { recursive: true, force: true });
  }
}

async function undoOperation(operation, trashItem) {
  if (operation.type === 'copy') {
    if (!fs.existsSync(operation.destination)) throw new Error('コピー先が既に存在しません');
    await trashItem(operation.destination);
    return;
  }
  if (operation.type === 'move' || operation.type === 'rename') {
    await moveExact(operation.source, operation.destination);
    return;
  }
  if (operation.type === 'delete') {
    const failures = (operation.unavailable || []).map(original =>
      `${path.basename(original)}: ゴミ箱内の項目を特定できませんでした`);
    for (const item of [...operation.items].reverse()) {
      try {
        await moveExact(item.dataPath, item.original);
        await fs.promises.unlink(item.infoPath).catch(() => {});
        operation.items.splice(operation.items.indexOf(item), 1);
      } catch (error) { failures.push(`${path.basename(item.original)}: ${error.message}`); }
    }
    if (failures.length) throw new Error(failures.join('\n'));
    return;
  }
  throw new Error('元に戻せない操作です');
}

class UndoHistory {
  constructor(trashItem, maxOperations = 50) {
    this.trashItem = trashItem;
    this.maxOperations = maxOperations;
    this.stack = [];
    this.running = false;
  }

  record(operation, groupId = null) {
    if (groupId && operation.type === 'delete') {
      const previous = this.stack[this.stack.length - 1];
      if (previous?.type === 'delete' && previous.groupId === groupId) {
        previous.items.push(...operation.items);
        previous.unavailable.push(...operation.unavailable);
        return;
      }
      operation.groupId = groupId;
    }
    this.stack.push(operation);
    if (this.stack.length > this.maxOperations) this.stack.shift();
  }

  async undo() {
    if (this.running) return { error: '元に戻す処理を実行中です' };
    const operation = this.stack.pop();
    if (!operation) return { empty: true };
    this.running = true;
    try {
      await undoOperation(operation, this.trashItem);
      return { ok: true, label: operation.label };
    } catch (error) {
      // 複数削除では、復元できなかった項目だけを再試行可能にする。
      if (operation.type !== 'delete' || operation.items.length) this.stack.push(operation);
      return { error: error.message };
    } finally { this.running = false; }
  }
}

module.exports = { UndoHistory, moveExact, undoOperation };
