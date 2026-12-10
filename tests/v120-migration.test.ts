// @vitest-environment node
import { afterEach, describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import { existsSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Sqlite from 'better-sqlite3';
import { DataDirectory } from '../electron/data-directory';
import { Storage } from '../electron/storage';
import { seed } from '../src/model';
import { createTask } from '../src/engine';
import { emptyDatabase } from '../src/defaults';
const roots: string[] = [];
const stores: Storage[] = [];
const crypto = {
  encrypt: async (value: string) => Buffer.from('encrypted:' + value),
  decrypt: async (value: Buffer) => value.toString().slice(10),
};
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve('.test-data') + path.sep)) throw new Error('测试路径越界');
    await fs.rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const base = path.resolve('.test-data');
  await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'migration-中文 '));
  roots.push(root);
  const source = path.join(root, '原数据'),
    target = path.join(root, '新数据'),
    settings = path.join(root, '位置设置');
  const store = new Storage(source, crypto);
  stores.push(store);
  const manager = new DataDirectory(settings, source, [path.join(root, 'system')]);
  await manager.locate();
  manager.markOwned(source);
  return { root, source, target, settings, store, manager };
}
it('清除凭据会作废清除前发起的异步保存', async () => {
  const { target } = await fixture();
  let finishEncryption!: (value: Buffer) => void;
  const storage = new Storage(target, { ...crypto, encrypt: () => new Promise((resolve) => { finishEncryption = resolve; }) });
  stores.push(storage);
  const pending = storage.saveCredential('s19', 'fixture-only');
  const rejected = expect(pending).rejects.toThrow('已保存凭据已变化');
  storage.clearCredentials(['s19']);
  finishEncryption(Buffer.from('old-ciphertext'));
  await rejected;
  expect(storage.credentialIds()).toEqual([]);
});
it('切换已有数据时保留两套数据库，并在启用后只显示返回入口', async () => {
  const f = await fixture();
  const source = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  const targetStore = new Storage(f.target, crypto);
  try { targetStore.saveConfig(emptyDatabase()); } finally { targetStore.close(); }
  const unrelated = path.join(f.root, '更早使用的目录');
  const targetControl = path.join(f.target, 'Control');
  const existing = new DataDirectory(targetControl, f.target, [], true);
  await fs.mkdir(targetControl, { recursive: true });
  await fs.writeFile(existing.pointerFile, JSON.stringify({ schema: 1, active: f.target, switchedFrom: unrelated }));
  await existing.locate();
  expect((await existing.info(false)).switchedFrom).toBeUndefined();
  const currentFile = path.join(f.source, 'deploy-center.sqlite');
  const currentBefore = await fs.readFile(currentFile);
  const targetFile = path.join(f.target, 'deploy-center.sqlite');
  const targetBefore = await fs.readFile(targetFile);
  const checked = await source.inspectExisting(f.target);
  expect(checked.services).toBe(0);
  await source.stageSwitch(checked.path, checked.proof, f.source);
  expect((await source.info(false)).pendingSwitch).toBe(f.target);
  const resumed = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  expect((await resumed.locate()).directory).toBe(f.source);
  let active = f.source;
  expect(await resumed.activateSwitch(() => { throw new Error('不应重建目标定位'); }, (next) => { active = next; })).toBe(f.target);
  expect(active).toBe(f.target);
  expect(await fs.readFile(currentFile)).toEqual(currentBefore);
  expect(await fs.readFile(targetFile)).toEqual(targetBefore);
  const next = new DataDirectory(path.join(f.target, 'Control'), f.target, [], true);
  expect(await next.locate()).toMatchObject({ directory: f.target, activated: true });
  expect((await next.locate()).activated).toBe(false);
  expect(await next.info(false)).toMatchObject({ switchedFrom: f.source, previous: undefined });
  next.dismissNotice('switch');
  const relaunched = new DataDirectory(path.join(f.target, 'Control'), f.target, [], true);
  await relaunched.locate();
  expect(await relaunched.info(false)).toMatchObject({ switchedFrom: f.source, switchNoticeDismissed: true });
  expect(await fs.readFile(currentFile)).toEqual(currentBefore);
  await expect(next.removePrevious(f.source)).rejects.toThrow('旧目录确认或迁移记录不匹配');
});

