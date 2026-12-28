'use strict';
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

async function exists(target) {
  try { await fsp.lstat(target); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function canceledError() {
  const error = new Error('操作をキャンセルしました');
  error.code = 'ECANCELED';
  return error;
}

function assertNotCanceled(options) {
  if (options.isCancelled?.()) throw canceledError();
}

async function measure(target, options) {
  assertNotCanceled(options);
  const stat = await fsp.lstat(target);
  if (!stat.isDirectory()) return { bytes: stat.size, items: 1 };
  let bytes = 0;
  let items = 1;
  for (const name of await fsp.readdir(target)) {
    const child = await measure(path.join(target, name), options);
    bytes += child.bytes;
    items += child.items;
  }
  return { bytes, items };
}

async function uniqueDestination(destination) {
  const extension = path.extname(destination);
  const base = path.basename(destination, extension);
  const directory = path.dirname(destination);
  for (let number = 2; ; number++) {
    const candidate = path.join(directory, `${base} (${number})${extension}`);
    if (!(await exists(candidate))) return candidate;
  }
}

async function copyFile(source, destination, progress, options) {
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(source);
    const output = fs.createWriteStream(destination, { flags: 'wx' });
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      input.destroy();
      output.destroy();
      error ? reject(error) : resolve();
    };
    input.on('data', chunk => {
      if (options.isCancelled?.()) { finish(canceledError()); return; }
      progress.completedBytes += chunk.length;
      options.onProgress?.({ ...progress, current: source });
    });
    input.on('error', finish);
    output.on('error', finish);
    output.on('finish', () => finish());
    input.pipe(output);
  });
  progress.completedItems++;
  options.onProgress?.({ ...progress, current: source });
}

async function copyTree(source, destination, progress, options) {
  assertNotCanceled(options);
  const stat = await fsp.lstat(source);
  if (stat.isSymbolicLink()) {
    await fsp.symlink(await fsp.readlink(source), destination, process.platform === 'win32' ? 'junction' : null);
    progress.completedItems++;
    options.onProgress?.({ ...progress, current: source });
    return;
  }
  if (!stat.isDirectory()) { await copyFile(source, destination, progress, options); return; }
  await fsp.mkdir(destination, { recursive: true });
  progress.completedItems++;
  options.onProgress?.({ ...progress, current: source });
  for (const name of await fsp.readdir(source)) {
    await copyTree(path.join(source, name), path.join(destination, name), progress, options);
  }
}

async function transferPath(source, destinationDirectory, move = false, options = {}) {
  if (typeof source !== 'string' || typeof destinationDirectory !== 'string' ||
      !path.isAbsolute(source) || !path.isAbsolute(destinationDirectory)) throw new Error('パスが不正です');
  const sourceReal = await fsp.realpath(source);
  const directoryReal = await fsp.realpath(destinationDirectory);
  if (!(await fsp.stat(directoryReal)).isDirectory()) throw new Error('コピー先がフォルダではありません');
  let destination = path.join(directoryReal, path.basename(source));
  const relative = path.relative(sourceReal, destination);
  if (!relative) {
    const error = new Error('コピー元とコピー先が同じです');
    error.code = 'ESAMEPATH';
    throw error;
  }
  if ((await fsp.stat(sourceReal)).isDirectory() && !path.isAbsolute(relative) &&
      relative !== '..' && !relative.startsWith(`..${path.sep}`)) throw new Error('自分自身の配下にはコピー・移動できません');

  const conflict = options.conflict || 'error';
  if (await exists(destination)) {
    if (conflict === 'skip') return { destination, skipped: true };
    if (conflict === 'rename') destination = await uniqueDestination(destination);
    else if (conflict === 'overwrite') await fsp.rm(destination, { recursive: true, force: true });
    else {
      const error = new Error('同じ名前のファイルまたはフォルダが既にあります（上書きしません）');
      error.code = 'EEXIST';
      error.destination = destination;
      throw error;
    }
  }

  const totals = await measure(sourceReal, options);
  const progress = { totalBytes: totals.bytes, completedBytes: 0, totalItems: totals.items, completedItems: 0 };
  options.onProgress?.({ ...progress, current: sourceReal });
  assertNotCanceled(options);
  if (move) {
    try {
      await fsp.rename(source, destination);
      progress.completedBytes = progress.totalBytes;
      progress.completedItems = progress.totalItems;
      options.onProgress?.({ ...progress, current: sourceReal });
      return { destination, skipped: false };
    } catch (error) { if (error.code !== 'EXDEV') throw error; }
  }

  try {
    await copyTree(source, destination, progress, options);
    if (move) await fsp.rm(source, { recursive: true, force: true });
    return { destination, skipped: false };
  } catch (error) {
    await fsp.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { transferPath };
