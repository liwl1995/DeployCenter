import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';

const releaseAsset = /^(?:SHA256SUMS|YOTOO部署中心-\d+\.\d+\.\d+-x64-安装包\.exe|YOTOO-DeployCenter-\d+\.\d+\.\d+-source\.zip)$/u;
const stagingName = /^\.build-[a-z0-9]{6}$/i;
const journalName = '.packaging-journal.json';

/** 由操作系统释放构建锁，进程被终止后也能再次打包。 */
export async function withPackagingLock(root, action) {
  const key = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex');
  const address = process.platform === 'win32'
    ? '\\\\.\\pipe\\yotoo-packaging-' + key
    : { host: '127.0.0.1', port: 49152 + (Number.parseInt(key.slice(0, 4), 16) % 16384), exclusive: true };
  const lock = createServer((connection) => connection.destroy());
  try {
    await new Promise((resolve, reject) => {
      lock.once('error', reject);
      lock.listen(address, resolve);
    });
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error('构建锁已被占用，请等当前构建结束后重试。', { cause: error });
    throw error;
  }
  try {
    return await action();
  } finally {
    await new Promise((resolve, reject) => lock.close((error) => error ? reject(error) : resolve()));
  }
}

async function fileExists(file) {
  const info = await fs.lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (info && !info.isFile()) throw new Error('发布附件路径不是普通文件：' + file);
  return !!info;
}

async function moveFile(from, to) {
  if (await fileExists(to)) throw new Error('发布附件路径已被占用：' + to);
  if (!(await fileExists(from))) throw new Error('发布附件缺失：' + from);
  await fs.rename(from, to);
}

function validNames(files) {
  return Array.isArray(files) && new Set(files).size === files.length &&
    files.every((name) => typeof name === 'string' && releaseAsset.test(name));
}

/** 在持有构建锁时恢复因中断留下的上一批附件。恢复再次中断时可从原记录重试。 */
export async function recoverInstallerOutput(target) {
  const journal = path.join(target, journalName);
  if (!(await fileExists(journal))) return;
  const { stageName, previousNames, nextNames } = JSON.parse(await fs.readFile(journal, 'utf8'));
  if (typeof stageName !== 'string' || !stagingName.test(stageName) ||
      !validNames(previousNames) || !validNames(nextNames) || !nextNames.length)
    throw new Error('安装附件恢复记录无效：' + journal);
  const stage = path.join(target, stageName);
  const previous = path.join(stage, 'previous');
  for (const directory of [stage, previous]) {
    if (!(await fs.lstat(directory)).isDirectory() || path.relative(directory, await fs.realpath(directory)))
      throw new Error('安装附件恢复目录不是普通目录：' + directory);
  }
  for (const name of nextNames) {
    const stagedFile = path.join(stage, name);
    if (!(await fileExists(stagedFile))) await moveFile(path.join(target, name), stagedFile);
  }
  for (const name of previousNames) {
    const oldFile = path.join(previous, name);
    const publishedFile = path.join(target, name);
    if (await fileExists(oldFile)) await moveFile(oldFile, publishedFile);
    else if (!(await fileExists(publishedFile))) throw new Error('原发布附件缺失：' + publishedFile);
  }
  await fs.unlink(journal);
}

/** 新附件齐备后才登记替换范围，再逐个搬运，记录删除后视为整批提交。 */
export async function publishInstallerOutput(target, stage, nextNames) {
  const stageName = path.basename(stage);
  if (path.dirname(stage) !== target || !stagingName.test(stageName) ||
      !validNames(nextNames) || !nextNames.length) throw new Error('安装附件暂存路径或名称无效');
  const previousNames = (await fs.readdir(target)).filter((name) => releaseAsset.test(name));
  for (const name of nextNames)
    if (!(await fileExists(path.join(stage, name)))) throw new Error('未生成发布附件：' + name);
  for (const name of previousNames) await fileExists(path.join(target, name));

  const previous = path.join(stage, 'previous');
  await fs.mkdir(previous);
  const journal = path.join(target, journalName);
  const pending = path.join(stage, journalName);
  if (await fileExists(journal)) throw new Error('请先恢复上一次中断的打包。');
  await fs.writeFile(pending, JSON.stringify({ stageName, previousNames, nextNames }), { flag: 'wx', flush: true });
  await moveFile(pending, journal);
  try {
    for (const name of previousNames) await moveFile(path.join(target, name), path.join(previous, name));
    for (const name of nextNames) await moveFile(path.join(stage, name), path.join(target, name));
    await fs.unlink(journal);
  } catch (error) {
    try {
      await recoverInstallerOutput(target);
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], '恢复上一批附件失败，备份保存在 ' + previous);
    }
    throw error;
  }
}
