// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StorageCleanup } from '../electron/storage-cleanup';
import type { ImageJobs } from '../electron/images';
import type { ImageJob } from '../src/images';

const base = path.resolve('.test-data');
let root: string;
let jobs: ImageJob[];
let busy: boolean;
let cleanup: StorageCleanup;

beforeEach(async () => {
  await fs.mkdir(base, { recursive: true });
  root = await fs.mkdtemp(path.join(base, 'storage-cleanup-'));
  jobs = [];
  busy = false;
  const imageJobs = { list: vi.fn(async () => jobs), busy: () => busy };
  cleanup = new StorageCleanup(root, imageJobs as unknown as ImageJobs, () => busy,
    () => Date.now() + 8 * 86400000);
});

afterEach(async () => {
  if (path.dirname(root) !== base) throw new Error('测试目录越界');
  await fs.rm(root, { recursive: true, force: true });
});

async function put(relative: string, contents = 'abc') {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, contents);
  return file;
}

it('只清理已完成升级的备份，并保留预览后变化、含联接和未确认的副本', async () => {
  const existing = await put('installer-backups/completed-1/program.exe');
  const changed = await put('installer-backups/completed-2/program.exe');
  const recovery = await put('installer-backups/3/program.exe');
  const linked = await put('installer-backups/completed-4/program.exe');
  await fs.symlink(path.dirname(recovery), path.join(path.dirname(linked), 'junction'), 'junction');
  const plan = await cleanup.preview('installer-backups');
  expect(plan).toMatchObject({ files: 2, bytes: 6 });
  await fs.writeFile(changed, 'updated');
  await expect(cleanup.apply(plan.token, false)).rejects.toThrow('请先确认');
  expect(await cleanup.apply(plan.token, true)).toMatchObject({ files: 1, bytes: 3 });
  await expect(fs.stat(existing)).rejects.toMatchObject({ code: 'ENOENT' });
  for (const file of [changed, recovery, linked]) await expect(fs.stat(file)).resolves.toBeDefined();
});

it('只移除数据目录中可识别的旧发布附件，未知内容与应用更新缓存继续保留', async () => {
  const installer = await put('release/2.6.4/YOTOO部署中心-2.6.4-x64-安装包.exe');
  const unknown = await put('release/2.6.4/notes.txt');
  const cached = await put('Updates/update-2.6.4/setup.exe');
  const plan = await cleanup.preview('old-builds');
  expect(await cleanup.estimates()).toMatchObject({ 'old-builds': { bytes: plan.bytes, files: 1 } });
  expect(await cleanup.apply(plan.token, true)).toMatchObject({ files: 1, bytes: 3 });
  await expect(fs.stat(installer)).rejects.toMatchObject({ code: 'ENOENT' });
  for (const file of [unknown, cached]) await expect(fs.stat(file)).resolves.toBeDefined();
});

it('保留未知来源的运行时文件，只预览能够识别的旧安装器残留', async () => {
  await put('tmp/system/nss20FD.tmp/7z-out/YOTOO 部署中心.exe');
  await put('tmp/system/nss20FD.tmp/7z-out/resources/app.asar');
  await put('tmp/system/nss20FE.tmp/working.txt');
  await put('tmp/system/hsperfdata_yotoo/data');
  expect(await cleanup.preview('installer-temp')).toMatchObject({ files: 2, bytes: 6 });
});

it('保护未核实的镜像导入和执行中任务，删除归档时保留构建记录', async () => {
  const file = await put('images/image/build.tar');
  const record = await put('images/image/job.json');
  const archive = {
    name: 'build.tar', path: file, size: 3, hash: createHash('sha256').update('abc').digest('hex'),
    reference: 'fixture:latest', platform: 'linux/amd64', imageId: 'fixture',
  } as const;
  jobs.push({ id: 'build', name: 'fixture', kind: 'build', status: 'success', stages: [], started: 0, archive });
  jobs.push({ id: 'import', name: 'fixture', kind: 'import', status: 'interrupted', stages: [], started: 1, archive });
  expect(await cleanup.preview('image-packages')).toMatchObject({ files: 0, protected: 1 });
  jobs.pop();
  const plan = await cleanup.preview('image-packages');
  busy = true;
  await expect(cleanup.apply(plan.token, true)).rejects.toThrow('任务或清理正在执行');
  busy = false;
  expect(await cleanup.apply(plan.token, true)).toMatchObject({ files: 1, bytes: 3 });
  await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(record, 'utf8')).toBe('abc');
});
