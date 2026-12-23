'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UndoHistory } = require('../src/main/undo-history');

test('undoes copy, move and rename in reverse order', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yotsumado-undo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const trashed = [];
  const history = new UndoHistory(async target => {
    trashed.push(target);
    await fs.promises.rm(target, { recursive: true, force: true });
  });

  const original = path.join(root, 'original.txt');
  const renamed = path.join(root, 'renamed.txt');
  fs.writeFileSync(renamed, 'rename');
  history.record({ type: 'rename', source: renamed, destination: original, label: '名前の変更' });

  const movedFrom = path.join(root, 'moved-from.txt');
  const movedTo = path.join(root, 'moved-to.txt');
  fs.writeFileSync(movedTo, 'move');
  history.record({ type: 'move', source: movedTo, destination: movedFrom, label: '移動' });

  const copied = path.join(root, 'copied.txt');
  fs.writeFileSync(copied, 'copy');
  history.record({ type: 'copy', destination: copied, label: 'コピー' });

  assert.deepEqual(await history.undo(), { ok: true, label: 'コピー' });
  assert.equal(fs.existsSync(copied), false);
  assert.deepEqual(trashed, [copied]);
  assert.deepEqual(await history.undo(), { ok: true, label: '移動' });
  assert.equal(fs.existsSync(movedFrom), true);
  assert.equal(fs.existsSync(movedTo), false);
  assert.deepEqual(await history.undo(), { ok: true, label: '名前の変更' });
  assert.equal(fs.existsSync(original), true);
  assert.equal(fs.existsSync(renamed), false);
  assert.deepEqual(await history.undo(), { empty: true });
});

test('restores a grouped deletion with one undo', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yotsumado-delete-undo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const history = new UndoHistory(async () => {});
  const groupId = 'delete-group';

  for (const name of ['one.txt', 'two.txt']) {
    const dataPath = path.join(root, `$R-${name}`);
    const infoPath = path.join(root, `$I-${name}`);
    fs.writeFileSync(dataPath, name);
    fs.writeFileSync(infoPath, 'metadata');
    history.record({
      type: 'delete', label: '削除',
      items: [{ original: path.join(root, 'restored', name), dataPath, infoPath }],
      unavailable: [],
    }, groupId);
  }

  assert.deepEqual(await history.undo(), { ok: true, label: '削除' });
  assert.equal(fs.readFileSync(path.join(root, 'restored', 'one.txt'), 'utf8'), 'one.txt');
  assert.equal(fs.readFileSync(path.join(root, 'restored', 'two.txt'), 'utf8'), 'two.txt');
  assert.equal(fs.existsSync(path.join(root, '$I-one.txt')), false);
  assert.deepEqual(await history.undo(), { empty: true });
});

test('an untracked recycle item does not undo an older operation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yotsumado-missing-trash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const copied = path.join(root, 'older-copy.txt');
  fs.writeFileSync(copied, 'copy');
  const history = new UndoHistory(target => fs.promises.rm(target, { force: true }));
  history.record({ type: 'copy', destination: copied, label: 'コピー' });
  history.record({ type: 'delete', items: [], unavailable: [path.join(root, 'deleted.txt')], label: '削除' }, 'group');

  const result = await history.undo();
  assert.match(result.error, /ゴミ箱内の項目を特定できませんでした/);
  assert.equal(fs.existsSync(copied), true);
  assert.deepEqual(await history.undo(), { ok: true, label: 'コピー' });
});
