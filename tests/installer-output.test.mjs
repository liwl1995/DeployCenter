// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publishInstallerOutput, recoverInstallerOutput, withPackagingLock } from '../scripts/installer-output.mjs';

const base = path.resolve('.test-data');
const previousNames = ['YOTOO部署中心-2.6.3-x64-安装包.exe', 'YOTOO-DeployCenter-2.6.3-source.zip', 'SHA256SUMS'];
const nextNames = ['YOTOO部署中心-2.6.4-x64-安装包.exe', 'YOTOO-DeployCenter-2.6.4-source.zip', 'SHA256SUMS'];
const journalName = '.packaging-journal.json';
let target;
let stage;

beforeEach(async () => {
  await fs.mkdir(base, { recursive: true });
  target = await fs.mkdtemp(path.join(base, 'installer-output-'));
  stage = await fs.mkdtemp(path.join(target, '.build-'));
  for (const name of previousNames) await fs.writeFile(path.join(target, name), '原附件');
  for (const name of nextNames) await fs.writeFile(path.join(stage, name), '新附件');
  await fs.writeFile(path.join(target, '保留文件.txt'), '夹具');
});

afterEach(async () => {
  if (path.dirname(target) !== base) throw new Error('测试目录越界');
  await fs.rm(target, { recursive: true, force: true });
});

it('并行打包被拦截，持锁进程被强制终止后可重新取得构建锁', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', [
    "import { withPackagingLock } from './scripts/installer-output.mjs';",
    "await withPackagingLock(process.argv[1], () => { console.log('ready'); return new Promise(() => {}); });",
  ].join('\n'), target], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const closed = once(child, 'close');
  const ready = new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('error', reject);
    child.once('exit', () => reject(new Error('测试持锁进程提前退出')));
  });
  try {
    expect(String(await ready).trim()).toBe('ready');
    await expect(withPackagingLock(target, () => {})).rejects.toThrow('构建锁已被占用');
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
  await expect(withPackagingLock(target, () => '新的构建')).resolves.toBe('新的构建');
});

it.each([
  { movedOld: 0, movedNew: 0, restoredOld: 0 },
  { movedOld: 2, movedNew: 0, restoredOld: 0 },
  { movedOld: 3, movedNew: 1, restoredOld: 0 },
  { movedOld: 3, movedNew: 3, restoredOld: 0 },
  { movedOld: 3, movedNew: 0, restoredOld: 1 },
])('替换或恢复中断后可继续打包（$movedOld / $movedNew / $restoredOld）', async ({ movedOld, movedNew, restoredOld }) => {
  const previous = path.join(stage, 'previous');
  const journal = path.join(target, journalName);
  await fs.mkdir(previous);
  await fs.writeFile(journal, JSON.stringify({ stageName: path.basename(stage), previousNames, nextNames }));
  for (const name of previousNames.slice(0, movedOld)) await fs.rename(path.join(target, name), path.join(previous, name));
  for (const name of nextNames.slice(0, movedNew)) await fs.rename(path.join(stage, name), path.join(target, name));
  for (const name of previousNames.slice(0, restoredOld)) await fs.rename(path.join(previous, name), path.join(target, name));

  await recoverInstallerOutput(target);
  for (const name of previousNames) expect(await fs.readFile(path.join(target, name), 'utf8')).toBe('原附件');
  await expect(fs.lstat(journal)).rejects.toMatchObject({ code: 'ENOENT' });
  const nextStage = await fs.mkdtemp(path.join(target, '.build-'));
  for (const name of nextNames) await fs.rename(path.join(stage, name), path.join(nextStage, name));
  await publishInstallerOutput(target, nextStage, nextNames);
  for (const name of nextNames) expect(await fs.readFile(path.join(target, name), 'utf8')).toBe('新附件');
  for (const name of previousNames.slice(0, 2))
    await expect(fs.lstat(path.join(target, name))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(path.join(target, '保留文件.txt'), 'utf8')).toBe('夹具');
  await expect(fs.lstat(journal)).rejects.toMatchObject({ code: 'ENOENT' });
});
