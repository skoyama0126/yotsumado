const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { transferPath } = require('../src/main/file-transfer');

test('copy/move round trip, collision and self/descendant protection', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yotsumado-transfer-'));
  try {
    const source = path.join(root, '日本語 source');
    const target = path.join(root, 'target');
    const moved = path.join(root, 'moved');
    await Promise.all([source, target, moved].map(p => fs.mkdir(p)));
    const file = path.join(source, 'sample.txt');
    await fs.writeFile(file, 'original');
    await transferPath(file, target);
    assert.equal(await fs.readFile(path.join(target, 'sample.txt'), 'utf8'), 'original');
    assert.equal(await fs.readFile(file, 'utf8'), 'original');
    await fs.writeFile(file, 'changed');
    await assert.rejects(transferPath(file, target), /上書きしません/);
    await assert.rejects(transferPath(file, target, true), /上書きしません/);
    assert.equal(await fs.readFile(path.join(target, 'sample.txt'), 'utf8'), 'original');
    await assert.rejects(transferPath(file, source), { code: 'ESAMEPATH' });
    await assert.rejects(transferPath(file, source, true), { code: 'ESAMEPATH' });
    await assert.rejects(transferPath(source, source), /配下/);
    await transferPath(source, moved, true);
    assert.equal(await fs.readFile(path.join(moved, '日本語 source', 'sample.txt'), 'utf8'), 'changed');
    await assert.rejects(fs.stat(source), { code: 'ENOENT' });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('conflict choices, progress and cancellation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yotsumado-conflict-'));
  const sourceDir = path.join(root, 'source');
  const destinationDir = path.join(root, 'destination');
  await fs.mkdir(sourceDir);
  await fs.mkdir(destinationDir);
  const source = path.join(sourceDir, 'sample.txt');
  await fs.writeFile(source, 'new content');
  await fs.writeFile(path.join(destinationDir, 'sample.txt'), 'old content');

  const skipped = await transferPath(source, destinationDir, false, { conflict: 'skip' });
  assert.equal(skipped.skipped, true);
  assert.equal(await fs.readFile(path.join(destinationDir, 'sample.txt'), 'utf8'), 'old content');

  const renamed = await transferPath(source, destinationDir, false, { conflict: 'rename' });
  assert.equal(path.basename(renamed.destination), 'sample (2).txt');
  assert.equal(await fs.readFile(renamed.destination, 'utf8'), 'new content');

  const progress = [];
  await transferPath(source, destinationDir, false, { conflict: 'overwrite', onProgress: value => progress.push(value) });
  assert.equal(await fs.readFile(path.join(destinationDir, 'sample.txt'), 'utf8'), 'new content');
  assert.equal(progress.at(-1).completedBytes, progress.at(-1).totalBytes);

  const cancelSource = path.join(sourceDir, 'cancel.bin');
  await fs.writeFile(cancelSource, Buffer.alloc(1024 * 1024));
  let canceled = false;
  await assert.rejects(
    transferPath(cancelSource, destinationDir, false, {
      isCancelled: () => canceled,
      onProgress: value => { if (value.completedBytes > 0) canceled = true; },
    }),
    error => error.code === 'ECANCELED',
  );
  await assert.rejects(fs.access(path.join(destinationDir, 'cancel.bin')));
  await fs.rm(root, { recursive: true, force: true });
});