it('切换遇到目标数据库写锁或重启前内容变化时，原目录保持可用', async () => {
  const f = await fixture();
  const source = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  const target = new Storage(f.target, crypto);
  target.saveConfig(seed());
  target.close();
  const checked = await source.inspectExisting(f.target);
  const writer = new Sqlite(path.join(f.target, 'deploy-center.sqlite'));
  try {
    writer.exec('BEGIN IMMEDIATE');
    await expect(source.stageSwitch(f.target, checked.proof, f.source)).rejects.toThrow(/locked|busy/i);
    writer.exec('ROLLBACK');
  } finally {
    writer.close();
  }
  await source.stageSwitch(f.target, (await source.inspectExisting(f.target)).proof, f.source);
  const changed = new Storage(f.target, crypto);
  try { changed.saveConfig(emptyDatabase()); } finally { changed.close(); }
  const resumed = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  await resumed.locate();
  await expect(resumed.activateSwitch(() => {}, () => { throw new Error('不应提交'); })).rejects.toThrow('目标数据已变化');
  expect(await resumed.info(false)).toMatchObject({ path:f.source, pendingSwitch:undefined });
  expect(await fs.stat(path.join(f.source,'deploy-center.sqlite'))).toBeDefined();
});

it('待重启期间起点发生变化时拒绝切换，不用变化后的目录覆盖原始来源', async () => {
  const f = await fixture();
  const source = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  const other = path.join(f.root, '重启时所在的目录');
  new Storage(f.target, crypto).close();
  new Storage(other, crypto).close();
  const checked = await source.inspectExisting(f.target);
  await expect(source.stageSwitch(checked.path, checked.proof, other)).rejects.toThrow('当前数据目录已变化');
  await source.stageSwitch(checked.path, checked.proof, f.source);

  await fs.writeFile(source.pointerFile, JSON.stringify({ ...source.state(), active: other }));
  const resumed = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  await resumed.locate();
  let active = other;
  await expect(resumed.activateSwitch(() => {}, (next) => { active = next; }))
    .rejects.toThrow('重启时的当前目录与确认切换时不同');
  expect(active).toBe(other);
  expect(await resumed.info(false)).toMatchObject({ path: other, pendingSwitch: undefined });
});

it('切换前复核当前数据库的完整表结构，且允许旧版补建辅助表', async () => {
  const f = await fixture();
  const source = new DataDirectory(path.join(f.source, 'Control'), f.source, [], true);
  new Storage(f.target, crypto).close();
  const checked = await source.inspectExisting(f.target);
  await source.stageSwitch(checked.path, checked.proof, f.source);
  const file = path.join(f.target, 'deploy-center.sqlite');
  const exec = (statement: string) => {
    const sql = new Sqlite(file);
    try { sql.exec(statement); } finally { sql.close(); }
  };
  exec('DROP TABLE release_schedules');
  let active = f.source;
  await expect(source.activateSwitch(() => {}, (next) => { active = next; }))
    .rejects.toThrow('数据目录缺少有效的数据表：release_schedules');
  expect(active).toBe(f.source);
  expect(await source.info(false)).toMatchObject({ path: f.source, pendingSwitch: undefined });
  await expect(source.inspectExisting(f.target)).rejects.toThrow('release_schedules');

  exec('CREATE TABLE release_schedules (id TEXT PRIMARY KEY)');
  await expect(source.inspectExisting(f.target)).rejects.toThrow('数据表缺少必要字段：release_schedules');
  exec('DROP TABLE release_schedules; PRAGMA user_version = 6');
  await expect(source.inspectExisting(f.target)).resolves.toMatchObject({ databaseVersion: 6 });
  const upgraded = new Storage(f.target, crypto);
  try { expect(upgraded.schedules()).toEqual([]); } finally { upgraded.close(); }
});
describe('1.2.0 数据目录迁移（隔离真实文件与 SQLite）', () => {
  it('先复制验证，重启后切换；凭据、日志、历史和本地快照路径可用，原目录保留', async () => {
    const f = await fixture();
    const db = seed();
    const task = createTask(db, db.services[0], [db.targets[0]], {}, 'existing');
    task.status = 'success';
    task.targets[0].status = 'unverified';
    task.artifact.path = path.join(f.source, 'artifacts', task.id, 'app.jar');
    task.artifact.sha256 = 'a'.repeat(64);
    task.targets[0].backupCreated = false;
    f.store.saveConfig(db);
    f.store.complete(task);
    f.store.appendLog(task.id, '原日志\n');
    await f.store.saveCredential('s19', 'fixture-password');
    await fs.mkdir(path.dirname(task.artifact.path), { recursive: true });
    await fs.writeFile(task.artifact.path, 'snapshot');
    await fs.mkdir(path.join(f.source, 'tmp'));
    await fs.writeFile(path.join(f.source, 'tmp', '临时文件'), 'temp');
    await fs.mkdir(path.join(f.source, 'backups'), { recursive: true });
    await fs.writeFile(path.join(f.source, 'backups', 'fixture'), 'backup');
    await fs.mkdir(path.join(f.source, '空目录', '子目录'), { recursive: true });
    f.store.saveSchedule({ id: 'SP-migration', createdAt: Date.now(), scheduledAt: Date.now() + 3600000,
      state: 'ready', reason: '', preparationId: task.id, task, configuration: '', pins: '',
      approval: { productionWord: '', allowWeak: false, protectCurrent: true } });
    const expectedHistory = f.store.database().history;
    const result = await f.manager.migrate(
      f.target,
      () => undefined,
      () => f.store.pause(),
      () => f.store.resume(),
      () => {},
    );
    expect(result.state).toBe('pending');
    expect((await f.manager.info()).path).toBe(f.source);
    expect(await fs.readFile(path.join(f.source, 'logs', task.id, 'build.log'), 'utf8')).toBe(
      '原日志\n',
    );
    f.store.close();
    const next = new DataDirectory(f.settings, f.source);
    expect((await next.locate()).directory).toBe(f.target);
    const moved = new Storage(f.target, crypto);
    stores.push(moved);
    expect(await moved.credential('s19')).toBe('fixture-password');
    expect(moved.database().history).toHaveLength(expectedHistory.length);
    expect(moved.task(task.id)!.artifact.path).toBe(
      path.join(f.target, 'artifacts', task.id, 'app.jar'),
    );
    expect(moved.schedules()[0].task.artifact.path).toBe(path.join(f.target, 'artifacts', task.id, 'app.jar'));
    expect(await fs.readFile(path.join(f.target, 'tmp', '临时文件'), 'utf8')).toBe('temp');
    expect(await fs.readdir(path.join(f.target, '空目录', '子目录'))).toEqual([]);
    expect((await next.info()).previous).toBe(f.source);
    next.dismissNotice('migration');
    const relaunched = new DataDirectory(f.settings, f.source);
    await relaunched.locate();
    expect(await relaunched.info(false)).toMatchObject({ previous: f.source, migrationNoticeDismissed: true });
    expect(await fs.stat(f.source)).toBeTruthy();
  });
  it('取消清理本次复制副本，原数据可继续写入', async () => {
    const f = await fixture();
    await fs.writeFile(path.join(f.source, 'big.bin'), Buffer.alloc(1024 * 1024));
    await expect(
      f.manager.migrate(
        f.target,
        () => undefined,
        () => f.store.pause(),
        () => f.store.resume(),
        (progress) => {
          if (progress.copied > 0) f.manager.cancel();
        },
      ),
    ).rejects.toThrow('取消');
    expect(await fs.stat(path.join(f.source, 'big.bin'))).toBeTruthy();
    f.store.saveConfig(seed());
    expect(f.store.database().services.length).toBe(2);
    expect(await fs.readdir(f.target).catch(() => [])).toEqual([]);
  });
  it('活动、取消和中断任务状态由主进程 guard 阻止，未关闭数据库', async () => {
    const f = await fixture();
    for (const reason of ['任务正在运行', '任务正在取消', '存在未处理的中断任务'])
      await expect(
        f.manager.migrate(
          f.target,
          () => reason,
          () => {
            throw new Error('不得暂停');
          },
          () => {},
          () => {},
        ),
      ).rejects.toThrow(reason);
    expect(f.store.database().services).toHaveLength(0);
  });
  it('拒绝当前、内部、父目录、系统目录、非空目录，不覆盖已有文件', async () => {
    const f = await fixture();
    for (const target of [
      f.source,
      path.join(f.source, 'child'),
      f.root,
      path.join(f.root, 'system', 'data'),
    ])
      expect((await f.manager.inspect(target)).valid).toBe(false);
    await fs.mkdir(f.target);
    await fs.writeFile(path.join(f.target, 'mine.txt'), 'user');
    expect((await f.manager.inspect(f.target)).valid).toBe(false);
    expect(await fs.readFile(path.join(f.target, 'mine.txt'), 'utf8')).toBe('user');
  });
  it('崩溃时只清理拥有标记的复制文件，继续使用原目录', async () => {
    const f = await fixture();
    await fs.mkdir(f.target);
    const id = randomUUID();
    await fs.writeFile(path.join(f.target, '.yotoo-migration-owner'), id);
    await fs.writeFile(path.join(f.target, 'part.bin'), 'partial');
    await fs.mkdir(f.settings, { recursive: true });
    await fs.writeFile(
      path.join(f.settings, 'migration.json'),
      JSON.stringify({
        id,
        source: f.source,
        target: f.target,
        stage: 'copying',
        files: ['part.bin'],
        createdTarget: true,
      }),
    );
    const next = new DataDirectory(f.settings, f.source);
    const value = await next.locate();
    expect(value.directory).toBe(f.source);
    expect(value.notice).toContain('被中断');
    expect(
      await fs.access(path.join(f.target, 'part.bin')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });
  it('重启前复制数据被破坏时不切换，不创建一份空数据', async () => {
    const f = await fixture();
    await fs.writeFile(path.join(f.source, 'log.txt'), 'keep');
    await f.manager.migrate(
      f.target,
      () => undefined,
      () => f.store.pause(),
      () => f.store.resume(),
      () => {},
    );
    await fs.unlink(path.join(f.target, 'log.txt'));
    const next = new DataDirectory(f.settings, f.source);
    await expect(next.locate()).rejects.toThrow('无法读取');
    expect(await fs.readFile(path.join(f.source, 'log.txt'), 'utf8')).toBe('keep');
  });
  it('位置损坏或自定义目录失踪明确拒绝，不静默初始化默认目录', async () => {
    const f = await fixture();
    await fs.writeFile(path.join(f.settings, 'data-location.json'), '{broken');
    await expect(new DataDirectory(f.settings, f.source).locate()).rejects.toThrow('位置配置损坏');
    await fs.writeFile(
      path.join(f.settings, 'data-location.json'),
      JSON.stringify({ schema: 1, active: path.join(f.root, 'missing') }),
    );
    await expect(new DataDirectory(f.settings, f.source).locate()).rejects.toThrow('缺少数据库');
    expect(
      await fs.access(path.join(f.root, 'missing')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });
  it('清理旧目录必须精确确认路径，旧目录变动则保留', async () => {
    const f = await fixture();
    await f.manager.migrate(
      f.target,
      () => undefined,
      () => f.store.pause(),
      () => f.store.resume(),
      () => {},
    );
    f.store.close();
    const next = new DataDirectory(f.settings, f.source);
    await next.locate();
    await expect(next.removePrevious(f.root)).rejects.toThrow('不匹配');
    await fs.writeFile(path.join(f.source, 'user-added.txt'), 'keep');
    await expect(next.removePrevious(f.source)).rejects.toThrow('新增文件');
    expect(await fs.readFile(path.join(f.source, 'user-added.txt'), 'utf8')).toBe('keep');
  });
  it('旧目录文件集未变时显式清理，保持新目录可读', async () => {
    const f = await fixture();
    await f.manager.migrate(
      f.target,
      () => undefined,
      () => f.store.pause(),
      () => f.store.resume(),
      () => {},
    );
    f.store.close();
    const next = new DataDirectory(f.settings, f.source);
    await next.locate();
    await expect(next.removePrevious(f.source)).resolves.toBe(true);
    expect(
      await fs.access(f.source).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    const check = new Sqlite(path.join(f.target, 'deploy-center.sqlite'), { readonly: true });
    expect(check.pragma('quick_check', { simple: true })).toBe('ok');
    check.close();
  });
  it('旧目录清理中断后，再次确认只处理清单中仍存在的文件', async () => {
    const f = await fixture();
    await fs.writeFile(path.join(f.source, '已核对.txt'), '迁移资料');
    await f.manager.migrate(f.target, () => undefined, () => f.store.pause(), () => f.store.resume(), () => {});
    f.store.close();
    const next = new DataDirectory(f.settings, f.source);
    await next.locate();
    await fs.unlink(path.join(f.source, '已核对.txt'));
    const restarted = new DataDirectory(f.settings, f.source);
    await restarted.locate();
    await expect(restarted.removePrevious(f.source)).resolves.toBe(true);
    await expect(fs.access(path.join(f.target, '已核对.txt'))).resolves.toBeUndefined();
  });
});
it('复制后目录被换成联接时，取消不会跟随联接删除外部文件', async () => {
  const f = await fixture(),
    outside = path.join(f.root, '外部保留'),
    nested = path.join(f.source, 'nested');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'keep.txt'), 'outside');
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested, 'keep.txt'), 'source');
  let changed = false;
  await expect(
    f.manager.migrate(
      f.target,
      () => undefined,
      () => f.store.pause(),
      () => f.store.resume(),
      (progress) => {
        if (!changed && progress.files > 0) {
          const dest = path.join(f.target, 'nested');
          // 夹具在当前同步进度回调里替换目录，再请求取消。
          if (existsSync(path.join(dest, 'keep.txt'))) {
            changed = true;
            renameSync(dest, dest + '-copied');
            symlinkSync(outside, dest, process.platform === 'win32' ? 'junction' : 'dir');
            f.manager.cancel();
          }
        }
      },
    ),
  ).rejects.toThrow();
  expect(changed).toBe(true);
  expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  expect(await fs.readFile(path.join(nested, 'keep.txt'), 'utf8')).toBe('source');
});

it('托管旧副本只清理迁移清单，保留迁移后新增的控制文件和变化的运行缓存', async () => {
  const f = await fixture();
  const control = path.join(f.source, 'Control');
  const runtime = path.join(f.source, 'Runtime');
  const manager = new DataDirectory(control, f.source, [], true);
  await manager.locate();
  manager.markOwned(f.source);
  await fs.mkdir(runtime, { recursive: true });
  const cache = path.join(runtime, 'cache');
  await fs.writeFile(cache, '迁移前');
  await manager.migrate(f.target, () => undefined, () => f.store.pause(), () => f.store.resume(), () => {});
  f.store.close();
  const reboot = new DataDirectory(control, f.source, [], true);
  expect((await reboot.locate()).directory).toBe(f.target);
  reboot.rehome(f.target);
  const added = path.join(control, 'operator-note.txt');
  await fs.writeFile(added, '迁移后新增');
  await fs.writeFile(cache, '迁移后改写');
  await expect(reboot.removePrevious(f.source)).resolves.toBe(false);
  expect(await fs.readFile(added, 'utf8')).toBe('迁移后新增');
  expect(await fs.readFile(cache, 'utf8')).toBe('迁移后改写');
  await expect(fs.access(path.join(f.source, 'deploy-center.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.access(path.join(f.target, 'deploy-center.sqlite'))).resolves.toBeUndefined();
  expect(reboot.state().previous).toBeUndefined();
});

it('托管布局复制更新缓存，运行与控制目录不破坏校验；重启后从新目录复用安装包', async () => {
  const f = await fixture();
  f.store.saveConfig(seed());
  await f.store.settle();
  const { AppUpdater, latestReleaseUrl } = await import('../electron/app-updater');
  const payload = Buffer.from('MZ migration cache fixture'),
    hash = (await import('node:crypto')).createHash('sha256').update(payload).digest('hex');
  const protection = {
    protect: async (value: string) => Buffer.from(value),
    unprotect: async (value: Buffer) => value.toString(),
  };
  const options = {
    currentVersion: '1.5.6',
    fetch: async (url: string) =>
      url === latestReleaseUrl
        ? Response.json({
            draft: false,
            prerelease: false,
            tag_name: 'v9.0.0',
            html_url: 'https://github.com/liwl1995/DeployCenter/releases/tag/v9.0.0',
            body: '# 更新',
            assets: [
              {
                name: 'YOTOO-DeployCenter-9.0.0-Windows-x64-Setup.exe',
                state: 'uploaded',
                size: payload.length,
                digest: 'sha256:' + hash,
                browser_download_url:
                  'https://github.com/liwl1995/DeployCenter/releases/download/v9.0.0/YOTOO-DeployCenter-9.0.0-Windows-x64-Setup.exe',
              },
            ],
          })
        : new Response(new Uint8Array(payload)),
    emit: () => {},
    installBlocked: () => undefined,
    launch: async () => {},
    cacheProtection: protection,
  };
  const updater = new AppUpdater({ ...options, directory: path.join(f.source, 'Updates') });
  await updater.check();
  await updater.download();
  const control = path.join(f.source, 'Control'),
    manager = new DataDirectory(control, f.source, [], true);
  await manager.locate();
  manager.markOwned(f.source);
  await fs.mkdir(path.join(f.source, 'Runtime'), { recursive: true });
  await fs.writeFile(path.join(f.source, 'Runtime', 'cache'), 'old');
  await manager.migrate(
    f.target,
    () => undefined,
    () => f.store.pause(),
    () => f.store.resume(),
    () => {},
  );
  await fs.mkdir(path.join(f.target, 'Runtime'), { recursive: true });
  await fs.writeFile(path.join(f.target, 'Runtime', 'cache'), 'new');
  const reboot = new DataDirectory(control, f.source, [], true);
  expect((await reboot.locate()).directory).toBe(f.target);
  reboot.rehome(f.target);
  expect(reboot.pointerFile).toBe(path.join(f.target, 'Control', 'data-location.json'));
  const restored = new AppUpdater({
    ...options,
    fetch: async () => {
      throw new Error('离线');
    },
    directory: path.join(f.target, 'Updates'),
  });
  const state = await restored.restore();
  expect(state.stage).toBe('ready');
  expect(state.installerPath?.startsWith(f.target + path.sep)).toBe(true);
  expect(await fs.readFile(state.installerPath!)).toEqual(payload);
});

it('旧版待重启迁移升级时，先核验原清单再导入旧用户目录的更新缓存', async () => {
  const f = await fixture();
  f.store.saveConfig(seed());
  await f.store.settle();
  await f.manager.migrate(
    f.target,
    () => undefined,
    () => f.store.pause(),
    () => f.store.resume(),
    () => {},
  );
  await fs.writeFile(path.join(f.settings, 'Local State'), 'legacy state');
  await fs.mkdir(path.join(f.settings, 'Updates', 'update-Old'), { recursive: true });
  await fs.writeFile(path.join(f.settings, 'Updates', 'update-Old', 'setup.exe'), 'MZ old cache');
  const { prepareDataHome } = await import('../electron/data-home');
  let located: string | undefined;
  const home = prepareDataHome(f.source, f.settings, {
    read: () => located,
    write: (value) => {
      located = value;
    },
  });
  expect(home.runtimeRoot).toBe(f.target);
  home.prepareProfile();
  expect(await fs.stat(path.join(f.target, 'Updates')).catch(() => undefined)).toBeUndefined();
  const manager = new DataDirectory(home.paths.control, f.source, [], true);
  expect((await manager.locate()).directory).toBe(f.target);
  manager.rehome(f.target);
  home.complete(f.target);
  expect(located).toBe(f.target);
  expect(await fs.readFile(path.join(f.target, 'Updates', 'update-Old', 'setup.exe'), 'utf8')).toBe(
    'MZ old cache',
  );
  expect(
    await fs.stat(
      path.join(f.target, 'Control', 'legacy-startup-backup', 'profile', 'Local State'),
    ),
  ).toBeTruthy();
});
